import { calculateSeriesIndicators } from "./signal-engine.js?v=10";

const WIDTH = 680;
const PRICE_TOP = 14;
const PRICE_BOTTOM = 232;
const VOLUME_TOP = 254;
const VOLUME_BOTTOM = 316;
const HEIGHT = 330;
const PAD_LEFT = 6;
const PAD_RIGHT = 58;   // 오른쪽에 가격 눈금을 둡니다.

const UP = "#d94a3d";    // 국내 관행: 상승 빨강
const DOWN = "#3a6fd8";  // 하락 파랑

function scaleX(index, count) {
  const usable = WIDTH - PAD_LEFT - PAD_RIGHT;
  if (count <= 1) return PAD_LEFT + usable / 2;
  return PAD_LEFT + (index / (count - 1)) * usable;
}

function scaleY(value, min, max) {
  const range = Math.max(max - min, 0.0001);
  return PRICE_TOP + ((max - value) / range) * (PRICE_BOTTOM - PRICE_TOP);
}

function linePath(values, min, max, count) {
  let started = false;
  let path = "";
  values.forEach((value, index) => {
    if (!Number.isFinite(value)) return;
    const x = scaleX(index, count).toFixed(2);
    const y = scaleY(value, min, max).toFixed(2);
    path += `${started ? "L" : "M"}${x},${y}`;
    started = true;
  });
  return path;
}

function tickLabel(value) {
  if (value >= 100000) return Math.round(value).toLocaleString("ko-KR");
  if (value >= 1000) return Math.round(value).toLocaleString("ko-KR");
  if (value >= 100) return value.toFixed(0);
  return value.toFixed(2);
}

function dateLabel(text) {
  return text.slice(5).replace("-", ".");
}

export function renderPriceChart(history, period = 90) {
  const data = history.slice(-period);
  if (data.length < 2) {
    return `<div class="empty-state"><div class="empty-state-icon">⌁</div><h3>차트 데이터가 부족합니다</h3><p>시세 갱신을 누르거나 수집기를 연결해주세요.</p></div>`;
  }

  const indicators = calculateSeriesIndicators(history);
  const offset = history.length - data.length;
  const ma20 = indicators.ma20.slice(offset);
  const ma60 = indicators.ma60.slice(offset);
  const count = data.length;

  const highs = data.map((item) => Number(item.high) || Number(item.close));
  const lows = data.map((item) => Number(item.low) || Number(item.close));
  const movingAverages = [...ma20, ...ma60].filter(Number.isFinite);
  const rawMin = Math.min(...lows, ...movingAverages);
  const rawMax = Math.max(...highs, ...movingAverages);
  const margin = (rawMax - rawMin) * 0.08 || rawMax * 0.02;
  const min = rawMin - margin;
  const max = rawMax + margin;

  const volumes = data.map((item) => Number(item.volume) || 0);
  const maxVolume = Math.max(...volumes, 1);
  const step = (WIDTH - PAD_LEFT - PAD_RIGHT) / Math.max(count - 1, 1);
  const bodyWidth = Math.max(Math.min(step * 0.62, 11), 1.4);

  const candles = data.map((item, index) => {
    const open = Number(item.open) || Number(item.close);
    const close = Number(item.close);
    const high = Number(item.high) || Math.max(open, close);
    const low = Number(item.low) || Math.min(open, close);
    const rising = close >= open;
    const color = rising ? UP : DOWN;
    const x = scaleX(index, count);
    const topY = scaleY(Math.max(open, close), min, max);
    const bottomY = scaleY(Math.min(open, close), min, max);
    const bodyHeight = Math.max(bottomY - topY, 1);
    const wick = `<line x1="${x.toFixed(2)}" y1="${scaleY(high, min, max).toFixed(2)}" x2="${x.toFixed(2)}" y2="${scaleY(low, min, max).toFixed(2)}" stroke="${color}" stroke-width="1" />`;
    const body = `<rect x="${(x - bodyWidth / 2).toFixed(2)}" y="${topY.toFixed(2)}" width="${bodyWidth.toFixed(2)}" height="${bodyHeight.toFixed(2)}" fill="${rising ? color : "#fff"}" stroke="${color}" stroke-width="1" />`;
    const volumeHeight = (volumes[index] / maxVolume) * (VOLUME_BOTTOM - VOLUME_TOP);
    const volumeBar = `<rect x="${(x - bodyWidth / 2).toFixed(2)}" y="${(VOLUME_BOTTOM - volumeHeight).toFixed(2)}" width="${bodyWidth.toFixed(2)}" height="${Math.max(volumeHeight, 0.6).toFixed(2)}" fill="${color}" opacity="0.42" />`;
    return wick + body + volumeBar;
  }).join("");

  const gridCount = 4;
  const grid = Array.from({ length: gridCount + 1 }, (_, index) => {
    const value = max - ((max - min) / gridCount) * index;
    const y = scaleY(value, min, max);
    return `<line x1="${PAD_LEFT}" y1="${y.toFixed(2)}" x2="${WIDTH - PAD_RIGHT}" y2="${y.toFixed(2)}" class="chart-grid" />
      <text x="${WIDTH - PAD_RIGHT + 6}" y="${(y + 3.5).toFixed(2)}" class="chart-tick">${tickLabel(value)}</text>`;
  }).join("");

  const labelCount = Math.min(5, count);
  const dateLabels = Array.from({ length: labelCount }, (_, index) => {
    const dataIndex = Math.round((index / Math.max(labelCount - 1, 1)) * (count - 1));
    return `<span>${dateLabel(data[dataIndex].date)}</span>`;
  }).join("");

  const last = data.at(-1);
  const lastY = scaleY(Number(last.close), min, max);
  const lastRising = Number(last.close) >= (Number(data.at(-2)?.close) || Number(last.close));

  return `
    <div class="chart-wrap">
      <svg class="price-chart" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="${period}거래일 캔들 차트">
        ${grid}
        <line x1="${PAD_LEFT}" y1="${VOLUME_BOTTOM}" x2="${WIDTH - PAD_RIGHT}" y2="${VOLUME_BOTTOM}" class="chart-grid" />
        <text x="${PAD_LEFT + 2}" y="${VOLUME_TOP + 10}" class="chart-tick chart-tick-left">거래량</text>
        ${candles}
        <path class="ma60-line" d="${linePath(ma60, min, max, count)}" />
        <path class="ma20-line" d="${linePath(ma20, min, max, count)}" />
        <line x1="${PAD_LEFT}" y1="${lastY.toFixed(2)}" x2="${WIDTH - PAD_RIGHT}" y2="${lastY.toFixed(2)}" class="chart-last-line" stroke="${lastRising ? UP : DOWN}" />
        <rect x="${WIDTH - PAD_RIGHT + 2}" y="${(lastY - 9).toFixed(2)}" width="52" height="18" rx="4" fill="${lastRising ? UP : DOWN}" />
        <text x="${WIDTH - PAD_RIGHT + 28}" y="${(lastY + 4).toFixed(2)}" class="chart-tick chart-tick-current">${tickLabel(Number(last.close))}</text>
      </svg>
      <div class="chart-labels">${dateLabels}</div>
      <div class="chart-legend">
        <span><i style="--legend-color:${UP}"></i>상승</span>
        <span><i style="--legend-color:${DOWN}"></i>하락</span>
        <span><i style="--legend-color:#f1b86b"></i>20일선</span>
        <span><i style="--legend-color:#5386d6"></i>60일선</span>
      </div>
    </div>`;
}

// 시황 카드에 들어가는 작은 추세선입니다.
export function renderSparkline(values, rising) {
  const numbers = (values || []).map(Number).filter(Number.isFinite);
  if (numbers.length < 2) return "";
  const min = Math.min(...numbers);
  const max = Math.max(...numbers);
  const range = Math.max(max - min, 0.0001);
  const width = 120;
  const height = 34;
  const path = numbers.map((value, index) => {
    const x = (index / (numbers.length - 1)) * width;
    const y = height - ((value - min) / range) * height;
    return `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  const color = rising ? UP : DOWN;
  return `<svg class="sparkline" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">
    <path d="${path}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" />
  </svg>`;
}
