// Walks through the app in a real browser, the way the owner will: first visit, setup, WHOOP consent,
// every screen, notifications, offline, sign out, sign in.
// Run: node tests/e2e/run.mjs   (needs Google Chrome and playwright-core)

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(process.env.TOOLS ? `${process.env.TOOLS}/x.js` : import.meta.url);
const { chromium } = require("playwright-core");
const ROOT = new URL("../../", import.meta.url).pathname, SHOTS = process.env.SHOTS ?? "/tmp/shots", APP = "http://localhost:8787/app/";
mkdirSync(SHOTS, { recursive: true });

async function serve(env = {}) {
  const p = spawn("deno", ["run", "-A", ROOT + "tests/e2e/server.ts"], { env: { ...process.env, ...env, NO_COLOR: "1" } });
  await new Promise((done, fail) => {
    p.stdout.on("data", (d) => { if (String(d).includes("ready")) done(); else process.stdout.write(`   [server] ${d}`); });
    p.stderr.on("data", (d) => /error/i.test(d) && process.stderr.write(d));
    p.on("exit", (c) => fail(new Error(`server stopped: ${c}`)));
  });
  const info = async () => (await fetch("http://localhost:8787/__test/info")).json();
  return { info, stop: async () => { p.removeAllListeners("exit"); await fetch("http://localhost:8787/__test/quit").catch(() => {}); await new Promise((r) => p.on("exit", r)); } };
}

const step = async (name, fn) => { await fn(); console.log("✓", name); };
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });

/** A phone-sized page that fails the run on any script error or blocked resource. */
async function openPage(ctxOptions = {}, phone) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, locale: "th-TH", timezoneId: "Asia/Bangkok", ...ctxOptions });
  await ctx.grantPermissions(["notifications", "clipboard-read", "clipboard-write"], { origin: "http://localhost:8787" });
  const page = await ctx.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(`error: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`console: ${m.text()} ${m.location().url}`));
  if (phone) {
    // Chrome in a test has no line to Google's push service, so hand it the stand-in phone's address.
    await page.addInitScript((sub) => {
      let current = null;
      const make = () => ({ endpoint: sub.endpoint, toJSON: () => ({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }), unsubscribe: async () => { current = null; return true; } });
      PushManager.prototype.subscribe = async function (o) {
        if (!o.userVisibleOnly || new Uint8Array(o.applicationServerKey).length !== 65) throw new Error("bad subscribe options");
        return (current = make());
      };
      PushManager.prototype.getSubscription = async () => current;
      Notification.requestPermission = async () => "granted";
    }, phone);
  }
  return { ctx, page, problems };
}
const shot = (page, name, full = true) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: full });
const noOverflow = async (page) => {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(wide <= 0, `page is ${wide}px wider than the screen at ${page.url()}`);
};

try {
  let server = await serve();
  const info = await server.info();
  const { page, problems, ctx } = await openPage({}, info.phone);

  await step("first visit: sets a passcode with the one-time link, and explains mistakes", async () => {
    await page.goto(`${APP}#setup=${info.code}`);
    await page.getByRole("heading", { name: "ตั้งรหัสผ่านของคุณ" }).waitFor();
    assert.ok(!page.url().includes(info.code), "the code leaves the address bar");
    await page.getByLabel("รหัสผ่านใหม่ อย่างน้อย 8 ตัว").fill("สั้น");
    await page.getByRole("button", { name: "ตั้งรหัสผ่าน" }).click();
    await page.getByText("รหัสผ่านต้องยาวอย่างน้อย 8 ตัว").waitFor();
    await page.getByLabel("รหัสผ่านใหม่ อย่างน้อย 8 ตัว").fill("ชีพจรของฉัน 99");
    await page.getByLabel("พิมพ์รหัสผ่านอีกครั้ง").fill("ไม่ตรงกันเลย");
    await page.getByRole("button", { name: "ตั้งรหัสผ่าน" }).click();
    await page.getByText("รหัสผ่านสองช่องไม่ตรงกัน").waitFor();
    await shot(page, "01-claim");
    await page.getByLabel("พิมพ์รหัสผ่านอีกครั้ง").fill("ชีพจรของฉัน 99");
    await page.getByRole("button", { name: "ตั้งรหัสผ่าน" }).click();
    await page.getByRole("heading", { name: "เชื่อม WHOOP", exact: true }).waitFor();
  });

  await step("setup: copies the right addresses and saves the keys", async () => {
    await noOverflow(page);
    await shot(page, "02-setup");
    await page.getByRole("button", { name: "คัดลอกRedirect URL" }).click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "http://localhost:8787/functions/v1/cheepjorn/oauth/callback");
    await page.getByRole("button", { name: "บันทึกรหัส" }).click();
    await page.getByText("ใส่ให้ครบทั้งสองช่อง").waitFor();
    await page.getByLabel("Client ID").fill(info.clientId);
    await page.getByLabel("Client Secret").fill(info.clientSecret);
    await page.getByRole("button", { name: "บันทึกรหัส" }).click();
    await page.getByRole("button", { name: "เชื่อมบัญชี WHOOP" }).waitFor();
  });

  await step("consent: goes to WHOOP and back, history loads by itself", async () => {
    await fetch("http://localhost:8787/__test/slow?ms=60");
    await page.getByRole("button", { name: "เชื่อมบัญชี WHOOP" }).click();
    await page.getByText("เชื่อม WHOOP สำเร็จ").waitFor();
    await page.getByText(/ได้ข้อมูลย้อนหลังแล้ว 120 วัน/).waitFor({ timeout: 20_000 });
    await fetch("http://localhost:8787/__test/slow?ms=0");
  });

  await step("notifications: switched on, and a test message arrives", async () => {
    await page.getByRole("button", { name: "เปิดแจ้งเตือน" }).click();
    await page.getByText("เครื่องนี้เปิดแจ้งเตือนแล้ว").waitFor();
    assert.deepEqual((await server.info()).received.map((r) => r.title), ["แจ้งเตือนใช้งานได้แล้ว"]);
    await shot(page, "03-setup-done");
  });

  await step("today: verdict, three-week strip, vitals", async () => {
    await page.getByRole("link", { name: "ไปที่สรุปวันนี้" }).click();
    await page.getByRole("heading", { level: 1, name: /วันนี้/ }).waitFor();
    assert.equal(await page.locator(".vital").count(), 6);
    assert.equal(await page.locator(".bars button").count(), 21);
    await noOverflow(page);
    await shot(page, "04-today");
    await page.locator(".bars button").nth(3).click();
    await page.getByText(/^ฟื้นตัว (จ|อ|พ|ศ|ส)/).first().waitFor();
  });

  await step("trends: spans, reading a day, table", async () => {
    await page.getByRole("link", { name: "แนวโน้ม" }).click();
    await page.locator(".chart svg").nth(8).waitFor(); // drawn once their width is known
    assert.equal(await page.locator(".chart svg").count(), 9);
    await noOverflow(page);
    await shot(page, "05-trends-30");
    const plot = page.locator(".plot").nth(2);
    await plot.focus();
    await page.keyboard.press("ArrowLeft");
    await page.locator(".tip:visible").waitFor();
    await page.getByRole("button", { name: "3 เดือน" }).click();
    await page.locator(".plot").nth(1).scrollIntoViewIfNeeded();
    const box = await page.locator(".plot").nth(1).boundingBox();
    await page.mouse.move(box.x + box.width * 0.6, box.y + 40);
    await page.getByText("เฉลี่ย 7 วัน").waitFor();
    await shot(page, "06-trends-90");
    await page.getByRole("button", { name: "ตาราง" }).click();
    assert.equal(await page.locator("tbody tr").count(), 90);
    await noOverflow(page);
    await shot(page, "07-table", false);
  });

  await step("reports: filter, open weekly and monthly", async () => {
    await page.getByRole("link", { name: "รายงาน", exact: true }).click();
    await shot(page, "08-reports");
    await page.getByRole("button", { name: "รายสัปดาห์" }).click();
    await page.getByRole("link", { name: /สรุปสัปดาห์/ }).click();
    await page.getByRole("heading", { level: 1, name: /สรุปสัปดาห์ 21–27 ธ.ค./ }).waitFor();
    await page.getByText("เรื่องเดียวที่ควรทำสัปดาห์นี้").waitFor();
    await noOverflow(page);
    await shot(page, "09-weekly");
    await page.getByRole("link", { name: "รายงานทั้งหมด" }).click();
    await page.getByRole("button", { name: "รายเดือน" }).click();
    await page.getByRole("link", { name: /ภาพรวมเดือน/ }).click();
    await page.getByText("เป้าเดือนนี้").waitFor();
    await shot(page, "10-monthly");
    await page.goBack();
    await page.getByRole("button", { name: "แจ้งเตือน", exact: true }).click();
    await page.getByText("ไม่มีแจ้งเตือน แปลว่ายังไม่พบสิ่งผิดปกติ").waitFor();
  });

  await step("settings: switches are saved, data downloads, wrong passcode can't wipe", async () => {
    await page.getByRole("link", { name: "ตั้งค่า" }).click();
    await page.getByRole("switch", { name: /สรุปรายสัปดาห์/ }).click();
    await noOverflow(page);
    await shot(page, "11-settings");
    await page.reload();
    await page.getByRole("switch", { name: /สรุปรายสัปดาห์/ }).waitFor();
    assert.equal(await page.getByRole("switch", { name: /สรุปรายสัปดาห์/ }).isChecked(), false);
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "ดาวน์โหลดข้อมูลทั้งหมด" }).click()]);
    assert.equal(file.suggestedFilename(), "cheepjorn-2026-12-31.json");
    await page.getByRole("button", { name: "ลบข้อมูลทั้งหมด" }).click();
    await page.getByRole("dialog").getByLabel("รหัสผ่านของคุณ").fill("เดาสุ่ม 1234");
    await shot(page, "12-wipe", false);
    await page.getByRole("dialog").getByRole("button", { name: "ลบทั้งหมด" }).click();
    await page.getByText("รหัสผ่านไม่ถูกต้อง").waitFor();
  });
  assert.deepEqual(problems.filter((p) => !p.includes("401")), [], "no script errors so far");
  problems.length = 0;

  await step("offline: opens with the last data and says so", async () => {
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.goto(APP);
    await page.getByRole("heading", { level: 1, name: /วันนี้/ }).waitFor();
    await page.waitForTimeout(400);
    await ctx.setOffline(true);
    await page.reload();
    await page.getByText("ออฟไลน์อยู่ นี่คือข้อมูลล่าสุดที่บันทึกไว้").waitFor();
    await ctx.setOffline(false);
    await page.reload();
    await page.getByRole("heading", { level: 1, name: /วันนี้/ }).waitFor();
  });

  await step("background: a push message becomes a notification that opens the right page", async () => {
    const worker = ctx.serviceWorkers()[0];
    await worker.evaluate(() => self.dispatchEvent(new PushEvent("push", { data: JSON.stringify({ title: "ทดสอบ", body: "เนื้อความ", tag: "t", open: "#/reports" }) })));
    await page.waitForTimeout(300);
    const list = await worker.evaluate(async () => (await self.registration.getNotifications()).map((n) => ({ title: n.title, body: n.body, open: n.data.open })));
    assert.deepEqual(list, [{ title: "ทดสอบ", body: "เนื้อความ", open: "#/reports" }]);
    await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { open: "#/reports" } })));
    await page.getByRole("heading", { name: "รายงานและแจ้งเตือน" }).waitFor();
  });

  await step("sign out, wrong passcode, sign in again", async () => {
    await page.getByRole("link", { name: "ตั้งค่า" }).click();
    await page.getByRole("button", { name: "ออกจากระบบ" }).click();
    await page.getByRole("heading", { name: "ยินดีต้อนรับกลับ" }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.length), 0, "nothing is left on the device");
    await page.getByLabel("รหัสผ่าน").fill("ผิดแน่นอน");
    await page.getByRole("button", { name: "เข้าสู่ระบบ" }).click();
    await page.getByText("รหัสผ่านไม่ถูกต้อง").waitFor();
    await shot(page, "13-login");
    await page.getByLabel("รหัสผ่าน").fill("ชีพจรของฉัน 99");
    await page.getByRole("button", { name: "เข้าสู่ระบบ" }).click();
    await page.getByRole("heading", { level: 1, name: /วันนี้/ }).waitFor();
  });

  await step("wide screen", async () => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(APP);
    await page.locator(".vital").first().waitFor();
    await noOverflow(page);
    await shot(page, "14-today-wide");
    await page.getByRole("link", { name: "แนวโน้ม" }).click();
    await page.locator(".chart").nth(8).waitFor();
    await page.waitForTimeout(200);
    await shot(page, "15-trends-wide");
  });
  await ctx.close();

  await step("sample mode: both mornings, on its own and inside another page", async () => {
    const s = await openPage();
    await s.page.goto(`${APP}?demo`);
    await s.page.getByText("ข้อมูลตัวอย่าง ยังไม่ใช่ของคุณ").waitFor();
    await shot(s.page, "18-demo");
    await s.page.getByRole("button", { name: "ดูเช้าที่มีแจ้งเตือน" }).click();
    await s.page.getByRole("heading", { level: 1, name: "วันนี้พักก่อน" }).waitFor();
    await shot(s.page, "19-demo-warning");
    await s.page.goto("http://localhost:8787/__test/frame");
    const f = s.page.frameLocator("iframe");
    await f.getByRole("link", { name: "แนวโน้ม" }).click();
    await f.getByRole("heading", { name: "แนวโน้มของคุณ" }).waitFor();
    await f.getByText("ข้อมูลตัวอย่าง ยังไม่ใช่ของคุณ").waitFor();
    await f.getByRole("link", { name: "รายงาน", exact: true }).click();
    await f.getByRole("link", { name: /สรุปสัปดาห์ 21–27/ }).click();
    await f.getByText("เรื่องเดียวที่ควรทำสัปดาห์นี้").first().waitFor();
    await f.getByRole("link", { name: "ตั้งค่า" }).click();
    await f.getByText("ยังไม่ได้ต่อระบบจริง").waitFor();
    assert.deepEqual(s.problems, []);
    await s.ctx.close();
  });
  await server.stop();

  server = await serve({ EPISODES: JSON.stringify([{ from: "2026-12-31", days: 1, rhr: 9, hrv: -0.5, resp: 2, temp: 1.2, spo2: 87 }]) });
  await step("a bad morning: urgent advice comes first, with a button to call 1669", async () => {
    const i = await server.info();
    const s = await openPage({ viewport: { width: 360, height: 740 } }, i.phone);
    await s.page.goto(`${APP}#setup=${i.code}`);
    await s.page.getByLabel("รหัสผ่านใหม่ อย่างน้อย 8 ตัว").fill("password 123");
    await s.page.getByLabel("พิมพ์รหัสผ่านอีกครั้ง").fill("password 123");
    await s.page.getByRole("button", { name: "ตั้งรหัสผ่าน" }).click();
    await s.page.getByLabel("Client ID").fill(i.clientId);
    await s.page.getByLabel("Client Secret").fill(i.clientSecret);
    await s.page.getByRole("button", { name: "บันทึกรหัส" }).click();
    await s.page.getByRole("button", { name: "เชื่อมบัญชี WHOOP" }).click();
    await s.page.getByText(/ได้ข้อมูลย้อนหลังแล้ว/).waitFor({ timeout: 20_000 });
    await s.page.goto(`${APP}#/`);
    await s.page.getByRole("heading", { level: 1, name: "เช้านี้ดูแลตัวเองก่อน" }).waitFor();
    assert.equal(await s.page.getByRole("link", { name: "โทร 1669" }).getAttribute("href"), "tel:1669");
    await noOverflow(s.page);
    await shot(s.page, "16-urgent");
    await s.page.getByRole("link", { name: "รายงาน", exact: false }).first().click();
    await s.page.getByRole("link", { name: /ออกซิเจนในเลือดเมื่อคืนต่ำมาก/ }).first().click();
    await shot(s.page, "17-alert");
    assert.deepEqual(s.problems, []);
    await s.ctx.close();
  });
  await server.stop();
  console.log("all browser checks passed");
} finally {
  await browser.close();
}
