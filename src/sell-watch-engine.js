// 매도 감시 엔진: 보유 종목별 매도 계획(1차·2차 매도가, 하한선)과
// 고점 대비 하락·이동평균 이탈을 일봉으로 점검해 "새로 생긴 사건"을 만듭니다.
// 같은 일봉이면 언제 돌려도 같은 결과가 나오도록 상태 없이 전부 다시 계산합니다.

export const DEFAULT_RULES = {
  trailPercent: 15,          // 추적 고점 대비 이 비율만큼 빠지면 경고
  profitTrailPercent: 10,    // 고점이 매입가 대비 profitTrigger 이상 올랐던 종목은 더 촘촘하게
  profitTriggerPercent: 20,
  nearPercent: 2             // 계획 가격까지 이 범위 안이면 '근접' 표시
};

const SEVERITY_ORDER = { high: 3, action: 2, warn: 1, info: 0 };

function sma(values, end, period) {
  if (end + 1 < period) return null;
  let sum = 0;
  for (let index = end + 1 - period; index <= end; index += 1) sum += values[index];
  return sum / period;
}

function rsi(values, end, period = 14) {
  if (end < period) return null;
  let gain = 0;
  let loss = 0;
  for (let index = end - period + 1; index <= end; index += 1) {
    const change = values[index] - values[index - 1];
    if (change > 0) gain += change;
    else loss -= change;
  }
  if (loss === 0) return 100;
  if (gain === 0) return 0;
  return 100 - 100 / (1 + gain / loss);
}

const pct = (value, base) => (base ? ((value - base) / base) * 100 : 0);
const won = (value) => Math.round(value).toLocaleString("ko-KR");

function trailPercentFor(item, rules, peak) {
  const own = Number(item.trailPercent);
  const base = Number.isFinite(own) && own > 0 ? own : rules.trailPercent;
  const peakReturn = pct(peak, Number(item.avgPrice) || 0);
  return item.avgPrice > 0 && peakReturn >= rules.profitTriggerPercent
    ? Math.min(base, rules.profitTrailPercent)
    : base;
}

/**
 * @param item  { symbol, name, quantity, avgPrice, trackFrom, trailPercent?, take1?:{price,qty}, take2?:{price,qty}, stop?:{price,qty,label?} }
 * @param history 일봉 배열 (오래된 순)
 * @param options { rules, provisionalDate, idPrefix, account, accountName, skipRules }
 *   provisionalDate 와 같은 날짜의 일봉은 장중 값으로 표시. idPrefix 는 계좌가 여럿일 때 사건 id 를 구분합니다.
 *   skipRules 에 든 규칙(예: ma20, ma60)은 사건을 만들지 않습니다(다른 계좌와 겹치는 시장 신호 중복 방지).
 */
export function evaluateSellWatch(item, history, options = {}) {
  const rules = { ...DEFAULT_RULES, ...(options.rules || {}) };
  const candles = (history || []).filter((row) => Number(row.close) > 0);
  if (candles.length < 2) {
    return { status: { symbol: item.symbol, name: item.name, available: false, message: "일봉이 부족합니다." }, events: [] };
  }
  const closes = candles.map((row) => Number(row.close));
  const trackFrom = item.trackFrom || candles.at(-1).date;
  let startIndex = candles.findIndex((row) => row.date >= trackFrom);
  if (startIndex < 0) startIndex = candles.length - 1;

  const events = [];
  const fired = new Set();
  const skip = new Set(options.skipRules || []);
  const push = (key, row, event) => {
    if (fired.has(key)) return;
    if (skip.has(event.rule)) return;
    fired.add(key);
    events.push({
      id: `${options.idPrefix || ""}${item.symbol}:${key}`,
      symbol: item.symbol,
      name: item.name,
      ...(options.account ? { account: options.account, accountName: options.accountName } : {}),
      date: row.date,
      price: Number(row.close),
      provisional: row.date === options.provisionalDate,
      ...event
    });
  };

  let peak = 0;
  let peakDate = "";
  for (let index = startIndex; index < candles.length; index += 1) {
    const row = candles[index];
    const close = closes[index];
    const high = Number(row.high) || close;
    if (close > peak) {
      peak = close;
      peakDate = row.date;
    }

    // 1) 계획한 매도가 도달 (장중 고가 기준: 지정가 예약매도가 체결될 수 있는 날)
    for (const [key, label] of [["take1", "1차"], ["take2", "2차"]]) {
      const level = item[key];
      if (level?.price > 0 && high >= level.price) {
        push(key, row, {
          rule: key,
          severity: "action",
          title: `${label} 매도가 도달`,
          message: `고가 ${won(high)}원이 ${label} 매도가 ${won(level.price)}원에 닿았습니다.${level.qty ? ` 계획 수량 ${level.qty}주가 체결됐는지 확인하세요.` : ""}`
        });
      }
    }

    // 2) 하한선 이탈 (종가 기준)
    if (item.stop?.price > 0 && close <= item.stop.price) {
      push("stop", row, {
        rule: "stop",
        severity: "high",
        title: "하한선 이탈",
        message: `종가 ${won(close)}원이 하한선 ${won(item.stop.price)}원 아래입니다.${item.stop.qty ? ` 계획대로 ${item.stop.qty}주 매도를 검토하세요.` : " 계획한 손실 제한 매도를 검토하세요."}`
      });
    }

    // 3) 추적 고점 대비 하락 (고점이 바뀌면 다시 감시)
    const trail = trailPercentFor(item, rules, peak);
    if (peak > 0 && close <= peak * (1 - trail / 100)) {
      push(`trail:${peakDate}`, row, {
        rule: "trail",
        severity: "high",
        title: `고점 대비 −${trail}%`,
        message: `${peakDate.slice(5).replace("-", "/")} 고점 ${won(peak)}원에서 ${pct(close, peak).toFixed(1)}% 내려왔습니다. 추세가 꺾였는지 확인하고 비중 축소를 검토하세요.`
      });
    }

    // 4) 이동평균 하향 이탈 (상태가 아니라 '이탈한 날'만 사건으로)
    if (index > 0) {
      const ma60 = sma(closes, index, 60);
      const ma60Prev = sma(closes, index - 1, 60);
      if (ma60 && ma60Prev && closes[index - 1] >= ma60Prev && close < ma60) {
        push(`ma60:${row.date}`, row, {
          rule: "ma60",
          severity: "warn",
          title: "60일선 하향 이탈",
          message: `종가가 60일 이동평균 ${won(ma60)}원 아래로 내려갔습니다. 중기 추세 약화 신호입니다.`
        });
      }
      const ma20 = sma(closes, index, 20);
      const ma20Prev = sma(closes, index - 1, 20);
      const momentum = rsi(closes, index);
      if (ma20 && ma20Prev && closes[index - 1] >= ma20Prev && close < ma20 && momentum !== null && momentum < 45) {
        push(`ma20:${row.date}`, row, {
          rule: "ma20",
          severity: "warn",
          title: "20일선 이탈 · 모멘텀 약화",
          message: `종가가 20일 이동평균 ${won(ma20)}원 아래로 내려갔고 RSI가 ${momentum.toFixed(0)}입니다.`
        });
      }
    }
  }

  const last = candles.at(-1);
  const price = closes.at(-1);
  const lastIndex = candles.length - 1;
  const trail = trailPercentFor(item, rules, peak);
  const trailLine = peak * (1 - trail / 100);
  const levels = [];
  const addLevel = (key, label, levelPrice, qty, direction) => {
    if (!(levelPrice > 0)) return;
    const distance = pct(levelPrice, price);
    const reached = direction === "up" ? fired.has(key) : direction === "down" ? price <= levelPrice : false;
    levels.push({
      key, label, price: levelPrice, qty: qty || null, distance, direction,
      reached,
      near: !reached && Math.abs(distance) <= rules.nearPercent
    });
  };
  addLevel("take1", "1차 매도", item.take1?.price, item.take1?.qty, "up");
  addLevel("take2", "2차 매도", item.take2?.price, item.take2?.qty, "up");
  addLevel("stop", "하한선", item.stop?.price, item.stop?.qty, "down");
  addLevel("trail", `고점 −${trail}%`, Math.round(trailLine), null, "down");

  const ma20 = sma(closes, lastIndex, 20);
  const ma60 = sma(closes, lastIndex, 60);
  const recent = events.filter((event) => event.date === last.date);
  let state = "ok";
  if (levels.some((level) => level.direction === "down" && level.reached)) state = "danger";
  else if (recent.some((event) => event.severity === "action")) state = "action";
  else if (levels.some((level) => level.near)) state = "near";
  else if (ma60 && price < ma60) state = "weak";

  return {
    status: {
      symbol: item.symbol,
      name: item.name,
      available: true,
      date: last.date,
      provisional: last.date === options.provisionalDate,
      price,
      change1d: pct(price, closes.at(-2)),
      quantity: Number(item.quantity) || 0,
      avgPrice: Number(item.avgPrice) || 0,
      returnPercent: pct(price, Number(item.avgPrice) || 0),
      value: price * (Number(item.quantity) || 0),
      trackFrom,
      peak,
      peakDate,
      drawdown: pct(price, peak),
      trailPercent: trail,
      ma20,
      ma60,
      levels,
      state
    },
    events
  };
}

export function sortEvents(events) {
  return [...events].sort((a, b) =>
    b.date.localeCompare(a.date)
    || (SEVERITY_ORDER[b.severity] ?? 0) - (SEVERITY_ORDER[a.severity] ?? 0)
    || a.name.localeCompare(b.name, "ko"));
}
