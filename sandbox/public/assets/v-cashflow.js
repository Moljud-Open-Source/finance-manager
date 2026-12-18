// Cash flow: actual and forecast money, by day or by month, with the running balance.

import { fill, h, icon } from "/assets/ui.js";
import { accountsFor, addDays, brl, brlShort, call, card, downloadCsv, empty, fmtDate, MONTHS, options, state, stat, today, toolbar } from "/assets/shared.js";
import { flowChart } from "/assets/chart.js";

const f = { group: "day", from: today().slice(0, 8) + "01", to: "", account: "" };

export async function render(root) {
  if (!f.to) f.to = addDays(f.from, 59);
  const body = h("div");
  const accounts = accountsFor(state.company);
  if (f.account && !accounts.some((item) => item.id === f.account)) f.account = "";
  const set = (key) => (event) => { f[key] = event.target.value; load(); };
  const presets = [
    ["Next 30 days", () => [today(), addDays(today(), 30), "day"]],
    ["Next 90 days", () => [today(), addDays(today(), 90), "day"]],
    ["This year, by month", () => [`${today().slice(0, 4)}-01-01`, `${today().slice(0, 4)}-12-31`, "month"]],
    ["Next 12 months", () => [`${today().slice(0, 8)}01`, addDays(`${today().slice(0, 8)}01`, 365), "month"]],
  ];
  const from = h("input", { type: "date", class: "sel", value: f.from, ariaLabel: "From", onchange: set("from") });
  const to = h("input", { type: "date", class: "sel", value: f.to, ariaLabel: "To", onchange: set("to") });
  const group = h("select", { class: "sel", ariaLabel: "Group", onchange: set("group") },
    h("option", { value: "day", selected: f.group === "day" }, "By day"), h("option", { value: "month", selected: f.group === "month" }, "By month"));
  fill(root,
    h("div", { class: "chips" }, presets.map(([label, make]) => h("button", { class: "chip", type: "button", onclick: () => { [f.from, f.to, f.group] = make(); render(root); } }, label))),
    toolbar(from, to, group, h("select", { class: "sel", ariaLabel: "Account", onchange: set("account") }, options(accounts, f.account, "All accounts"))),
    body);
  let data;
  async function load() {
    data = await call("GET", `/api/cashflow?from=${f.from}&to=${f.to}&group=${f.group}${state.company ? `&company=${state.company}` : ""}${f.account ? `&account=${f.account}` : ""}`);
    if (!data) return fill(body, empty("Choose a valid period."));
    const label = (period) => (f.group === "day" ? fmtDate(period).slice(0, 5) : `${MONTHS[Number(period.slice(5, 7)) - 1]}/${period.slice(2, 4)}`);
    const sum = (key) => data.rows.reduce((total, item) => total + item[key], 0);
    const last = data.rows.at(-1)?.balance ?? data.openingCents;
    const lowest = data.rows.reduce((min, item) => Math.min(min, item.balance), data.openingCents);
    fill(body,
      h("div", { class: "cards" },
        stat("Opening balance", brl(data.openingCents), data.openingCents < 0 ? "neg" : ""),
        stat("Money in", brl(sum("inRealized") + sum("inPlanned")), "pos", `${brl(sum("inPlanned"))} forecast`),
        stat("Money out", brl(sum("outRealized") + sum("outPlanned")), "neg", `${brl(sum("outPlanned"))} forecast`),
        stat("Closing balance", brl(last), last < 0 ? "neg" : "", lowest < 0 ? `Lowest balance: ${brl(lowest)}` : null)),
      data.plannedIncluded ? null : h("p", { class: "note" }, "With one account chosen, only actual money shows: open bills do not have a bank account yet."),
      card(flowChart(data.rows.map((item) => ({ x: label(item.period), inc: item.inRealized + item.inPlanned, out: item.outRealized + item.outPlanned, bal: item.balance })),
        { format: brl, axis: brlShort, label: "Cash flow" })),
      h("div", { class: "card flush" },
        h("div", { class: "card-head" }, h("h3", null, "Detail"), h("button", { class: "btn sm", type: "button", onclick: exportCsv }, icon("download"), "Export")),
        h("div", { class: "scroll" }, h("table", null,
          h("thead", null, h("tr", null, h("th", null, f.group === "day" ? "Day" : "Month"), h("th", { class: "num" }, "Actual in"), h("th", { class: "num" }, "Actual out"),
            h("th", { class: "num" }, "Forecast in"), h("th", { class: "num" }, "Forecast out"), h("th", { class: "num" }, "Balance"))),
          h("tbody", null, data.rows.filter((item) => f.group === "month" || item.inRealized || item.outRealized || item.inPlanned || item.outPlanned).map((item) => h("tr", { class: item.period === today() ? "sel" : "" },
            h("td", { class: "date" }, label(item.period)),
            h("td", { class: "num pos" }, item.inRealized ? brl(item.inRealized) : "—"),
            h("td", { class: "num neg" }, item.outRealized ? brl(item.outRealized) : "—"),
            h("td", { class: "num pos soft" }, item.inPlanned ? brl(item.inPlanned) : "—"),
            h("td", { class: "num neg soft" }, item.outPlanned ? brl(item.outPlanned) : "—"),
            h("td", { class: `num ${item.balance < 0 ? "neg" : ""}` }, brl(item.balance)))))))));
  }
  function exportCsv() {
    downloadCsv("cash-flow.csv", ["Period", "Actual in", "Actual out", "Forecast in", "Forecast out", "Balance"],
      data.rows.map((item) => [item.period, item.inRealized / 100, item.outRealized / 100, item.inPlanned / 100, item.outPlanned / 100, item.balance / 100]));
  }
  await load();
}
