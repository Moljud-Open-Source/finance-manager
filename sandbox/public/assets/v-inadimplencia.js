// Overdue report: who owes money (or whom the company owes), how much and for how
// long, in age brackets. A row opens that contact's overdue bills.

import { fill, h, icon } from "/assets/ui.js";
import { brl, call, downloadCsv, empty, fmtDate, fmtDoc, stat, state, toolbar } from "/assets/shared.js";

const f = { kind: "receber" };
const BRACKETS = ["1 a 30 dias", "31 a 60 dias", "61 a 90 dias", "Mais de 90 dias"];

export async function render(root) {
  const body = h("div");
  const receivable = () => f.kind === "receber";
  const tabs = h("div", { class: "chips" }, [["receber", "Clientes que devem"], ["pagar", "Contas a pagar atrasadas"]].map(([value, label]) =>
    h("button", { class: "chip", type: "button", ariaPressed: String(f.kind === value), onclick: () => { f.kind = value; render(root); } }, label)));
  let data;
  fill(root, h("div", { class: "head-row" }, tabs, h("div", { class: "tools end" },
    h("button", { class: "btn sm", type: "button", onclick: () => exportCsv() }, icon("download"), "Exportar"))), body);

  data = await call("GET", `/api/aging?kind=${f.kind}${state.company ? `&company=${encodeURIComponent(state.company)}` : ""}`);
  if (!data) return fill(body, empty("Não foi possível montar o relatório."));
  const book = data.overdueCents + data.upcomingCents;
  const share = book ? Math.round((data.overdueCents / book) * 1000) / 10 : 0;

  fill(body,
    h("div", { class: "cards" },
      stat(receivable() ? "Vencido a receber" : "Vencido a pagar", brl(data.overdueCents), data.overdueCents ? "neg" : "",
        `${data.items.reduce((sum, item) => sum + item.count, 0)} conta(s) de ${data.items.length} ${receivable() ? "cliente(s)" : "fornecedor(es)"}`),
      stat("Do total em aberto", `${share.toLocaleString("pt-BR")}%`, share > 10 ? "warn" : "", `A vencer: ${brl(data.upcomingCents)}`),
      ...data.bracketsCents.map((cents, index) => stat(BRACKETS[index], brl(cents), cents && index >= 2 ? "neg" : ""))),
    data.items.length === 0 ? h("div", { class: "card" }, empty(receivable() ? "Nenhum cliente com conta vencida. Ótimo." : "Nenhuma conta a pagar atrasada.")) :
      h("div", { class: "card flush" }, h("div", { class: "scroll" }, h("table", null,
        h("thead", null, h("tr", null,
          h("th", null, receivable() ? "Cliente" : "Fornecedor"),
          h("th", { class: "hide-md" }, "Contato"),
          h("th", { class: "num" }, "Contas"),
          h("th", { class: "hide-sm" }, "Mais antiga"),
          BRACKETS.map((label) => h("th", { class: "num hide-sm" }, label.replace(" dias", "d").replace("Mais de ", "+"))),
          h("th", { class: "num" }, "Total"))),
        h("tbody", null, data.items.map((item) => h("tr", { class: "click", onclick: () => (location.hash = `#/${f.kind}?status=vencidos&contact=${item.contactId ?? ""}`) },
          h("td", { class: "desc" }, item.name, item.document ? h("small", { class: "sub" }, fmtDoc(item.document)) : null),
          h("td", { class: "hide-md" }, [item.phone, item.email].filter(Boolean).join(" · ") || "—"),
          h("td", { class: "num" }, item.count),
          h("td", { class: `hide-sm ${item.days > 60 ? "neg" : ""}` }, `${fmtDate(item.oldestDue)} (${item.days} dia${item.days === 1 ? "" : "s"})`),
          item.bracketsCents.map((cents) => h("td", { class: "num hide-sm" }, cents ? brl(cents) : "—")),
          h("td", { class: "num strong" }, brl(item.totalCents)))))))),
    h("p", { class: "note" }, receivable()
      ? "Contas a receber vencidas e não recebidas, por cliente. Clique num cliente para ver as contas e registrar o recebimento."
      : "Contas a pagar aprovadas, vencidas e ainda não pagas. Contas aguardando aprovação não entram."));

  function exportCsv() {
    if (!data) return;
    downloadCsv(`inadimplencia-${f.kind}.csv`, [receivable() ? "Cliente" : "Fornecedor", "CPF/CNPJ", "Telefone", "E-mail", "Contas", "Mais antiga", "Dias", ...BRACKETS, "Total"],
      data.items.map((item) => [item.name, fmtDoc(item.document), item.phone, item.email, item.count, fmtDate(item.oldestDue), item.days,
        ...item.bracketsCents.map((cents) => cents / 100), item.totalCents / 100]));
  }
}
