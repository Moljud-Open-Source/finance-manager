// The income statement ("DRE" in Brazil) of a year, month by month, with each line's categories.

import { fill, h, icon } from "/assets/ui.js";
import { call, downloadCsv, empty, MONTHS, options, state, today, toolbar } from "/assets/shared.js";

const f = { year: Number(today().slice(0, 4)), basis: "accrual", costCenter: "", open: new Set() };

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
    h("span", { class: "grow" }),
    h("button", { class: "btn sm", type: "button", onclick: () => exportCsv() }, icon("download"), "Export")), body);

  let data;
  async function load() {
    data = await call("GET", `/api/income-statement?year=${f.year}&basis=${f.basis}${state.company ? `&company=${state.company}` : ""}${f.costCenter ? `&costCenter=${f.costCenter}` : ""}`);
    if (!data) return fill(body, empty("The income statement could not be built."));
    const money = (cents) => (cents ? (cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—");
    const rows = [];
    const lineRow = (line) => {
      const open = f.open.has(line.key);
      const expandable = line.type === "group" && line.categories.length > 0;
      rows.push(h("tr", { class: line.type === "total" ? "total" : expandable ? "click" : "", onclick: expandable ? () => { open ? f.open.delete(line.key) : f.open.add(line.key); load(); } : null },
        h("th", { scope: "row", class: "lbl" }, line.type === "group" ? (line.sign < 0 ? "(−) " : "(+) ") : "(=) ", line.label, expandable ? h("span", { class: "caret" }, open ? " ▾" : " ▸") : null),
        line.values.map((cents) => h("td", { class: `num ${line.type === "total" && cents < 0 ? "neg" : ""}` }, money(cents))),
        h("td", { class: `num strong ${line.type === "total" && line.total < 0 ? "neg" : ""}` }, money(line.total))));
      if (open) for (const cat of line.categories) {
        rows.push(h("tr", { class: "sub-row" }, h("th", { scope: "row", class: "lbl" }, cat.name), cat.values.map((cents) => h("td", { class: "num" }, money(cents))), h("td", { class: "num" }, money(cat.total))));
      }
    };
    data.lines.forEach(lineRow);
    rows.push(h("tr", { class: "margin" }, h("th", { scope: "row", class: "lbl" }, "Net margin"), data.marginPercent.map((p) => h("td", { class: "num" }, p === null ? "—" : `${p.toLocaleString("pt-BR")}%`)),
      h("td", { class: "num" }, (() => { const g = data.lines[0].total; const n = data.lines.at(-1).total; return g ? `${(Math.round((n / g) * 1000) / 10).toLocaleString("pt-BR")}%` : "—"; })())));
    rows.push(h("tr", { class: "gap" }, h("th", { colSpan: 14, class: "lbl" }, "Outside the income statement (they move cash but are not results)")));
    data.outside.forEach(lineRow);
    fill(body, h("div", { class: "card flush" }, h("div", { class: "scroll" }, h("table", { class: "dre" },
      h("thead", null, h("tr", null, h("th", { class: "lbl" }, `${f.year} · in R$`), MONTHS.map((m) => h("th", { class: "num" }, m)), h("th", { class: "num" }, "Total"))),
      h("tbody", null, rows)))),
      h("p", { class: "note" }, f.basis === "accrual"
        ? "Accrual: each bill counts in the month of its accrual date, paid or not. Canceled bills do not count."
        : "Cash: each bill counts in the month it was paid or received, for the amount paid."));
  }
  function exportCsv() {
    if (!data) return;
    const lines = [...data.lines, ...data.outside].flatMap((line) => [[line.label, ...line.values.map((c) => c / 100), line.total / 100],
      ...(line.categories ?? []).map((cat) => [`   ${cat.name}`, ...cat.values.map((c) => c / 100), cat.total / 100])]);
    downloadCsv(`income-statement-${f.year}.csv`, ["Line", ...MONTHS, "Total"], lines);
  }
  await load();
}
