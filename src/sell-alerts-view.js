// '매도알림' 탭 화면과 매도 계획 수정 창
import { escapeHtml, formatDate, formatMoney, formatPercent } from "./format.js?v=10";

const SEVERITY = {
  high: { label: "위험", className: "is-high" },
  action: { label: "실행", className: "is-action" },
  warn: { label: "주의", className: "is-warn" },
  info: { label: "참고", className: "is-info" }
};

const STATE = {
  danger: { label: "선 이탈", className: "is-high" },
  action: { label: "매도가 도달", className: "is-action" },
  near: { label: "가격 근접", className: "is-warn" },
  weak: { label: "약세", className: "is-muted" },
  ok: { label: "정상", className: "is-ok" }
};

const won = (value) => formatMoney(value, "KRW");
const shortDate = (date) => (date ? `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}` : "—");

export function unreadEvents(watch, readIds) {
  const read = new Set(readIds || []);
  return (watch?.events || []).filter((event) => !read.has(event.id));
}

export function todayAlertBanner(watch, readIds) {
  const unread = unreadEvents(watch, readIds);
  if (!unread.length) return "";
  const high = unread.filter((event) => event.severity === "high").length;
  const first = unread[0];
  return `
    <button class="alert-banner ${high ? "is-high" : "is-action"}" type="button" data-tab-target="alerts">
      <strong>새 매도 알림 ${unread.length}건${high ? ` · 위험 ${high}건` : ""}</strong>
      <span>${first.accountName ? `[${escapeHtml(first.accountName)}] ` : ""}${escapeHtml(first.name)} · ${escapeHtml(first.title)}${unread.length > 1 ? ` 외 ${unread.length - 1}건` : ""}</span>
    </button>`;
}

function eventCard(event, unread) {
  const severity = SEVERITY[event.severity] || SEVERITY.info;
  return `
    <article class="alert-card ${severity.className} ${unread ? "is-unread" : ""}">
      <div class="alert-card-head">
        <span class="alert-chip ${severity.className}">${severity.label}</span>
        ${event.accountName ? `<span class="alert-chip is-account">${escapeHtml(event.accountName)}</span>` : ""}
        <span class="alert-date">${shortDate(event.date)}${event.provisional ? " · 장중" : ""}</span>
      </div>
      <h3><button class="link-button" type="button" data-analyze-symbol="${escapeHtml(event.symbol)}">${escapeHtml(event.name)}</button> · ${escapeHtml(event.title)}</h3>
      <p>${escapeHtml(event.message)}</p>
      ${unread ? `<div class="alert-card-foot"><span>${won(event.price)}</span><button class="secondary-button compact" type="button" data-action="ack-alert" data-id="${escapeHtml(event.id)}">확인</button></div>` : ""}
    </article>`;
}

function levelRow(level) {
  const stateClass = level.reached ? "is-reached" : level.near ? "is-near" : "";
  const status = level.reached
    ? (level.direction === "up" ? "도달" : "이탈")
    : `${level.distance >= 0 ? "+" : ""}${level.distance.toFixed(1)}%`;
  return `
    <div class="level-row ${level.direction === "up" ? "is-up" : "is-down"} ${stateClass}">
      <span class="level-label">${escapeHtml(level.label)}</span>
      <span class="level-price">${won(level.price)}${level.qty ? `<small> × ${level.qty}주</small>` : ""}</span>
      <span class="level-distance">${status}</span>
    </div>`;
}

function watchCard(item) {
  if (!item.available) {
    return `<article class="watch-card"><div class="watch-head"><strong>${escapeHtml(item.name)}</strong><span class="alert-chip is-muted">데이터 없음</span></div><p class="watch-memo">${escapeHtml(item.message || "")}</p></article>`;
  }
  const state = STATE[item.state] || STATE.ok;
  return `
    <article class="watch-card">
      <div class="watch-head">
        <button class="link-button" type="button" data-analyze-symbol="${escapeHtml(item.symbol)}"><strong>${escapeHtml(item.name)}</strong></button>
        <span class="alert-chip ${state.className}">${state.label}</span>
      </div>
      <div class="watch-price">
        <strong>${won(item.price)}</strong>
        <span class="${item.change1d >= 0 ? "value-positive" : "value-negative"}">${formatPercent(item.change1d)}</span>
        <span class="watch-return ${item.returnPercent >= 0 ? "value-positive" : "value-negative"}">매입가 대비 ${formatPercent(item.returnPercent)}</span>
      </div>
      <div class="level-list">${item.levels.map(levelRow).join("")}</div>
      <div class="watch-foot">
        <small>${item.quantity}주 · 평균 ${won(item.avgPrice)} · 추적 고점 ${won(item.peak)} (${shortDate(item.peakDate)})</small>
        <button class="tiny-button" type="button" data-action="edit-plan" data-key="${escapeHtml(item.key || item.symbol)}" aria-label="${escapeHtml(item.name)} 매도 계획 수정"><svg viewBox="0 0 24 24"><path d="m4 20 4.2-1 10.6-10.6a2 2 0 0 0-2.8-2.8L5.4 16.2 4 20Z"/></svg></button>
      </div>
      ${item.memo ? `<p class="watch-memo">${escapeHtml(item.memo)}</p>` : ""}
    </article>`;
}

function accountGroups(watch, items) {
  const accounts = watch?.accounts?.length ? watch.accounts : [{ id: items[0]?.account || "me", name: "본인" }];
  if (accounts.length < 2) return `<div class="watch-grid">${items.map(watchCard).join("")}</div>`;
  return accounts.map((account, index) => {
    const own = items.filter((item) => (item.account || accounts[0].id) === account.id);
    if (!own.length) return "";
    const value = own.reduce((sum, item) => sum + (item.available ? item.value || 0 : 0), 0);
    const cost = own.reduce((sum, item) => sum + (item.available ? (item.avgPrice || 0) * (item.quantity || 0) : 0), 0);
    const profit = value - cost;
    const alerts = own.filter((item) => item.state === "danger" || item.state === "action").length;
    return `
      <details class="account-group" ${index === 0 ? "open" : ""}>
        <summary>
          <strong>${escapeHtml(account.name)} 계좌</strong>
          <span>${own.length}종목 · 평가 ${won(value)}</span>
          <span class="${profit >= 0 ? "value-positive" : "value-negative"}">${profit >= 0 ? "+" : ""}${won(profit)} (${formatPercent(cost ? (profit / cost) * 100 : 0)})</span>
          ${alerts ? `<span class="alert-chip is-high">확인 ${alerts}</span>` : ""}
        </summary>
        <div class="watch-grid">${own.map(watchCard).join("")}</div>
      </details>`;
  }).join("");
}

export function renderAlertsView({ watch, readIds, loading, error }) {
  const read = new Set(readIds || []);
  const events = watch?.events || [];
  const unread = events.filter((event) => !read.has(event.id));
  const past = events.filter((event) => read.has(event.id)).slice(0, 30);
  const items = [...(watch?.items || [])].sort((a, b) => {
    const order = { danger: 0, action: 1, near: 2, weak: 3, ok: 4 };
    return (order[a.state] ?? 5) - (order[b.state] ?? 5);
  });
  const checked = watch?.generatedAt
    ? `${formatDate(watch.generatedAt, { time: true })} 점검 · ${shortDate(watch.asOf)} 일봉${watch.provisional ? " (장중)" : ""}`
    : "아직 점검 전";

  return `
    <section class="view">
      <div class="page-heading-row">
        <div><p class="eyebrow">Sell alerts</p><h1 class="page-title">매도알림</h1><p class="page-subtitle">${escapeHtml(checked)}</p></div>
        <button class="primary-button" type="button" data-action="run-watch" ${loading ? "disabled" : ""}><svg viewBox="0 0 24 24"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 8a7 7 0 0 1 11.4-1l2.5 5M17.9 16a7 7 0 0 1-11.4 1L4 12"/></svg><span>${loading ? "점검 중" : "지금 점검"}</span></button>
      </div>
      ${error ? `<div class="demo-banner"><span>${escapeHtml(error)}</span></div>` : ""}
      ${(watch?.errors || []).length ? `<div class="demo-banner"><span>${escapeHtml(watch.errors.join(" / "))}</span></div>` : ""}

      <div class="section-heading"><h2>새 알림</h2>${unread.length ? `<button class="text-button" type="button" data-action="ack-all">모두 확인</button>` : "<span>없음</span>"}</div>
      ${unread.length
        ? `<div class="alert-list">${unread.map((event) => eventCard(event, true)).join("")}</div>`
        : `<div class="card quiet-card">새로 생긴 매도 신호가 없습니다. 평일 15:45에 자동으로 점검합니다.</div>`}

      <div class="section-heading"><h2>종목별 감시</h2><button class="text-button" type="button" data-action="add-plan">종목 추가</button></div>
      ${items.length
        ? accountGroups(watch, items)
        : `<div class="empty-state"><h3>감시 중인 종목이 없습니다</h3><p>종목을 추가하고 1차·2차 매도가와 하한선을 넣으면<br>도달·이탈할 때 이 화면에 알림이 쌓입니다.</p><button class="primary-button" type="button" data-action="add-plan">종목 추가</button></div>`}

      ${past.length ? `
        <div class="section-heading"><h2>지난 알림</h2><span>최근 ${past.length}건</span></div>
        <div class="alert-list is-past">${past.map((event) => eventCard(event, false)).join("")}</div>` : ""}

      <details class="card rules-card">
        <summary>알림 규칙</summary>
        <ul>
          <li><b>1차·2차 매도가 도달:</b> 장중 고가가 계획 가격에 닿은 날. 예약매도가 체결됐는지 확인하세요.</li>
          <li><b>하한선 이탈:</b> 종가가 하한선 아래로 마감한 날.</li>
          <li><b>고점 대비 하락:</b> 추적 시작일 이후 최고 종가에서 ${watch?.rules?.trailPercent ?? 15}% 하락. 고점이 매입가보다 ${watch?.rules?.profitTriggerPercent ?? 20}% 이상 높았던 종목은 ${watch?.rules?.profitTrailPercent ?? 10}%로 촘촘하게 지킵니다.</li>
          <li><b>이동평균 이탈:</b> 60일선 아래로 내려간 날, 또는 20일선 아래로 내려가며 RSI가 45 미만인 날.</li>
        </ul>
        <p>같은 신호는 한 번만 알립니다. 시세는 네이버 금융 일봉이며 자동 주문은 하지 않습니다.</p>
      </details>
    </section>`;
}

const field = (id, label, name, value, attrs = "") =>
  `<div class="field"><label for="${id}">${label}</label><input id="${id}" name="${name}" value="${escapeHtml(value ?? "")}" ${attrs} /></div>`;

export function planDialogHtml(item, accounts = []) {
  const plan = item?.plan || {};
  const isNew = !item;
  const currentAccount = item?.account || accounts[0]?.id || "";
  const accountName = accounts.find((account) => account.id === currentAccount)?.name || "";
  const accountField = accounts.length > 1
    ? (isNew
      ? `<div class="field full"><label for="plan-account">계좌</label><select id="plan-account" name="account">${accounts.map((account) => `<option value="${escapeHtml(account.id)}" ${account.id === currentAccount ? "selected" : ""}>${escapeHtml(account.name)}</option>`).join("")}</select></div>`
      : `<input type="hidden" name="account" value="${escapeHtml(currentAccount)}" />`)
    : "";
  return `
    <dialog class="modal">
      <form class="modal-form" data-form="plan">
        <div class="modal-header"><h2>${isNew ? "감시 종목 추가" : `${accounts.length > 1 && accountName ? `[${escapeHtml(accountName)}] ` : ""}${escapeHtml(item.name)} 매도 계획`}</h2><button class="modal-close" data-action="close-modal" type="button" aria-label="닫기">×</button></div>
        <div class="modal-body">
          <div class="field-grid">
            ${accountField}
            ${field("plan-symbol", "종목코드", "symbol", item?.symbol, `required maxlength="6" ${isNew ? 'placeholder="005930"' : "readonly"}`)}
            ${field("plan-name", "종목명", "name", item?.name, 'required placeholder="삼성전자"')}
            ${field("plan-qty", "보유 수량", "quantity", item?.quantity, 'type="number" min="0" step="1" required inputmode="numeric"')}
            ${field("plan-avg", "평균 매입가", "avgPrice", item?.avgPrice, 'type="number" min="0" step="1" required inputmode="numeric"')}
            ${field("plan-t1", "1차 매도가", "take1Price", plan.take1?.price, 'type="number" min="0" step="1" inputmode="numeric"')}
            ${field("plan-t1q", "1차 수량", "take1Qty", plan.take1?.qty, 'type="number" min="0" step="1" inputmode="numeric"')}
            ${field("plan-t2", "2차 매도가", "take2Price", plan.take2?.price, 'type="number" min="0" step="1" inputmode="numeric"')}
            ${field("plan-t2q", "2차 수량", "take2Qty", plan.take2?.qty, 'type="number" min="0" step="1" inputmode="numeric"')}
            ${field("plan-stop", "하한선", "stopPrice", plan.stop?.price, 'type="number" min="0" step="1" inputmode="numeric"')}
            ${field("plan-stopq", "하한선 매도 수량", "stopQty", plan.stop?.qty, 'type="number" min="0" step="1" inputmode="numeric"')}
            ${field("plan-trail", "고점 대비 경고 (%)", "trailPercent", plan.trailPercent, 'type="number" min="1" max="50" step="1" placeholder="기본 15"')}
            ${field("plan-from", "고점 추적 시작일", "trackFrom", item?.trackFrom, 'type="date"')}
            <div class="field full"><label for="plan-memo">메모</label><textarea id="plan-memo" name="memo" placeholder="예: 4주는 핵심 보유분">${escapeHtml(item?.memo || "")}</textarea></div>
          </div>
          <p class="field-help">비워 둔 가격은 감시하지 않습니다. 매도 후에는 보유 수량을 줄여 저장하세요. 종목코드를 모르면 종목분석 탭의 '종목 검색'에서 찾을 수 있습니다.</p>
        </div>
        <div class="modal-footer">
          ${isNew ? "" : `<button class="danger-button" data-action="delete-plan" data-symbol="${escapeHtml(item.symbol)}" data-account="${escapeHtml(currentAccount)}" type="button">감시 해제</button>`}
          <button class="secondary-button" data-action="close-modal" type="button">취소</button>
          <button class="primary-button" type="submit">저장</button>
        </div>
      </form>
    </dialog>`;
}
