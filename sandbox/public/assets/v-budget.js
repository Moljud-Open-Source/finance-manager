// Budget: how much each category should earn or spend, next to what it did, by
// accrual date (as in the income statement). A month or the whole year. Approvers and
// whoever has writeAll sets it, per company, one category at a time.

import { fill, h, icon, toast } from "/assets/ui.js";
import {
  activeCompanies, brl, call, can, categorySelect, centsInput, downloadCsv, empty, field, formDialog, MONTHS, options, state, stat, submit, today, toCents, toolbar,
} from "/assets/shared.js";

const f = { year: Number(today().slice(0, 4)), month: Number(today().slice(5, 7)) }; // month 0: the whole year
const OUTSIDE = ["investments", "distributions", "contributions", "provision_payments"];

export async function render(root) {
  const body = h("div");
  const years = [];
  for (let y = Number(today().slice(0, 4)) + 1; y >= 2015; y--) years.push({ id: String(y), name: String(y) });
  const months = [{ id: "0", name: "Whole year" }, ...MONTHS.map((name, index) => ({ id: String(index + 1), name }))];
  // Editing needs one company: the one picked at the top, or the only one there is.
  const company = state.company || (activeCompanies().length === 1 ? activeCompanies()[0].id : "");
  const editable = can("edit") && company;

  fill(root, toolbar(
    h("select", { class: "sel", ariaLabel: "Year", onchange: (event) => { f.year = Number(event.target.value); load(); } }, options(years, String(f.year))),
    h("select", { class: "sel", ariaLabel: "Month", onchange: (event) => { f.month = Number(event.target.value); draw(); } }, options(months, String(f.month))),
    h("span", { class: "grow" }),
    h("button", { class: "btn sm", type: "button", onclick: () => exportCsv() }, icon("download"), "Export"),
    editable ? h("button", { class: "btn primary", type: "button", onclick: () => edit(null) }, icon("plus"), "Budget a category") : null), body);

  let data;
  async function load() {
    data = await call("GET", `/api/budget?year=${f.year}${state.company ? `&company=${encodeURIComponent(state.company)}` : ""}`);
    if (!data) return fill(body, empty("Could not load the budget."));
    draw();
  }

  const pick = (values) => (f.month ? values[f.month - 1] : values.reduce((a, b) => a + b, 0));
  const category = (id) => state.boot.categories.find((item) => item.id === id);

  function draw() {
    if (!data) return;
    const rows = data.items.map((item) => ({ ...item, category: category(item.categoryId), budgetCents: pick(item.budget), actualCents: pick(item.actual) }))
      .filter((item) => item.category && (item.budgetCents || item.actualCents));
    const groups = state.boot.statementGroups.map((group) => ({ group, rows: rows.filter((item) => item.category.statementGroup === group.key).sort((a, b) => a.category.name.localeCompare(b.category.name)) }))
      .filter((item) => item.rows.length);
    const sum = (kind, key) => rows.filter((item) => item.category.kind === kind && !OUTSIDE.includes(item.category.statementGroup)).reduce((total, item) => total + item[key], 0);
    const [inBudget, inActual, outBudget, outActual] = [sum("receivable", "budgetCents"), sum("receivable", "actualCents"), sum("payable", "budgetCents"), sum("payable", "actualCents")];
    const period = f.month ? `${MONTHS[f.month - 1]} ${f.year}` : String(f.year);

    const bar = (item) => {
      const expense = item.category.kind === "payable";
      const percent = item.budgetCents ? Math.round((item.actualCents / item.budgetCents) * 100) : null;
      const bad = percent !== null && (expense ? percent > 100 : percent < 100);
      return h("td", { class: "hide-sm" }, h("div", { class: "bar-cell" }, percent === null ? h("span", { class: "muted small" }, "no budget") : [
        h("span", { class: "bar" }, h("span", { class: `fill ${bad ? "over" : "ok"}`, style: { width: `${Math.min(100, percent)}%` } })),
        h("span", { class: `small ${bad ? "neg" : ""}` }, `${percent}%`)]));
    };

    fill(body,
      h("div", { class: "cards" },
        stat(`Income · ${period}`, brl(inActual), inBudget && inActual < inBudget ? "warn" : "pos", `Budgeted: ${brl(inBudget)}`),
        stat(`Expenses · ${period}`, brl(outActual), outBudget && outActual > outBudget ? "neg" : "", `Budgeted: ${brl(outBudget)}`),
        stat("Result", brl(inActual - outActual), inActual - outActual < 0 ? "neg" : "pos", `Budgeted: ${brl(inBudget - outBudget)}`)),
      groups.length === 0 ? h("div", { class: "card" }, empty(editable ? "No budget this year. Click “Budget a category” to start." : "No budget and no bills in this period.")) :
        h("div", { class: "card flush" }, h("div", { class: "scroll" }, h("table", { class: "budget" },
          h("thead", null, h("tr", null, h("th", null, "Category"), h("th", { class: "num" }, "Budgeted"), h("th", { class: "num" }, "Actual"),
            h("th", { class: "num hide-sm" }, "Difference"), h("th", { class: "hide-sm" }, "Used"))),
          h("tbody", null, groups.map(({ group, rows: items }) => [
            h("tr", { class: "group-row" }, h("th", { colSpan: 5 }, group.label)),
            items.map((item) => {
              const diff = item.actualCents - item.budgetCents;
              const bad = item.budgetCents && (item.category.kind === "payable" ? diff > 0 : diff < 0);
              return h("tr", { class: editable ? "click" : "", onclick: editable ? () => edit(item) : null },
                h("td", null, item.category.name),
                h("td", { class: "num" }, item.budgetCents ? brl(item.budgetCents) : "—"),
                h("td", { class: "num" }, brl(item.actualCents)),
                h("td", { class: `num hide-sm ${bad ? "neg" : ""}` }, item.budgetCents ? `${diff > 0 ? "+" : ""}${brl(diff)}` : "—"),
                bar(item));
            }),
          ]))))),
      h("p", { class: "note" }, "Actual by accrual date, as in the income statement: bills paid or not, except canceled ones.",
        !can("edit") ? "" : company ? (editable ? " Click a row to change its budget." : "") : " To edit, choose a company at the top of the screen."));
  }

  function edit(item) {
    // Both kinds in one menu: income first, then expenses, grouped by income statement line.
    const select = item ? null : h("select", null, h("option", { value: "" }, "Choose the category"),
      ["receivable", "payable"].map((kind) => [...categorySelect(kind, "").querySelectorAll("optgroup")]));
    const values = (item?.budget ?? Array(12).fill(0)).map((cents) => h("input", { inputmode: "decimal", value: cents ? centsInput(cents) : "", placeholder: "0,00", autocomplete: "off" }));
    const fillAll = () => { for (const input of values.slice(1)) input.value = values[0].value; };
    const copyLastYear = async () => {
      const id = item?.categoryId ?? select.value;
      if (!id) return toast("Choose the category first.");
      const last = await call("GET", `/api/budget?year=${f.year - 1}&company=${encodeURIComponent(company)}`);
      const found = last?.items.find((row) => row.categoryId === id);
      if (!found || found.actual.every((cents) => !cents)) return toast(`Nothing registered in this category in ${f.year - 1}.`);
      found.actual.forEach((cents, index) => (values[index].value = cents ? centsInput(cents) : ""));
    };
    formDialog(item ? `Budget ${f.year}: ${item.category.name}` : `Budget a category in ${f.year}`, [
      select ? field("Category", select) : null,
      h("div", { class: "month-grid" }, values.map((input, index) => field(MONTHS[index], input))),
      h("div", { class: "actions" },
        h("button", { class: "btn sm", type: "button", onclick: fillAll }, "Repeat January in every month"),
        h("button", { class: "btn sm", type: "button", onclick: copyLastYear }, `Use the actual of ${f.year - 1}`)),
      h("p", { class: "muted small" }, `Company: ${state.boot.companies.find((c) => c.id === company)?.name ?? ""}. Leave a month without a budget empty.`),
    ], async () => {
      const id = item?.categoryId ?? select.value;
      if (!id) return "Choose the category.";
      const months = values.map((input) => (input.value.trim() ? toCents(input.value) : 0));
      if (months.some((cents) => cents === null || cents < 0)) return "Enter the amounts as in 1.234,56.";
      const message = await submit("PUT", "/api/budget", { companyId: company, categoryId: id, year: f.year, months });
      if (message) return message;
      toast("Budget saved.");
      load();
    }, { wide: true });
  }

  function exportCsv() {
    if (!data) return;
    const out = [];
    for (const item of data.items) {
      const cat = category(item.categoryId);
      if (!cat) continue;
      out.push([cat.name, "Budgeted", ...item.budget.map((c) => c / 100), item.budget.reduce((a, b) => a + b, 0) / 100]);
      out.push([cat.name, "Actual", ...item.actual.map((c) => c / 100), item.actual.reduce((a, b) => a + b, 0) / 100]);
    }
    downloadCsv(`budget-${f.year}.csv`, ["Category", "Type", ...MONTHS, "Total"], out);
  }

  await load();
}
