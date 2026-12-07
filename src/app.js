import { fetchMarketOverview, fetchMarketStatus, fetchSellWatch, pullSnapshot, refreshMarketPrices, runSellWatchNow, savePlanItem, searchSymbols } from "./api-client.js?v=10";
import { defaultApiBase } from "./config.js?v=10";
import { currentPushSubscription, disablePush, enablePush, pushSupport, testPush } from "./push-client.js?v=10";
import { planDialogHtml, renderAlertsView, todayAlertBanner, unreadEvents } from "./sell-alerts-view.js?v=10";
import { backtestAsset, compareThresholds } from "./backtest.js?v=10";
import { renderPriceChart, renderSparkline } from "./chart.js?v=10";
import { escapeHtml, formatCompactMoney, formatDate, formatMoney, formatNumber, formatPercent, signalColor } from "./format.js?v=10";
import { calculateSignal } from "./signal-engine.js?v=10";
import {
  applyMarketQuotes,
  applyRemoteSnapshot,
  createSafeExport,
  importPriceCsv,
  loadState,
  resetState,
  saveState,
  upsertHolding,
  validateImportedState
} from "./store.js?v=10";

let state = loadState();
let deferredInstallPrompt = null;
let toastTimer = null;
let lastAutomaticSyncAttempt = 0;
let marketRefreshing = false;
let overview = null;
let overviewError = "";
let overviewLoading = false;
const WATCH_CACHE_KEY = "pulsefolio.sellwatch.v1";
let sellWatch = (() => {
  try { return JSON.parse(localStorage.getItem(WATCH_CACHE_KEY) || "null"); } catch { return null; }
})();
let watchLoading = false;
let watchError = "";

// 직접 입력한 서버 주소가 없으면: PC 서버에서 열었을 때는 같은 주소, 그 밖(GitHub Pages 등)은 클라우드 API
function apiBase() {
  return String(state.settings.syncBaseUrl || "").trim() || defaultApiBase();
}

function readAlertIds() {
  return Array.isArray(state.settings.readAlertIds) ? state.settings.readAlertIds : [];
}

function setSellWatch(result) {
  sellWatch = result;
  try { localStorage.setItem(WATCH_CACHE_KEY, JSON.stringify(result)); } catch { /* 저장 공간 부족은 무시 */ }
}

// 안드로이드 Chrome 은 new Notification() 을 막으므로 서비스워커 알림을 먼저 씁니다.
async function showDeviceNotification(title, options) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try {
    const registration = await navigator.serviceWorker?.getRegistration?.();
    if (registration) {
      await registration.showNotification(title, options);
      return;
    }
  } catch { /* 아래 방식으로 시도 */ }
  try { new Notification(title, options); } catch { /* 지원하지 않는 기기 */ }
}

const app = document.querySelector("#app");
const modalRoot = document.querySelector("#modal-root");
const toastRoot = document.querySelector("#toast-root");
const stateImport = document.querySelector("#state-import");
const priceImport = document.querySelector("#price-import");

const icons = {
  info: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 10v6m0-9h.01"/></svg>`,
  eye: `<svg viewBox="0 0 24 24"><path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6Z"/><circle cx="12" cy="12" r="2.5"/></svg>`,
  plus: `<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 8a7 7 0 0 1 11.4-1l2.5 5M17.9 16a7 7 0 0 1-11.4 1L4 12"/></svg>`,
  edit: `<svg viewBox="0 0 24 24"><path d="m4 20 4.2-1 10.6-10.6a2 2 0 0 0-2.8-2.8L5.4 16.2 4 20Z"/></svg>`,
  trash: `<svg viewBox="0 0 24 24"><path d="M5 7h14m-9-3h4l1 3M8 10v7m4-7v7m4-7v7M7 7l1 13h8l1-13"/></svg>`,
  bell: `<svg viewBox="0 0 24 24"><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9Z"/><path d="M10 21h4"/></svg>`,
  search: `<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/></svg>`
};

function commit({ notify = false } = {}) {
  saveState(state);
  renderApp();
  if (notify) notifyActionableSignals();
}

function assetFor(symbol) {
  return state.assets.find((asset) => asset.symbol === symbol);
}

function holdingFor(symbol) {
  return state.holdings.find((holding) => holding.symbol === symbol);
}

function latestPrice(asset) {
  return Number(asset?.history?.at(-1)?.close) || 0;
}

function previousPrice(asset) {
  return Number(asset?.history?.at(-2)?.close) || latestPrice(asset);
}

function toKrw(value, asset) {
  return Number(value || 0) * (asset?.currency === "USD" ? Number(state.exchangeRate) || 1 : 1);
}

function portfolioMetrics() {
  const items = state.holdings.map((holding) => {
    const asset = assetFor(holding.symbol);
    const price = latestPrice(asset);
    const value = toKrw(price * holding.quantity, asset);
    const cost = toKrw(holding.avgPrice * holding.quantity, asset);
    const dayChange = toKrw((price - previousPrice(asset)) * holding.quantity, asset);
    const signal = calculateSignal(asset, holding, state.settings);
    return { holding, asset, price, value, cost, dayChange, signal, weight: 0 };
  }).filter((item) => item.asset);

  const totalValue = items.reduce((sum, item) => sum + item.value, 0);
  const totalCost = items.reduce((sum, item) => sum + item.cost, 0);
  const dayChange = items.reduce((sum, item) => sum + item.dayChange, 0);
  items.forEach((item) => { item.weight = totalValue ? (item.value / totalValue) * 100 : 0; });

  const domesticValue = items.filter((item) => item.asset.market === "KR").reduce((sum, item) => sum + item.value, 0);
  const usValue = items.filter((item) => item.asset.market === "US").reduce((sum, item) => sum + item.value, 0);
  const profit = totalValue - totalCost;

  return {
    items,
    totalValue,
    totalCost,
    profit,
    returnPercent: totalCost ? (profit / totalCost) * 100 : 0,
    dayChange,
    dayChangePercent: totalValue - dayChange ? (dayChange / (totalValue - dayChange)) * 100 : 0,
    domesticValue,
    usValue
  };
}

function allSignals() {
  return state.assets.map((asset) => ({
    asset,
    holding: holdingFor(asset.symbol) || null,
    signal: calculateSignal(asset, holdingFor(asset.symbol), state.settings)
  }));
}

function logo(asset) {
  return `<span class="ticker-logo" style="--logo-bg:${asset.color || "#edf3ef"};--logo-color:${asset.logoColor || "#183f34"}">${escapeHtml(asset.shortName || asset.symbol.slice(0, 4))}</span>`;
}

function signalPill(signal) {
  return `<span class="signal-pill ${signal.tone}">${escapeHtml(signal.action)}</span>`;
}

function demoBanner() {
  if (state.dataMode !== "demo") return "";
  return `<div class="demo-banner">${icons.info}<span><strong>데모 데이터로 확인 중입니다.</strong> 표시된 가격과 신호는 사용법을 보여주기 위한 예시이며 실제 투자 판단에 사용할 수 없습니다.</span></div>`;
}

function signalCard({ asset, signal }) {
  const firstReason = signal.risks[0] || signal.reasons[0] || "시세 데이터가 더 필요합니다.";
  const score = signal.score ?? 0;
  return `
    <button class="signal-card" type="button" data-analyze-symbol="${escapeHtml(asset.symbol)}" style="--signal-color:${signalColor(signal.tone)}">
      <div class="signal-top">
        <div class="ticker-wrap">${logo(asset)}<span><span class="ticker-name">${escapeHtml(asset.name)}</span><small class="ticker-symbol">${escapeHtml(asset.symbol)} · ${asset.market === "KR" ? "국내" : "미국"}</small></span></div>
        ${signalPill(signal)}
      </div>
      <div class="signal-score-row">
        <strong class="score-number">${signal.available ? score : "—"}<small>${signal.available ? "/100" : ""}</small></strong>
        <span class="score-track"><i style="width:${score}%"></i></span>
      </div>
      <p class="signal-reason">${escapeHtml(firstReason)}</p>
    </button>`;
}

function portfolioInsight(metrics) {
  if (!metrics.items.length) return "포트폴리오를 추가하면 비중 위험을 점검합니다.";
  const largest = [...metrics.items].sort((a, b) => b.weight - a.weight)[0];
  if (largest.weight > Number(state.settings.maxPositionPercent || 30)) {
    return `${largest.asset.name} 비중이 ${largest.weight.toFixed(1)}%로 설정 상한 ${state.settings.maxPositionPercent}%를 넘었습니다. 신규 매수 전에 집중 위험을 확인하세요.`;
  }
  const usWeight = metrics.totalValue ? (metrics.usValue / metrics.totalValue) * 100 : 0;
  return `가장 큰 종목 비중은 ${largest.asset.name} ${largest.weight.toFixed(1)}%이며, 미국주식·달러 노출은 ${usWeight.toFixed(1)}%입니다.`;
}

function renderToday() {
  const metrics = portfolioMetrics();
  const priority = { sell: 4, buy: 3, watch: 2, neutral: 1, data: 0 };
  const signals = allSignals()
    .sort((a, b) => (priority[b.signal.tone] - priority[a.signal.tone]) || ((b.signal.score || 0) - (a.signal.score || 0)))
    .slice(0, 4);
  const hidden = state.ui.maskBalance;
  const profitClass = metrics.profit >= 0 ? "positive" : "negative";
  const dayClass = metrics.dayChange >= 0 ? "positive" : "negative";
  const today = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", weekday: "long" }).format(new Date());

  return `
    <section class="view">
      <div class="page-heading-row">
        <div><p class="eyebrow">${today}</p><h1 class="page-title">오늘의 흐름을<br>차분하게 봅니다.</h1></div>
        <button class="secondary-button" type="button" data-action="refresh-prices" ${marketRefreshing ? "disabled" : ""}>${icons.refresh}<span>${marketRefreshing ? "갱신 중" : "시세 갱신"}</span></button>
      </div>
      ${demoBanner()}
      ${todayAlertBanner(sellWatch, readAlertIds())}
      <article class="hero-card">
        <div class="hero-label"><span>총 평가금액</span><button type="button" data-action="toggle-balance">${icons.eye}<span>${hidden ? "금액 보기" : "금액 숨기기"}</span></button></div>
        <div class="hero-amount">${formatMoney(metrics.totalValue, "KRW", { hidden })}</div>
        <div class="hero-return ${profitClass}">${hidden ? "누적 수익률 비공개" : `${formatMoney(metrics.profit)} · ${formatPercent(metrics.returnPercent)}`}</div>
        <div class="hero-meta">
          <div><span>오늘 변동</span><strong class="${dayClass}">${hidden ? "•••" : formatPercent(metrics.dayChangePercent)}</strong></div>
          <div><span>국내 / 미국</span><strong>${metrics.items.filter((item) => item.asset.market === "KR").length} / ${metrics.items.filter((item) => item.asset.market === "US").length}</strong></div>
          <div><span>최근 갱신</span><strong>${formatDate(state.lastSync, { time: true })}</strong></div>
        </div>
      </article>

      <div class="section-heading"><h2>우선 확인할 시그널</h2><button class="text-button" type="button" data-tab-target="analysis">전체 분석</button></div>
      <div class="signal-grid">${signals.map(signalCard).join("")}</div>

      <div class="section-heading"><h2>포트폴리오 인사이트</h2><span>위험 기준 반영</span></div>
      <article class="insight-card">
        <span class="insight-icon">${icons.info}</span>
        <div><h3>비중과 통화 노출을 확인하세요</h3><p>${escapeHtml(portfolioInsight(metrics))}</p></div>
      </article>

      <div class="quick-actions">
        <button class="quick-action" type="button" data-action="add-holding">${icons.plus}<span>보유 종목 추가</span></button>
        <button class="quick-action" type="button" data-action="sync-now">${icons.refresh}<span>데이터 동기화</span></button>
      </div>
    </section>`;
}

function donutData(items) {
  const colors = ["#183f34", "#86ad38", "#f1b86b", "#5386d6", "#c87572", "#836fb3", "#6a9f94"];
  let start = 0;
  const segments = items.map((item, index) => {
    const end = start + item.weight;
    const segment = `${colors[index % colors.length]} ${start.toFixed(2)}% ${end.toFixed(2)}%`;
    start = end;
    return segment;
  });
  if (start < 100) segments.push(`#e9eeea ${start.toFixed(2)}% 100%`);
  return { background: `conic-gradient(${segments.join(",")})`, colors };
}

function holdingCard(item) {
  const { holding, asset, price, value, cost, signal, weight } = item;
  const profit = value - cost;
  const returnPercent = cost ? (profit / cost) * 100 : 0;
  const valueClass = profit >= 0 ? "value-positive" : "value-negative";
  return `
    <article class="holding-card">
      <div class="holding-top">
        <button class="holding-card-main" type="button" data-analyze-symbol="${escapeHtml(asset.symbol)}">
          <div class="ticker-wrap">${logo(asset)}<span><span class="ticker-name">${escapeHtml(asset.name)}</span><small class="ticker-symbol">${escapeHtml(asset.symbol)} · ${holding.quantity.toLocaleString("ko-KR")}주</small></span></div>
        </button>
        <div class="holding-actions">
          <button class="tiny-button" type="button" data-action="edit-holding" data-id="${escapeHtml(holding.id)}" aria-label="${escapeHtml(asset.name)} 수정">${icons.edit}</button>
          <button class="tiny-button" type="button" data-action="delete-holding" data-id="${escapeHtml(holding.id)}" aria-label="${escapeHtml(asset.name)} 삭제">${icons.trash}</button>
        </div>
      </div>
      <div class="holding-metrics">
        <div><span>평가금액</span><strong>${formatCompactMoney(value)}</strong></div>
        <div><span>수익률</span><strong class="${valueClass}">${formatPercent(returnPercent)}</strong></div>
        <div><span>현재 비중</span><strong>${weight.toFixed(1)}%</strong></div>
      </div>
      <div class="holding-signal-row"><small>${formatMoney(price, asset.currency)} · 평균 ${formatMoney(holding.avgPrice, asset.currency)}</small>${signalPill(signal)}</div>
    </article>`;
}

function renderPortfolio() {
  const metrics = portfolioMetrics();
  const donut = donutData(metrics.items);
  const domesticWeight = metrics.totalValue ? (metrics.domesticValue / metrics.totalValue) * 100 : 0;
  const usWeight = metrics.totalValue ? (metrics.usValue / metrics.totalValue) * 100 : 0;

  return `
    <section class="view">
      <div class="page-heading-row">
        <div><p class="eyebrow">Portfolio</p><h1 class="page-title">내 포트폴리오</h1><p class="page-subtitle">수익률보다 먼저 비중과 위험을 확인합니다.</p></div>
        <button class="primary-button" type="button" data-action="add-holding">${icons.plus}<span>추가</span></button>
      </div>
      ${demoBanner()}
      <div class="summary-strip">
        <div class="summary-stat"><span>평가금액</span><strong>${formatCompactMoney(metrics.totalValue)}</strong></div>
        <div class="summary-stat"><span>평가손익</span><strong class="${metrics.profit >= 0 ? "value-positive" : "value-negative"}">${formatCompactMoney(metrics.profit)}</strong></div>
        <div class="summary-stat"><span>누적수익률</span><strong class="${metrics.returnPercent >= 0 ? "value-positive" : "value-negative"}">${formatPercent(metrics.returnPercent)}</strong></div>
      </div>

      ${metrics.items.length ? `
        <article class="card allocation-card">
          <div class="donut" style="--donut:${donut.background}"><span class="donut-label"><strong>${metrics.items.length}</strong><span>보유 종목</span></span></div>
          <div class="legend-list">
            ${metrics.items.map((item, index) => `<div class="legend-row"><i style="--legend-color:${donut.colors[index % donut.colors.length]}"></i><span>${escapeHtml(item.asset.name)}</span><strong>${item.weight.toFixed(1)}%</strong></div>`).join("")}
          </div>
        </article>
        <div class="summary-strip">
          <div class="summary-stat"><span>국내 비중</span><strong>${domesticWeight.toFixed(1)}%</strong></div>
          <div class="summary-stat"><span>미국 비중</span><strong>${usWeight.toFixed(1)}%</strong></div>
          <div class="summary-stat"><span>환율</span><strong>₩${formatNumber(state.exchangeRate)}</strong></div>
        </div>
        <div class="section-heading"><h2>보유 종목</h2><span>${metrics.items.length}개</span></div>
        <div class="holdings-grid">${metrics.items.map(holdingCard).join("")}</div>
      ` : `
        <div class="empty-state"><div class="empty-state-icon">＋</div><h3>첫 종목을 추가해보세요</h3><p>종목코드, 수량, 평균 매입가를 입력하면<br>비중과 시그널을 함께 볼 수 있습니다.</p><button class="primary-button" type="button" data-action="add-holding">보유 종목 추가</button></div>
      `}
    </section>`;
}

function periodLabel(period) {
  return period === 30 ? "1개월" : period === 60 ? "3개월" : period === 120 ? "6개월" : "3개월";
}

function renderAnalysis() {
  const filter = state.settings.marketFilter || "ALL";
  const filtered = state.assets.filter((asset) => filter === "ALL" || asset.market === filter);
  let selected = filtered.find((asset) => asset.symbol === state.ui.selectedSymbol) || filtered[0] || state.assets[0];
  if (!selected) {
    return `<section class="view"><p class="eyebrow">Analysis</p><h1 class="page-title">종목분석</h1><div class="empty-state"><h3>분석할 종목이 없습니다</h3><p>보유 종목을 먼저 추가해주세요.</p><button class="primary-button" data-action="add-holding">종목 추가</button></div></section>`;
  }
  state.ui.selectedSymbol = selected.symbol;
  const holding = holdingFor(selected.symbol);
  const signal = calculateSignal(selected, holding, state.settings);
  const metrics = signal.metrics;
  const current = latestPrice(selected);
  const change = previousPrice(selected) ? ((current - previousPrice(selected)) / previousPrice(selected)) * 100 : 0;
  const period = Number(state.settings.analysisPeriod) || 90;
  const color = signalColor(signal.tone);
  const backtest = backtestAsset(selected, state.settings);
  const comparisons = compareThresholds(selected, state.settings);

  return `
    <section class="view">
      <p class="eyebrow">Analysis</p><h1 class="page-title">종목분석</h1><p class="page-subtitle">신호의 결론보다 점수와 근거를 먼저 확인하세요.</p>
      ${demoBanner()}
      <div class="filter-row">
        <button class="filter-chip ${filter === "ALL" ? "is-active" : ""}" data-market-filter="ALL" type="button">전체</button>
        <button class="filter-chip ${filter === "KR" ? "is-active" : ""}" data-market-filter="KR" type="button">국내주식</button>
        <button class="filter-chip ${filter === "US" ? "is-active" : ""}" data-market-filter="US" type="button">미국주식</button>
      </div>
      <div class="selector-row">
        <label class="selector-field">
          <span>종목 선택 (${filtered.length}개)</span>
          <select data-select-symbol>
            ${filtered.map((asset) => `<option value="${escapeHtml(asset.symbol)}" ${asset.symbol === selected.symbol ? "selected" : ""}>${escapeHtml(asset.name)}${holdingFor(asset.symbol) ? "" : " (관심)"}</option>`).join("")}
          </select>
        </label>
        <button class="secondary-button" type="button" data-action="search-symbol">${icons.search}<span>종목 검색</span></button>
      </div>
      <div class="selector-scroll-note"><span>옆으로 밀면 나머지 종목이 나옵니다</span><span>${filtered.length}개</span></div>
      <div class="stock-selector-wrap"><div class="stock-selector">
        ${filtered.map((asset) => `<button class="stock-chip ${asset.symbol === selected.symbol ? "is-active" : ""}" data-analyze-symbol="${escapeHtml(asset.symbol)}" type="button">${logo(asset)}<span><span class="ticker-name">${escapeHtml(asset.name)}</span><small class="ticker-symbol">${escapeHtml(asset.symbol)}${holdingFor(asset.symbol) ? "" : " · 관심"}</small></span></button>`).join("")}
      </div></div>

      <article class="card analysis-hero">
        <div class="analysis-price-row">
          <div class="ticker-wrap">${logo(selected)}<span><span class="ticker-name">${escapeHtml(selected.name)}</span><small class="ticker-symbol">${escapeHtml(selected.exchange)} · ${escapeHtml(selected.dataProvider || (selected.dataMode === "demo" ? "데모 시세" : "가져온 시세"))}</small></span></div>
          ${signalPill(signal)}
        </div>
        ${holding ? "" : `<div class="watch-note"><span>관심종목 · 보유 수량 없음</span><button class="tiny-button" type="button" data-action="remove-watch" data-symbol="${escapeHtml(selected.symbol)}">${icons.trash}<span>목록에서 빼기</span></button></div>`}
        <div class="analysis-price">${formatMoney(current, selected.currency)}</div>
        <div class="analysis-change ${change >= 0 ? "value-positive" : "value-negative"}">${formatPercent(change)} · 전 거래일 대비</div>
        <div class="period-row" style="justify-content:flex-end;margin-top:-24px">
          ${[30, 60, 120].map((value) => `<button class="period-button ${period === value ? "is-active" : ""}" data-period="${value}" type="button">${periodLabel(value)}</button>`).join("")}
        </div>
        ${renderPriceChart(selected.history || [], period)}
      </article>

      <div class="section-heading"><h2>시그널 점수</h2><span>${signal.available ? "100점 기준" : "데이터 보완 필요"}</span></div>
      <article class="card signal-detail-card">
        <div class="score-ring" style="--score-angle:${(signal.score || 0) * 3.6}deg;--ring-color:${color}"><div class="score-ring-content"><strong>${signal.score ?? "—"}</strong><span>${escapeHtml(signal.action)}</span></div></div>
        <div class="breakdown-list">
          ${signal.breakdown.length ? signal.breakdown.map((row) => `<div class="breakdown-row"><span>${row.label}</span><span class="breakdown-track"><i style="width:${(row.score / row.max) * 100}%;--signal-color:${color}"></i></span><strong>${row.score}/${row.max}</strong></div>`).join("") : `<p class="page-subtitle">일봉 60개 이상을 가져오면 추세·모멘텀·진입 위치·거래량·변동성 점수를 계산합니다.</p>`}
        </div>
      </article>

      ${signal.available ? `
        <div class="section-heading"><h2>핵심 지표</h2><span>최근 일봉 기준</span></div>
        <div class="indicator-grid">
          <div class="indicator-cell"><span>RSI (14)</span><strong>${metrics.rsi.toFixed(1)}</strong><small>${metrics.rsi > 70 ? "과열 주의" : metrics.rsi < 40 ? "모멘텀 약화" : "중립 범위"}</small></div>
          <div class="indicator-cell"><span>20일 수익률</span><strong class="${metrics.change20d >= 0 ? "value-positive" : "value-negative"}">${formatPercent(metrics.change20d)}</strong><small>가격 모멘텀</small></div>
          <div class="indicator-cell"><span>거래량 배수</span><strong>${metrics.volumeRatio.toFixed(2)}×</strong><small>20일 평균 대비</small></div>
          <div class="indicator-cell"><span>ATR 변동성</span><strong>${metrics.atrPercent.toFixed(1)}%</strong><small>주가 대비</small></div>
        </div>` : ""}

      <div class="section-heading"><h2>판단 근거</h2><span>자동 주문 없음</span></div>
      <article class="card" style="padding:18px">
        <ul class="reason-list">
          ${[...signal.reasons.map((text) => ({ text, risk: false })), ...signal.risks.map((text) => ({ text, risk: true }))].map((item) => `<li class="${item.risk ? "risk-reason" : ""}"><i>${item.risk ? "!" : "✓"}</i><span>${escapeHtml(item.text)}</span></li>`).join("") || `<li><i>i</i><span>시세 데이터가 더 필요합니다.</span></li>`}
        </ul>
      </article>

      <div class="section-heading"><h2>과거 시그널 검증</h2><span>워크포워드 · 20거래일</span></div>
      ${backtest.available ? `
        <article class="card backtest-card">
          <div class="backtest-summary">
            <div><span>발생 신호</span><strong>${backtest.trades.length}회</strong></div>
            <div><span>평균 20일 수익률</span><strong class="${(backtest.summary.byHorizon[20].average || 0) >= 0 ? "value-positive" : "value-negative"}">${backtest.summary.byHorizon[20].average == null ? "—" : formatPercent(backtest.summary.byHorizon[20].average)}</strong></div>
            <div><span>20일 상승 비율</span><strong>${backtest.summary.byHorizon[20].winRate == null ? "—" : formatPercent(backtest.summary.byHorizon[20].winRate, 0, false)}</strong></div>
          </div>
          <div class="backtest-table-wrap">
            <table class="backtest-table">
              <thead><tr><th>기준점수</th><th>신호 수</th><th>20일 평균</th><th>상승 비율</th></tr></thead>
              <tbody>${comparisons.map((row) => `<tr class="${row.threshold === Number(state.settings.buyThreshold) ? "is-current" : ""}"><td>${row.threshold}점${row.threshold === Number(state.settings.buyThreshold) ? " · 현재" : ""}</td><td>${row.signals}회</td><td class="${(row.average20 || 0) >= 0 ? "value-positive" : "value-negative"}">${row.average20 == null ? "—" : formatPercent(row.average20)}</td><td>${row.winRate20 == null ? "—" : formatPercent(row.winRate20, 0, false)}</td></tr>`).join("")}</tbody>
            </table>
          </div>
          <p class="backtest-note">각 날짜에는 그날까지 존재한 데이터만 사용했고, 중복 신호는 ${backtest.summary.cooldown}거래일 간격으로 제한했습니다. 수수료·세금·슬리피지와 종목선정 편향은 아직 반영하지 않았습니다.</p>
        </article>` : `
        <div class="empty-state"><div class="empty-state-icon">↗</div><h3>검증 데이터가 부족합니다</h3><p>60일 지표 계산과 이후 20일 성과 확인을 위해<br>최소 ${backtest.required}개의 일봉이 필요합니다. 현재 ${backtest.observations}개입니다.</p></div>`}
    </section>`;
}

function renderJournal() {
  const entries = [...state.journal].sort((a, b) => b.date.localeCompare(a.date));
  const completed = entries.filter((entry) => entry.result && entry.result !== "진행 중").length;
  return `
    <section class="view">
      <div class="page-heading-row">
        <div><p class="eyebrow">Journal</p><h1 class="page-title">매매일지</h1><p class="page-subtitle">신호를 따랐는지보다 계획을 지켰는지 기록합니다.</p></div>
        <button class="primary-button" type="button" data-action="add-journal">${icons.plus}<span>기록</span></button>
      </div>
      <div class="summary-strip">
        <div class="summary-stat"><span>전체 기록</span><strong>${entries.length}건</strong></div>
        <div class="summary-stat"><span>회고 완료</span><strong>${completed}건</strong></div>
        <div class="summary-stat"><span>진행 중</span><strong>${entries.length - completed}건</strong></div>
      </div>
      ${entries.length ? `<div class="holdings-grid">${entries.map((entry) => {
        const asset = assetFor(entry.symbol);
        return `<article class="card journal-card">
          <div class="journal-head"><span class="journal-type">${escapeHtml(entry.type)} · ${asset ? escapeHtml(asset.name) : escapeHtml(entry.symbol)}</span><span class="journal-date">${escapeHtml(entry.date)}</span></div>
          <h3>${formatMoney(entry.price, asset?.currency || "KRW")} · ${formatNumber(entry.quantity, 4)}주</h3>
          <p>${escapeHtml(entry.reason || "매매 이유를 기록하지 않았습니다.")}</p>
          <div class="journal-plan"><strong>계획</strong> · ${escapeHtml(entry.plan || "—")}</div>
          <div class="holding-signal-row"><small>결과: ${escapeHtml(entry.result || "진행 중")}</small><button class="tiny-button" type="button" data-action="delete-journal" data-id="${escapeHtml(entry.id)}" aria-label="일지 삭제">${icons.trash}</button></div>
        </article>`;
      }).join("")}</div>` : `<div class="empty-state"><div class="empty-state-icon">✎</div><h3>아직 기록이 없습니다</h3><p>매수·매도 전의 이유와 계획을 남겨두면<br>시그널의 실제 유용성을 검증할 수 있습니다.</p><button class="primary-button" data-action="add-journal">첫 기록 작성</button></div>`}
    </section>`;
}

function indexCard(index) {
  const rising = index.changePercent >= 0;
  const sign = rising ? "+" : "";
  return `
    <article class="index-card ${rising ? "is-up" : "is-down"}">
      <div class="index-head">
        <span class="index-name">${escapeHtml(index.name)}</span>
        <span class="index-flag">${index.market === "KR" ? "국내" : "미국"}</span>
      </div>
      <strong class="index-value">${formatNumber(index.value, 2)}</strong>
      <div class="index-change">${sign}${formatNumber(index.change, 2)} · ${sign}${formatNumber(index.changePercent, 2)}%</div>
      ${index.history && index.history.length > 1 ? renderSparkline(index.history, rising) : ""}
    </article>`;
}

function renderMarket() {
  const metrics = portfolioMetrics();
  const movers = metrics.items
    .map((item) => {
      const history = item.asset.history || [];
      const today = Number(history.at(-1)?.close) || 0;
      const yesterday = Number(history.at(-2)?.close) || today;
      const percent = yesterday ? ((today - yesterday) / yesterday) * 100 : 0;
      return { ...item, dayPercent: percent, price: today };
    })
    .sort((a, b) => b.dayPercent - a.dayPercent);

  const updated = overview ? formatDate(overview.generatedAt, { time: true }) : "";

  return `
    <section class="view">
      <div class="page-heading-row">
        <div><p class="eyebrow">Market</p><h1 class="page-title">시황</h1><p class="page-subtitle">지수 흐름을 먼저 보고 내 종목을 봅니다.</p></div>
        <button class="secondary-button" type="button" data-action="refresh-overview" ${overviewLoading ? "disabled" : ""}>${icons.refresh}<span>${overviewLoading ? "불러오는 중" : "새로고침"}</span></button>
      </div>

      ${overviewError ? `<div class="demo-banner">${icons.info}<span>${escapeHtml(overviewError)}</span></div>` : ""}

      ${overview ? `
        <div class="section-heading"><h2>주요 지수</h2><span>${escapeHtml(updated)}</span></div>
        <div class="index-grid">${overview.indices.map(indexCard).join("")}</div>
        <div class="summary-strip">
          <div class="summary-stat"><span>원/달러</span><strong>₩${formatNumber(overview.exchangeRate, 2)}</strong></div>
          <div class="summary-stat"><span>내 평가금액</span><strong>${formatCompactMoney(metrics.totalValue)}</strong></div>
          <div class="summary-stat"><span>오늘 변동</span><strong class="${metrics.dayChange >= 0 ? "value-positive" : "value-negative"}">${formatPercent(metrics.dayChangePercent)}</strong></div>
        </div>
      ` : `<div class="card" style="padding:22px;text-align:center;color:#4a5f57">${overviewLoading ? "지수를 불러오는 중입니다…" : "새로고침을 눌러 지수를 불러오세요."}</div>`}

      ${movers.length ? `
        <div class="section-heading"><h2>내 종목 등락</h2><span>전 거래일 대비</span></div>
        <div class="mover-list">
          ${movers.map((item) => `
            <button class="mover-row" type="button" data-analyze-symbol="${escapeHtml(item.asset.symbol)}">
              ${logo(item.asset)}
              <span class="mover-name"><strong>${escapeHtml(item.asset.name)}</strong><small>${escapeHtml(item.asset.symbol)} · 비중 ${item.weight.toFixed(1)}%</small></span>
              <span class="mover-price">${formatMoney(item.price, item.asset.currency)}</span>
              <span class="mover-change ${item.dayPercent >= 0 ? "is-up" : "is-down"}">${item.dayPercent >= 0 ? "+" : ""}${item.dayPercent.toFixed(2)}%</span>
            </button>`).join("")}
        </div>
      ` : ""}

      <p class="page-subtitle" style="margin-top:18px">지수와 일봉은 네이버 금융, 보유수량과 매입단가는 유진투자증권에서 가져옵니다.</p>
    </section>`;
}

function renderApp() {
  const activeTab = state.ui.activeTab || "today";
  const renderAlerts = () => renderAlertsView({ watch: sellWatch, readIds: readAlertIds(), loading: watchLoading, error: watchError });
  const renderers = { today: renderToday, alerts: renderAlerts, portfolio: renderPortfolio, market: renderMarket, analysis: renderAnalysis, journal: renderJournal };
  app.innerHTML = (renderers[activeTab] || renderToday)();
  document.querySelectorAll(".nav-item").forEach((button) => button.classList.toggle("is-active", button.dataset.tab === activeTab));
  const badge = document.querySelector("#alert-badge");
  if (badge) {
    const count = unreadEvents(sellWatch, readAlertIds()).length;
    badge.textContent = count > 99 ? "99+" : String(count);
    badge.hidden = count === 0;
  }
  const status = document.querySelector("#data-status");
  status.classList.toggle("is-live", state.dataMode !== "demo");
  const statusLabel = { demo: "데모", synced: "연결됨", market: "시세연결", imported: "가져옴", manual: "직접입력" };
  status.querySelector("span").textContent = statusLabel[state.dataMode] || "가져옴";
}

function openDialog(html) {
  modalRoot.innerHTML = html;
  const dialog = modalRoot.querySelector("dialog");
  dialog.addEventListener("close", () => { modalRoot.innerHTML = ""; }, { once: true });
  dialog.showModal();
}

function closeDialog() {
  modalRoot.querySelector("dialog")?.close();
}

function holdingDialog(holdingId = null) {
  const holding = state.holdings.find((item) => item.id === holdingId);
  const asset = holding ? assetFor(holding.symbol) : null;
  const market = asset?.market || "KR";
  openDialog(`
    <dialog class="modal">
      <form class="modal-form" data-form="holding">
        <div class="modal-header"><h2>${holding ? "보유 종목 수정" : "보유 종목 추가"}</h2><button class="modal-close" data-action="close-modal" type="button" aria-label="닫기">×</button></div>
        <div class="modal-body">
          <input type="hidden" name="id" value="${escapeHtml(holding?.id || "")}" />
          <div class="field-grid">
            <div class="field"><label for="holding-market">시장</label><select id="holding-market" name="market"><option value="KR" ${market === "KR" ? "selected" : ""}>국내주식</option><option value="US" ${market === "US" ? "selected" : ""}>미국주식</option></select></div>
            <div class="field"><label for="holding-symbol">종목코드</label><input id="holding-symbol" name="symbol" value="${escapeHtml(holding?.symbol || "")}" placeholder="005930 / AAPL" required /></div>
            <div class="field full"><label for="holding-name">종목명</label><input id="holding-name" name="name" value="${escapeHtml(asset?.name || "")}" placeholder="삼성전자" required /></div>
            <div class="field"><label for="holding-quantity">수량</label><input id="holding-quantity" name="quantity" type="number" min="0" step="0.0001" value="${holding?.quantity ?? ""}" required /></div>
            <div class="field"><label for="holding-average">평균 매입가</label><input id="holding-average" name="avgPrice" type="number" min="0" step="0.01" value="${holding?.avgPrice ?? ""}" required /></div>
            <div class="field"><label for="holding-current">현재가</label><input id="holding-current" name="currentPrice" type="number" min="0" step="0.01" value="${asset ? latestPrice(asset) : ""}" required /><small class="field-help">시세 동기화 전에는 직접 수정할 수 있습니다.</small></div>
            <div class="field"><label for="holding-target">목표 비중 (%)</label><input id="holding-target" name="targetWeight" type="number" min="0" max="100" step="1" value="${holding?.targetWeight ?? 20}" /></div>
            <div class="field full"><label for="holding-note">보유 이유</label><textarea id="holding-note" name="note" placeholder="이 종목을 보유하는 핵심 이유">${escapeHtml(holding?.note || "")}</textarea></div>
          </div>
        </div>
        <div class="modal-footer"><button class="secondary-button" data-action="close-modal" type="button">취소</button><button class="primary-button" type="submit">저장</button></div>
      </form>
    </dialog>`);
}

function journalDialog() {
  openDialog(`
    <dialog class="modal">
      <form class="modal-form" data-form="journal">
        <div class="modal-header"><h2>매매일지 기록</h2><button class="modal-close" data-action="close-modal" type="button" aria-label="닫기">×</button></div>
        <div class="modal-body"><div class="field-grid">
          <div class="field"><label for="journal-date">날짜</label><input id="journal-date" name="date" type="date" value="${new Date().toISOString().slice(0, 10)}" required /></div>
          <div class="field"><label for="journal-type">구분</label><select id="journal-type" name="type"><option>매수</option><option>매도</option><option>관찰</option><option>회고</option></select></div>
          <div class="field full"><label for="journal-symbol">종목</label><select id="journal-symbol" name="symbol">${state.assets.map((asset) => `<option value="${escapeHtml(asset.symbol)}">${escapeHtml(asset.name)} (${escapeHtml(asset.symbol)})</option>`).join("")}</select></div>
          <div class="field"><label for="journal-price">가격</label><input id="journal-price" name="price" type="number" min="0" step="0.01" required /></div>
          <div class="field"><label for="journal-quantity">수량</label><input id="journal-quantity" name="quantity" type="number" min="0" step="0.0001" required /></div>
          <div class="field full"><label for="journal-reason">매매 이유</label><textarea id="journal-reason" name="reason" required placeholder="어떤 근거로 판단했나요?"></textarea></div>
          <div class="field full"><label for="journal-plan">사전 계획</label><textarea id="journal-plan" name="plan" placeholder="무엇이 틀리면 판단을 재검토할지 기록하세요."></textarea></div>
          <div class="field full"><label for="journal-result">결과 또는 상태</label><input id="journal-result" name="result" value="진행 중" /></div>
        </div></div>
        <div class="modal-footer"><button class="secondary-button" data-action="close-modal" type="button">취소</button><button class="primary-button" type="submit">기록 저장</button></div>
      </form>
    </dialog>`);
}

function settingsDialog() {
  const permission = "Notification" in window ? Notification.permission : "unsupported";
  openDialog(`
    <dialog class="modal">
      <form class="modal-form" data-form="settings">
        <div class="modal-header"><h2>앱 설정</h2><button class="modal-close" data-action="close-modal" type="button" aria-label="닫기">×</button></div>
        <div class="modal-body">
          <section class="settings-section">
            <h3>시그널 기준</h3><p>수치는 정답이 아니라 검증할 전략 가설입니다.</p>
            <div class="field-grid">
              <div class="field"><label for="setting-buy">매수 검토 점수</label><input id="setting-buy" name="buyThreshold" type="number" min="50" max="95" value="${state.settings.buyThreshold}" /></div>
              <div class="field"><label for="setting-stop">손실 점검선 (%)</label><input id="setting-stop" name="stopLossPercent" type="number" min="1" max="50" value="${state.settings.stopLossPercent}" /></div>
              <div class="field"><label for="setting-max">종목 비중 상한 (%)</label><input id="setting-max" name="maxPositionPercent" type="number" min="5" max="100" value="${state.settings.maxPositionPercent}" /></div>
              <div class="field"><label for="setting-fx">원/달러 환율</label><input id="setting-fx" name="exchangeRate" type="number" min="1" value="${state.exchangeRate}" /></div>
            </div>
          </section>
          <section class="settings-section">
            <h3>무료 시세 API</h3>
            <p>국내는 금융위원회 공공데이터, 미국은 Alpha Vantage 일봉을 서버가 대신 조회합니다. API 키는 서버 .env에만 저장되고 휴대폰으로 내려오지 않습니다.</p>
            <div class="sync-state"><span>시세 상태</span><strong id="market-provider-status">확인 중…</strong></div>
            <div class="button-row" style="margin-top:12px"><button class="secondary-button" data-action="refresh-prices" type="button">${icons.refresh} 지금 시세 갱신</button></div>
            <p class="field-help" style="margin-top:10px">국내 일봉은 영업일 다음 날 오후에 확정되고, Alpha Vantage 무료 키는 하루 25회 제한이 있습니다. 실시간 호가는 제공되지 않습니다.</p>
          </section>
          <section class="settings-section">
            <h3>유진 수집기 동기화</h3><p>Windows 수집기가 올린 조회 전용 스냅샷을 가져옵니다. 주문 API는 사용하지 않습니다.</p>
            <div class="sync-state"><span>현재 상태</span><strong>${state.dataMode === "synced" ? `연결됨 · ${formatDate(state.lastSync, { time: true })}` : "연결 전"}</strong></div>
            <div class="field"><label for="setting-url">동기화 서버 주소</label><input id="setting-url" name="syncBaseUrl" value="${escapeHtml(state.settings.syncBaseUrl || "")}" placeholder="같은 서버면 비워두세요" /></div>
            <div class="field" style="margin-top:10px"><label for="setting-token">읽기 토큰</label><input id="setting-token" name="syncToken" type="password" value="${escapeHtml(state.settings.syncToken || "")}" autocomplete="off" placeholder="서버의 SIGNAL_APP_TOKEN" /></div>
            <div class="field" style="margin-top:10px"><label for="setting-interval">앱 사용 중 자동 동기화 (분)</label><input id="setting-interval" name="autoSyncMinutes" type="number" min="5" max="1440" value="${state.settings.autoSyncMinutes || 15}" /></div>
            <div class="button-row" style="margin-top:12px"><button class="secondary-button" data-action="sync-now" type="button">${icons.refresh} 지금 동기화</button></div>
          </section>
          <section class="settings-section">
            <h3>휴대폰 푸시 (앱을 닫아도 알림)</h3>
            <p>평일 11:30·15:45 서버 점검에서 새 매도 신호가 생기면 앱이 닫혀 있어도 휴대폰에 알림이 옵니다. 아이폰은 홈 화면에 추가한 앱에서만 켤 수 있습니다.</p>
            <div class="sync-state"><span>이 기기</span><strong id="push-status">확인 중…</strong></div>
            <div class="button-row" style="margin-top:12px"><button class="primary-button" data-action="push-enable" type="button">${icons.bell} 푸시 켜기</button><button class="secondary-button" data-action="push-test" type="button">푸시 테스트</button><button class="secondary-button" data-action="push-disable" type="button">끄기</button></div>
          </section>
          <section class="settings-section">
            <h3>알림</h3><p>앱을 열거나 동기화할 때 새로운 중요 시그널을 기기 알림으로 알려줍니다.</p>
            <div class="button-row"><button class="secondary-button" data-action="request-notification" type="button">${icons.bell} 권한: ${escapeHtml(permission)}</button><button class="secondary-button" data-action="test-notification" type="button">테스트 알림</button></div>
          </section>
          <section class="settings-section">
            <h3>데이터 관리</h3><p>동기화 전에는 JSON 백업이나 OHLCV CSV로 데이터를 관리할 수 있습니다.</p>
            <div class="button-row"><button class="secondary-button" data-action="export-state" type="button">JSON 백업</button><button class="secondary-button" data-action="import-state" type="button">JSON 복원</button><button class="secondary-button" data-action="import-prices" type="button">시세 CSV</button></div>
          </section>
          <section class="settings-section">
            <h3>앱 최신화</h3><p>화면이 예전 그대로라면 눌러주세요. 저장된 화면 파일을 비우고 최신 버전으로 다시 엽니다. 보유 종목과 설정은 지워지지 않습니다.</p>
            <button class="secondary-button" data-action="hard-refresh" type="button">${icons.refresh} 최신 버전으로 새로고침</button>
          </section>
          <section class="settings-section"><h3>데모 초기화</h3><p>현재 브라우저에 저장된 내용을 지우고 예제 포트폴리오로 돌아갑니다.</p><button class="danger-button" data-action="reset-demo" type="button">데모 데이터로 초기화</button></section>
        </div>
        <div class="modal-footer"><button class="secondary-button" data-action="close-modal" type="button">취소</button><button class="primary-button" type="submit">설정 저장</button></div>
      </form>
    </dialog>`);
}

function searchDialog(items = [], keyword = "", message = "") {
  openDialog(`
    <dialog class="modal">
      <form class="modal-form" data-form="search">
        <div class="modal-header"><h2>종목 · ETF 검색</h2><button class="modal-close" data-action="close-modal" type="button" aria-label="닫기">×</button></div>
        <div class="modal-body">
          <p class="field-help" style="margin-bottom:12px">국내 주식과 ETF를 이름이나 종목코드로 찾습니다. 보유하지 않아도 관심종목으로 추가해 시그널을 볼 수 있습니다.</p>
          <div class="field">
            <label for="search-query">검색어</label>
            <input id="search-query" name="query" value="${escapeHtml(keyword)}" placeholder="예: KODEX 200, TIGER 미국나스닥100, 042700" autocomplete="off" />
          </div>
          ${message ? `<p class="field-help" style="margin-top:10px">${escapeHtml(message)}</p>` : ""}
          ${items.length ? `<div class="search-results">${items.map((item) => `
            <button class="search-result" type="button" data-add-symbol="${escapeHtml(item.symbol)}" data-add-name="${escapeHtml(item.name)}" data-add-exchange="${escapeHtml(item.exchange)}">
              <span class="search-name">${escapeHtml(item.name)}</span>
              <span class="search-meta">${escapeHtml(item.symbol)} · ${escapeHtml(item.exchange)}${state.assets.some((asset) => asset.symbol === item.symbol) ? " · 이미 있음" : ""}</span>
            </button>`).join("")}</div>` : ""}
        </div>
        <div class="modal-footer"><button class="secondary-button" data-action="close-modal" type="button">닫기</button><button class="primary-button" type="submit">검색</button></div>
      </form>
    </dialog>`);
  const input = modalRoot.querySelector("#search-query");
  if (input) input.focus();
}

async function runSearch(keyword) {
  const query = String(keyword || "").trim();
  if (!query) {
    searchDialog([], "", "검색어를 입력해주세요.");
    return;
  }
  searchDialog([], query, "찾는 중입니다…");
  try {
    const items = await searchSymbols({ baseUrl: apiBase(), token: state.settings.syncToken, query });
    searchDialog(items, query, items.length ? "" : "검색 결과가 없습니다. 이름 일부나 종목코드로 다시 시도해보세요.");
  } catch (error) {
    searchDialog([], query, error.message || "검색에 실패했습니다.");
  }
}

// 검색으로 고른 종목의 일봉을 받아 관심종목으로 넣습니다(보유 수량은 없습니다).
async function addWatchSymbol(symbol, name, exchange) {
  showToast(`${name} 일봉을 받아오는 중입니다…`);
  try {
    const result = await refreshMarketPrices({
      baseUrl: apiBase(),
      token: state.settings.syncToken,
      assets: [{ symbol, name, market: "KR", exchange }],
      force: true
    });
    const fetched = (result.assets || [])[0];
    if (!fetched || !fetched.history?.length) throw new Error("일봉을 받지 못했습니다.");

    const index = state.assets.findIndex((asset) => asset.symbol === fetched.symbol);
    const merged = { ...fetched, name: name || fetched.name, watchOnly: !holdingFor(fetched.symbol) };
    if (index >= 0) state.assets[index] = { ...state.assets[index], ...merged };
    else state.assets.push(merged);

    state.ui.selectedSymbol = fetched.symbol;
    state.ui.activeTab = "analysis";
    closeDialog();
    commit();
    showToast(`${merged.name} 을(를) 관심종목에 넣었습니다. (일봉 ${fetched.history.length}개)`);
  } catch (error) {
    showToast(error.message || "종목을 추가하지 못했습니다.");
  }
}

function removeWatchSymbol(symbol) {
  const asset = assetFor(symbol);
  if (!asset) return;
  if (holdingFor(symbol)) {
    showToast("보유 중인 종목은 포트폴리오에서 삭제해주세요.");
    return;
  }
  if (!window.confirm(`${asset.name} 을(를) 관심종목에서 뺄까요?`)) return;
  state.assets = state.assets.filter((item) => item.symbol !== symbol);
  if (state.ui.selectedSymbol === symbol) state.ui.selectedSymbol = state.assets[0]?.symbol || "";
  commit();
  showToast("관심종목에서 뺐습니다.");
}

function showToast(message) {
  clearTimeout(toastTimer);
  toastRoot.innerHTML = `<div class="toast">${escapeHtml(message)}</div>`;
  toastTimer = setTimeout(() => { toastRoot.innerHTML = ""; }, 3200);
}

async function syncNow({ silent = false } = {}) {
  if (!silent) showToast("수집기 데이터를 확인하고 있습니다…");
  lastAutomaticSyncAttempt = Date.now();
  try {
    const snapshot = await pullSnapshot({ baseUrl: apiBase(), token: state.settings.syncToken });
    applyRemoteSnapshot(state, snapshot);
    commit({ notify: true });
    if (!silent) {
      closeDialog();
      showToast(`${state.dataSource} 데이터로 동기화했습니다.`);
    }
  } catch (error) {
    if (!silent) showToast(error.message || "동기화하지 못했습니다.");
    else console.warn("자동 동기화 실패", error);
  }
}

async function loadOverview({ silent = false } = {}) {
  if (overviewLoading) return;
  overviewLoading = true;
  overviewError = "";
  if (!silent) renderApp();
  try {
    overview = await fetchMarketOverview({ baseUrl: apiBase(), token: state.settings.syncToken });
    if (overview.warnings?.length) overviewError = overview.warnings.join(" / ");
  } catch (error) {
    overviewError = error.message || "시황을 불러오지 못했습니다.";
  } finally {
    overviewLoading = false;
    renderApp();
  }
}

async function updateMarketStatusLabel() {
  const target = document.querySelector("#market-provider-status");
  if (!target) return;
  try {
    const status = await fetchMarketStatus({ baseUrl: apiBase(), token: state.settings.syncToken });
    const parts = [status.providers.domestic, status.providers.us]
      .map((provider) => `${provider.name} ${provider.configured ? "연결됨" : "키 없음"}`);
    target.textContent = parts.join(" · ");
  } catch (error) {
    target.textContent = error.message || "확인할 수 없습니다.";
  }
}

// 서버에 저장된 매도 감시 결과를 받아옵니다(앱을 열 때·자동 동기화 때).
async function loadSellWatch({ silent = true } = {}) {
  try {
    setSellWatch(await fetchSellWatch({ baseUrl: apiBase(), token: state.settings.syncToken }));
    watchError = "";
    renderApp();
    notifyNewSellAlerts();
  } catch (error) {
    watchError = error.message || "매도 알림을 불러오지 못했습니다.";
    if (!silent) showToast(watchError);
    if (state.ui.activeTab === "alerts") renderApp();
  }
}

// 서버가 네이버 일봉을 새로 받아 매도 신호를 다시 계산하고, 보유 현황(스냅샷)도 갱신합니다.
async function runWatchNow({ toast = true } = {}) {
  if (watchLoading) return false;
  watchLoading = true;
  renderApp();
  if (toast) showToast("시세를 받아 매도 신호를 점검하는 중입니다…");
  try {
    setSellWatch(await runSellWatchNow({ baseUrl: apiBase(), token: state.settings.syncToken, force: true }));
    watchError = "";
    try {
      applyRemoteSnapshot(state, await pullSnapshot({ baseUrl: apiBase(), token: state.settings.syncToken }));
      saveState(state);
    } catch (error) {
      console.warn("보유 현황 동기화 실패", error);
    }
    const fresh = unreadEvents(sellWatch, readAlertIds()).length;
    if (toast) showToast(`${sellWatch.items.length}종목 점검 완료 · 새 알림 ${fresh}건`);
    notifyNewSellAlerts();
    return true;
  } catch (error) {
    watchError = error.message || "점검하지 못했습니다.";
    if (toast) showToast(watchError);
    return false;
  } finally {
    watchLoading = false;
    renderApp();
  }
}

function notifyNewSellAlerts() {
  if (!state.settings.notificationEnabled) return;
  const unread = unreadEvents(sellWatch, readAlertIds());
  const notified = new Set(state.settings.notifiedAlertIds || []);
  const fresh = unread.filter((event) => !notified.has(event.id));
  if (!fresh.length) return;
  state.settings.notifiedAlertIds = [...notified, ...fresh.map((event) => event.id)].slice(-500);
  saveState(state);
  const first = fresh[0];
  showDeviceNotification(`매도알림 · ${first.accountName ? `[${first.accountName}] ` : ""}${first.name} ${first.title}`, {
    body: fresh.length > 1 ? `${first.message} 외 ${fresh.length - 1}건` : first.message,
    icon: "assets/icon.svg",
    tag: "pulsefolio-sell"
  });
}

function acknowledgeAlerts(ids) {
  const known = new Set((sellWatch?.events || []).map((event) => event.id));
  const merged = new Set([...readAlertIds().filter((id) => known.has(id)), ...ids]);
  state.settings.readAlertIds = [...merged];
  commit();
}

// key 는 '종목코드'(본인 계좌) 또는 '계좌/종목코드'
function planItemFor(key) {
  const items = sellWatch?.items || [];
  return items.find((item) => (item.key || item.symbol) === key)
    || items.find((item) => item.symbol === key && !String(item.key || "").includes("/"))
    || null;
}

function openPlanDialog(key = null) {
  const symbol = key ? String(key).split("/").pop() : null;
  let item = key ? planItemFor(key) : null;
  if (symbol && !item) {
    // 매도 감시 결과가 아직 없으면 보유 종목 정보로 채웁니다.
    const holding = holdingFor(symbol);
    const asset = assetFor(symbol);
    if (holding && asset) item = { symbol, name: asset.name, quantity: holding.quantity, avgPrice: holding.avgPrice, memo: holding.note, plan: {} };
  }
  openDialog(planDialogHtml(item, sellWatch?.accounts || []));
}

async function updatePushStatus() {
  const label = document.getElementById("push-status");
  if (!label) return;
  const support = pushSupport();
  if (!support.ok) {
    label.textContent = support.reason;
    return;
  }
  try {
    const subscription = await currentPushSubscription();
    label.textContent = subscription && Notification.permission === "granted" ? "켜짐 · 앱을 닫아도 알림이 옵니다" : "꺼짐";
  } catch {
    label.textContent = "확인 실패";
  }
}

async function savePlan(values) {
  showToast("저장하고 다시 점검하는 중입니다…");
  const response = await savePlanItem({ baseUrl: apiBase(), token: state.settings.syncToken, values });
  setSellWatch(response.result);
  try {
    applyRemoteSnapshot(state, await pullSnapshot({ baseUrl: apiBase(), token: state.settings.syncToken }));
  } catch (error) {
    console.warn("보유 현황 동기화 실패", error);
  }
  closeDialog();
  commit();
  notifyNewSellAlerts();
}

// 시세 갱신: 보유 종목은 매도 감시 점검으로 함께 갱신하고, 관심종목만 따로 받습니다.
async function refreshPrices() {
  if (marketRefreshing || watchLoading) return;
  const watched = await runWatchNow({ toast: true });
  const watchOnly = state.assets.filter((asset) => !holdingFor(asset.symbol));
  if (watched && !watchOnly.length) return;
  if (watched) {
    try {
      const result = await refreshMarketPrices({
        baseUrl: apiBase(),
        token: state.settings.syncToken,
        assets: watchOnly.map((asset) => ({ symbol: asset.symbol, name: asset.name, market: asset.market, exchange: asset.exchange }))
      });
      applyMarketQuotes(state, result);
      state.assets.forEach((asset) => { if (!holdingFor(asset.symbol)) asset.watchOnly = true; });
      commit();
    } catch (error) {
      console.warn("관심종목 시세 갱신 실패", error);
    }
    return;
  }
  await refreshPricesLegacy();
}

// 매도 감시 API가 없는 서버용 예전 방식: 보유 종목 목록만 서버로 보내고, 서버가 무료 API를 호출합니다.
async function refreshPricesLegacy() {
  if (marketRefreshing) return;
  const requested = new Map();
  for (const holding of state.holdings) {
    const asset = assetFor(holding.symbol);
    if (asset) requested.set(asset.symbol, { symbol: asset.symbol, name: asset.name, market: asset.market, exchange: asset.exchange });
  }
  if (!requested.size) {
    showToast("먼저 보유 종목을 추가해주세요.");
    return;
  }

  marketRefreshing = true;
  renderApp();
  showToast("무료 시세 API에서 일봉을 받아오는 중입니다…");
  try {
    const result = await refreshMarketPrices({
      baseUrl: apiBase(),
      token: state.settings.syncToken,
      assets: [...requested.values()]
    });
    const updated = applyMarketQuotes(state, result);
    marketRefreshing = false;
    commit({ notify: true });
    closeDialog();
    const warnings = result.warnings || [];
    showToast(warnings.length
      ? `${updated}종목 갱신 · ${warnings.length}건은 확인이 필요합니다.`
      : `${updated}종목 시세를 갱신했습니다.`);
    if (warnings.length) console.warn("시세 경고", warnings);
  } catch (error) {
    marketRefreshing = false;
    renderApp();
    showToast(error.message || "시세를 갱신하지 못했습니다.");
  }
}

async function maybeAutomaticSync() {
  if (document.visibilityState === "hidden" || !navigator.onLine) return;
  const interval = Math.max(5, Number(state.settings.autoSyncMinutes) || 15) * 60_000;
  if (Date.now() - lastAutomaticSyncAttempt < interval) return;
  lastAutomaticSyncAttempt = Date.now();
  await syncNow({ silent: true });
  await loadSellWatch({ silent: true });
}

function notifyActionableSignals() {
  if (!("Notification" in window) || Notification.permission !== "granted" || !state.settings.notificationEnabled) return;
  const actionable = allSignals().filter(({ signal }) => signal.tone === "buy" || signal.tone === "sell");
  const hash = actionable.map(({ asset, signal }) => `${asset.symbol}:${signal.action}:${signal.score}`).join("|");
  if (!hash || hash === state.settings.lastSignalHash) return;
  state.settings.lastSignalHash = hash;
  saveState(state);
  const first = actionable[0];
  showDeviceNotification(`Pulsefolio · ${first.signal.action}`, {
    body: `${first.asset.name} ${first.signal.score ?? "—"}점 · 앱에서 근거를 확인하세요.`,
    icon: "assets/icon.svg",
    tag: "pulsefolio-signal"
  });
}

function downloadState() {
  const blob = new Blob([JSON.stringify(createSafeExport(state), null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `pulsefolio-backup-${new Date().toISOString().slice(0, 10)}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

document.addEventListener("click", async (event) => {
  const tabButton = event.target.closest("[data-tab], [data-tab-target]");
  if (tabButton) {
    state.ui.activeTab = tabButton.dataset.tab || tabButton.dataset.tabTarget;
    commit();
    window.scrollTo({ top: 0, behavior: "smooth" });
    // 시황 탭은 열자마자 지수를 불러옵니다.
    if (state.ui.activeTab === "market" && !overview && !overviewLoading) loadOverview();
    return;
  }

  const addButton = event.target.closest("[data-add-symbol]");
  if (addButton) {
    await addWatchSymbol(addButton.dataset.addSymbol, addButton.dataset.addName, addButton.dataset.addExchange);
    return;
  }

  const analysisButton = event.target.closest("[data-analyze-symbol]");
  if (analysisButton) {
    state.ui.selectedSymbol = analysisButton.dataset.analyzeSymbol;
    state.ui.activeTab = "analysis";
    commit();
    window.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }

  const filterButton = event.target.closest("[data-market-filter]");
  if (filterButton) {
    state.settings.marketFilter = filterButton.dataset.marketFilter;
    const first = state.assets.find((asset) => filterButton.dataset.marketFilter === "ALL" || asset.market === filterButton.dataset.marketFilter);
    if (first) state.ui.selectedSymbol = first.symbol;
    commit();
    return;
  }

  const periodButton = event.target.closest("[data-period]");
  if (periodButton) {
    state.settings.analysisPeriod = Number(periodButton.dataset.period);
    commit();
    return;
  }

  const actionButton = event.target.closest("[data-action]");
  if (!actionButton) return;
  const { action } = actionButton.dataset;

  if (action === "toggle-balance") {
    state.ui.maskBalance = !state.ui.maskBalance;
    commit();
  } else if (action === "open-settings") {
    settingsDialog();
    updateMarketStatusLabel();
    updatePushStatus();
  }
  else if (action === "close-modal") closeDialog();
  // 보유 종목은 서버의 매도 계획이 기준입니다(자동 동기화가 덮어쓰지 않도록).
  else if (action === "add-holding" || action === "add-plan") openPlanDialog();
  else if (action === "edit-holding") {
    const holding = state.holdings.find((item) => item.id === actionButton.dataset.id);
    if (holding) openPlanDialog(holding.symbol);
  } else if (action === "edit-plan") openPlanDialog(actionButton.dataset.key || actionButton.dataset.symbol);
  else if (action === "delete-holding" || action === "delete-plan") {
    const symbol = actionButton.dataset.symbol || state.holdings.find((item) => item.id === actionButton.dataset.id)?.symbol;
    const account = actionButton.dataset.account || "";
    const accounts = sellWatch?.accounts || [];
    const key = account && account !== accounts[0]?.id ? `${account}/${symbol}` : symbol;
    const accountLabel = account && accounts.length > 1 ? `[${accounts.find((item) => item.id === account)?.name || account}] ` : "";
    const name = accountLabel + (planItemFor(key)?.name || assetFor(symbol)?.name || symbol);
    if (symbol && window.confirm(`${name} 을(를) 보유·감시 목록에서 뺄까요? 전량 매도했을 때 사용하세요.`)) {
      try {
        await savePlan({ symbol, account, remove: true });
        showToast(`${name} 감시를 해제했습니다.`);
      } catch (error) {
        showToast(error.message || "삭제하지 못했습니다.");
      }
    }
  } else if (action === "run-watch") await runWatchNow();
  else if (action === "ack-alert") acknowledgeAlerts([actionButton.dataset.id]);
  else if (action === "ack-all") acknowledgeAlerts((sellWatch?.events || []).map((event) => event.id));
  else if (action === "add-journal") journalDialog();
  else if (action === "delete-journal") {
    if (window.confirm("이 매매일지를 삭제할까요?")) {
      state.journal = state.journal.filter((item) => item.id !== actionButton.dataset.id);
      commit();
      showToast("매매일지를 삭제했습니다.");
    }
  } else if (action === "sync-now") await syncNow({ silent: false });
  else if (action === "refresh-prices") await refreshPrices();
  else if (action === "refresh-overview") await loadOverview();
  else if (action === "search-symbol") searchDialog();
  else if (action === "remove-watch") removeWatchSymbol(actionButton.dataset.symbol);
  else if (action === "export-state") downloadState();
  else if (action === "import-state") stateImport.click();
  else if (action === "import-prices") priceImport.click();
  else if (action === "push-enable") {
    try {
      showToast("푸시를 켜는 중입니다…");
      await enablePush({ baseUrl: apiBase(), token: state.settings.syncToken });
      state.settings.pushEnabled = true;
      state.settings.notificationEnabled = true;
      saveState(state);
      showToast("푸시를 켰습니다. '푸시 테스트'로 확인해보세요.");
    } catch (error) {
      showToast(error.message || "푸시를 켜지 못했습니다.");
    }
    updatePushStatus();
  } else if (action === "push-test") {
    try {
      const result = await testPush({ baseUrl: apiBase(), token: state.settings.syncToken });
      showToast(result.sent ? "테스트 푸시를 보냈습니다. 몇 초 안에 도착합니다." : `발송 실패: ${result.results?.[0]?.status || ""} ${result.results?.[0]?.message || ""}`);
    } catch (error) {
      showToast(error.message || "테스트 푸시를 보내지 못했습니다.");
    }
  } else if (action === "push-disable") {
    try {
      await disablePush({ baseUrl: apiBase(), token: state.settings.syncToken });
      state.settings.pushEnabled = false;
      saveState(state);
      showToast("이 기기의 푸시를 껐습니다.");
    } catch (error) {
      showToast(error.message || "푸시를 끄지 못했습니다.");
    }
    updatePushStatus();
  } else if (action === "request-notification") {
    if (!("Notification" in window)) showToast("이 브라우저는 알림을 지원하지 않습니다.");
    else {
      const result = await Notification.requestPermission();
      state.settings.notificationEnabled = result === "granted";
      saveState(state);
      settingsDialog();
      showToast(result === "granted" ? "알림을 허용했습니다." : "알림이 허용되지 않았습니다.");
    }
  } else if (action === "test-notification") {
    if (Notification.permission === "granted") showDeviceNotification("Pulsefolio 테스트", { body: "새 매도 알림이 생기면 이런 방식으로 알려드립니다.", icon: "assets/icon.svg" });
    else showToast("먼저 알림 권한을 허용해주세요.");
  } else if (action === "hard-refresh") {
    showToast("최신 버전을 받아오는 중입니다…");
    try {
      if ("serviceWorker" in navigator) {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(registrations.map((registration) => registration.unregister()));
      }
      if (window.caches) {
        const keys = await caches.keys();
        await Promise.all(keys.map((key) => caches.delete(key)));
      }
    } catch (error) {
      console.warn("캐시를 비우지 못했습니다.", error);
    }
    location.replace(location.pathname + "?fresh=" + Date.now());
  } else if (action === "reset-demo") {
    if (window.confirm("현재 저장 내용을 지우고 데모 데이터로 초기화할까요? JSON 백업을 먼저 권장합니다.")) {
      state = resetState();
      closeDialog();
      renderApp();
      showToast("데모 데이터로 초기화했습니다.");
    }
  }
});

document.addEventListener("change", (event) => {
  const picker = event.target.closest("[data-select-symbol]");
  if (!picker) return;
  state.ui.selectedSymbol = picker.value;
  commit();
});

document.addEventListener("submit", (event) => {
  const form = event.target.closest("[data-form]");
  if (!form) return;
  event.preventDefault();
  const values = Object.fromEntries(new FormData(form));

  try {
    if (form.dataset.form === "search") {
      runSearch(values.query);
      return;
    }
    if (form.dataset.form === "plan") {
      savePlan(values)
        .then(() => showToast(`${values.name} 매도 계획을 저장했습니다.`))
        .catch((error) => showToast(error.message || "저장하지 못했습니다."));
      return;
    }
    if (form.dataset.form === "holding") {
      upsertHolding(state, values);
      state.dataMode = state.dataMode === "demo" ? "manual" : state.dataMode;
      state.dataSource = state.dataMode === "manual" ? "직접 입력" : state.dataSource;
      commit();
      closeDialog();
      showToast("보유 종목을 저장했습니다.");
    } else if (form.dataset.form === "journal") {
      state.journal.push({ id: `journal-${crypto.randomUUID()}`, ...values, price: Number(values.price), quantity: Number(values.quantity) });
      commit();
      closeDialog();
      showToast("매매일지를 저장했습니다.");
    } else if (form.dataset.form === "settings") {
      state.settings.buyThreshold = Number(values.buyThreshold);
      state.settings.stopLossPercent = Number(values.stopLossPercent);
      state.settings.maxPositionPercent = Number(values.maxPositionPercent);
      state.settings.syncBaseUrl = String(values.syncBaseUrl || "").trim();
      state.settings.syncToken = String(values.syncToken || "").trim();
      state.settings.autoSyncMinutes = Math.max(5, Number(values.autoSyncMinutes) || 15);
      state.exchangeRate = Number(values.exchangeRate) || state.exchangeRate;
      commit();
      closeDialog();
      showToast("설정을 저장했습니다.");
    }
  } catch (error) {
    showToast(error.message || "저장하지 못했습니다.");
  }
});

stateImport.addEventListener("change", async () => {
  const file = stateImport.files?.[0];
  if (!file) return;
  try {
    state = validateImportedState(JSON.parse(await file.text()));
    commit();
    closeDialog();
    showToast("백업 데이터를 복원했습니다.");
  } catch (error) {
    showToast(`복원 실패: ${error.message}`);
  } finally {
    stateImport.value = "";
  }
});

priceImport.addEventListener("change", async () => {
  const file = priceImport.files?.[0];
  if (!file) return;
  try {
    const count = importPriceCsv(state, await file.text());
    commit({ notify: true });
    closeDialog();
    showToast(`${count.toLocaleString("ko-KR")}개 시세를 가져왔습니다.`);
  } catch (error) {
    showToast(`가져오기 실패: ${error.message}`);
  } finally {
    priceImport.value = "";
  }
});

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  document.querySelector("#install-button").hidden = false;
});

document.querySelector("#install-button").addEventListener("click", async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  document.querySelector("#install-button").hidden = true;
});

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(console.warn));
  // 새 버전이 설치되면 한 번만 새로고침해 화면을 최신으로 맞춥니다.
  let reloadedForUpdate = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloadedForUpdate) return;
    reloadedForUpdate = true;
    location.reload();
  });
}

// 휴대폰에서는 주소 끝의 ?t=토큰 을 한 번만 읽어 저장하고 주소에서 지웁니다.
(function adoptTokenFromUrl() {
  const supplied = new URLSearchParams(location.search).get("t");
  if (!supplied) return;
  state.settings.syncToken = supplied.trim();
  saveState(state);
  history.replaceState(null, "", location.pathname);
})();

// 알림을 눌러 들어오면(#alerts) 매도알림 탭을 엽니다.
if (location.hash === "#alerts") {
  state.ui.activeTab = "alerts";
  history.replaceState(null, "", location.pathname + location.search);
}
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data?.type !== "open-alerts") return;
    state.ui.activeTab = "alerts";
    renderApp();
    loadSellWatch({ silent: true });
  });
}

// 푸시를 켠 기기는 앱을 열 때마다 구독을 서버에 다시 알려줍니다(구독 갱신·서버 초기화 대비).
setTimeout(async () => {
  if (!state.settings.pushEnabled || !pushSupport().ok || Notification.permission !== "granted" || !state.settings.syncToken) return;
  try { await enablePush({ baseUrl: apiBase(), token: state.settings.syncToken }); } catch (error) { console.warn("푸시 재등록 실패", error); }
}, 3000);

renderApp();
setTimeout(notifyActionableSignals, 1200);
setTimeout(maybeAutomaticSync, 1500);
setTimeout(() => loadSellWatch({ silent: true }), 800);
setInterval(maybeAutomaticSync, 60_000);
document.addEventListener("visibilitychange", maybeAutomaticSync);
