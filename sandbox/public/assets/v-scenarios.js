// Scenarios: the next twelve months of result and cash under three sets of assumptions
// (pessimistic, realistic, optimistic), each a change against what the company has been doing.

import { fill, h, icon, toast } from "/assets/ui.js";
import { brl, brlShort, call, can, card, companyQuery, downloadCsv, empty, field, formDialog, MONTHS, row, stat, submit, toolbar } from "/assets/shared.js";
import { linesChart } from "/assets/chart.js";

const f = { months: 6 };
const TONES = { pessimistic: "low", realistic: "mid", optimistic: "high" };

const label = (month) => `${MONTHS[Number(month.slice(5, 7)) - 1]}/${month.slice(2, 4)}`;
const signed = (value) => `${value > 0 ? "+" : ""}${value.toLocaleString("pt-BR")}%`;

export async function render(root) {
  const body = h("div");
  let data;
  fill(root, toolbar(
    field("Based on", h("select", { class: "sel", onchange: (event) => { f.months = Number(event.target.value); load(); } },
      [3, 6, 12].map((n) => h("option", { value: String(n), selected: f.months === n }, `The last ${n} months`)))),
    h("span", { class: "grow" }),
    h("button", { class: "btn sm", type: "button", onclick: () => exportCsv() }, icon("download"), "Export")), body);

  async function load() {
    data = await call("GET", `/api/scenarios?months=${f.months}${companyQuery()}`);
    if (!data) return fill(body, empty("The scenarios could not be built."));
    const { base } = data;
    if (!base.revenueCents && !base.fixedCents) return fill(body, empty(`Nothing registered in the last ${f.months} complete months, so there is nothing to project from.`));
    const rate = base.revenueCents ? (base.variableCents / base.revenueCents) * 100 : 0;
    const months = data.scenarios[0].months.map((item) => label(item.month));
    fill(body,
      h("div", { class: "cards" },
        stat("Revenue a month (base)", brl(base.revenueCents), "", `Average of the last ${data.baseMonths} months`),
        stat("Variable expenses (base)", `${(Math.round(rate * 10) / 10).toLocaleString("pt-BR")}%`, "", `${brl(base.variableCents)} a month`),
        stat("Fixed expenses (base)", brl(base.fixedCents), "", "A month"),
        stat("Cash today", brl(data.startingCashCents), data.startingCashCents < 0 ? "neg" : "", "Where every scenario starts")),
      h("div", { class: "scen" }, data.scenarios.map((item) => {
        const a = item.assumptions;
        return card(
          h("div", { class: "head-row" }, h("h3", null, item.label),
            can("edit") ? h("button", { class: "btn sm", type: "button", onclick: () => edit(item) }, icon("edit"), "Assumptions") : null),
          h("p", { class: "note" }, `Revenue ${signed(a.revenuePercent)}${a.growthPercent ? `, then ${signed(a.growthPercent)} a month` : ""} · variable ${signed(a.variablePercent)} · fixed ${signed(a.fixedPercent)} · `
            + `${a.defaultPercent.toLocaleString("pt-BR")}% never paid · customers pay ${a.delayMonths ? `${a.delayMonths} month${a.delayMonths === 1 ? "" : "s"} late` : "in the month"}`),
          h("dl", { class: "facts" },
            h("dt", null, "Revenue in 12 months"), h("dd", null, brl(item.totals.revenueCents)),
            h("dt", null, "Result in 12 months"), h("dd", { class: item.totals.resultCents < 0 ? "neg" : "pos" }, brl(item.totals.resultCents)),
            h("dt", null, "Break-even revenue a month"), h("dd", null, item.breakEvenCents === null ? "—" : brl(item.breakEvenCents)),
            h("dt", null, "Lowest cash"), h("dd", { class: item.lowestCashCents < 0 ? "neg" : "" }, `${brl(item.lowestCashCents)} in ${label(item.lowestCashMonth)}`),
            h("dt", null, "Cash after 12 months"), h("dd", { class: item.months.at(-1).cashCents < 0 ? "neg" : "" }, brl(item.months.at(-1).cashCents))),
          h("p", { class: `note ${item.negativeMonth ? "neg" : "pos"}` }, item.negativeMonth
            ? `The cash runs out in ${label(item.negativeMonth)}: ${brl(-item.lowestCashCents)} more is needed to get through.`
            : "The cash stays positive all year."));
      })),
      card(h("h3", null, "Cash at the end of each month"),
        linesChart(months, data.scenarios.map((item) => ({ name: item.label, tone: TONES[item.key], values: item.months.map((m) => m.cashCents) })), { format: brl, axis: brlShort, label: "Cash in each scenario" })),
      h("div", { class: "card flush" }, h("div", { class: "scroll" }, h("table", null,
        h("thead", null,
          h("tr", null, h("th", null), data.scenarios.map((item) => h("th", { class: "num", colSpan: 3 }, item.label))),
          h("tr", null, h("th", null, "Month"), data.scenarios.map(() => [h("th", { class: "num" }, "Revenue"), h("th", { class: "num" }, "Result"), h("th", { class: "num" }, "Cash")]))),
        h("tbody", null, months.map((name, index) => h("tr", null, h("td", null, name), data.scenarios.map((item) => {
          const m = item.months[index];
          return [h("td", { class: "num" }, brl(m.revenueCents)), h("td", { class: `num ${m.resultCents < 0 ? "neg" : ""}` }, brl(m.resultCents)), h("td", { class: `num strong ${m.cashCents < 0 ? "neg" : ""}` }, brl(m.cashCents))];
        }))))))),
      h("p", { class: "note" }, "Each scenario starts from the average of the last complete months, by accrual, and changes it by its assumptions. Expenses are paid in their month; what customers never pay is a loss in the result. "
        + "Investments, loans, profit distributions and other income are not projected, and the open bills are not read: for those, see Cash flow."));
  }

  function edit(item) {
    const a = item.assumptions;
    const number = (value, step = "0.1") => h("input", { type: "number", step, value: String(value) });
    const revenue = number(a.revenuePercent), growth = number(a.growthPercent), variable = number(a.variablePercent), fixed = number(a.fixedPercent), unpaid = number(a.defaultPercent);
    const delay = h("select", null, [0, 1, 2, 3, 4, 5, 6].map((n) => h("option", { value: String(n), selected: n === a.delayMonths }, n === 0 ? "In the month of the sale" : `${n} month${n === 1 ? "" : "s"} later`)));
    formDialog(`${item.label} scenario`, [
      row(field("Revenue against the base (%)", revenue, "−15 means selling 15% less than the average."), field("Growth a month (%)", growth, "On top of the line before, every month.")),
      row(field("Variable expenses against the base (%)", variable, "+5 means each sale costs 5% more than today."), field("Fixed expenses against the base (%)", fixed, "Raises, rent adjustments, new hires.")),
      row(field("Sales never paid (%)", unpaid, "Customers who default."), field("Customers pay", delay)),
    ], async () => {
      const read = (input) => (input.value.trim() === "" ? NaN : Number(input.value));
      const body = { revenuePercent: read(revenue), growthPercent: read(growth), variablePercent: read(variable), fixedPercent: read(fixed), defaultPercent: read(unpaid), delayMonths: Number(delay.value) };
      if (Object.values(body).some((value) => Number.isNaN(value))) return "Fill in every field with a number.";
      const message = await submit("PUT", `/api/scenarios/${item.key}`, body);
      if (!message) {
        toast("Assumptions saved.");
        load();
      }
      return message;
    }, { wide: true });
  }

  function exportCsv() {
    if (!data) return;
    downloadCsv("scenarios.csv", ["Month", ...data.scenarios.flatMap((item) => [`${item.label}: revenue`, `${item.label}: result`, `${item.label}: cash`])],
      data.scenarios[0].months.map((first, index) => [first.month, ...data.scenarios.flatMap((item) => [item.months[index].revenueCents / 100, item.months[index].resultCents / 100, item.months[index].cashCents / 100])]));
  }
  await load();
}
