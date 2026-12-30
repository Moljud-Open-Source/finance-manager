// Small SVG charts with hover tooltips: a line (one series), several lines to compare, and paired bars
// (money in above the axis, money out below it, so the direction tells them apart
// as well as the color). Colors come from CSS tokens, so they follow the theme.

import { h } from "/assets/ui.js";

const NS = "http://www.w3.org/2000/svg";
function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) if (value !== undefined && value !== null) el.setAttribute(key, value);
  for (const child of children) if (child) el.append(child);
  return el;
}

const W = 720;
const H = 220;
const PAD = { top: 12, right: 16, bottom: 26, left: 82 };

function scale(min, max) {
  if (min === max) {
    min -= 100;
    max += 100;
  }
  const span = max - min;
  const step = 10 ** Math.floor(Math.log10(span / 4));
  const nice = [1, 2, 2.5, 5, 10].map((m) => m * step).find((s) => span / s <= 5) ?? step * 10;
  const lo = Math.floor(min / nice) * nice;
  const hi = Math.ceil(max / nice) * nice;
  const ticks = [];
  for (let v = lo; v <= hi + nice / 2; v += nice) ticks.push(v);
  return { lo, hi, ticks, y: (v) => PAD.top + (H - PAD.top - PAD.bottom) * (1 - (v - lo) / (hi - lo)) };
}

function frame(ys, axis) {
  const s = scale(Math.min(0, ...ys), Math.max(0, ...ys));
  const grid = svg("g", { class: "ch-grid" });
  for (const t of s.ticks) {
    grid.append(svg("line", { x1: PAD.left, x2: W - PAD.right, y1: s.y(t), y2: s.y(t), class: t === 0 ? "ch-zero" : "" }));
    const label = svg("text", { x: PAD.left - 8, y: s.y(t) + 4, "text-anchor": "end" });
    label.textContent = axis(t);
    grid.append(label);
  }
  return { s, grid };
}

function xLabels(points, x) {
  const g = svg("g", { class: "ch-x" });
  const every = Math.max(1, Math.ceil(points.length / 8));
  points.forEach((p, i) => {
    const lastFits = i === points.length - 1 && (points.length - 1) % every > every / 2;
    if (i % every !== 0 && !lastFits) return;
    const t = svg("text", { x: x(i), y: H - 8, "text-anchor": "middle" });
    t.textContent = p.x;
    g.append(t);
  });
  return g;
}

function withTooltip(chart, root, count, x, describe, indexAt) {
  const tip = h("div", { class: "ch-tip", hidden: true });
  const cross = svg("line", { class: "ch-cross", y1: PAD.top, y2: H - PAD.bottom, visibility: "hidden" });
  root.append(cross);
  const hit = svg("rect", { x: PAD.left, y: 0, width: W - PAD.left - PAD.right, height: H, fill: "transparent" });
  root.append(hit);
  const move = (event) => {
    const box = root.getBoundingClientRect();
    const px = ((event.clientX - box.left) / box.width) * W;
    const i = Math.max(0, Math.min(count - 1, indexAt(px)));
    cross.setAttribute("x1", x(i));
    cross.setAttribute("x2", x(i));
    cross.setAttribute("visibility", "visible");
    tip.replaceChildren(...describe(i));
    tip.hidden = false;
    const left = (x(i) / W) * box.width;
    tip.style.left = `${Math.min(Math.max(left, 70), box.width - 70)}px`;
  };
  hit.addEventListener("pointermove", move);
  hit.addEventListener("pointerleave", () => {
    tip.hidden = true;
    cross.setAttribute("visibility", "hidden");
  });
  chart.append(tip);
}

/** points: [{ x: label, y: cents }] */
export function lineChart(points, { format, axis, label }) {
  const chart = h("div", { class: "chart", role: "img", ariaLabel: label });
  if (points.length === 0) return chart;
  const { s, grid } = frame(points.map((p) => p.y), axis);
  const x = (i) => PAD.left + ((W - PAD.left - PAD.right) * i) / Math.max(1, points.length - 1);
  const d = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${s.y(p.y).toFixed(1)}`).join("");
  const root = svg("svg", { viewBox: `0 0 ${W} ${H}` }, grid, xLabels(points, x), svg("path", { d, class: "ch-line" }));
  const last = points.length - 1;
  root.append(svg("circle", { cx: x(last), cy: s.y(points[last].y), r: 4, class: "ch-dot" }));
  chart.append(root);
  withTooltip(chart, root, points.length, x, (i) => [h("b", null, points[i].x), h("span", null, format(points[i].y))],
    (px) => Math.round(((px - PAD.left) / (W - PAD.left - PAD.right)) * (points.length - 1 || 1)));
  return chart;
}

/** points: [{ x: label, inc: cents, out: cents, bal: cents }]; the balance is drawn as a line too. */
export function flowChart(points, { format, axis, label }) {
  const chart = h("div", { class: "chart tall", role: "img", ariaLabel: label });
  if (points.length === 0) return chart;
  const { s, grid } = frame([...points.map((p) => p.inc), ...points.map((p) => -p.out), ...points.map((p) => p.bal)], axis);
  const band = (W - PAD.left - PAD.right) / points.length;
  const x = (i) => PAD.left + band * (i + 0.5);
  const bw = Math.max(2, Math.min(28, band * 0.6));
  const bars = svg("g");
  points.forEach((p, i) => {
    const zero = s.y(0);
    if (p.inc) bars.append(svg("rect", { x: x(i) - bw / 2, y: s.y(p.inc), width: bw, height: Math.max(1, zero - s.y(p.inc) - 1), rx: Math.min(3, bw / 3), class: "ch-in" }));
    if (p.out) bars.append(svg("rect", { x: x(i) - bw / 2, y: zero + 1, width: bw, height: Math.max(1, s.y(-p.out) - zero - 1), rx: Math.min(3, bw / 3), class: "ch-out" }));
  });
  const d = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${s.y(p.bal).toFixed(1)}`).join("");
  const root = svg("svg", { viewBox: `0 0 ${W} ${H}` }, grid, xLabels(points, x), bars, svg("path", { d, class: "ch-line" }));
  chart.append(root);
  withTooltip(chart, root, points.length, (i) => x(i), (i) => [
    h("b", null, points[i].x),
    h("span", null, `In ${format(points[i].inc)}`),
    h("span", null, `Out ${format(points[i].out)}`),
    h("span", null, `Balance ${format(points[i].bal)}`),
  ], (px) => Math.floor((px - PAD.left) / band));
  const legend = h("div", { class: "legend" },
    h("span", null, h("i", { class: "sw in" }), "Money in (above)"),
    h("span", null, h("i", { class: "sw out" }), "Money out (below)"),
    h("span", null, h("i", { class: "sw bal" }), "Balance"));
  return h("div", null, legend, chart);
}

/**
 * Several lines over the same months, to compare them.
 * labels: the x labels; series: [{ name, tone: "low" | "mid" | "high", values: cents[] }].
 * Each line differs by color and by stroke (dashed, solid, dotted), and the legend names them.
 */
export function linesChart(labels, series, { format, axis, label }) {
  const chart = h("div", { class: "chart tall", role: "img", ariaLabel: label });
  if (labels.length === 0) return chart;
  const { s, grid } = frame(series.flatMap((item) => item.values), axis);
  const x = (i) => PAD.left + ((W - PAD.left - PAD.right) * i) / Math.max(1, labels.length - 1);
  const root = svg("svg", { viewBox: `0 0 ${W} ${H}` }, grid, xLabels(labels.map((text) => ({ x: text })), x));
  for (const item of series) {
    const d = item.values.map((value, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${s.y(value).toFixed(1)}`).join("");
    root.append(svg("path", { d, class: `ch-line ch-${item.tone}` }));
  }
  chart.append(root);
  withTooltip(chart, root, labels.length, x, (i) => [h("b", null, labels[i]), ...series.map((item) => h("span", null, `${item.name} ${format(item.values[i])}`))],
    (px) => Math.round(((px - PAD.left) / (W - PAD.left - PAD.right)) * (labels.length - 1 || 1)));
  const legend = h("div", { class: "legend" }, series.map((item) => h("span", null, h("i", { class: `sw line ${item.tone}` }), item.name)));
  return h("div", null, legend, chart);
}
