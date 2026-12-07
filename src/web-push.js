// 웹 푸시 발송 도구 (외부 라이브러리 없이 WebCrypto 만 사용 → Node 20+ 와 Deno(클라우드 함수) 공용)
// - 메시지 암호화: RFC 8291 (Content-Encoding: aes128gcm)
// - 발신자 인증: RFC 8292 VAPID (ES256 JWT)
const subtle = globalThis.crypto.subtle;
const encoder = new TextEncoder();

export function base64UrlEncode(bytes) {
  const array = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (let index = 0; index < array.length; index += 1) binary += String.fromCharCode(array[index]);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function base64UrlDecode(text) {
  const normalized = String(text).replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function concat(...parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function hmac(key, data) {
  const imported = await subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await subtle.sign("HMAC", imported, data));
}

// VAPID 키 쌍. publicKey 는 브라우저 구독(applicationServerKey)에 쓰는 비압축 P-256 점(65바이트)의 base64url.
export async function generateVapidKeys() {
  const pair = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicRaw = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  const privateJwk = await subtle.exportKey("jwk", pair.privateKey);
  return { publicKey: base64UrlEncode(publicRaw), privateJwk, createdAt: new Date().toISOString() };
}

export async function vapidAuthorization(endpoint, vapid, { subject, expiresInSeconds = 12 * 3600, now = Date.now() } = {}) {
  const audience = new URL(endpoint).origin;
  const header = base64UrlEncode(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = base64UrlEncode(encoder.encode(JSON.stringify({
    aud: audience,
    exp: Math.floor(now / 1000) + expiresInSeconds,
    sub: subject
  })));
  const unsigned = `${header}.${claims}`;
  const key = await subtle.importKey("jwk", vapid.privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  // WebCrypto 의 ECDSA 서명은 r||s(64바이트) 형식이라 JWS ES256 에 그대로 씁니다.
  const signature = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(unsigned)));
  return `vapid t=${unsigned}.${base64UrlEncode(signature)}, k=${vapid.publicKey}`;
}

/**
 * RFC 8291 aes128gcm 암호화.
 * @param subscription { endpoint, keys: { p256dh, auth } }  (브라우저 PushSubscription.toJSON())
 * @param payload 문자열 또는 Uint8Array (약 3,900바이트 이하)
 */
export async function encryptPayload(subscription, payload, { salt, serverKeys } = {}) {
  const uaPublic = base64UrlDecode(subscription.keys.p256dh);
  const authSecret = base64UrlDecode(subscription.keys.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error("푸시 구독 키 형식이 올바르지 않습니다.");
  const plain = typeof payload === "string" ? encoder.encode(payload) : payload;
  if (plain.length > 3900) throw new Error("푸시 메시지가 너무 깁니다.");

  const local = serverKeys || await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await subtle.exportKey("raw", local.publicKey));
  const uaKey = await subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: uaKey }, local.privateKey, 256));

  // IKM = HKDF(auth_secret, ecdh_secret, "WebPush: info\0" || ua_public || as_public, 32)
  const prkKey = await hmac(authSecret, ecdhSecret);
  const keyInfo = concat(encoder.encode("WebPush: info\0"), uaPublic, asPublic, new Uint8Array([1]));
  const ikm = await hmac(prkKey, keyInfo);

  const saltBytes = salt || globalThis.crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(saltBytes, ikm);
  const cek = (await hmac(prk, concat(encoder.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(encoder.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);

  const aesKey = await subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  const record = concat(plain, new Uint8Array([2])); // 0x02 = 마지막 레코드 구분자
  const cipher = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, record));

  const recordSize = new Uint8Array([0, 0, 0x10, 0]); // 4096
  return concat(saltBytes, recordSize, new Uint8Array([asPublic.length]), asPublic, cipher);
}

export async function buildPushRequest(subscription, payload, vapid, { subject, ttl = 86_400, urgency = "high", topic } = {}) {
  if (!subscription?.endpoint || !/^https:\/\//.test(subscription.endpoint)) throw new Error("푸시 구독 주소가 올바르지 않습니다.");
  const body = await encryptPayload(subscription, payload);
  return {
    endpoint: subscription.endpoint,
    method: "POST",
    headers: {
      Authorization: await vapidAuthorization(subscription.endpoint, vapid, { subject }),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(ttl),
      Urgency: urgency,
      ...(topic ? { Topic: topic } : {})
    },
    body
  };
}

// 발송. 404/410 이면 만료된 구독(gone=true)이라 지워야 합니다.
export async function sendPush(subscription, payload, vapid, options = {}, fetchImplementation = fetch) {
  const request = await buildPushRequest(subscription, payload, vapid, options);
  const response = await fetchImplementation(request.endpoint, { method: "POST", headers: request.headers, body: request.body });
  const text = response.ok ? "" : (await response.text().catch(() => "")).slice(0, 200);
  return { ok: response.ok, status: response.status, gone: response.status === 404 || response.status === 410, message: text };
}

// 새 매도 신호 → 푸시 한 건 (여러 건이면 묶어서)
export function pushMessageForEvents(events) {
  if (!events?.length) return null;
  const high = events.filter((event) => event.severity === "high").length;
  const label = (event) => `${event.accountName ? `[${event.accountName}] ` : ""}${event.name} ${event.title}`;
  const first = events[0];
  return {
    title: events.length === 1 ? `매도알림 · ${label(first)}` : `매도알림 ${events.length}건${high ? ` · 위험 ${high}건` : ""}`,
    body: events.length === 1
      ? first.message
      : events.slice(0, 4).map(label).join("\n") + (events.length > 4 ? `\n외 ${events.length - 4}건` : ""),
    tag: "pulsefolio-sell",
    url: "./#alerts",
    ids: events.map((event) => event.id).slice(0, 50)
  };
}
