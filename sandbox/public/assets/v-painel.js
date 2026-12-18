// Dashboard: balances, what is due, what waits for approval, and the balance of the next 30 days.

import { fill, h, toast } from "/assets/ui.js";
import { brl, brlShort, call, can, card, companyQuery, empty, fmtDay, state, stat, statusTag } from "/assets/shared.js";
import { lineChart } from "/assets/chart.js";

export async function render(root) {
  const data = await call("GET", `/api/dashboard?${companyQuery().slice(1)}`);
  if (!data) return fill(root, empty("Não foi possível carregar o painel."));
  const go = (hash) => () => (location.hash = hash);
  const { payable, receivable } = data;

  const quick = h("div", { class: "cards" },
    stat("Saldo em contas", brl(data.totalCents), data.totalCents < 0 ? "neg" : "", `${data.accounts.length} conta${data.accounts.length === 1 ? "" : "s"}`),
    stat("A pagar vencidas", brl(payable.overdueCents), payable.overdueCents ? "neg" : "", `${payable.overdueCount} conta${payable.overdueCount === 1 ? "" : "s"}`, go("#/pagar?status=vencidos")),
    stat("A pagar hoje", brl(payable.todayCents), "", `Próximos 7 dias: ${brl(payable.weekCents)}`, go("#/pagar")),
    stat("A receber vencidas", brl(receivable.overdueCents), receivable.overdueCents ? "neg" : "", `${receivable.overdueCount} conta${receivable.overdueCount === 1 ? "" : "s"}`, go("#/receber?status=vencidos")),
    stat("A receber hoje", brl(receivable.todayCents), "", `Próximos 7 dias: ${brl(receivable.weekCents)}`, go("#/receber")),
    stat("Aguardando aprovação", brl(payable.awaitingCents), payable.awaitingCount ? "warn" : "", `${payable.awaitingCount} conta${payable.awaitingCount === 1 ? "" : "s"}${can("approve") && payable.awaitingCount ? " · clique para aprovar" : ""}`, go("#/pagar?status=aguardando")),
  );

  const month = card(
    h("h3", null, "Realizado no mês"),
    h("div", { class: "mini" },
      h("div", null, h("span", null, "Entradas"), h("b", { class: "pos" }, brl(data.month.incomeCents))),
      h("div", null, h("span", null, "Saídas"), h("b", { class: "neg" }, brl(data.month.expenseCents))),
      h("div", null, h("span", null, "Resultado de caixa"), h("b", { class: data.month.incomeCents - data.month.expenseCents < 0 ? "neg" : "pos" }, brl(data.month.incomeCents - data.month.expenseCents)))),
    data.unreconciled > 0
      ? h("p", { class: "note" }, h("a", { href: "#/conciliacao" }, `${data.unreconciled} movimentaç${data.unreconciled === 1 ? "ão" : "ões"} do extrato esperando conciliação`))
      : null,
  );

  const accounts = card(
    h("h3", null, "Saldo por conta"),
    data.accounts.length === 0 ? empty("Nenhuma conta bancária cadastrada.") :
      h("table", null, h("tbody", null, data.accounts.map((item) => h("tr", null,
        h("td", null, item.name, state.company ? null : h("small", { class: "sub" }, state.boot.companies.find((c) => c.id === item.companyId)?.name ?? "")),
        h("td", { class: `num ${item.balanceCents < 0 ? "neg" : ""}` }, brl(item.balanceCents)))))),
  );

  const lowest = data.projection.reduce((min, point) => (point.balanceCents < min.balanceCents ? point : min), data.projection[0]);
  const projection = card(
    h("h3", null, "Saldo projetado: próximos 30 dias"),
    h("p", { class: "note" }, "Saldo de hoje mais o que vence em cada dia (contas abertas e vencidas contam a partir de hoje).",
      lowest && lowest.balanceCents < 0 ? h("b", { class: "neg" }, ` O saldo fica negativo em ${fmtDay(lowest.date)}: ${brl(lowest.balanceCents)}.`) : null),
    lineChart(data.projection.map((point) => ({ x: fmtDay(point.date), y: point.balanceCents })), { format: brl, axis: brlShort, label: "Saldo projetado" }),
  );

  const upcoming = card(
    h("h3", null, "Vencidas e vencendo nos próximos 7 dias"),
    data.upcoming.length === 0 ? empty("Nada vencido ou vencendo nesta semana.") :
      h("table", null, h("tbody", null, data.upcoming.map((title) => h("tr", { class: "click", onclick: go(`#/${title.kind}?open=${title.id}`) },
        h("td", { class: "date" }, fmtDay(title.dueDate)),
        h("td", { class: "desc" }, title.description, h("small", { class: "sub" }, title.contactName || title.categoryName)),
        h("td", { class: "hide-sm" }, statusTag(title)),
        h("td", { class: `num ${title.kind === "receber" ? "pos" : "neg"}` }, `${title.kind === "receber" ? "+" : "−"} ${brl(title.amountCents)}`))))),
  );

  const demo = can("admin") ? h("div", { class: "demo-bar" },
    h("span", null, data.demo
      ? "Os dados de exemplo estão carregados: empresas, contas e lançamentos marcados com “(exemplo)” ou “Exemplo”."
      : "Quer ver o sistema funcionando com números? Carregue dados de exemplo em duas empresas fictícias. Depois é só remover."),
    h("button", { class: data.demo ? "btn sm" : "btn primary sm", type: "button", onclick: async (event) => {
      if (data.demo && !confirm("Remover todos os dados de exemplo? Seus dados reais não são afetados.")) return;
      event.target.disabled = true;
      if (await call(data.demo ? "DELETE" : "POST", "/api/demo")) {
        toast(data.demo ? "Dados de exemplo removidos." : "Dados de exemplo carregados. Escolha “Todas as empresas” no topo para ver tudo.");
        window.dispatchEvent(new Event("registers-changed"));
      } else event.target.disabled = false;
    } }, data.demo ? "Remover dados de exemplo" : "Carregar dados de exemplo")) : null;

  fill(root, demo, quick, h("div", { class: "grid2" }, projection, accounts), h("div", { class: "grid2" }, upcoming, month));
}
