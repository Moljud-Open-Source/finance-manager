// Cash flow: realized and planned money, by day or by month, with the running balance.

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
    ["Próximos 30 dias", () => [today(), addDays(today(), 30), "day"]],
    ["Próximos 90 dias", () => [today(), addDays(today(), 90), "day"]],
    ["Este ano, por mês", () => [`${today().slice(0, 4)}-01-01`, `${today().slice(0, 4)}-12-31`, "month"]],
    ["Próximos 12 meses", () => [`${today().slice(0, 8)}01`, addDays(`${today().slice(0, 8)}01`, 365), "month"]],
  ];
  const from = h("input", { type: "date", class: "sel", value: f.from, ariaLabel: "De", onchange: set("from") });
  const to = h("input", { type: "date", class: "sel", value: f.to, ariaLabel: "Até", onchange: set("to") });
  const group = h("select", { class: "sel", ariaLabel: "Agrupar", onchange: set("group") },
    h("option", { value: "day", selected: f.group === "day" }, "Por dia"), h("option", { value: "month", selected: f.group === "month" }, "Por mês"));
  fill(root,
    h("div", { class: "chips" }, presets.map(([label, make]) => h("button", { class: "chip", type: "button", onclick: () => { [f.from, f.to, f.group] = make(); render(root); } }, label))),
    toolbar(from, to, group, h("select", { class: "sel", ariaLabel: "Conta", onchange: set("account") }, options(accounts, f.account, "Todas as contas"))),
    body);
  let data;
  async function load() {
    data = await call("GET", `/api/cashflow?from=${f.from}&to=${f.to}&group=${f.group}${state.company ? `&company=${state.company}` : ""}${f.account ? `&account=${f.account}` : ""}`);
    if (!data) return fill(body, empty("Escolha um período válido."));
    const label = (period) => (f.group === "day" ? fmtDate(period).slice(0, 5) : `${MONTHS[Number(period.slice(5, 7)) - 1]}/${period.slice(2, 4)}`);
    const sum = (key) => data.rows.reduce((total, item) => total + item[key], 0);
    const last = data.rows.at(-1)?.balance ?? data.openingCents;
    const lowest = data.rows.reduce((min, item) => Math.min(min, item.balance), data.openingCents);
    fill(body,
      h("div", { class: "cards" },
        stat("Saldo inicial", brl(data.openingCents), data.openingCents < 0 ? "neg" : ""),
        stat("Entradas", brl(sum("inRealized") + sum("inPlanned")), "pos", `${brl(sum("inPlanned"))} previsto`),
        stat("Saídas", brl(sum("outRealized") + sum("outPlanned")), "neg", `${brl(sum("outPlanned"))} previsto`),
        stat("Saldo final", brl(last), last < 0 ? "neg" : "", lowest < 0 ? `Menor saldo: ${brl(lowest)}` : null)),
      data.plannedIncluded ? null : h("p", { class: "note" }, "Com uma conta escolhida, só aparece o realizado: as contas em aberto ainda não têm conta bancária."),
      card(flowChart(data.rows.map((item) => ({ x: label(item.period), inc: item.inRealized + item.inPlanned, out: item.outRealized + item.outPlanned, bal: item.balance })),
        { format: brl, axis: brlShort, label: "Fluxo de caixa" })),
      h("div", { class: "card flush" },
        h("div", { class: "card-head" }, h("h3", null, "Detalhe"), h("button", { class: "btn sm", type: "button", onclick: exportCsv }, icon("download"), "Exportar")),
        h("div", { class: "scroll" }, h("table", null,
          h("thead", null, h("tr", null, h("th", null, f.group === "day" ? "Dia" : "Mês"), h("th", { class: "num" }, "Entradas realizadas"), h("th", { class: "num" }, "Saídas realizadas"),
            h("th", { class: "num" }, "Entradas previstas"), h("th", { class: "num" }, "Saídas previstas"), h("th", { class: "num" }, "Saldo"))),
          h("tbody", null, data.rows.filter((item) => f.group === "month" || item.inRealized || item.outRealized || item.inPlanned || item.outPlanned).map((item) => h("tr", { class: item.period === today() ? "sel" : "" },
            h("td", { class: "date" }, label(item.period)),
            h("td", { class: "num pos" }, item.inRealized ? brl(item.inRealized) : "—"),
            h("td", { class: "num neg" }, item.outRealized ? brl(item.outRealized) : "—"),
            h("td", { class: "num pos soft" }, item.inPlanned ? brl(item.inPlanned) : "—"),
            h("td", { class: "num neg soft" }, item.outPlanned ? brl(item.outPlanned) : "—"),
            h("td", { class: `num ${item.balance < 0 ? "neg" : ""}` }, brl(item.balance)))))))));
  }
  function exportCsv() {
    downloadCsv("fluxo-de-caixa.csv", ["Período", "Entradas realizadas", "Saídas realizadas", "Entradas previstas", "Saídas previstas", "Saldo"],
      data.rows.map((item) => [item.period, item.inRealized / 100, item.outRealized / 100, item.inPlanned / 100, item.outPlanned / 100, item.balance / 100]));
  }
  await load();
}
