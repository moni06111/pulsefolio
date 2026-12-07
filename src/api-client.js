function buildUrl(baseUrl, path) {
  const base = String(baseUrl || "").trim().replace(/\/$/, "");
  return base ? `${base}${path}` : path;
}

export async function pullSnapshot({ baseUrl, token }) {
  const response = await fetch(buildUrl(baseUrl, "/api/snapshot"), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    cache: "no-store"
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `동기화 실패 (${response.status})`);
  }
  return response.json();
}

export async function checkServer({ baseUrl, token }) {
  const response = await fetch(buildUrl(baseUrl, "/api/health"), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    cache: "no-store"
  });
  if (!response.ok) throw new Error(`서버 응답 오류 (${response.status})`);
  return response.json();
}

// 무료 시세 API는 서버가 대신 호출합니다. API 키는 브라우저로 내려오지 않습니다.
export async function fetchMarketStatus({ baseUrl, token }) {
  const response = await fetch(buildUrl(baseUrl, "/api/market/status"), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    cache: "no-store"
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `시세 서버 확인 실패 (${response.status})`);
  return body;
}

export async function refreshMarketPrices({ baseUrl, token, assets, force = false }) {
  const response = await fetch(buildUrl(baseUrl, "/api/market/refresh"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify({ assets, force }),
    cache: "no-store"
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `시세 갱신 실패 (${response.status})`);
  return body;
}

export async function fetchMarketOverview({ baseUrl, token }) {
  const response = await fetch(buildUrl(baseUrl, "/api/market/overview"), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    cache: "no-store"
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `시황 조회 실패 (${response.status})`);
  return body;
}

async function requestJson(baseUrl, token, path, { method = "GET", body } = {}) {
  const response = await fetch(buildUrl(baseUrl, path), {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store"
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `서버 응답 오류 (${response.status})`);
  return payload;
}

// 매도 감시: 저장된 결과 조회 / 지금 시세 받아 다시 점검 / 종목별 매도 계획 저장
export const fetchSellWatch = ({ baseUrl, token }) => requestJson(baseUrl, token, "/api/sell-watch");
export const runSellWatchNow = ({ baseUrl, token, force = false }) =>
  requestJson(baseUrl, token, `/api/sell-watch/run${force ? "?force=1" : ""}`, { method: "POST", body: {} });
export const fetchPlan = ({ baseUrl, token }) => requestJson(baseUrl, token, "/api/plan");
export const savePlanItem = ({ baseUrl, token, values }) => requestJson(baseUrl, token, "/api/plan", { method: "POST", body: values });

export async function searchSymbols({ baseUrl, token, query }) {
  const response = await fetch(buildUrl(baseUrl, `/api/market/search?q=${encodeURIComponent(query)}`), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    cache: "no-store"
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `종목 검색 실패 (${response.status})`);
  return body.items || [];
}

// 웹 푸시: 서버 공개키 조회 / 이 기기 구독 등록·해제 / 테스트 발송
export const fetchPushKey = ({ baseUrl, token }) => requestJson(baseUrl, token, "/api/push/key");
export const registerPush = ({ baseUrl, token, subscription, device }) =>
  requestJson(baseUrl, token, "/api/push/subscribe", { method: "POST", body: { subscription, device } });
export const unregisterPush = ({ baseUrl, token, endpoint }) =>
  requestJson(baseUrl, token, "/api/push/unsubscribe", { method: "POST", body: { endpoint } });
export const sendTestPush = ({ baseUrl, token, endpoint }) =>
  requestJson(baseUrl, token, "/api/push/test", { method: "POST", body: { endpoint } });
