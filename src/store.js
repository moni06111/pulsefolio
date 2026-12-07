import { createDemoState, createManualAsset } from "./demo-data.js?v=10";

const STORAGE_KEY = "pulsefolio.state.v1";

function mergeDefaults(saved) {
  const defaults = createDemoState();
  return {
    ...defaults,
    ...saved,
    assets: Array.isArray(saved?.assets) ? saved.assets : defaults.assets,
    holdings: Array.isArray(saved?.holdings) ? saved.holdings : defaults.holdings,
    journal: Array.isArray(saved?.journal) ? saved.journal : defaults.journal,
    settings: { ...defaults.settings, ...(saved?.settings || {}) },
    ui: { ...defaults.ui, ...(saved?.ui || {}) }
  };
}

export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDemoState();
    return mergeDefaults(JSON.parse(raw));
  } catch (error) {
    console.warn("저장 데이터를 읽지 못해 데모 데이터로 시작합니다.", error);
    return createDemoState();
  }
}

export function saveState(state) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

export function resetState() {
  const next = createDemoState();
  saveState(next);
  return next;
}

export function createSafeExport(state) {
  return {
    ...state,
    settings: {
      ...state.settings,
      syncToken: ""
    },
    exportedAt: new Date().toISOString()
  };
}

export function validateImportedState(value) {
  if (!value || typeof value !== "object") throw new Error("JSON 객체가 아닙니다.");
  if (!Array.isArray(value.holdings) || !Array.isArray(value.assets)) {
    throw new Error("holdings와 assets 배열이 필요합니다.");
  }
  return mergeDefaults(value);
}

export function upsertHolding(state, values) {
  const symbol = String(values.symbol).trim().toUpperCase();
  if (!symbol) throw new Error("종목코드를 입력해주세요.");
  let asset = state.assets.find((item) => item.symbol === symbol);
  const market = values.market === "US" ? "US" : "KR";
  const currency = market === "US" ? "USD" : "KRW";

  if (!asset) {
    asset = createManualAsset({
      symbol,
      name: values.name || symbol,
      market,
      currency,
      currentPrice: values.currentPrice
    });
    state.assets.push(asset);
  } else if (Number(values.currentPrice) > 0) {
    const latest = asset.history?.at(-1);
    const today = new Date().toISOString().slice(0, 10);
    const price = Number(values.currentPrice);
    const candle = { date: today, open: price, high: price, low: price, close: price, volume: latest?.volume || 0 };
    if (latest?.date === today) asset.history[asset.history.length - 1] = { ...latest, ...candle };
    else asset.history = [...(asset.history || []), candle];
  }

  const existingIndex = state.holdings.findIndex((item) => item.id === values.id || item.symbol === symbol);
  const holding = {
    id: values.id || state.holdings[existingIndex]?.id || `holding-${crypto.randomUUID()}`,
    symbol,
    quantity: Math.max(0, Number(values.quantity) || 0),
    avgPrice: Math.max(0, Number(values.avgPrice) || 0),
    targetWeight: Math.max(0, Math.min(100, Number(values.targetWeight) || 0)),
    note: String(values.note || "").trim()
  };

  if (existingIndex >= 0) state.holdings[existingIndex] = holding;
  else state.holdings.push(holding);
  state.lastSync = new Date().toISOString();
  return state;
}

function parseCsvLine(line) {
  const result = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"' && line[index + 1] === '"') {
      current += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === "," && !quoted) {
      result.push(current.trim());
      current = "";
    } else {
      current += character;
    }
  }
  result.push(current.trim());
  return result;
}

export function importPriceCsv(state, csvText) {
  const lines = String(csvText).replace(/^\uFEFF/, "").split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) throw new Error("CSV에 헤더와 데이터가 필요합니다.");
  const headers = parseCsvLine(lines[0]).map((item) => item.toLowerCase());
  const required = ["symbol", "date", "open", "high", "low", "close", "volume"];
  for (const key of required) {
    if (!headers.includes(key)) throw new Error(`CSV 헤더에 ${key} 항목이 없습니다.`);
  }

  let imported = 0;
  for (const line of lines.slice(1)) {
    const cells = parseCsvLine(line);
    const row = Object.fromEntries(headers.map((header, index) => [header, cells[index]]));
    const symbol = String(row.symbol || "").trim().toUpperCase();
    const close = Number(row.close);
    if (!symbol || !row.date || !Number.isFinite(close)) continue;

    let asset = state.assets.find((item) => item.symbol === symbol);
    if (!asset) {
      const market = row.market?.toUpperCase() === "US" ? "US" : "KR";
      asset = createManualAsset({
        symbol,
        name: row.name || symbol,
        market,
        currency: row.currency || (market === "US" ? "USD" : "KRW"),
        currentPrice: 0
      });
      state.assets.push(asset);
    }

    const candle = {
      date: row.date,
      open: Number(row.open),
      high: Number(row.high),
      low: Number(row.low),
      close,
      volume: Number(row.volume) || 0
    };
    const existing = asset.history.findIndex((item) => item.date === candle.date);
    if (existing >= 0) asset.history[existing] = candle;
    else asset.history.push(candle);
    asset.history.sort((a, b) => a.date.localeCompare(b.date));
    asset.dataMode = "imported";
    imported += 1;
  }

  if (!imported) throw new Error("가져올 수 있는 시세 행이 없습니다.");
  state.dataMode = "imported";
  state.dataSource = "CSV 가져오기";
  state.lastSync = new Date().toISOString();
  return imported;
}

export function applyRemoteSnapshot(state, snapshot) {
  if (!snapshot || !Array.isArray(snapshot.assets) || !Array.isArray(snapshot.holdings)) {
    throw new Error("수집기 스냅샷 형식이 올바르지 않습니다.");
  }
  // 스냅샷에 없는 관심종목(검색으로 추가한 종목)은 유지합니다.
  const incoming = new Set(snapshot.assets.map((asset) => asset.symbol));
  const watchOnly = (state.assets || []).filter((asset) => asset.watchOnly && !incoming.has(asset.symbol));
  state.assets = [...snapshot.assets, ...watchOnly];
  state.holdings = snapshot.holdings;
  state.exchangeRate = Number(snapshot.exchangeRate) || state.exchangeRate;
  state.dataMode = "synced";
  state.dataSource = snapshot.source || "유진 수집기";
  state.lastSync = snapshot.generatedAt || new Date().toISOString();
  return state;
}

// 무료 시세 API 결과를 기존 보유 정보와 색상 설정을 유지한 채 반영합니다.
export function applyMarketQuotes(state, result) {
  if (!result || !Array.isArray(result.assets)) throw new Error("시세 응답 형식이 올바르지 않습니다.");
  let updated = 0;
  for (const fetched of result.assets) {
    if (!fetched?.symbol || !Array.isArray(fetched.history) || !fetched.history.length) continue;
    const index = state.assets.findIndex((item) => item.symbol === fetched.symbol);
    const previous = index >= 0 ? state.assets[index] : null;
    const merged = {
      ...previous,
      ...fetched,
      name: previous?.name && previous.name !== previous.symbol ? previous.name : fetched.name,
      shortName: previous?.shortName || fetched.shortName,
      color: previous?.color || fetched.color,
      logoColor: previous?.logoColor || fetched.logoColor,
      history: fetched.history
    };
    if (index >= 0) state.assets[index] = merged;
    else state.assets.push(merged);
    updated += 1;
  }
  if (!updated) throw new Error("반영할 시세가 없습니다.");
  if (Number(result.exchangeRate) > 0) state.exchangeRate = Number(result.exchangeRate);
  state.dataMode = "market";
  state.dataSource = result.source || "무료 시세 API";
  state.lastSync = result.generatedAt || new Date().toISOString();
  return updated;
}
