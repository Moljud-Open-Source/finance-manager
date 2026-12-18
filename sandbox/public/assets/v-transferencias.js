// Transfers between bank accounts: money that moves without being income or expense.

import { fill, h, icon, toast } from "/assets/ui.js";
import { accountsFor, brl, call, can, empty, field, fmtDate, formDialog, nameOf, options, row, state, submit, today, toCents } from "/assets/shared.js";

export async function render(root) {
  const data = await call("GET", "/api/transfers");
  if (!data) return;
  const accounts = accountsFor("");
  const visible = data.items.filter((item) => !state.company || [item.fromAccountId, item.toAccountId].some((id) => accountsFor(state.company).some((a) => a.id === id)));
  const label = (item) => ({ ...item, name: `${item.name} · ${nameOf("companies", item.companyId)}` });
  fill(root,
    h("div", { class: "head-row" }, h("p", { class: "note" }, "Dinheiro que passa de uma conta para outra (aplicações, conta de outra empresa do grupo…). Não entra no DRE."),
      can("edit") ? h("button", { class: "btn primary", type: "button", onclick: add }, icon("plus"), "Nova transferência") : null),
    h("div", { class: "card flush" }, visible.length === 0 ? empty("Nenhuma transferência.") : h("div", { class: "scroll" }, h("table", null,
      h("thead", null, h("tr", null, h("th", null, "Data"), h("th", null, "De"), h("th", null, "Para"), h("th", { class: "hide-sm" }, "Descrição"), h("th", { class: "num" }, "Valor"), can("approve") ? h("th", { class: "act" }) : null)),
      h("tbody", null, visible.map((item) => h("tr", null,
        h("td", { class: "date" }, fmtDate(item.date)), h("td", null, item.fromName), h("td", null, item.toName), h("td", { class: "hide-sm" }, item.description),
        h("td", { class: "num" }, brl(item.amountCents)),
        can("approve") ? h("td", { class: "act" }, h("button", { class: "icon-btn", type: "button", ariaLabel: "Excluir", title: "Excluir", onclick: () => remove(item) }, icon("x"))) : null)))))));

  function add() {
    if (accounts.length < 2) return toast("Cadastre ao menos duas contas bancárias em Cadastros.");
    const from = h("select", null, options(accounts.map(label), accounts[0].id));
    const to = h("select", null, options(accounts.map(label), accounts[1].id));
    const amount = h("input", { inputmode: "decimal", placeholder: "0,00" });
    const date = h("input", { type: "date", value: today() });
    const description = h("input", { maxLength: 200, placeholder: "Transferência entre contas" });
    formDialog("Nova transferência", [row(field("De", from), field("Para", to)), row(field("Valor (R$)", amount), field("Data", date)), field("Descrição", description)], async () => {
      const cents = toCents(amount.value);
      if (!cents || cents <= 0) return "Informe o valor, como 1.234,56.";
      const message = await submit("POST", "/api/transfers", { fromAccountId: from.value, toAccountId: to.value, amountCents: cents, date: date.value, description: description.value });
      if (message) return message;
      toast("Transferência registrada.");
      render(root);
    });
  }

  async function remove(item) {
    if (!confirm(`Excluir a transferência de ${brl(item.amountCents)} de ${fmtDate(item.date)}?`)) return;
    if (await call("DELETE", `/api/transfers/${item.id}`)) render(root);
  }
}
