// What each screen looks like. Views only read data and build elements; actions are passed in.

import { chart, pulse, rangeStrip, ZONE_NAME, zoneOf } from "./charts.js";
import { h, icon, press } from "./dom.js";
import { clock, dayDate, duration, num, shortDate, sport } from "./format.js";

const callButton = () => h("a", { class: "btn call wide", href: "tel:1669" }, icon("phone"), "โทร 1669");

export const header = (text) => h("header", { class: "top" }, h("span", { class: "brand" }, "ชีพจร"), h("span", { class: "quiet" }, text));

// ------------------------------------------------------------------ today

const STATES = { normal: "อยู่ในช่วงปกติ", edge: "ต่ำกว่าเกณฑ์เล็กน้อย", watch: "ผิดจากปกติ", high: "ผิดจากปกติมาก", learning: "กำลังเรียนรู้ค่าปกติ", missing: "ไม่มีข้อมูล" };

function stateText(v) {
  if (v.state !== "watch" && v.state !== "high") return STATES[v.state];
  const above = v.value > v.range.middle;
  return `${above ? "สูงกว่าปกติ" : "ต่ำกว่าปกติ"}${v.state === "high" ? "มาก" : ""}`;
}

function vital(v) {
  const flagged = v.state === "watch" || v.state === "high";
  const usual = v.key === "spo2" ? "เกณฑ์ทั่วไป 95–100%" : v.range && `ช่วงของคุณ ${num(v.range.low, v.digits)}–${num(v.range.high, v.digits)}`;
  return h("li", { class: `vital ${v.state}` },
    h("div", { class: "vital-row" }, h("span", null, v.label),
      h("b", null, num(v.value, v.digits), v.value !== null && h("small", null, ` ${v.unit}`))),
    v.value !== null && v.range && rangeStrip(v),
    h("div", { class: "state" }, h("em", null, flagged && icon("alert"), stateText(v)), v.value !== null && usual && h("span", null, usual)));
}

function sleepRow(sleep) {
  const need = sleep.needMs || 0;
  return h("li", { class: "vital" },
    h("div", { class: "vital-row" }, h("span", null, "นอน"), h("b", null, duration(sleep.asleepMs))),
    need > 0 && h("div", { class: "sleepbar", "aria-hidden": "true" }, h("i", { style: { width: `${Math.min(100, (sleep.asleepMs / need) * 100)}%` } })),
    h("div", { class: "state" }, h("em", null, `${clock(sleep.bedMin)}–${clock(sleep.wakeMin)} น.`), need > 0 && h("span", null, `ต้องการ ${duration(need)}`)));
}

function finding(f) {
  return h("section", { class: `warn ${f.level}`, role: f.level === "urgent" ? "alert" : null },
    h("h2", null, icon("alert"), f.title),
    h("ul", null, f.actions.map((a) => h("li", null, a))),
    f.level === "urgent" && callButton(),
    h("p", { class: "why" }, [...f.evidence, f.note].filter(Boolean).join(" ")));
}

function pulseBlock(series, date) {
  const upTo = series.filter((d) => d.date <= date).slice(-21);
  const label = h("span"), score = h("strong");
  const { row, choose } = pulse(upTo, (d) => {
    label.replaceChildren(`ฟื้นตัว ${d.date === date ? "เช้านี้" : dayDate(d.date)}`, h("br"),
      h("span", { class: "quiet" }, d.recovery === null ? "ไม่มีข้อมูล" : ZONE_NAME[zoneOf(d.recovery)]));
    score.replaceChildren(d.recovery === null ? "–" : String(Math.round(d.recovery)), h("small", null, "%"));
  });
  if (upTo.length) choose(upTo.length - 1);
  return h("figure", { class: "pulse" }, h("div", { class: "pulse-head" }, label, score), row,
    h("div", { class: "pulse-foot" }, h("span", null, upTo.length ? shortDate(upTo[0].date) : ""), h("span", null, dayDate(date))));
}

export function todayView(data, act) {
  const d = data.day;
  const page = h("main", { id: "main", class: "page" }, header(dayDate(data.today)));
  const notices = noticesFor(data, act);
  page.append(...notices);

  if (!d) {
    const waiting = data.whoop.status === "connected";
    page.append(h("h1", null, waiting ? "กำลังรอข้อมูลจาก WHOOP" : "เริ่มจากเชื่อม WHOOP"),
      h("p", { class: "lead" }, waiting
        ? "ใส่ WHOOP นอนคืนนี้ พรุ่งนี้เช้าสรุปแรกจะมาถึง"
        : "เชื่อมครั้งเดียว จากนั้นทุกเช้าจะมีสรุปว่าร่างกายพร้อมแค่ไหน และเตือนเมื่อมีอะไรผิดจากปกติของคุณ"),
      !waiting && h("p", { class: "stack" }, h("a", { class: "btn main wide", href: "#/setup" }, "เชื่อม WHOOP")));
    return page;
  }

  const left = h("div", null,
    h("h1", null, d.headline), h("p", { class: "lead" }, d.lead),
    d.findings.map(finding),
    pulseBlock(data.series, d.date),
    h("section", { class: "section" }, h("h2", null, "ดูแลตัวเองวันนี้"),
      h("ul", { class: "todo" }, d.actions.map((a) => h("li", null, icon(a.kind), h("div", null, h("h3", null, a.title), h("p", null, a.text)))))));

  const right = h("div", null,
    h("section", { class: "section" }, h("h2", null, "เมื่อคืนเทียบกับค่าปกติของคุณ"),
      h("ul", null, d.sleep && sleepRow(d.sleep), d.vitals.map(vital))),
    h("section", { class: "section" }, h("h2", null, "วันนี้จนถึงตอนนี้"),
      h("dl", { class: "sofar" },
        h("div", null, h("dt", null, "ความหนักสะสม"), h("dd", null, num(d.strain, 1), h("small", null, " จาก 21"))),
        h("div", null, h("dt", null, "ก้าวเดิน"), h("dd", null, num(d.steps)))),
      d.workouts.length > 0 && h("ul", { class: "sessions" }, d.workouts.map((w) =>
        h("li", null, h("span", null, sport(w.sport)), h("span", { class: "quiet" }, `${num(w.minutes)} นาที ความหนัก ${num(w.strain, 1)}`))))));

  page.append(h("div", { class: "split" }, left, right));
  return page;
}

function noticesFor(data, act) {
  const out = [];
  const say = (text, ...rest) => out.push(h("div", { class: "notice" }, h("p", null, text), ...rest));
  if (data.offline) say(`ออฟไลน์อยู่ นี่คือข้อมูลล่าสุดที่บันทึกไว้`);
  if (data.whoop.status === "demo") {
    out.push(h("div", { class: "notice demo" }, h("p", null, "ข้อมูลตัวอย่าง ยังไม่ใช่ของคุณ"),
      h("button", { class: "link", type: "button", onclick: press(act.swapDemo) }, act.demoScene() === "usual" ? "ดูเช้าที่มีแจ้งเตือน" : "ดูเช้าปกติ")));
  } else if (data.whoop.status === "reauth") {
    say("WHOOP ยกเลิกสิทธิ์อ่านข้อมูล ข้อมูลเดิมยังอยู่ครบ", h("button", { class: "btn main wide", type: "button", onclick: press(act.connect) }, "เชื่อม WHOOP อีกครั้ง"));
  } else if (data.whoop.status === "connected" && !data.whoop.ready) {
    say("กำลังดึงข้อมูลย้อนหลัง 6 เดือน หน้านี้จะอัปเดตเองเมื่อเสร็จ");
  } else if (data.day && !data.day.isToday) {
    say(`ยังไม่มีข้อมูลของเช้านี้ กำลังแสดงของ ${dayDate(data.day.date)}`);
  }
  if (data.day?.calibrating) say("WHOOP ยังปรับเทียบกับร่างกายคุณอยู่ คะแนนช่วงแรกอาจคลาดเคลื่อน");
  return out;
}

// ------------------------------------------------------------------ trends

const SPANS = [[30, "30 วัน"], [90, "3 เดือน"], [180, "6 เดือน"]];

export function trendsView(data) {
  const page = h("main", { id: "main", class: "page" }, header("แนวโน้ม"));
  let span = 30, asTable = false;
  const body = h("div");
  const tabs = h("div", { class: "tabs", role: "group", "aria-label": "ช่วงเวลา" });
  const range = (key) => data.day?.vitals.find((v) => v.key === key)?.range;

  function render() {
    const series = data.series.slice(-span);
    tabs.replaceChildren(
      ...SPANS.map(([n, name]) => h("button", { type: "button", "aria-pressed": String(n === span), onclick: () => { span = n; render(); } }, name)),
      h("button", { type: "button", "aria-pressed": String(asTable), onclick: () => { asTable = !asTable; render(); } }, "ตาราง"));
    if (series.filter((d) => d.recovery !== null || d.sleepH !== null).length < 2) {
      body.replaceChildren(h("p", { class: "lead" }, "แนวโน้มจะเริ่มแสดงเมื่อมีข้อมูลอย่างน้อย 2 วัน"));
      return;
    }
    body.replaceChildren(asTable ? table(series) : charts(series));
  }

  function charts(series) {
    const dates = series.map((d) => d.date);
    const col = (k) => series.map((d) => d[k]);
    const line = (title, key, unit, digits, bandKey) => chart({ title, kind: "line", dates, values: col(key), unit, digits, band: bandKey && range(bandKey) });
    const hours = (v) => duration(v * 3600000);
    return h("div", { class: "charts" },
      chart({ title: "ฟื้นตัว", kind: "column", dates, values: col("recovery"), zones: true, floor: 0, ceil: 100, show: (v) => `${Math.round(v)}%` }),
      chart({ title: "นอน", kind: "column", dates, values: col("sleepH"), target: { value: 7, name: "เป้า" }, show: hours }),
      line("ชีพจรขณะพัก", "rhr", "ครั้ง/นาที", 0, "rhr"),
      line("HRV", "hrv", "มิลลิวินาที", 0, "hrv"),
      line("หายใจตอนหลับ", "resp", "ครั้ง/นาที", 1, "respRate"),
      line("อุณหภูมิผิว", "temp", "°C", 1, "skinTemp"),
      line("ออกซิเจนในเลือด", "spo2", "%", 0, "spo2"),
      chart({ title: "ความหนักต่อวัน", kind: "column", dates, values: col("strain"), digits: 1, floor: 0 }),
      chart({ title: "ก้าวเดิน", kind: "column", dates, values: col("steps"), floor: 0, target: { value: 7000, name: "เป้า" }, show: (v) => `${num(Math.round(v))} ก้าว` }));
  }

  function table(series) {
    const cols = [["ฟื้นตัว", (d) => (d.recovery === null ? "–" : `${Math.round(d.recovery)}%`)], ["นอน (ชม.)", (d) => num(d.sleepH, 1)], ["ชีพจร", (d) => num(d.rhr)],
      ["HRV", (d) => num(d.hrv)], ["หายใจ", (d) => num(d.resp, 1)], ["ผิว °C", (d) => num(d.temp, 1)], ["O₂ %", (d) => num(d.spo2)], ["ความหนัก", (d) => num(d.strain, 1)], ["ก้าว", (d) => num(d.steps)]];
    return h("div", { class: "tablewrap", tabindex: "0", role: "region", "aria-label": "ตารางข้อมูลรายวัน" }, h("table", null,
      h("thead", null, h("tr", null, h("th", { scope: "col" }, "วัน"), cols.map(([n]) => h("th", { scope: "col" }, n)))),
      h("tbody", null, [...series].reverse().map((d) => h("tr", null, h("th", { scope: "row" }, dayDate(d.date)), cols.map(([, f]) => h("td", null, f(d))))))));
  }

  render();
  page.append(h("h1", null, "แนวโน้มของคุณ"), h("p", { class: "lead" }, "แถบสีอ่อนคือช่วงปกติของคุณ แตะที่กราฟเพื่อดูแต่ละวัน"), h("div", { class: "section" }, tabs, body));
  return page;
}

// ------------------------------------------------------------------ messages

const KINDS = [[null, "ทั้งหมด"], ["alert", "แจ้งเตือน"], ["daily", "รายวัน"], ["weekly", "รายสัปดาห์"], ["monthly", "รายเดือน"]];
const KIND_NAME = { alert: "แจ้งเตือน", daily: "สรุปรายวัน", weekly: "สรุปรายสัปดาห์", monthly: "ภาพรวมรายเดือน", system: "ระบบ" };
const when = (m) => (m.kind === "weekly" || m.kind === "monthly" ? shortDate(String(m.created_at).slice(0, 10)) : dayDate(m.date));

export function reportsView(data, act) {
  const page = h("main", { id: "main", class: "page narrow" }, header("รายงาน"), h("h1", null, "รายงานและแจ้งเตือน"));
  let kind = null;
  const tabs = h("div", { class: "tabs", role: "group", "aria-label": "ชนิดรายงาน" }), list = h("ul", { class: "messages" });
  function render() {
    tabs.replaceChildren(...KINDS.map(([k, name]) => h("button", { type: "button", "aria-pressed": String(k === kind), onclick: () => { kind = k; render(); } }, name)));
    const items = data.messages.filter((m) => !kind || m.kind === kind);
    list.replaceChildren(...(items.length ? items.map(item) : [h("li", { class: "quiet" }, EMPTY[kind])]));
  }
  const item = (m) => h("li", null, h("a", { href: `#/m/${m.id}`, class: `${m.level} ${m.read_at ? "" : "unread"}` },
    h("span", { class: "mark" }),
    h("div", null, h("p", { class: "title" }, m.title), h("p", { class: "text" }, m.body),
      h("p", { class: "meta" }, `${KIND_NAME[m.kind]} ${when(m)}${m.read_at ? "" : " ยังไม่อ่าน"}`))));
  render();
  page.append(h("div", { class: "section" }, tabs, list));
  if (data.messages.some((m) => !m.read_at)) {
    page.append(h("button", { class: "link", type: "button", onclick: press(act.readAll) }, "ทำเครื่องหมายว่าอ่านแล้วทั้งหมด"));
  }
  return page;
}
const EMPTY = {
  null: "ยังไม่มีรายงาน สรุปแรกจะมาเช้าหลังคืนแรกที่ใส่ WHOOP นอน", alert: "ไม่มีแจ้งเตือน แปลว่ายังไม่พบสิ่งผิดปกติ", daily: "สรุปรายวันมาทุกเช้าหลังตื่น",
  weekly: "สรุปรายสัปดาห์มาทุกวันจันทร์ 9 โมงเช้า", monthly: "ภาพรวมรายเดือนมาทุกวันที่ 1 เวลา 10 โมงเช้า",
};

/** The arrow shows the direction, its colour whether that is good. */
const arrow = (x) => (x.trend === "better" || x.trend === "worse") && icon(x.change.startsWith("+") ? "up" : "down");

export function messageView(m) {
  const d = m.detail ?? {};
  const urgent = m.level === "urgent";
  return h("main", { id: "main", class: "page narrow report" },
    h("a", { class: "back", href: "#/reports" }, icon("back"), "รายงานทั้งหมด"),
    h("p", { class: "quiet" }, `${KIND_NAME[m.kind]} ${when(m)}`),
    h("h1", null, m.title), h("p", { class: "lead" }, d.lead ?? m.body),
    urgent && h("p", { class: "stack" }, callButton()),
    d.steps?.length > 0 && h("section", { class: `warn ${m.level}` }, h("h2", null, "ทำตอนนี้"), h("ul", null, d.steps.map((x) => h("li", null, x)))),
    d.focus && h("section", { class: "focus" }, h("p", { class: "kicker" }, m.kind === "monthly" ? "เป้าเดือนนี้" : "เรื่องเดียวที่ควรทำสัปดาห์นี้"),
      h("h2", null, d.focus.title), h("p", { class: "why" }, d.focus.why), h("ul", null, d.focus.how.map((x) => h("li", null, icon("check"), x)))),
    d.stats?.length > 0 && h("dl", { class: "stats" }, d.stats.map((x) => h("div", null, h("dt", null, x.label),
      h("dd", null, x.value, x.unit && h("small", null, ` ${x.unit}`)),
      x.change && h("dd", { class: `change ${x.trend ?? ""}` }, arrow(x), x.change)))),
    d.actions?.length > 0 && h("section", { class: "section" }, h("h2", null, "ดูแลตัวเองวันนั้น"),
      h("ul", { class: "todo" }, d.actions.map((a) => h("li", null, icon(a.kind), h("div", null, h("h3", null, a.title), h("p", null, a.text)))))),
    (d.sections ?? []).map((x) => h("section", { class: "section" }, h("h2", null, x.title), h("ul", { class: "plain" }, x.items.map((i) => h("li", null, i))))),
    d.evidence?.length > 0 && h("section", { class: "section" }, h("h2", null, "ตัวเลขที่เห็น"), h("ul", { class: "plain" }, d.evidence.map((i) => h("li", null, i)))),
    d.note && h("p", { class: "section quiet small" }, d.note),
    (m.kind === "alert" || urgent) && h("p", { class: "section quiet small" }, "ชีพจรช่วยสังเกต ไม่ได้วินิจฉัยโรค ถ้ารู้สึกผิดปกติ ให้เชื่ออาการของตัวเองก่อนตัวเลข"));
}
