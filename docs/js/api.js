// Talks to the app's own server and remembers the sign-in on this device.

import { API } from "./config.js";

const KEY = "cheepjorn.session";
const LAST = "cheepjorn.last";

// Storage can be blocked (private browsing); the app still works, it just asks to sign in again.
const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* not remembered */ } };

export const demo = !API || new URLSearchParams(location.search).has("demo");
export const session = {
  get: () => read(KEY),
  set: (t) => write(KEY, t),
  clear: () => { write(KEY, null); write(LAST, null); },
};

export class ApiError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

let samples = null;
export const demoScene = { name: "usual", swap() { this.name = this.name === "usual" ? "warning" : "usual"; } };
async function demoCall(path) {
  if (path === "/dashboard") {
    samples ??= globalThis.CHEEPJORN_DEMO ?? await (await fetch("demo.json")).json();
    return samples[demoScene.name];
  }
  if (path === "/setup") {
    return { redirectUrl: "", webhookUrl: "", clientId: null, hasSecret: false, whoop: "demo", pushKey: null, devices: 0,
      settings: { alert: true, daily: true, weekly: true, monthly: true } };
  }
  throw new ApiError("demo", "นี่คือตัวอย่าง ปุ่มนี้จะใช้ได้เมื่อต่อระบบจริงแล้ว", 0);
}

export async function call(method, path, body) {
  if (demo) return demoCall(path);
  const headers = {};
  if (session.get()) headers.Authorization = `Bearer ${session.get()}`;
  let res;
  try {
    res = await fetch(API + path, { method, headers, ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}) });
  } catch {
    throw new ApiError("offline", "ต่ออินเทอร์เน็ตไม่ได้ เช็กสัญญาณแล้วลองใหม่", 0);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && data.error === "signed_out") session.clear();
    throw new ApiError(data.error ?? "server", data.message ?? "ระบบขัดข้อง ลองใหม่อีกครั้ง", res.status);
  }
  return data;
}

export const get = (path) => call("GET", path);
export const post = (path, body) => call("POST", path, body);

/** The last screenful of data, so the app opens at once and still works offline. */
export const cache = {
  get: () => { try { return demo ? null : JSON.parse(read(LAST)); } catch { return null; } },
  set: (d) => demo || write(LAST, JSON.stringify(d)),
};
