// Signing in, first-time setup, and settings.

import { h, icon, press, toast } from "./dom.js";
import { header } from "./views.js";

export const isApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const isInstalled = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
export const canPush = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

const field = (label, attrs) => h("label", { class: "field" }, h("span", null, label), h("input", { autocapitalize: "off", spellcheck: "false", ...attrs }));

/** A form that shows what went wrong next to the button instead of losing what was typed. */
function form(fields, button, submit) {
  const error = h("p", { class: "error", role: "alert" });
  const go = h("button", { class: "btn main wide", type: "submit" }, button);
  return h("form", {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      if (go.getAttribute("aria-busy") === "true") return;
      error.textContent = "";
      const data = Object.fromEntries(new FormData(e.currentTarget));
      go.setAttribute("aria-busy", "true");
      try {
        await submit(data);
      } catch (err) {
        error.textContent = err.message;
      } finally {
        go.removeAttribute("aria-busy");
      }
    },
  }, fields, error, go);
}

const refuse = (text) => { throw new Error(text); };

export function claimView(act, code) {
  return h("main", { id: "main", class: "page narrow" }, header("เริ่มใช้งาน"),
    h("h1", null, "ตั้งรหัสผ่านของคุณ"),
    h("p", { class: "lead" }, "แอปนี้มีเจ้าของคนเดียว ใช้รหัสนี้เข้าจากมือถือหรือคอมเครื่องอื่น"),
    form([
      code ? h("input", { type: "hidden", name: "code", value: code }) : field("รหัสตั้งค่า", { name: "code", autocomplete: "one-time-code", required: true }),
      field("รหัสผ่านใหม่ อย่างน้อย 8 ตัว", { name: "passcode", type: "password", autocomplete: "new-password", minlength: "8", required: true }),
      field("พิมพ์รหัสผ่านอีกครั้ง", { name: "again", type: "password", autocomplete: "new-password", required: true }),
    ], "ตั้งรหัสผ่าน", async (d) => {
      if (!d.code.trim()) refuse("ใส่รหัสตั้งค่าก่อน");
      if (d.passcode.length < 8) refuse("รหัสผ่านต้องยาวอย่างน้อย 8 ตัว");
      if (d.passcode !== d.again) refuse("รหัสผ่านสองช่องไม่ตรงกัน");
      await act.claim(d.code.trim(), d.passcode);
    }));
}

export function loginView(act) {
  return h("main", { id: "main", class: "page narrow" }, header("เข้าสู่ระบบ"),
    h("h1", null, "ยินดีต้อนรับกลับ"),
    form([field("รหัสผ่าน", { name: "passcode", type: "password", autocomplete: "current-password", required: true })], "เข้าสู่ระบบ",
      async (d) => {
        if (!d.passcode) refuse("ใส่รหัสผ่านก่อน");
        await act.login(d.passcode);
      }));
}

export function troubleView(message, retry) {
  return h("main", { id: "main", class: "page narrow" }, header(""), h("h1", null, "เปิดไม่สำเร็จ"), h("p", { class: "lead" }, message),
    h("p", { class: "stack" }, h("button", { class: "btn main wide", type: "button", onclick: press(retry) }, "ลองใหม่")));
}

// ------------------------------------------------------------------ connecting WHOOP

function copyRow(label, value) {
  return h("div", { class: "copy" }, h("span", null, label), h("code", null, value),
    h("button", {
      type: "button", "aria-label": `คัดลอก${label}`,
      onclick: async () => {
        try { await navigator.clipboard.writeText(value); toast("คัดลอกแล้ว"); } catch { toast("คัดลอกไม่ได้ กดค้างที่ข้อความเพื่อคัดลอกเอง"); }
      },
    }, "คัดลอก"));
}

export function setupView(setup, data, act) {
  const keys = setup.clientId && setup.hasSecret;
  const connected = setup.whoop === "connected";
  const step = (done, open, title, ...body) => h("li", { class: done ? "done" : open ? "" : "later" }, h("h2", null, title), (open || done) && body);
  const privacy = new URL("privacy.html", location.href.split("#")[0]).href;

  const keyForm = form([
    field("Client ID", { name: "client_id", autocomplete: "off", required: true }),
    field("Client Secret", { name: "client_secret", type: "password", autocomplete: "off", required: true }),
  ], "บันทึกรหัส", async (d) => {
    if (!d.client_id.trim() || !d.client_secret.trim()) refuse("ใส่ให้ครบทั้งสองช่อง");
    await act.saveKeys(d.client_id.trim(), d.client_secret.trim());
  });

  return h("main", { id: "main", class: "page narrow" }, header("ตั้งค่าครั้งแรก"),
    h("h1", null, "เชื่อม WHOOP"),
    h("p", { class: "lead" }, "ทำครั้งเดียว จากนั้นข้อมูลจะเข้ามาเองทุกครั้งที่ WHOOP คิดผลเสร็จ"),
    h("ol", { class: "steps section" },
      step(keys, true, "สร้างแอปในหน้านักพัฒนาของ WHOOP",
        keys && connected ? h("p", { class: "quiet" }, `ใช้ Client ID ลงท้าย ${setup.clientId.slice(1)}`) : [
          h("p", null, "ล็อกอินด้วยบัญชี WHOOP เดิม แล้วกดสร้างแอป (Create App) ถ้าถูกถามให้สร้างทีม ตั้งชื่ออะไรก็ได้ ช่อง Contacts ใส่อีเมลของคุณ และติ๊ก scope 4 ข้อ: recovery, cycles, sleep, workout"),
          h("p", { class: "stack" }, h("a", { class: "btn wide", href: "https://developer-dashboard.whoop.com/", target: "_blank", rel: "noopener" }, "เปิดหน้านักพัฒนา WHOOP")),
          h("p", { class: "stack" }, "คัดลอกค่าพวกนี้ไปวางในช่องชื่อเดียวกัน"),
          copyRow("App Name", "Cheepjorn"), copyRow("Privacy Policy", privacy), copyRow("Redirect URL", setup.redirectUrl), copyRow("Webhook URL", setup.webhookUrl),
          h("p", { class: "stack" }, "กดสร้างแล้ว WHOOP จะให้รหัสสองตัว นำมาวางที่นี่ (อย่าส่งรหัสนี้ในแชท)"), keyForm,
        ]),
      step(connected, keys, "อนุญาตให้อ่านข้อมูล",
        connected ? h("p", { class: "quiet" }, data.whoop.ready ? `ได้ข้อมูลย้อนหลังแล้ว ${data.series.filter((d) => d.recovery !== null || d.sleepH !== null).length} วัน` : "กำลังดึงข้อมูลย้อนหลัง 6 เดือน")
          : [h("p", null, "กดปุ่มนี้ แล้วกดอนุญาตในหน้าของ WHOOP แอปอ่านได้อย่างเดียว แก้อะไรใน WHOOP ไม่ได้"),
            h("p", { class: "stack" }, h("button", { class: "btn main wide", type: "button", onclick: press(act.connect) }, "เชื่อมบัญชี WHOOP"))]),
      step(setup.devices > 0, connected, "เปิดแจ้งเตือนบนมือถือ", pushBlock(setup, act))),
    connected && h("a", { class: "btn main wide", href: "#/" }, "ไปที่สรุปวันนี้"));
}

function pushBlock(setup, act) {
  if (isApple && !isInstalled()) {
    return [h("p", null, "บน iPhone ต้องติดตั้งแอปก่อน แจ้งเตือนจึงจะทำงาน"),
      h("ol", { class: "howto" }, h("li", null, "เปิดหน้านี้ใน Safari แล้วกดปุ่มแชร์"), h("li", null, "เลือก เพิ่มไปยังหน้าจอโฮม"), h("li", null, "เปิดชีพจรจากหน้าจอโฮม ใส่รหัสผ่านอีกครั้ง แล้วกลับมาที่ตั้งค่าเพื่อเปิดแจ้งเตือน"))];
  }
  if (!canPush()) return h("p", null, "เบราว์เซอร์นี้ไม่รองรับแจ้งเตือน ลองเปิดด้วย Chrome หรือ Edge รุ่นล่าสุด");
  if (setup.devices > 0 && act.pushIsOn()) {
    return [h("p", { class: "quiet" }, "เครื่องนี้เปิดแจ้งเตือนแล้ว"), h("p", { class: "stack" }, h("button", { class: "btn wide", type: "button", onclick: press(act.testPush) }, "ลองส่งแจ้งเตือน"))];
  }
  return [h("p", null, "สรุปทุกเช้า และเตือนทันทีเมื่อค่าผิดจากปกติของคุณ"),
    h("p", { class: "stack" }, h("button", { class: "btn main wide", type: "button", onclick: press(act.enablePush) }, "เปิดแจ้งเตือน"))];
}

// ------------------------------------------------------------------ settings

/** A small dialog. Resolves with the typed passcode (or true), or null when cancelled. */
function ask({ title, text, action, passcode }) {
  return new Promise((done) => {
    const input = passcode && field("รหัสผ่านของคุณ", { name: "passcode", type: "password", autocomplete: "current-password" });
    const box = h("dialog", { "aria-label": title, onclose: () => { box.remove(); done(null); } },
      h("form", { method: "dialog", onsubmit: (e) => { e.preventDefault(); const v = passcode ? new FormData(e.currentTarget).get("passcode") : true; if (!v) return; done(v); box.close(); } },
        h("h2", null, title), h("p", { class: "stack" }, text), input,
        h("div", { class: "stack" }, h("button", { class: "btn danger wide", type: "submit" }, action), h("button", { class: "btn wide", type: "button", onclick: () => box.close() }, "ยกเลิก"))));
    document.body.append(box);
    box.showModal();
  });
}

const KINDS = [
  ["alert", "เตือนเมื่อค่าผิดปกติ", "เรื่องฉุกเฉินจะเตือนเสมอ แม้ปิดข้อนี้"], ["daily", "สรุปทุกเช้า", "ส่งทันทีที่ WHOOP คิดผลการนอนเสร็จ"],
  ["weekly", "สรุปรายสัปดาห์", "ทุกวันจันทร์ หลัง 9 โมงเช้าและคุณตื่นแล้ว"], ["monthly", "ภาพรวมรายเดือน", "ทุกวันที่ 1 หลัง 10 โมงเช้าและคุณตื่นแล้ว"],
];

export function settingsView(setup, data, act) {
  const status = { connected: "เชื่อมอยู่", reauth: "ต้องเชื่อมใหม่", none: "ยังไม่ได้เชื่อม", demo: "ยังไม่ได้ต่อระบบจริง" }[setup.whoop];
  const checked = [data.whoop.lastSync, data.whoop.lastCycle].filter(Boolean).map((t) => Date.parse(t));
  const synced = checked.length > 0 && new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(Math.max(...checked)));
  const toggle = (name, label, note, checked, onchange, disabled) => h("label", { class: "switch" }, h("span", null, label, h("small", null, note)),
    h("input", {
      type: "checkbox", role: "switch", name, checked, disabled,
      onchange: async (e) => {
        const box = e.currentTarget;
        try { await onchange(box.checked); } catch (err) { box.checked = !box.checked; toast(err.message); }
      },
    }));

  return h("main", { id: "main", class: "page narrow" }, header("ตั้งค่า"), h("h1", null, "ตั้งค่า"),
    h("section", { class: "section" }, h("h2", null, "WHOOP"),
      h("p", null, status, synced && h("span", { class: "quiet" }, ` อัปเดตล่าสุด ${synced} น.`)),
      setup.whoop === "connected"
        ? h("div", { class: "stack" },
          h("button", { class: "btn wide", type: "button", onclick: press(act.sync) }, "ดึงข้อมูลตอนนี้"),
          h("button", {
            class: "link", type: "button",
            onclick: press(async () => await ask({ title: "ยกเลิกการเชื่อม WHOOP", text: "จะไม่มีข้อมูลใหม่เข้ามาอีก ข้อมูลเดิมยังอยู่ และเชื่อมใหม่ได้ทุกเมื่อ", action: "ยกเลิกการเชื่อม" }) && act.disconnect()),
          }, "ยกเลิกการเชื่อม"))
        : setup.whoop === "reauth"
        ? h("p", { class: "stack" }, h("button", { class: "btn main wide", type: "button", onclick: press(act.connect) }, "เชื่อม WHOOP อีกครั้ง"))
        : setup.whoop === "none" && h("p", { class: "stack" }, h("a", { class: "btn main wide", href: "#/setup" }, "เชื่อม WHOOP"))),

    h("section", { class: "section" }, h("h2", null, "แจ้งเตือน"),
      isApple && !isInstalled() ? pushBlock(setup, act) : [
        toggle("push", "เปิดบนเครื่องนี้", canPush() ? "แต่ละเครื่องเปิดแยกกัน" : "เบราว์เซอร์นี้ไม่รองรับ", act.pushIsOn(), (on) => (on ? act.enablePush() : act.disablePush()), !canPush()),
        KINDS.map(([k, label, note]) => toggle(k, label, note, setup.settings[k], (on) => act.saveSettings({ [k]: on }))),
        act.pushIsOn() && h("p", { class: "stack" }, h("button", { class: "btn wide", type: "button", onclick: press(act.testPush) }, "ลองส่งแจ้งเตือน")),
      ]),

    h("section", { class: "section" }, h("h2", null, "เกณฑ์ที่ใช้เตือน"),
      h("ul", { class: "plain" },
        h("li", null, "ชีพจรขณะพัก HRV การหายใจ และอุณหภูมิผิว เทียบกับช่วงปกติ 30 วันของคุณเอง ไม่ได้เทียบกับคนอื่น"),
        h("li", null, "ค่าเดียวต้องผิดปกติ 2 วันติด หรือห่างมาก หรือมีค่าอื่นผิดปกติพร้อมกัน จึงจะเตือน"),
        h("li", null, "ออกซิเจนในเลือดทั่วไปอยู่ที่ 95–100% ถ้า 92% หรือต่ำกว่าจะเตือน 88% หรือต่ำกว่าถือว่าฉุกเฉิน ตามคำแนะนำของ ", source("https://my.clevelandclinic.org/health/diagnostics/pulse-oximetry", "Cleveland Clinic")),
        h("li", null, "ชีพจรขณะพัก 100 ขึ้นไปถือว่าสูง เกณฑ์ผู้ใหญ่ทั่วไปคือ 60–100 ตาม ", source("https://www.mayoclinic.org/healthy-lifestyle/fitness/expert-answers/heart-rate/faq-20057979", "Mayo Clinic")),
        h("li", null, "ผู้ใหญ่ควรนอนอย่างน้อย 7 ชั่วโมง ตาม ", source("https://pmc.ncbi.nlm.nih.gov/articles/PMC4434546/", "AASM และ Sleep Research Society"))),
      h("p", { class: "stack quiet small" }, "ชีพจรช่วยสังเกต ไม่ใช่เครื่องมือแพทย์และไม่ได้วินิจฉัยโรค WHOOP ไม่ส่งชีพจรสด ECG และความดันออกมา จึงต้องดูในแอป WHOOP เอง ถ้าเจ็บหน้าอก หน้ามืด หรือหายใจไม่ทัน โทร 1669 ทันที")),

    h("section", { class: "section" }, h("h2", null, "ข้อมูลของคุณ"),
      h("p", null, "เก็บอยู่ในฐานข้อมูลของคุณเอง ไม่มีบริษัทอื่นมาคั่นกลาง ", source("privacy.html", "อ่านนโยบายความเป็นส่วนตัว")),
      h("div", { class: "stack" },
        h("button", { class: "btn wide", type: "button", onclick: press(act.exportData) }, "ดาวน์โหลดข้อมูลทั้งหมด"),
        h("button", {
          class: "link", type: "button",
          onclick: press(async () => {
            const pass = await ask({ title: "ลบข้อมูลสุขภาพทั้งหมด", text: "ลบข้อมูลและรายงานทั้งหมดในชีพจร และยกเลิกการเชื่อม WHOOP กู้คืนไม่ได้ ข้อมูลในแอป WHOOP ยังอยู่ครบ", action: "ลบทั้งหมด", passcode: true });
            if (pass) await act.wipe(pass);
          }),
        }, "ลบข้อมูลทั้งหมด"),
        h("button", { class: "link", type: "button", onclick: press(act.logout) }, "ออกจากระบบ"))));
}

const source = (href, text) => h("a", { href, target: "_blank", rel: "noopener" }, text);
