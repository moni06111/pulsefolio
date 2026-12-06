function seededRandom(seed) {
  let value = seed >>> 0;
  return () => {
    value += 0x6d2b79f5;
    let next = value;
    next = Math.imul(next ^ (next >>> 15), next | 1);
    next ^= next + Math.imul(next ^ (next >>> 7), next | 61);
    return ((next ^ (next >>> 14)) >>> 0) / 4294967296;
  };
}

function businessDays(count) {
  const days = [];
  const cursor = new Date();
  cursor.setHours(12, 0, 0, 0);
  cursor.setDate(cursor.getDate() - 1);
  while (days.length < count) {
    const day = cursor.getDay();
    if (day !== 0 && day !== 6) days.unshift(cursor.toISOString().slice(0, 10));
    cursor.setDate(cursor.getDate() - 1);
  }
  return days;
}

function createHistory({ start, drift, volatility, seed, volume, shape = "steady" }) {
  const random = seededRandom(seed);
  const dates = businessDays(130);
  let previousClose = start;

  return dates.map((date, index) => {
    const remaining = dates.length - index;
    let dailyDrift = drift;
    let volumeMultiplier = 0.72 + random() * 0.55;

    if (shape === "breakout" && remaining <= 6) {
      dailyDrift += 0.012 + (6 - remaining) * 0.0013;
      volumeMultiplier += (7 - remaining) * 0.16;
    }
    if (shape === "weak" && remaining <= 12) {
      dailyDrift -= 0.011;
      if (remaining <= 3) volumeMultiplier += 0.65;
    }
    if (shape === "pullback" && remaining <= 7) dailyDrift -= 0.0045;

    const shock = (random() - 0.5) * volatility;
    const open = previousClose * (1 + (random() - 0.5) * volatility * 0.35);
    const close = Math.max(1, previousClose * (1 + dailyDrift + shock));
    const high = Math.max(open, close) * (1 + random() * volatility * 0.55);
    const low = Math.min(open, close) * (1 - random() * volatility * 0.55);
    previousClose = close;

    return {
      date,
      open: Number(open.toFixed(2)),
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      close: Number(close.toFixed(2)),
      volume: Math.round(volume * volumeMultiplier)
    };
  });
}

const assetDefinitions = [
  {
    symbol: "005930",
    name: "삼성전자",
    market: "KR",
    exchange: "KOSPI",
    currency: "KRW",
    shortName: "삼성",
    color: "#e7f0ff",
    logoColor: "#315f9e",
    historyConfig: { start: 69500, drift: 0.00045, volatility: 0.025, seed: 11, volume: 14800000, shape: "pullback" }
  },
  {
    symbol: "000660",
    name: "SK하이닉스",
    market: "KR",
    exchange: "KOSPI",
    currency: "KRW",
    shortName: "SK",
    color: "#fff1e7",
    logoColor: "#bd4f23",
    historyConfig: { start: 185000, drift: 0.00155, volatility: 0.031, seed: 27, volume: 4100000, shape: "breakout" }
  },
  {
    symbol: "005380",
    name: "현대차",
    market: "KR",
    exchange: "KOSPI",
    currency: "KRW",
    shortName: "현대",
    color: "#e8f5f4",
    logoColor: "#267870",
    historyConfig: { start: 212000, drift: 0.00025, volatility: 0.024, seed: 38, volume: 920000, shape: "steady" }
  },
  {
    symbol: "AAPL",
    name: "Apple",
    market: "US",
    exchange: "NASDAQ",
    currency: "USD",
    shortName: "AAPL",
    color: "#eff0f1",
    logoColor: "#252a27",
    historyConfig: { start: 205, drift: 0.0008, volatility: 0.021, seed: 49, volume: 48700000, shape: "steady" }
  },
  {
    symbol: "NVDA",
    name: "NVIDIA",
    market: "US",
    exchange: "NASDAQ",
    currency: "USD",
    shortName: "NVDA",
    color: "#eaf6df",
    logoColor: "#527c24",
    historyConfig: { start: 142, drift: 0.0016, volatility: 0.036, seed: 57, volume: 162000000, shape: "breakout" }
  },
  {
    symbol: "MSFT",
    name: "Microsoft",
    market: "US",
    exchange: "NASDAQ",
    currency: "USD",
    shortName: "MSFT",
    color: "#edf5ff",
    logoColor: "#3471ac",
    historyConfig: { start: 420, drift: 0.0007, volatility: 0.018, seed: 73, volume: 22800000, shape: "weak" }
  }
];

export function createDemoState() {
  const assets = assetDefinitions.map(({ historyConfig, ...asset }) => ({
    ...asset,
    dataMode: "demo",
    history: createHistory(historyConfig)
  }));

  return {
    schemaVersion: 1,
    dataMode: "demo",
    dataSource: "내장 데모 데이터",
    lastSync: new Date().toISOString(),
    exchangeRate: 1370,
    assets,
    holdings: [
      { id: "holding-samsung", symbol: "005930", quantity: 12, avgPrice: 72000, targetWeight: 22, note: "메모리 업황과 장기 경쟁력" },
      { id: "holding-hynix", symbol: "000660", quantity: 4, avgPrice: 231000, targetWeight: 24, note: "HBM 성장 추세 확인" },
      { id: "holding-apple", symbol: "AAPL", quantity: 6, avgPrice: 214, targetWeight: 24, note: "서비스 매출과 자사주 매입" },
      { id: "holding-nvidia", symbol: "NVDA", quantity: 9, avgPrice: 151, targetWeight: 20, note: "AI 가속기 수요" }
    ],
    journal: [
      {
        id: "journal-demo-1",
        date: new Date(Date.now() - 8 * 86400000).toISOString().slice(0, 10),
        symbol: "000660",
        type: "매수",
        price: 231000,
        quantity: 2,
        reason: "20일선 지지 후 거래량을 동반한 반등을 확인했다.",
        plan: "추세가 훼손되면 재검토하고, 한 종목 비중 상한을 지킨다.",
        result: "진행 중"
      }
    ],
    settings: {
      buyThreshold: 75,
      stopLossPercent: 8,
      maxPositionPercent: 30,
      analysisPeriod: 90,
      marketFilter: "ALL",
      syncBaseUrl: "",
      syncToken: "",
      autoSyncMinutes: 15,
      notificationEnabled: false
    },
    ui: {
      activeTab: "today",
      selectedSymbol: "000660",
      maskBalance: false
    }
  };
}

export function createManualAsset({ symbol, name, market, currency, currentPrice }) {
  const price = Number(currentPrice) || 0;
  return {
    symbol: String(symbol).trim().toUpperCase(),
    name: String(name).trim(),
    market,
    exchange: market === "KR" ? "국내" : "미국",
    currency,
    shortName: String(symbol).trim().toUpperCase().slice(0, 4),
    color: market === "KR" ? "#e8f5f4" : "#edf5ff",
    logoColor: market === "KR" ? "#267870" : "#3471ac",
    dataMode: "manual",
    history: price > 0
      ? [{ date: new Date().toISOString().slice(0, 10), open: price, high: price, low: price, close: price, volume: 0 }]
      : []
  };
}
