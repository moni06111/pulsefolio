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

// 계좌: plan.accounts = [{ id, name }]. 첫 계좌가 기본(본인) 계좌이며, account 가 없는 종목은 기본 계좌입니다.
export function planAccounts(plan) {
  const list = Array.isArray(plan?.accounts) && plan.accounts.length ? plan.accounts : [{ id: "me", name: "본인" }];
  return list.map((account) => ({ id: String(account.id), name: String(account.name || account.id) }));
}

export function accountOf(plan, item) {
  const accounts = planAccounts(plan);
  return accounts.find((account) => account.id === item?.account) || accounts[0];
}

// 계좌+종목코드로 종목을 구분합니다. 기본 계좌는 종목코드만 씁니다(기존 알림 id 유지).
export function planItemKey(plan, item) {
  const account = accountOf(plan, item);
  return account.id === planAccounts(plan)[0].id ? item.symbol : `${account.id}/${item.symbol}`;
}

// 앱의 계획 수정 화면 값 → 계획 항목. remove 가 참이면 삭제합니다.
export function applyPlanUpdate(plan, values, now = new Date()) {
  const next = { schemaVersion: 1, rules: {}, items: [], ...(plan || {}) };
  next.items = [...(next.items || [])];
  const symbol = String(values?.symbol || "").trim().toUpperCase();
  const account = accountOf(next, { account: values?.account || undefined });
  const isDefault = account.id === planAccounts(next)[0].id;
  const index = next.items.findIndex((item) => item.symbol === symbol && accountOf(next, item).id === account.id);
  if (values?.remove) {
    if (index < 0) throw new Error("삭제할 종목이 없습니다.");
    next.items.splice(index, 1);
  } else {
    const existing = index >= 0 ? next.items[index] : null;
    const level = (price, qty) => (Number(price) > 0
      ? { price: Number(price), qty: qty === "" || qty == null ? null : Number(qty) }
      : undefined);
    const item = {
      ...(isDefault ? {} : { account: account.id }),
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

  const accounts = planAccounts(plan);
  const defaultAccount = accounts[0].id;

  // 같은 종목은 계좌가 달라도 일봉을 한 번만 받습니다.
  const unique = new Map();
  for (const item of plan.items) if (!unique.has(item.symbol)) unique.set(item.symbol, item);
  const fetchedBySymbol = new Map(await Promise.all([...unique.values()].map(async (item) => {
    try {
      return [item.symbol, { fetched: await fetchHistory(item) }];
    } catch (error) {
      return [item.symbol, { error }];
    }
  })));

  // 이동평균 이탈은 계좌와 무관한 시장 신호라, 앞선 계좌에 같은 종목이 있으면 뒤 계좌에서는 빼서 중복 알림을 막습니다.
  const seenSymbols = new Set();
  const ordered = [...plan.items].sort((a, b) =>
    accounts.findIndex((account) => account.id === accountOf(plan, a).id)
    - accounts.findIndex((account) => account.id === accountOf(plan, b).id));

  for (const item of ordered) {
    const account = accountOf(plan, item);
    const key = planItemKey(plan, item);
    const tag = { key, account: account.id, accountName: account.name };
    const { fetched, error } = fetchedBySymbol.get(item.symbol);
    if (error) {
      if (!errors.some((text) => text.startsWith(`${item.name}:`))) errors.push(`${item.name}: ${error.message}`);
      items.push({ ...tag, symbol: item.symbol, name: item.name, available: false, message: error.message, memo: item.memo || "" });
      continue;
    }
    const history = fetched.history || [];
    const evaluated = evaluateSellWatch(item, history, {
      rules,
      provisionalDate: clock.provisionalDate,
      ...(account.id === defaultAccount ? {} : { idPrefix: `${account.id}/`, account: account.id, accountName: account.name }),
      skipRules: seenSymbols.has(item.symbol) ? ["ma20", "ma60"] : []
    });
    seenSymbols.add(item.symbol);
    items.push({ ...evaluated.status, ...tag, memo: item.memo || "", plan: planSummary(item) });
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
    accounts: accounts.map((account, index) => ({
      ...account,
      cash: index === 0 ? Number(plan.cash) || 0 : Number(plan.accounts?.[index]?.cash) || 0
    })),
    items,
    events,
    errors
  };
  const snapshot = {
    schemaVersion: 1,
    generatedAt,
    source: "매도 계획 + 네이버 일봉",
    // 앱의 '보유' 화면은 기본(본인) 계좌만 보여줍니다. 다른 계좌는 매도알림 탭에서 계좌별로 봅니다.
    holdings: plan.items
      .filter((item) => accountOf(plan, item).id === defaultAccount)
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
