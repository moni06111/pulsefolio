const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function sma(values, period) {
  if (!Array.isArray(values) || values.length < period || period <= 0) return null;
  const window = values.slice(-period);
  return window.reduce((sum, value) => sum + value, 0) / period;
}

export function rollingSma(values, period) {
  return values.map((_, index) => {
    if (index + 1 < period) return null;
    const window = values.slice(index + 1 - period, index + 1);
    return window.reduce((sum, value) => sum + value, 0) / period;
  });
}

export function rsi(values, period = 14) {
  if (!Array.isArray(values) || values.length <= period) return null;
  const changes = [];
  for (let index = values.length - period; index < values.length; index += 1) {
    changes.push(values[index] - values[index - 1]);
  }
  const gain = changes.reduce((sum, value) => sum + Math.max(value, 0), 0) / period;
  const loss = changes.reduce((sum, value) => sum + Math.max(-value, 0), 0) / period;
  if (loss === 0) return 100;
  if (gain === 0) return 0;
  return 100 - 100 / (1 + gain / loss);
}

export function atr(history, period = 14) {
  if (!Array.isArray(history) || history.length <= period) return null;
  const ranges = [];
  const start = history.length - period;
  for (let index = start; index < history.length; index += 1) {
    const candle = history[index];
    const previousClose = history[index - 1].close;
    ranges.push(Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - previousClose),
      Math.abs(candle.low - previousClose)
    ));
  }
  return ranges.reduce((sum, value) => sum + value, 0) / period;
}

function percentChange(current, previous) {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return 0;
  return ((current - previous) / previous) * 100;
}

export function calculateSignal(asset, holding = null, settings = {}) {
  const history = Array.isArray(asset?.history) ? asset.history : [];
  const minimumPoints = 60;
  if (history.length < minimumPoints) {
    return {
      available: false,
      score: null,
      action: "데이터 필요",
      tone: "data",
      reasons: [`일봉 ${minimumPoints}개 중 ${history.length}개만 있습니다.`],
      risks: [],
      metrics: {},
      breakdown: []
    };
  }

  const closes = history.map((item) => Number(item.close));
  const volumes = history.map((item) => Number(item.volume) || 0);
  const latest = history.at(-1);
  const previous = history.at(-2);
  const currentPrice = Number(latest.close);
  const ma20 = sma(closes, 20);
  const ma60 = sma(closes, 60);
  const priorMa20 = sma(closes.slice(0, -5), 20);
  const momentumRsi = rsi(closes, 14);
  const currentAtr = atr(history, 14);
  const averageVolume20 = sma(volumes.slice(0, -1), 20) || 0;
  const volumeRatio = averageVolume20 > 0 ? Number(latest.volume) / averageVolume20 : 1;
  const high20 = Math.max(...history.slice(-21, -1).map((item) => Number(item.high)));
  const change1d = percentChange(currentPrice, Number(previous.close));
  const change20d = percentChange(currentPrice, closes.at(-21));
  const atrPercent = currentAtr ? (currentAtr / currentPrice) * 100 : 0;
  const distanceFromMa20Atr = currentAtr ? (currentPrice - ma20) / currentAtr : 0;

  let trendScore = 0;
  const reasons = [];
  const risks = [];

  if (currentPrice > ma20) {
    trendScore += 15;
    reasons.push("종가가 20일 이동평균선 위에 있습니다.");
  }
  if (ma20 > ma60) {
    trendScore += 12;
    reasons.push("20일선이 60일선 위인 중기 상승 배열입니다.");
  }
  if (priorMa20 && ma20 > priorMa20) trendScore += 8;

  let momentumScore = 0;
  if (momentumRsi >= 50 && momentumRsi <= 70) {
    momentumScore += 12;
    reasons.push(`RSI ${momentumRsi.toFixed(1)}로 상승 탄력과 과열 위험이 균형적입니다.`);
  } else if ((momentumRsi >= 43 && momentumRsi < 50) || (momentumRsi > 70 && momentumRsi <= 76)) {
    momentumScore += 7;
  } else if (momentumRsi > 76) {
    momentumScore += 3;
    risks.push(`RSI ${momentumRsi.toFixed(1)}로 단기 과열 가능성이 있습니다.`);
  } else {
    momentumScore += 2;
  }
  if (change20d > 0 && change20d <= 18) momentumScore += 8;
  else if (change20d > 18) {
    momentumScore += 3;
    risks.push(`최근 20거래일 동안 ${change20d.toFixed(1)}% 상승해 추격 진입 위험이 있습니다.`);
  }

  let entryScore = 0;
  if (distanceFromMa20Atr >= -0.4 && distanceFromMa20Atr <= 1.5) {
    entryScore += 10;
    reasons.push("현재가가 20일선에서 과도하게 이격되지 않았습니다.");
  } else if (distanceFromMa20Atr > 2.5) {
    risks.push("20일선 대비 가격 이격이 커 눌림 확인이 필요합니다.");
  }
  const breakoutDistance = high20 ? ((currentPrice - high20) / high20) * 100 : 0;
  if (breakoutDistance >= -1.5 && breakoutDistance <= 3) {
    entryScore += 10;
    reasons.push("최근 20일 고점 돌파 구간에 접근했습니다.");
  } else if (currentPrice > ma20) {
    entryScore += 5;
  }

  let volumeScore = 0;
  if (volumeRatio >= 1.5) {
    volumeScore = 15;
    reasons.push(`거래량이 20일 평균의 ${volumeRatio.toFixed(1)}배로 증가했습니다.`);
  } else if (volumeRatio >= 1.1) {
    volumeScore = 10;
  } else if (volumeRatio >= 0.75) {
    volumeScore = 6;
  } else {
    volumeScore = 3;
  }

  let riskScore = 3;
  if (atrPercent < 3) riskScore = 10;
  else if (atrPercent < 5) riskScore = 7;
  else if (atrPercent >= 7) risks.push(`ATR 변동성이 주가의 ${atrPercent.toFixed(1)}%로 높습니다.`);

  const score = Math.round(clamp(trendScore + momentumScore + entryScore + volumeScore + riskScore, 0, 100));
  const stopLossPercent = clamp(Number(settings.stopLossPercent) || 8, 1, 50);
  let action = score >= (Number(settings.buyThreshold) || 75)
    ? "매수 검토"
    : score >= 60
      ? "관심"
      : score >= 40
        ? "중립"
        : "관망";
  let tone = score >= (Number(settings.buyThreshold) || 75)
    ? "buy"
    : score >= 60
      ? "watch"
      : "neutral";

  if (holding) {
    const averagePrice = Number(holding.avgPrice) || 0;
    const holdingReturn = averagePrice ? percentChange(currentPrice, averagePrice) : 0;
    const stopTriggered = averagePrice > 0 && holdingReturn <= -stopLossPercent;
    const trendBroken = currentPrice < ma60;
    const weakMomentum = currentPrice < ma20 && momentumRsi < 45;

    if (stopTriggered) risks.unshift(`설정한 손실 점검선 -${stopLossPercent}%를 이탈했습니다.`);
    if (trendBroken) risks.unshift("종가가 60일 이동평균선을 하회했습니다.");
    if (weakMomentum) risks.push("20일선 아래에서 모멘텀이 약화됐습니다.");

    if (stopTriggered || trendBroken || weakMomentum) {
      action = "매도 검토";
      tone = "sell";
    } else if (score < 40) {
      action = "비중 점검";
      tone = "neutral";
    } else if (score >= 60) {
      action = "보유 관찰";
      tone = "watch";
    } else {
      action = "보유 중립";
      tone = "neutral";
    }
  }

  return {
    available: true,
    score,
    action,
    tone,
    reasons: reasons.slice(0, 5),
    risks: risks.slice(0, 4),
    metrics: {
      price: currentPrice,
      change1d,
      change20d,
      ma20,
      ma60,
      rsi: momentumRsi,
      atr: currentAtr,
      atrPercent,
      volumeRatio,
      high20
    },
    breakdown: [
      { key: "trend", label: "추세", score: trendScore, max: 35 },
      { key: "momentum", label: "모멘텀", score: momentumScore, max: 20 },
      { key: "entry", label: "진입 위치", score: entryScore, max: 20 },
      { key: "volume", label: "거래량", score: volumeScore, max: 15 },
      { key: "risk", label: "변동성", score: riskScore, max: 10 }
    ]
  };
}

export function calculateSeriesIndicators(history) {
  const closes = history.map((item) => Number(item.close));
  return {
    ma20: rollingSma(closes, 20),
    ma60: rollingSma(closes, 60)
  };
}
