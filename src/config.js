// 클라우드(Supabase Edge Function) API 주소. GitHub Pages 등 PC 서버가 아닌 곳에서 열면 이 주소를 씁니다.
export const CLOUD_API_BASE = "https://qwjbaluxmozyeoijioop.supabase.co/functions/v1/pulsefolio";

// 같은 PC 서버(node server.mjs)에서 열었으면 같은 주소의 /api 를 씁니다.
export function defaultApiBase(location = globalThis.location) {
  const host = location?.hostname || "";
  const local = host === "localhost" || host === "127.0.0.1" || /^192\.168\.|^10\.|\.trycloudflare\.com$/.test(host);
  return local ? "" : CLOUD_API_BASE;
}
