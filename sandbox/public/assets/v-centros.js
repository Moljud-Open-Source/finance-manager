// Result of each cost center in a period.

import { fill, h } from "/assets/ui.js";
import { brl, call, card, empty, monthBounds, monthName, nameOf, shiftMonth, state, today, toolbar } from "/assets/shared.js";
import { icon } from "/assets/ui.js";

const f = { month: today().slice(0, 7), regime: "competencia", year: false };

export async function render(root) {
  const body = h("div");
  const step = (n) => () => { f.month = shiftMonth(f.month, f.year ? 12 * n : n); render(root); };
  fill(root, toolbar(
    h("button", { class: "icon-btn", type: "button", ariaLabel: "Anterior", onclick: step(-1) }, icon("left")),
    h("span", { class: "month-label" }, f.year ? `Ano de ${f.month.slice(0, 4)}` : monthName(f.month)),
    h("button", { class: "icon-btn", type: "button", ariaLabel: "Próximo", onclick: step(1) }, icon("right")),
    h("select", { class: "sel", ariaLabel: "Período", onchange: (event) => { f.year = event.target.value === "year"; render(root); } },
      h("option", { value: "month", selected: !f.year }, "Mês"), h("option", { value: "year", selected: f.year }, "Ano")),
    h("select", { class: "sel", ariaLabel: "Regime", onchange: (event) => { f.regime = event.target.value; render(root); } },
      h("option", { value: "competencia", selected: f.regime === "competencia" }, "Competência"), h("option", { value: "caixa", selected: f.regime === "caixa" }, "Caixa"))), body);
  const [from, to] = f.year ? [`${f.month.slice(0, 4)}-01-01`, `${f.month.slice(0, 4)}-12-31`] : monthBounds(f.month);
  const data = await call("GET", `/api/cost-center-report?from=${from}&to=${to}&regime=${f.regime}${state.company ? `&company=${state.company}` : ""}`);
  if (!data) return;
  if (data.items.length === 0) return fill(body, empty("Nada lançado neste período."));
  const items = data.items.map((item) => ({ ...item, name: item.costCenterId ? nameOf("costCenters", item.costCenterId) : "Sem centro de custo" }))
    .sort((a, b) => (a.costCenterId ? 0 : 1) - (b.costCenterId ? 0 : 1) || b.expenseCents - a.expenseCents);
  const max = Math.max(...items.map((item) => Math.max(item.incomeCents, item.expenseCents)), 1);
  const total = (key) => items.reduce((sum, item) => sum + item[key], 0);
  fill(body, card(h("div", { class: "scroll" }, h("table", null,
    h("thead", null, h("tr", null, h("th", null, "Centro de custo"), h("th", { class: "num" }, "Receitas"), h("th", { class: "num" }, "Despesas"), h("th", { class: "num" }, "Resultado"), h("th", { class: "hide-sm" }, "Despesas (proporção)"))),
    h("tbody", null, items.map((item) => h("tr", null,
      h("td", null, item.name),
      h("td", { class: "num pos" }, brl(item.incomeCents)),
      h("td", { class: "num neg" }, brl(item.expenseCents)),
      h("td", { class: `num strong ${item.resultCents < 0 ? "neg" : "pos"}` }, brl(item.resultCents)),
      h("td", { class: "hide-sm barcell" }, h("span", { class: "hbar", style: { width: `${(item.expenseCents / max) * 100}%` } })))),
      h("tr", { class: "total" }, h("td", null, "Total"), h("td", { class: "num" }, brl(total("incomeCents"))), h("td", { class: "num" }, brl(total("expenseCents"))),
        h("td", { class: "num" }, brl(total("resultCents"))), h("td", { class: "hide-sm" }))))),
    h("p", { class: "note" }, "Contas rateadas entram em cada centro pela sua porcentagem. Investimentos, distribuição de lucros e aportes ficam de fora.")));
}
