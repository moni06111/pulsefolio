// 매도 감시의 저장소 독립 부분. PC 서버(파일)와 클라우드 함수(Postgres)가 함께 씁니다.
import { DEFAULT_RULES, evaluateSellWatch, sortEvents } from "./sell-watch-engine.js";

// 한국 시간 기준 날짜와, 장중(평일 09:00~15:30)이면 오늘 일봉이 확정 전이라는 표시
export function koreaClock(now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 3600_000);
  const date = kst.toISOString().slice(0, 10);
  const minutes = kst.getUTCHours() * 60 + kst.getUTCMinutes();
  const weekday = kst.getUTCDay();
  const marketOpen = weekday >= 1 && weekday <= 5 && minutes >= 9 * 60 && minutes < 15 * 60 + 30;
  return { date, minutes, weekday, provisionalDate: marketOpen ? date : null };
}

export function validatePlanItem(item) {
  if (!item || typeof item !== "object") return "종목 정보가 없습니다.";
  if (!/^[0-9A-Z]{6}$/i.test(String(item.symbol || ""))) return "국내 종목코드는 6자리여야 합니다.";
  if (!String(item.name || "").trim()) return "종목명이 필요합니다.";
  if (!(Number(item.quantity) >= 0) || !(Number(item.avgPrice) >= 0)) return "수량과 평균단가는 0 이상 숫자여야 합니다.";
  for (const key of ["take1", "take2", "stop"]) {
    const level = item[key];
    if (level == null) continue;
    if (!(Number(level.price) > 0)) return `${key} 가격은 0보다 커야 합니다.`;
    if (level.qty != null && !(Number(level.qty) >= 0)) return `${key} 수량은 0 이상이어야 합니다.`;
  }
  if (item.trackFrom && !/^\d{4}-\d{2}-\d{2}$/.test(item.trackFrom)) return "추적 시작일은 YYYY-MM-DD 형식이어야 합니다.";
  return null;
}

// 앱의 계획 수정 화면 값 → 계획 항목. remove 가 참이면 삭제합니다.
export function applyPlanUpdate(plan, values, now = new Date()) {
  const next = { schemaVersion: 1, rules: {}, items: [], ...(plan || {}) };
  next.items = [...(next.items || [])];
  const symbol = String(values?.symbol || "").trim().toUpperCase();
  const index = next.items.findIndex((item) => item.symbol === symbol);
  if (values?.remove) {
    if (index < 0) throw new Error("삭제할 종목이 없습니다.");
    next.items.splice(index, 1);
  } else {
    const existing = index >= 0 ? next.items[index] : null;
    const level = (price, qty) => (Number(price) > 0
      ? { price: Number(price), qty: qty === "" || qty == null ? null : Number(qty) }
      : undefined);
    const item = {
      symbol,
      name: String(values.name || existing?.name || "").trim().slice(0, 60),
      quantity: Number(values.quantity),
      avgPrice: Number(values.avgPrice),
      trackFrom: values.trackFrom || existing?.trackFrom || koreaClock(now).date,
      take1: level(values.take1Price, values.take1Qty),
      take2: level(values.take2Price, values.take2Qty),
      stop: level(values.stopPrice, values.stopQty),
      trailPercent: Number(values.trailPercent) > 0 ? Number(values.trailPercent) : undefined,
      memo: String(values.memo || "").trim().slice(0, 200)
    };
    Object.keys(item).forEach((key) => item[key] === undefined && delete item[key]);
    const error = validatePlanItem(item);
    if (error) throw new Error(error);
    if (index >= 0) next.items[index] = item;
    else next.items.push(item);
  }
  if (values?.cash != null && values.cash !== "") next.cash = Math.max(0, Number(values.cash) || 0);
  next.updatedAt = now.toISOString();
  return next;
}

/**
 * 계획의 모든 종목 일봉을 받아 매도 신호를 계산합니다.
 * @returns {{ result, snapshot }} result 는 '매도알림' 탭, snapshot 은 앱 동기화(보유 현황)용
 */
export async function computeSellWatch(plan, previousResult, fetchHistory, now = new Date()) {
  if (!Array.isArray(plan?.items)) throw new Error("매도 계획에 items 배열이 없습니다.");
  const clock = koreaClock(now);
  const firstSeen = new Map((previousResult?.events || []).map((event) => [event.id, event.firstSeenAt]));
  const rules = { ...DEFAULT_RULES, ...(plan.rules || {}) };
  const items = [];
  const errors = [];
  const assets = new Map();
  let events = [];

  const results = await Promise.all(plan.items.map(async (item) => {
    try {
      return { item, fetched: await fetchHistory(item) };
    } catch (error) {
      return { item, error };
    }
  }));

  for (const { item, fetched, error } of results) {
    if (error) {
      errors.push(`${item.name}: ${error.message}`);
      items.push({ symbol: item.symbol, name: item.name, available: false, message: error.message, memo: item.memo || "" });
      continue;
    }
    const history = fetched.history || [];
    const evaluated = evaluateSellWatch(item, history, { rules, provisionalDate: clock.provisionalDate });
    items.push({ ...evaluated.status, memo: item.memo || "", plan: planSummary(item) });
    events.push(...evaluated.events);
    assets.set(item.symbol, {
      symbol: item.symbol,
      name: item.name,
      market: "KR",
      exchange: fetched.exchange || "KRX",
      currency: "KRW",
      shortName: item.name.replace(/^(ACE|SOL|KODEX|TIGER|RISE|PLUS|HANARO)\s*/, "").slice(0, 3),
      dataMode: "market-api",
      dataProvider: "네이버 금융 일봉",
      history: history.slice(-140)
    });
  }

  const generatedAt = now.toISOString();
  events = sortEvents(events).map((event) => ({ ...event, firstSeenAt: firstSeen.get(event.id) || generatedAt }));
  const asOf = items.filter((item) => item.available).map((item) => item.date).sort().at(-1) || null;
  const result = {
    schemaVersion: 1,
    generatedAt,
    asOf,
    provisional: Boolean(clock.provisionalDate && asOf === clock.provisionalDate),
    rules,
    cash: Number(plan.cash) || 0,
    items,
    events,
    errors
  };
  const snapshot = {
    schemaVersion: 1,
    generatedAt,
    source: "매도 계획 + 네이버 일봉",
    holdings: plan.items
      .filter((item) => Number(item.quantity) > 0 && assets.has(item.symbol))
      .map((item) => ({
        id: `plan-${item.symbol}`,
        symbol: item.symbol,
        quantity: Number(item.quantity),
        avgPrice: Number(item.avgPrice),
        targetWeight: 0,
        note: item.memo || ""
      })),
    assets: [...assets.values()]
  };
  return { result, snapshot };
}

function planSummary(item) {
  return {
    take1: item.take1 || null,
    take2: item.take2 || null,
    stop: item.stop || null,
    trailPercent: item.trailPercent ?? null
  };
}
