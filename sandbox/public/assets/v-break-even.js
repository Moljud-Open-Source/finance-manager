// Break-even point: how much the company must sell a month for the result to be zero,
// from the average of its last months, and how far its sales are from that.

import { fill, h } from "/assets/ui.js";
import { brl, brlShort, call, card, centsInput, companyQuery, empty, field, MONTHS, stat, toCents, toolbar } from "/assets/shared.js";
import { linesChart } from "/assets/chart.js";

// The two amounts are typed here and kept only while the app is open.
const f = { months: 6, loansCents: 0, profitCents: 0 };

const label = (month) => `${MONTHS[Number(month.slice(5, 7)) - 1]}/${month.slice(2, 4)}`;
const percent = (value) => (value === null ? "—" : `${(Math.round(value * 10) / 10).toLocaleString("pt-BR")}%`);

export async function render(root) {
  const body = h("div");
  const amount = (key, name) => {
    const input = h("input", { class: "sel", value: centsInput(f[key]), inputmode: "decimal", ariaLabel: name, onchange: () => { f[key] = Math.max(0, toCents(input.value) ?? 0); input.value = centsInput(f[key]); draw(); } });
    return field(name, input);
  };
  fill(root, toolbar(
    field("Based on", h("select", { class: "sel", onchange: (event) => { f.months = Number(event.target.value); load(); } },
      [3, 6, 12].map((n) => h("option", { value: String(n), selected: f.months === n }, `The last ${n} months`)))),
    amount("loansCents", "Loan repayments a month (R$)"),
    amount("profitCents", "Profit wanted a month (R$)")), body);

  let data;
  async function load() {
    data = await call("GET", `/api/break-even?months=${f.months}${companyQuery()}`);
    draw();
  }
  function draw() {
    if (!data) return fill(body, empty("The break-even point could not be calculated."));
    const { average: avg } = data;
    if (!avg.revenueCents) return fill(body, empty(`No revenue registered in the last ${f.months} complete months, so there is nothing to calculate from.`));
    const margin = avg.revenueCents - avg.variableCents;
    const rate = margin / avg.revenueCents;
    const need = (extra) => (rate > 0 ? Math.round((avg.fixedCents + extra) / rate) : null);
    const kinds = [
      ["Accounting", "Pays every fixed expense: the result is zero.", need(0)],
      ["Financial", "Also pays the loan repayments, which leave the bank but are not in the result.", need(f.loansCents)],
      ["Economic", "Also leaves the profit wanted.", need(f.profitCents)],
    ];
    const accounting = kinds[0][2];
    const safety = accounting === null ? null : ((avg.revenueCents - accounting) / avg.revenueCents) * 100;
    fill(body,
      h("div", { class: "cards" },
        stat("Average revenue a month", brl(avg.revenueCents)),
        stat("Contribution margin", percent(rate * 100), rate <= 0 ? "neg" : "", `${brl(margin)} after ${brl(avg.variableCents)} of variable expenses`),
        stat("Fixed expenses a month", brl(avg.fixedCents)),
        stat("Break-even revenue", accounting === null ? "—" : brl(accounting), accounting !== null && accounting > avg.revenueCents ? "neg" : "pos",
          accounting === null ? "Variable expenses take all the revenue" : safety >= 0 ? `Sales can fall ${percent(safety)} before a loss` : `Sales must grow ${percent((accounting / avg.revenueCents - 1) * 100)}`)),
      card(h("h3", null, "The three break-even points"),
        h("div", { class: "scroll" }, h("table", null,
          h("thead", null, h("tr", null, h("th", null, "Break-even"), h("th", null, "What it pays"), h("th", { class: "num" }, "Revenue needed a month"), h("th", { class: "num" }, "Against the average"))),
          h("tbody", null, kinds.map(([name, what, cents]) => h("tr", null,
            h("td", null, h("b", null, name)), h("td", null, what),
            h("td", { class: "num strong" }, cents === null ? "—" : brl(cents)),
            h("td", { class: `num ${cents === null || cents > avg.revenueCents ? "neg" : "pos"}` }, cents === null ? "—" : cents > avg.revenueCents ? `${brl(cents - avg.revenueCents)} short` : `${brl(avg.revenueCents - cents)} above`))))))),
      card(h("h3", null, "Revenue against the break-even point"),
        linesChart(data.months.map((item) => label(item.month)), [
          { name: "Revenue", tone: "mid", values: data.months.map((item) => item.revenueCents) },
          ...(accounting === null ? [] : [{ name: "Break-even (accounting)", tone: "low", values: data.months.map(() => accounting) }]),
        ], { format: brl, axis: brlShort, label: "Revenue against the break-even point" })),
      h("div", { class: "card flush" }, h("div", { class: "scroll" }, h("table", null,
        h("thead", null, h("tr", null, h("th", null, "Month"), h("th", { class: "num" }, "Revenue"), h("th", { class: "num" }, "Variable"), h("th", { class: "num" }, "Contribution margin"),
          h("th", { class: "num" }, "Margin %"), h("th", { class: "num" }, "Fixed"), h("th", { class: "num" }, "Left over"))),
        h("tbody", null, [...data.months.map((item) => [label(item.month), item]), ["Average", avg]].map(([name, item], index) => {
          const left = item.revenueCents - item.variableCents - item.fixedCents;
          return h("tr", { class: index === data.months.length ? "total" : "" }, h("td", null, name), h("td", { class: "num" }, brl(item.revenueCents)), h("td", { class: "num" }, brl(item.variableCents)),
            h("td", { class: "num" }, brl(item.revenueCents - item.variableCents)),
            h("td", { class: "num" }, percent(item.revenueCents ? ((item.revenueCents - item.variableCents) / item.revenueCents) * 100 : null)),
            h("td", { class: "num" }, brl(item.fixedCents)), h("td", { class: `num ${left < 0 ? "neg" : ""}` }, brl(left)));
        }))))),
      h("p", { class: "note" }, "By accrual, from complete months (the current one is left out). Revenue is the gross revenue; financial and other income do not count. "
        + "Which expenses are fixed and which are variable is set in Registers › Categories."));
  }
  await load();
}
