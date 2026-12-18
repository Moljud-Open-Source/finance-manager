// Budget: how much each category should earn or spend, next to what it did, by
// competence date (as in the DRE). A month or the whole year. Approvers and
// administrators set it, per company, one category at a time.

import { fill, h, icon, toast } from "/assets/ui.js";
import {
  activeCompanies, brl, call, can, categorySelect, centsInput, downloadCsv, empty, field, formDialog, MONTHS, options, state, stat, submit, today, toCents, toolbar,
} from "/assets/shared.js";

const f = { year: Number(today().slice(0, 4)), month: Number(today().slice(5, 7)) }; // month 0: the whole year
const OUTSIDE = ["investimentos", "retiradas", "aportes"];

export async function render(root) {
  const body = h("div");
  const years = [];
  for (let y = Number(today().slice(0, 4)) + 1; y >= 2015; y--) years.push({ id: String(y), name: String(y) });
  const months = [{ id: "0", name: "Ano todo" }, ...MONTHS.map((name, index) => ({ id: String(index + 1), name }))];
  // Editing needs one company: the one picked at the top, or the only one there is.
  const company = state.company || (activeCompanies().length === 1 ? activeCompanies()[0].id : "");
  const editable = can("approve") && company;

  fill(root, toolbar(
    h("select", { class: "sel", ariaLabel: "Ano", onchange: (event) => { f.year = Number(event.target.value); load(); } }, options(years, String(f.year))),
    h("select", { class: "sel", ariaLabel: "Mês", onchange: (event) => { f.month = Number(event.target.value); draw(); } }, options(months, String(f.month))),
    h("span", { class: "grow" }),
    h("button", { class: "btn sm", type: "button", onclick: () => exportCsv() }, icon("download"), "Exportar"),
    editable ? h("button", { class: "btn primary", type: "button", onclick: () => edit(null) }, icon("plus"), "Orçar categoria") : null), body);

  let data;
  async function load() {
    data = await call("GET", `/api/budget?year=${f.year}${state.company ? `&company=${encodeURIComponent(state.company)}` : ""}`);
    if (!data) return fill(body, empty("Não foi possível carregar o orçamento."));
    draw();
  }

  const pick = (values) => (f.month ? values[f.month - 1] : values.reduce((a, b) => a + b, 0));
  const category = (id) => state.boot.categories.find((item) => item.id === id);

  function draw() {
    if (!data) return;
    const rows = data.items.map((item) => ({ ...item, category: category(item.categoryId), budgetCents: pick(item.budget), actualCents: pick(item.actual) }))
      .filter((item) => item.category && (item.budgetCents || item.actualCents));
    const groups = state.boot.dreGroups.map((group) => ({ group, rows: rows.filter((item) => item.category.dreGroup === group.key).sort((a, b) => a.category.name.localeCompare(b.category.name)) }))
      .filter((item) => item.rows.length);
    const sum = (kind, key) => rows.filter((item) => item.category.kind === kind && !OUTSIDE.includes(item.category.dreGroup)).reduce((total, item) => total + item[key], 0);
    const [inBudget, inActual, outBudget, outActual] = [sum("receber", "budgetCents"), sum("receber", "actualCents"), sum("pagar", "budgetCents"), sum("pagar", "actualCents")];
    const period = f.month ? `${MONTHS[f.month - 1]} de ${f.year}` : String(f.year);

    const bar = (item) => {
      const expense = item.category.kind === "pagar";
      const percent = item.budgetCents ? Math.round((item.actualCents / item.budgetCents) * 100) : null;
      const bad = percent !== null && (expense ? percent > 100 : percent < 100);
      return h("td", { class: "hide-sm" }, h("div", { class: "bar-cell" }, percent === null ? h("span", { class: "muted small" }, "sem orçamento") : [
        h("span", { class: "bar" }, h("span", { class: `fill ${bad ? "over" : "ok"}`, style: { width: `${Math.min(100, percent)}%` } })),
        h("span", { class: `small ${bad ? "neg" : ""}` }, `${percent}%`)]));
    };

    fill(body,
      h("div", { class: "cards" },
        stat(`Receitas · ${period}`, brl(inActual), inBudget && inActual < inBudget ? "warn" : "pos", `Orçado: ${brl(inBudget)}`),
        stat(`Despesas · ${period}`, brl(outActual), outBudget && outActual > outBudget ? "neg" : "", `Orçado: ${brl(outBudget)}`),
        stat("Resultado", brl(inActual - outActual), inActual - outActual < 0 ? "neg" : "pos", `Orçado: ${brl(inBudget - outBudget)}`)),
      groups.length === 0 ? h("div", { class: "card" }, empty(editable ? "Nenhum orçamento neste ano. Clique em “Orçar categoria” para começar." : "Nenhum orçamento nem lançamento neste período.")) :
        h("div", { class: "card flush" }, h("div", { class: "scroll" }, h("table", { class: "budget" },
          h("thead", null, h("tr", null, h("th", null, "Categoria"), h("th", { class: "num" }, "Orçado"), h("th", { class: "num" }, "Realizado"),
            h("th", { class: "num hide-sm" }, "Diferença"), h("th", { class: "hide-sm" }, "Usado"))),
          h("tbody", null, groups.map(({ group, rows: items }) => [
            h("tr", { class: "group-row" }, h("th", { colSpan: 5 }, group.label)),
            items.map((item) => {
              const diff = item.actualCents - item.budgetCents;
              const bad = item.budgetCents && (item.category.kind === "pagar" ? diff > 0 : diff < 0);
              return h("tr", { class: editable ? "click" : "", onclick: editable ? () => edit(item) : null },
                h("td", null, item.category.name),
                h("td", { class: "num" }, item.budgetCents ? brl(item.budgetCents) : "—"),
                h("td", { class: "num" }, brl(item.actualCents)),
                h("td", { class: `num hide-sm ${bad ? "neg" : ""}` }, item.budgetCents ? `${diff > 0 ? "+" : ""}${brl(diff)}` : "—"),
                bar(item));
            }),
          ]))))),
      h("p", { class: "note" }, "Realizado pela data de competência, como no DRE: contas pagas ou não, menos as canceladas.",
        !can("approve") ? "" : company ? (editable ? " Clique numa linha para mudar o orçamento." : "") : " Para editar, escolha uma empresa no topo da tela."));
  }

  function edit(item) {
    // Both kinds in one menu: revenue first, then expenses, grouped by DRE line.
    const select = item ? null : h("select", null, h("option", { value: "" }, "Escolha a categoria"),
      ["receber", "pagar"].map((kind) => [...categorySelect(kind, "").querySelectorAll("optgroup")]));
    const values = (item?.budget ?? Array(12).fill(0)).map((cents) => h("input", { inputmode: "decimal", value: cents ? centsInput(cents) : "", placeholder: "0,00", autocomplete: "off" }));
    const fillAll = () => { for (const input of values.slice(1)) input.value = values[0].value; };
    const copyLastYear = async () => {
      const id = item?.categoryId ?? select.value;
      if (!id) return toast("Escolha a categoria primeiro.");
      const last = await call("GET", `/api/budget?year=${f.year - 1}&company=${encodeURIComponent(company)}`);
      const found = last?.items.find((row) => row.categoryId === id);
      if (!found || found.actual.every((cents) => !cents)) return toast(`Nada lançado nesta categoria em ${f.year - 1}.`);
      found.actual.forEach((cents, index) => (values[index].value = cents ? centsInput(cents) : ""));
    };
    formDialog(item ? `Orçamento ${f.year}: ${item.category.name}` : `Orçar categoria em ${f.year}`, [
      select ? field("Categoria", select) : null,
      h("div", { class: "month-grid" }, values.map((input, index) => field(MONTHS[index], input))),
      h("div", { class: "actions" },
        h("button", { class: "btn sm", type: "button", onclick: fillAll }, "Repetir janeiro em todos os meses"),
        h("button", { class: "btn sm", type: "button", onclick: copyLastYear }, `Usar o realizado de ${f.year - 1}`)),
      h("p", { class: "muted small" }, `Empresa: ${state.boot.companies.find((c) => c.id === company)?.name ?? ""}. Deixe vazio o mês sem orçamento.`),
    ], async () => {
      const id = item?.categoryId ?? select.value;
      if (!id) return "Escolha a categoria.";
      const months = values.map((input) => (input.value.trim() ? toCents(input.value) : 0));
      if (months.some((cents) => cents === null || cents < 0)) return "Informe os valores como 1.234,56.";
      const message = await submit("PUT", "/api/budget", { companyId: company, categoryId: id, year: f.year, months });
      if (message) return message;
      toast("Orçamento salvo.");
      load();
    }, { wide: true });
  }

  function exportCsv() {
    if (!data) return;
    const out = [];
    for (const item of data.items) {
      const cat = category(item.categoryId);
      if (!cat) continue;
      out.push([cat.name, "Orçado", ...item.budget.map((c) => c / 100), item.budget.reduce((a, b) => a + b, 0) / 100]);
      out.push([cat.name, "Realizado", ...item.actual.map((c) => c / 100), item.actual.reduce((a, b) => a + b, 0) / 100]);
    }
    downloadCsv(`orcamento-${f.year}.csv`, ["Categoria", "Tipo", ...MONTHS, "Total"], out);
  }

  await load();
}
