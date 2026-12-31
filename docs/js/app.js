// Starts the app, decides which screen to show, and carries out what the buttons ask for.

import { claimView, loginView, settingsView, setupView, troubleView } from "./account.js";
import { cache, demo, demoScene, get, post, session } from "./api.js";
import { h, icon, toast } from "./dom.js";
import { messageView, reportsView, todayView, trendsView } from "./views.js";

const root = document.getElementById("app");
const state = { data: null, setup: null, push: null, setupCode: null };

// ------------------------------------------------------------------ screens

const TABS = [["#/", "today", "วันนี้"], ["#/trends", "trends", "แนวโน้ม"], ["#/reports", "reports", "รายงาน"], ["#/settings", "settings", "ตั้งค่า"]];

function nav(route) {
  const active = route.startsWith("#/m/") ? "#/reports" : route === "#/setup" ? "#/settings" : route;
  const unread = state.data?.messages.some((m) => !m.read_at && (m.level === "watch" || m.level === "urgent"));
  return h("nav", { class: "nav", "aria-label": "เมนูหลัก" }, h("ul", null, TABS.map(([href, name, label]) =>
    h("li", null, h("a", { href, "aria-current": href === active ? "page" : null }, icon(name), label,
      name === "reports" && unread && h("span", { class: "dot", role: "img", "aria-label": "มีเรื่องที่ยังไม่อ่าน" }))))));
}

let shown = null;
function show(view, route) {
  const moved = route !== shown;
  const y = moved ? 0 : scrollY;
  if (demo && route !== "#/" && route !== "#/settings") {
    // Sample numbers are labelled on every page that shows them. The first page has its own label.
    const label = h("p", { class: "notice demo" }, "ข้อมูลตัวอย่าง ยังไม่ใช่ของคุณ");
    const top = view.querySelector(".top");
    if (top) top.after(label);
    else view.prepend(label);
  }
  root.replaceChildren(view, ...(route ? [nav(route)] : []));
  scrollTo(0, y);
  if (moved && shown !== null) {
    // Tell screen readers that the page changed.
    const title = view.querySelector("h1");
    title?.setAttribute("tabindex", "-1");
    title?.focus({ preventScroll: true });
  }
  shown = route;
}

// The sample can be shown inside another page, where the address bar isn't ours. There the route lives in memory.
const framed = demo && top !== self;
let framedRoute = "#/";
const currentRoute = () => (framed ? framedRoute : location.hash.startsWith("#/") ? location.hash : "#/");
function go(route) {
  if (!framed) return void (location.hash = route);
  framedRoute = route;
  render();
}
if (framed) {
  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[href^='#/']");
    if (!a) return;
    e.preventDefault();
    go(a.getAttribute("href"));
  });
}

async function render() {
  const route = currentRoute();
  if (!state.data) return;
  if (route.startsWith("#/m/")) {
    const m = state.data.messages.find((x) => String(x.id) === route.slice(4));
    if (!m) return go("#/reports");
    show(messageView(m), route);
    if (!m.read_at) {
      m.read_at = new Date().toISOString();
      if (!demo) post("/messages/read", { id: m.id }).catch(() => {});
    }
    return;
  }
  if (route.startsWith("#/whoop/")) return void afterConsent(route.slice(8));
  if (route === "#/settings" || route === "#/setup") {
    state.setup ??= await get("/setup");
    if (currentRoute() !== route) return;
    show(route === "#/setup" && !demo ? setupView(state.setup, state.data, act) : settingsView(state.setup, state.data, act), route);
    return;
  }
  show({ "#/trends": trendsView, "#/reports": reportsView }[route]?.(state.data, act) ?? todayView(state.data, act), route);
}

const CONSENT = {
  connected: "เชื่อม WHOOP สำเร็จ", denied: "ยังไม่ได้กดอนุญาตที่หน้า WHOOP ลองใหม่ได้เลย", expired: "หน้านี้หมดอายุ กดเชื่อมใหม่อีกครั้ง",
  refused: "WHOOP ไม่ยอมรับรหัส เช็ก Client Secret แล้วบันทึกใหม่", unavailable: "WHOOP ยังไม่ตอบ รอสักครู่แล้วลองใหม่",
};
async function afterConsent(result) {
  toast(CONSENT[result] ?? CONSENT.expired);
  state.setup = null;
  history.replaceState(null, "", "#/setup");
  await refresh();
}

// ------------------------------------------------------------------ data

let timer = 0;
async function refresh() {
  clearTimeout(timer);
  try {
    state.data = await get("/dashboard");
    cache.set(state.data);
  } catch (err) {
    if (err.code === "signed_out") return void start();
    if (!state.data) return void show(troubleView(err.message, start), null);
    if (err.code === "offline") state.data = { ...state.data, offline: true };
    else toast(err.message);
  }
  await render().catch((err) => show(troubleView(err.message, refresh), null));
  if (demo) return;
  const waiting = state.data?.refreshing || (state.data?.whoop.status === "connected" && !state.data.whoop.ready);
  timer = setTimeout(() => document.visibilityState === "visible" && refreshQuietly(), waiting ? 4000 : 120_000);
}

/** Background updates must not wipe what someone is typing or reading. */
async function refreshQuietly() {
  const busy = document.activeElement?.matches("input") || document.querySelector("dialog[open]") || currentRoute().startsWith("#/m/");
  if (!busy && currentRoute() === "#/setup") state.setup = null;
  if (busy) timer = setTimeout(refreshQuietly, 10_000);
  else await refresh();
}

// ------------------------------------------------------------------ actions

const fromBase64Url = (t) => Uint8Array.from(atob(t.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function reloadSetup() {
  state.setup = await get("/setup");
  await refresh();
}

const act = {
  claim: async (code, passcode) => {
    const { token } = await post("/claim", { code, passcode, app_url: location.origin + location.pathname });
    session.set(token);
    state.setupCode = null;
    location.hash = "#/setup";
    await start();
  },
  login: async (passcode) => {
    session.set((await post("/login", { passcode })).token);
    await start();
  },
  logout: async () => {
    await act.disablePush().catch(() => {});
    await post("/logout").catch(() => {});
    session.clear();
    state.data = state.setup = null;
    go("#/");
    await start();
  },
  saveKeys: async (client_id, client_secret) => {
    await post("/whoop/keys", { client_id, client_secret });
    toast("บันทึกรหัสแล้ว");
    await reloadSetup();
  },
  connect: async () => {
    location.href = (await post("/whoop/connect")).url;
  },
  disconnect: async () => {
    await post("/whoop/disconnect");
    toast("ยกเลิกการเชื่อมแล้ว");
    await reloadSetup();
  },
  sync: async () => {
    await post("/whoop/sync");
    toast("ข้อมูลเป็นล่าสุดแล้ว");
    await refresh();
  },
  saveSettings: async (change) => {
    state.setup.settings = await post("/settings", change);
  },
  readAll: async () => {
    await post("/messages/read");
    await refresh();
  },
  exportData: async () => {
    const file = new Blob([JSON.stringify(await get("/export"), null, 1)], { type: "application/json" });
    const link = h("a", { href: URL.createObjectURL(file), download: `cheepjorn-${state.data.today}.json` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  },
  wipe: async (passcode) => {
    await post("/wipe", { passcode });
    toast("ลบข้อมูลทั้งหมดแล้ว");
    await reloadSetup();
  },
  demoScene: () => demoScene.name,
  swapDemo: async () => {
    demoScene.swap();
    scrollTo(0, 0);
    await refresh();
  },
  pushIsOn: () => state.push !== null,
  enablePush: async () => {
    if (demo) await get("/push");
    const registration = await navigator.serviceWorker.ready;
    if ((await Notification.requestPermission()) !== "granted") throw new Error("ยังไม่ได้อนุญาต เปิดสิทธิ์แจ้งเตือนของแอปนี้ในตั้งค่าเครื่องก่อน");
    const sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromBase64Url(state.setup.pushKey) });
    const { endpoint, keys } = sub.toJSON();
    await post("/push/subscribe", { endpoint, p256dh: keys.p256dh, auth: keys.auth });
    state.push = sub;
    await post("/push/test");
    await reloadSetup();
  },
  disablePush: async () => {
    if (!state.push) return;
    await post("/push/unsubscribe", { endpoint: state.push.endpoint });
    await state.push.unsubscribe();
    state.push = null;
    if (session.get()) await reloadSetup();
  },
  testPush: async () => {
    await post("/push/test");
    toast("ส่งแล้ว ดูที่แถบแจ้งเตือน");
  },
};

// ------------------------------------------------------------------ start

async function start() {
  if (demo) return refresh();
  if (!session.get()) {
    try {
      const { claimed } = await get("/status");
      show(claimed ? loginView(act) : claimView(act, state.setupCode), null);
    } catch (err) {
      show(troubleView(err.message, start), null);
    }
    return;
  }
  state.data ??= cache.get();
  if (state.data) await render().catch(() => {});
  await refresh();
}

// The one-time setup link looks like …/#setup=CODE. Take the code and clear it from the address bar.
const given = /^#setup=([\w-]{12,})$/.exec(location.hash);
if (given) {
  state.setupCode = given[1];
  history.replaceState(null, "", location.pathname);
}

addEventListener("hashchange", () => render().catch((err) => toast(err.message)));
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && !demo && state.data && refreshQuietly());
addEventListener("online", () => state.data && refreshQuietly());

if ("serviceWorker" in navigator && !demo) {
  navigator.serviceWorker.register("sw.js").then(async (r) => {
    state.push = (await r.pushManager?.getSubscription()) ?? null;
  }).catch(() => {});
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (typeof e.data?.open === "string" && e.data.open.startsWith("#/")) {
      location.hash = e.data.open;
      refresh();
    }
  });
}
// Signed-in screens are never shown inside someone else's page.
if (!demo && top !== self) root.replaceChildren(h("p", { class: "loading" }, "เปิดชีพจรในหน้าต่างของตัวเอง"));
else start();
