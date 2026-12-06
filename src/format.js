export function formatMoney(value, currency = "KRW", options = {}) {
  const amount = Number(value) || 0;
  const hidden = options.hidden;
  if (hidden) return currency === "KRW" ? "₩ •••••••" : "$ •••••";
  return new Intl.NumberFormat("ko-KR", {
    style: "currency",
    currency,
    maximumFractionDigits: currency === "KRW" ? 0 : 2
  }).format(amount);
}

export function formatCompactMoney(value) {
  const amount = Number(value) || 0;
  if (Math.abs(amount) >= 100000000) return `${(amount / 100000000).toFixed(1)}억원`;
  if (Math.abs(amount) >= 10000) return `${(amount / 10000).toFixed(0)}만원`;
  return `${Math.round(amount).toLocaleString("ko-KR")}원`;
}

export function formatPercent(value, digits = 1, includeSign = true) {
  const amount = Number(value) || 0;
  const sign = includeSign && amount > 0 ? "+" : "";
  return `${sign}${amount.toFixed(digits)}%`;
}

export function formatNumber(value, digits = 0) {
  return new Intl.NumberFormat("ko-KR", { maximumFractionDigits: digits }).format(Number(value) || 0);
}

export function formatDate(dateString, options = {}) {
  if (!dateString) return "—";
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return dateString;
  return new Intl.DateTimeFormat("ko-KR", {
    month: options.long ? "long" : "numeric",
    day: "numeric",
    weekday: options.weekday ? "short" : undefined,
    hour: options.time ? "2-digit" : undefined,
    minute: options.time ? "2-digit" : undefined
  }).format(date);
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function signalColor(tone) {
  return {
    buy: "#83aa35",
    watch: "#5386d6",
    sell: "#de635f",
    data: "#c58a39",
    neutral: "#8b9791"
  }[tone] || "#8b9791";
}
