// The income statement ("DRE" in Brazil) of a year, month by month, with each line's categories.

import { fill, h, icon } from "/assets/ui.js";
import { call, downloadCsv, empty, MONTHS, options, state, today, toolbar } from "/assets/shared.js";

const f = { year: Number(today().slice(0, 4)), basis: "accrual", costCenter: "", view: "amounts", open: new Set() };

// What each cell shows: the amount, its share of the month's gross revenue (vertical
// analysis) or how much it changed against another period (horizontal analysis).
const VIEWS = [
  ["amounts", "Amounts in R$"],
  ["vertical", "% of gross revenue"],
  ["prevMonth", "Change from the previous month"],
  ["prevYear", "Change from the same month last year"],
];

export async function render(root) {
  const body = h("div");
  const set = (key) => (event) => { f[key] = key === "year" ? Number(event.target.value) : event.target.value; load(); };
  const years = [];
  for (let y = Number(today().slice(0, 4)) + 1; y >= 2015; y--) years.push({ id: String(y), name: String(y) });
  fill(root, toolbar(
    h("select", { class: "sel", ariaLabel: "Year", onchange: set("year") }, options(years, String(f.year))),
    h("select", { class: "sel", ariaLabel: "Basis", onchange: set("basis") },
      h("option", { value: "accrual", selected: f.basis === "accrual" }, "Accrual basis"),
      h("option", { value: "cash", selected: f.basis === "cash" }, "Cash basis")),
    state.boot.costCenters.length ? h("select", { class: "sel", ariaLabel: "Cost center", onchange: set("costCenter") },
      options([{ id: "none", name: "No cost center" }, ...state.boot.costCenters], f.costCenter, "All cost centers")) : null,
    h("select", { class: "sel", ariaLabel: "What the cells show", onchange: set("view") }, VIEWS.map(([value, label]) => h("option", { value, selected: f.view === value }, label))),
    h("span", { class: "grow" }),
    h("button", { class: "btn sm", type: "button", onclick: () => exportCsv() }, icon("download"), "Export")), body);

  let data;
  const fetchYear = (year) => call("GET", `/api/income-statement?year=${year}&basis=${f.basis}${state.company ? `&company=${state.company}` : ""}${f.costCenter ? `&costCenter=${f.costCenter}` : ""}`);
  async function load() {
    const horizontal = f.view === "prevMonth" || f.view === "prevYear";
    let before = null;
    [data, before] = await Promise.all([fetchYear(f.year), horizontal ? fetchYear(f.year - 1) : null]);
    if (!data || (horizontal && !before)) return fill(body, empty("The income statement could not be built."));
    const money = (cents) => (cents ? (cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—");
    const percent = (p) => (p === null ? "—" : `${p.toLocaleString("pt-BR")}%`);
    const ratio = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : null);
    const gross = data.lines[0];

    // Last year's numbers, by line and by category, for the horizontal analysis.
    const old = new Map();
    const remember = (key, item) => old.set(key, item);
    if (before) {
      for (const line of [...before.lines, ...before.outside]) {
        remember(line.key, line);
        for (const cat of line.categories ?? []) remember(`${line.key}/${cat.id}`, cat);
      }
      for (const key of ["variable", "margin", "fixed"]) remember(`contribution/${key}`, { values: before.contribution[key], total: before.contribution[key].reduce((a, b) => a + b, 0) });
    }
    const change = (now, then) => {
      if (!then) return h("td", { class: "num" }, "—");
      const p = Math.round(((now - then) / Math.abs(then)) * 1000) / 10;
      return h("td", { class: "num", title: `${money(then)} → ${money(now)}` }, `${p > 0 ? "+" : ""}${p.toLocaleString("pt-BR")}%`);
    };
    /** The thirteen cells of a row (twelve months and the total), as the chosen view shows them. */
    const cells = (key, values, total, mark) => {
      const cls = (cents, strong) => `num ${strong ? "strong" : ""} ${mark && cents < 0 ? "neg" : ""}`;
      if (f.view === "vertical") return [...values.map((cents, m) => h("td", { class: cls(cents), title: money(cents) }, percent(ratio(cents, gross.values[m])))),
        h("td", { class: cls(total, true), title: money(total) }, percent(ratio(total, gross.total)))];
      if (f.view === "prevMonth") { const past = old.get(key)?.values ?? [];
        return [...values.map((cents, m) => change(cents, m === 0 ? past[11] : values[m - 1])), h("td", { class: "num" }, "—")]; }
      if (f.view === "prevYear") { const past = old.get(key);
        return [...values.map((cents, m) => change(cents, past?.values[m])), change(total, past?.total)]; }
      return [...values.map((cents) => h("td", { class: cls(cents) }, money(cents))), h("td", { class: cls(total, true) }, money(total))];
    };
    const sum = (values) => values.reduce((a, b) => a + b, 0);

    const rows = [];
    const lineRow = (line) => {
      const open = f.open.has(line.key);
      const expandable = line.type === "group" && line.categories.length > 0;
      rows.push(h("tr", { class: line.type === "total" ? "total" : expandable ? "click" : "", onclick: expandable ? () => { open ? f.open.delete(line.key) : f.open.add(line.key); load(); } : null },
        h("th", { scope: "row", class: "lbl" }, line.type === "group" ? (line.sign < 0 ? "(−) " : "(+) ") : "(=) ", line.label, expandable ? h("span", { class: "caret" }, open ? " ▾" : " ▸") : null),
        cells(line.key, line.values, line.total, line.type === "total")));
      if (open) for (const cat of line.categories) {
        rows.push(h("tr", { class: "sub-row" }, h("th", { scope: "row", class: "lbl" }, cat.name), cells(`${line.key}/${cat.id}`, cat.values, cat.total, false)));
      }
    };
    data.lines.forEach(lineRow);
    rows.push(h("tr", { class: "margin" }, h("th", { scope: "row", class: "lbl" }, "Net margin"), data.marginPercent.map((p) => h("td", { class: "num" }, percent(p))),
      h("td", { class: "num" }, percent(ratio(data.lines.at(-1).total, gross.total)))));

    // The same result seen another way: what follows sales, and what does not.
    const c = data.contribution;
    const plain = (key, label, values, mark) => rows.push(h("tr", { class: mark ? "total" : "" }, h("th", { scope: "row", class: "lbl" }, label), cells(`contribution/${key}`, values, sum(values), mark)));
    rows.push(h("tr", { class: "gap" }, h("th", { colSpan: 14, class: "lbl" }, "Contribution margin (what is left of sales to pay the fixed expenses)")));
    plain("variable", "(−) Variable costs and expenses", c.variable, false);
    plain("margin", "(=) Contribution margin", c.margin, true);
    rows.push(h("tr", { class: "margin" }, h("th", { scope: "row", class: "lbl" }, "Contribution margin %"), c.marginPercent.map((p) => h("td", { class: "num" }, percent(p))),
      h("td", { class: "num" }, percent(ratio(sum(c.margin), gross.total)))));
    plain("fixed", "(−) Fixed costs and expenses", c.fixed, false);

    rows.push(h("tr", { class: "gap" }, h("th", { colSpan: 14, class: "lbl" }, "Outside the income statement (they move cash but are not results)")));
    data.outside.forEach(lineRow);
    const unit = { amounts: "in R$", vertical: "% of gross revenue", prevMonth: "change from the previous month", prevYear: `change from ${f.year - 1}` }[f.view];
    fill(body, h("div", { class: "card flush" }, h("div", { class: "scroll" }, h("table", { class: "dre" },
      h("thead", null, h("tr", null, h("th", { class: "lbl" }, `${f.year} · ${unit}`), MONTHS.map((m) => h("th", { class: "num" }, m)), h("th", { class: "num" }, "Total"))),
      h("tbody", null, rows)))),
      h("p", { class: "note" }, f.basis === "accrual"
        ? "Accrual: each bill counts in the month of its accrual date, paid or not. Canceled bills do not count."
        : "Cash: each bill counts in the month it was paid or received, for the amount paid.",
        " Which expenses are fixed and which are variable is set in Registers › Categories.",
        f.view === "amounts" ? "" : " Hover over a cell to see the amounts in R$."));
  }
  function exportCsv() {
    if (!data) return;
    const lines = [...data.lines, ...data.outside].flatMap((line) => [[line.label, ...line.values.map((c) => c / 100), line.total / 100],
      ...(line.categories ?? []).map((cat) => [`   ${cat.name}`, ...cat.values.map((c) => c / 100), cat.total / 100])]);
    for (const [label, values] of [["Variable costs and expenses", data.contribution.variable], ["Contribution margin", data.contribution.margin], ["Fixed costs and expenses", data.contribution.fixed]]) {
      lines.push([label, ...values.map((c) => c / 100), values.reduce((a, b) => a + b, 0) / 100]);
    }
    downloadCsv(`income-statement-${f.year}.csv`, ["Line", ...MONTHS, "Total"], lines);
  }
  await load();
}
