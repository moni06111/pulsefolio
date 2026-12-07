// 이 기기의 웹 푸시 구독 관리 (앱이 닫혀 있어도 서버가 매도 신호를 보낼 수 있게)
import { fetchPushKey, registerPush, sendTestPush, unregisterPush } from "./api-client.js?v=10";

function keyBytes(base64Url) {
  const normalized = base64Url.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = () => window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;

export function pushSupport() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    if (isIos() && !isStandalone()) return { ok: false, reason: "아이폰은 Safari 공유 → '홈 화면에 추가'한 앱 아이콘으로 연 뒤에 켤 수 있습니다." };
    return { ok: false, reason: "이 브라우저는 웹 푸시를 지원하지 않습니다. 안드로이드 Chrome 또는 홈 화면에 추가한 앱에서 열어주세요." };
  }
  return { ok: true };
}

function deviceLabel() {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return "Android";
  if (/iphone|ipad/i.test(ua)) return "iPhone";
  if (/windows/i.test(ua)) return "Windows";
  return "기타";
}

export async function currentPushSubscription() {
  if (!pushSupport().ok) return null;
  const registration = await navigator.serviceWorker.ready;
  return registration.pushManager.getSubscription();
}

// 권한 요청 → 구독 → 서버 등록. 이미 구독돼 있으면 서버에 다시 알려줍니다(멱등).
export async function enablePush({ baseUrl, token }) {
  const support = pushSupport();
  if (!support.ok) throw new Error(support.reason);
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("알림이 허용되지 않았습니다. 휴대폰 설정 → 앱/사이트 알림에서 허용해주세요.");
  const registration = await navigator.serviceWorker.ready;
  const { publicKey } = await fetchPushKey({ baseUrl, token });
  let subscription = await registration.pushManager.getSubscription();
  // 서버 키가 바뀌었으면 다시 구독합니다.
  const currentKey = subscription?.options?.applicationServerKey;
  if (subscription && currentKey) {
    const current = new Uint8Array(currentKey);
    const expected = keyBytes(publicKey);
    if (current.length !== expected.length || current.some((byte, index) => byte !== expected[index])) {
      await subscription.unsubscribe();
      subscription = null;
    }
  }
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  }
  await registerPush({ baseUrl, token, subscription: subscription.toJSON(), device: deviceLabel() });
  return subscription;
}

export async function disablePush({ baseUrl, token }) {
  const subscription = await currentPushSubscription();
  if (!subscription) return;
  try {
    await unregisterPush({ baseUrl, token, endpoint: subscription.endpoint });
  } finally {
    await subscription.unsubscribe();
  }
}

export async function testPush({ baseUrl, token }) {
  const subscription = await currentPushSubscription();
  if (!subscription) throw new Error("이 기기는 아직 푸시를 켜지 않았습니다.");
  return sendTestPush({ baseUrl, token, endpoint: subscription.endpoint });
}
