import { calculateSignal } from "./signal-engine.js?v=10";

function forwardReturn(history, index, days) {
  const start = Number(history[index]?.close);
  const end = Number(history[index + days]?.close);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start === 0) return null;
  return ((end - start) / start) * 100;
}

function average(values) {
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function backtestAsset(asset, settings = {}, options = {}) {
  const history = Array.isArray(asset?.history) ? asset.history : [];
  const horizons = options.horizons || [5, 20];
  const maxHorizon = Math.max(...horizons);
  const cooldown = Number(options.cooldown) || 5;
  const threshold = Number(options.threshold ?? settings.buyThreshold) || 75;

  if (history.length < 60 + maxHorizon) {
    return {
      available: false,
      threshold,
      observations: history.length,
      required: 60 + maxHorizon,
      trades: [],
      summary: null
    };
  }

  const trades = [];
  let lastSignalIndex = -cooldown;
  for (let index = 59; index < history.length - maxHorizon; index += 1) {
    const partialAsset = { ...asset, history: history.slice(0, index + 1) };
    const signal = calculateSignal(partialAsset, null, { ...settings, buyThreshold: threshold });
    if (signal.available && signal.score >= threshold && index - lastSignalIndex >= cooldown) {
      const returns = Object.fromEntries(horizons.map((days) => [days, forwardReturn(history, index, days)]));
      trades.push({
        date: history[index].date,
        price: Number(history[index].close),
        score: signal.score,
        returns
      });
      lastSignalIndex = index;
    }
  }

  const byHorizon = Object.fromEntries(horizons.map((days) => {
    const values = trades.map((trade) => trade.returns[days]).filter(Number.isFinite);
    return [days, {
      average: average(values),
      median: median(values),
      winRate: values.length ? (values.filter((value) => value > 0).length / values.length) * 100 : null,
      samples: values.length
    }];
  }));
  const firstTestPrice = Number(history[59].close);
  const lastPrice = Number(history.at(-1).close);
  const benchmarkReturn = firstTestPrice ? ((lastPrice - firstTestPrice) / firstTestPrice) * 100 : null;

  return {
    available: true,
    threshold,
    observations: history.length,
    trades,
    summary: {
      byHorizon,
      benchmarkReturn,
      firstDate: history[59].date,
      lastDate: history.at(-1).date,
      cooldown
    }
  };
}

export function compareThresholds(asset, settings = {}, thresholds = [65, 75, 85]) {
  return thresholds.map((threshold) => {
    const result = backtestAsset(asset, settings, { threshold });
    const horizon = result.summary?.byHorizon?.[20];
    return {
      threshold,
      available: result.available,
      signals: result.trades.length,
      average20: horizon?.average ?? null,
      winRate20: horizon?.winRate ?? null
    };
  });
}
