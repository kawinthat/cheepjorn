// Charts. One measure per chart, one shared look:
// a soft band for "your normal", a dashed line for a target, and a finger or cursor to read any day.

import { h, s } from "./dom.js";
import { dayDate, num, shortDate } from "./format.js";

const INK = "#10233b", BAND = "#e3eaf2", GRID = "#dfe5ec", QUIET = "#56667a";
const ZONE = { green: "#0b8457", yellow: "#d07a00", red: "#c9332b" };
export const ZONE_NAME = { green: "โซนเขียว", yellow: "โซนเหลือง", red: "โซนแดง" };
export const zoneOf = (r) => (r >= 67 ? "green" : r > 33 ? "yellow" : "red");
const HEIGHT = 132, TOP = 10, BOTTOM = 24, RIGHT = 50;
const compact = (v) => (Math.abs(v) >= 1000 ? `${num(v / 1000, v % 1000 ? 1 : 0)}K` : num(v, v % 1 ? 1 : 0));

/** Round tick values that cover the data. */
export function ticks(lo, hi, count = 3) {
  const span = hi - lo || 1;
  const step = [1, 2, 2.5, 5, 10].map((m) => m * 10 ** Math.floor(Math.log10(span / count))).find((x) => span / x <= count) ?? span;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(Number(v.toFixed(6)));
  return out;
}

const rolling = (values, n) => values.map((_, i) => {
  const w = values.slice(Math.max(0, i - n + 1), i + 1).filter((v) => v !== null);
  return w.length >= Math.min(4, n) ? w.reduce((a, b) => a + b, 0) / w.length : null;
});

/** Splits at gaps, so missing nights are shown as missing instead of being drawn over. */
function linePath(values, x, y) {
  let d = "", pen = false;
  values.forEach((v, i) => {
    if (v === null) { pen = false; return; }
    d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
    pen = true;
  });
  return d;
}

/**
 * spec: { title, unit, digits, kind: "line" | "column", dates, values, band?, target?: { value, name }, zones?, floor?, ceil?, show? }
 */
export function chart(spec) {
  const { dates, values, digits = 0 } = spec;
  const show = spec.show ?? ((v) => `${num(v, digits)}${spec.unit ? " " + spec.unit : ""}`);
  const known = values.filter((v) => v !== null);
  const newest = values.findLastIndex((v) => v !== null);
  const plot = h("div", { class: "plot", tabindex: "0", role: "img" });
  const value = h("b");
  const root = h("section", { class: "chart" }, h("div", { class: "chart-head" }, h("h3", null, spec.title), value), plot);

  if (known.length < 2) {
    plot.replaceWith(h("p", { class: "quiet small" }, "ยังมีข้อมูลไม่พอสำหรับช่วงนี้"));
    return root;
  }
  const mean = known.reduce((a, b) => a + b, 0) / known.length;
  value.append(spec.show ? show(mean) : num(mean, digits), h("small", null, `${spec.show || !spec.unit ? "" : ` ${spec.unit}`} เฉลี่ย`));
  plot.setAttribute("aria-label",
    `${spec.title} ${shortDate(dates[0])} ถึง ${shortDate(dates.at(-1))} เฉลี่ย ${show(mean)} ต่ำสุด ${show(Math.min(...known))} สูงสุด ${show(Math.max(...known))} ล่าสุด ${show(values[newest])}`);

  const long = values.length > 45;
  // Long columns would be thinner than a hair, so longer spans become a line with a 7-day average.
  const columns = spec.kind === "column" && !long;
  const extra = [spec.band?.low, spec.band?.high, spec.target?.value].filter((v) => v !== undefined);
  let lo = Math.min(...known, ...extra), hi = Math.max(...known, ...extra);
  const pad = (hi - lo || 1) * 0.08;
  lo = columns ? 0 : (spec.floor ?? lo - pad);
  hi = spec.ceil ?? hi + pad;
  const smooth = long ? rolling(values, 7) : null;
  let picked = null, x = null, y = null, width = 0;

  const mark = s("g"), tip = h("div", { class: "tip", hidden: true });

  function draw() {
    width = plot.clientWidth;
    if (!width) return;
    const inner = width - RIGHT, step = columns ? inner / values.length : inner / Math.max(values.length - 1, 1);
    x = (i) => (columns ? (i + 0.5) * step : i * step);
    y = (v) => TOP + (1 - (v - lo) / (hi - lo)) * (HEIGHT - TOP - BOTTOM);
    const base = y(lo);
    const svg = s("svg", { viewBox: `0 0 ${width} ${HEIGHT}`, height: HEIGHT, "aria-hidden": "true" });

    if (spec.band) {
      const top = y(Math.min(spec.band.high, hi)), bottom = y(Math.max(spec.band.low, lo));
      svg.append(s("rect", { x: 0, y: top, width: inner, height: Math.max(bottom - top, 2), rx: 4, fill: BAND }));
    }
    for (const t of ticks(lo, hi)) {
      const crowded = spec.target && Math.abs(y(t) - y(spec.target.value)) < 15; // the target's own label goes there
      svg.append(s("line", { x1: 0, x2: inner, y1: y(t), y2: y(t), stroke: spec.band && t > spec.band.low && t < spec.band.high ? "#cfd9e5" : GRID, "stroke-width": 1 }));
      if (!crowded) svg.append(s("text", { x: width, y: y(t) + 4, "text-anchor": "end" }, compact(t)));
    }
    if (columns) {
      const w = Math.min(24, Math.max(step - 2, 1.5)), r = Math.min(4, w / 2);
      values.forEach((v, i) => {
        if (v === null) return;
        const left = x(i) - w / 2, top = Math.min(y(v), base - 1);
        const color = spec.zones ? ZONE[zoneOf(v)] : INK;
        svg.append(s("path", { d: `M${left} ${base}V${top + r}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}V${base}z`, fill: color }));
      });
    } else {
      svg.append(s("path", { d: linePath(values, x, y), fill: "none", stroke: INK, "stroke-width": long ? 1 : 2, opacity: long ? 0.3 : 1, "stroke-linejoin": "round", "stroke-linecap": "round" }));
      if (smooth) svg.append(s("path", { d: linePath(smooth, x, y), fill: "none", stroke: INK, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
      const end = smooth ? smooth.findLastIndex((v) => v !== null) : newest;
      const v = (smooth ?? values)[end];
      if (v !== null && v !== undefined) svg.append(s("circle", { cx: x(end), cy: y(v), r: 4, fill: INK, stroke: "#fff", "stroke-width": 2 }));
    }
    if (spec.target) {
      const t = y(spec.target.value);
      svg.append(
        s("line", { x1: 0, x2: inner, y1: t, y2: t, stroke: "#fff", "stroke-width": 4 }),
        s("line", { x1: 0, x2: inner, y1: t, y2: t, stroke: QUIET, "stroke-width": 1.5, "stroke-dasharray": "6 4" }),
        s("text", { x: width, y: t + 4, "text-anchor": "end" }, `${spec.target.name} ${compact(spec.target.value)}`));
    }
    svg.append(s("text", { x: 0, y: HEIGHT - 6 }, shortDate(dates[0])));
    svg.append(s("text", { x: inner, y: HEIGHT - 6, "text-anchor": "end" }, shortDate(dates.at(-1))));
    mark.replaceChildren();
    svg.append(mark);
    plot.replaceChildren(svg, tip);
    if (picked !== null) pick(picked);
  }

  function pick(i) {
    picked = i;
    if (i === null) { mark.replaceChildren(); tip.hidden = true; return; }
    const v = values[i], cx = x(i);
    mark.replaceChildren(
      s("line", { x1: cx, x2: cx, y1: TOP - 4, y2: HEIGHT - BOTTOM, stroke: INK, "stroke-width": 1 }),
      ...(v === null || columns ? [] : [s("circle", { cx, cy: y(v), r: 5, fill: INK, stroke: "#fff", "stroke-width": 2 })]),
    );
    tip.replaceChildren(`${dayDate(dates[i])} `, h("b", null, v === null ? "ไม่มีข้อมูล" : show(v)));
    if (spec.zones && v !== null) tip.append(h("br"), ZONE_NAME[zoneOf(v)]);
    if (smooth?.[i] != null) tip.append(h("br"), `เฉลี่ย 7 วัน ${show(smooth[i])}`);
    if (spec.target) tip.append(h("br"), `${spec.target.name} ${show(spec.target.value)}`);
    tip.hidden = false;
    const half = tip.offsetWidth / 2;
    tip.style.left = `${Math.min(Math.max(cx, half), width - half)}px`;
  }

  const nearest = (e) => {
    const px = e.clientX - plot.getBoundingClientRect().left;
    const i = columns ? Math.floor(px / ((width - RIGHT) / values.length)) : Math.round(px / ((width - RIGHT) / Math.max(values.length - 1, 1)));
    return Math.min(Math.max(i, 0), values.length - 1);
  };
  plot.addEventListener("pointermove", (e) => pick(nearest(e)));
  plot.addEventListener("pointerdown", (e) => pick(nearest(e)));
  plot.addEventListener("pointerleave", (e) => e.pointerType === "mouse" && pick(null));
  plot.addEventListener("blur", () => pick(null));
  plot.addEventListener("keydown", (e) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!by) return;
    e.preventDefault();
    pick(Math.min(Math.max((picked ?? newest + (by > 0 ? -1 : 1)) + by, 0), values.length - 1));
  });
  new ResizeObserver(() => plot.clientWidth !== width && draw()).observe(plot);
  return root;
}

/** Three weeks of mornings as a row of beats. Tap one to read it. */
export function pulse(days, onPick) {
  const row = h("div", { class: "bars", role: "group", "aria-label": "คะแนนฟื้นตัว 21 วันล่าสุด" });
  const choose = (i) => {
    [...row.children].forEach((b, k) => b.setAttribute("aria-pressed", String(k === i)));
    onPick(days[i], i);
  };
  days.forEach((d, i) => {
    const r = d.recovery;
    row.append(h("button", {
      type: "button", class: r === null ? "none" : `z-${zoneOf(r)}`, "aria-pressed": "false",
      "aria-label": `${dayDate(d.date)} ${r === null ? "ไม่มีข้อมูล" : `ฟื้นตัว ${Math.round(r)}%`}`, onclick: () => choose(i),
    }, h("i", { style: r === null ? {} : { height: `${Math.max(r, 4)}%` } })));
  });
  return { row, choose };
}

/** Where today sits inside this person's own normal range. */
export function rangeStrip(v) {
  const { low, high } = v.range;
  const room = (high - low) * 0.75;
  let from = Math.min(low - room, v.value - room * 0.25), to = Math.max(high + room, v.value + room * 0.25);
  if (v.key === "spo2") { from = Math.min(90, v.value - 1); to = 100; }
  const at = (x) => `${(((x - from) / (to - from)) * 100).toFixed(2)}%`;
  return h("div", { class: "range", "aria-hidden": "true" },
    h("span", { class: "normal", style: { left: at(low), right: `${(100 - parseFloat(at(high))).toFixed(2)}%` } }),
    h("span", { class: "now", style: { left: at(v.value) } }));
}
