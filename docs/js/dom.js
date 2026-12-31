// Builds page elements. Text is always inserted as text, never as HTML.

const SVG = "http://www.w3.org/2000/svg";

function apply(el, attrs, children) {
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style") for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (k === "value" || k === "checked") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

export const h = (tag, attrs, ...children) => apply(document.createElement(tag), attrs, children);
export const s = (tag, attrs, ...children) => apply(document.createElementNS(SVG, tag), attrs, children);

const ICONS = {
  today: ["M3 17v-5", "M8 17V7", "M13 17v-7", "M18 17V4", "M2.5 21h19"],
  trends: ["M3 16l5-6 4 4 8-9", "M20 10V5h-5", "M3 21h18"],
  reports: ["M6 3h9l4 4v14H6z", "M9.5 11h6", "M9.5 15h6"],
  settings: ["M4 7h9", "M17 7h3", "M4 17h3", "M11 17h9", "M15 9.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z", "M9 19.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z"],
  train: ["M4 9v6", "M7 6.5v11", "M7 12h10", "M17 6.5v11", "M20 9v6"],
  sleep: ["M20 14.5A8.2 8.2 0 0 1 9.5 4 8.2 8.2 0 1 0 20 14.5z"],
  care: ["M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.3a4.3 4.3 0 0 1 7.5 2.5C19.5 15.4 12 20 12 20z"],
  alert: ["M12 4l9 16H3z", "M12 10v4", "M12 17v.3"],
  phone: ["M5 4h4l2 5-2.5 1.8a12 12 0 0 0 4.7 4.7L15 13l5 2v4a1.5 1.5 0 0 1-1.6 1.5C10.5 20 4 13.5 3.5 5.6A1.5 1.5 0 0 1 5 4z"],
  back: ["M15 5l-7 7 7 7"],
  check: ["M5 12.5l4.5 4.5L19 7.5"],
  up: ["M12 19V6", "M6.5 11.5L12 6l5.5 5.5"],
  down: ["M12 5v13", "M6.5 12.5L12 18l5.5-5.5"],
};

export const icon = (name) =>
  s("svg", { class: "icon", viewBox: "0 0 24 24", "aria-hidden": "true" }, ICONS[name].map((d) => s("path", { d })));

export function toast(text) {
  document.querySelector(".toast")?.remove();
  const el = h("div", { class: "toast", role: "status" }, text);
  document.body.append(el);
  setTimeout(() => el.remove(), 4000);
}

/** Runs an action from a button, showing that it is busy and what went wrong if it fails. */
export const press = (action) => async (e) => {
  const b = e.currentTarget;
  if (b.getAttribute("aria-busy") === "true") return;
  b.setAttribute("aria-busy", "true");
  try {
    await action(e);
  } catch (err) {
    toast(err.message);
  } finally {
    b.removeAttribute("aria-busy");
  }
};
