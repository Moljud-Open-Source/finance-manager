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
    h("div", { class: "head-row" }, h("p", { class: "note" }, "Money that moves from one account to another (investments, an account of another company in the group…). It is not part of the income statement."),
      can("edit") ? h("button", { class: "btn primary", type: "button", onclick: add }, icon("plus"), "New transfer") : null),
    h("div", { class: "card flush" }, visible.length === 0 ? empty("No transfers.") : h("div", { class: "scroll" }, h("table", null,
      h("thead", null, h("tr", null, h("th", null, "Date"), h("th", null, "From"), h("th", null, "To"), h("th", { class: "hide-sm" }, "Description"), h("th", { class: "num" }, "Amount"), can("approve") ? h("th", { class: "act" }) : null)),
      h("tbody", null, visible.map((item) => h("tr", null,
        h("td", { class: "date" }, fmtDate(item.date)), h("td", null, item.fromName), h("td", null, item.toName), h("td", { class: "hide-sm" }, item.description),
        h("td", { class: "num" }, brl(item.amountCents)),
        can("approve") ? h("td", { class: "act" }, h("button", { class: "icon-btn", type: "button", ariaLabel: "Delete", title: "Delete", onclick: () => remove(item) }, icon("x"))) : null)))))));

  function add() {
    if (accounts.length < 2) return toast("Register at least two bank accounts in Registers.");
    const from = h("select", null, options(accounts.map(label), accounts[0].id));
    const to = h("select", null, options(accounts.map(label), accounts[1].id));
    const amount = h("input", { inputmode: "decimal", placeholder: "0,00" });
    const date = h("input", { type: "date", value: today() });
    const description = h("input", { maxLength: 200, placeholder: "Transfer between accounts" });
    formDialog("New transfer", [row(field("From", from), field("To", to)), row(field("Amount (R$)", amount), field("Date", date)), field("Description", description)], async () => {
      const cents = toCents(amount.value);
      if (!cents || cents <= 0) return "Enter the amount, such as 1.234,56.";
      const message = await submit("POST", "/api/transfers", { fromAccountId: from.value, toAccountId: to.value, amountCents: cents, date: date.value, description: description.value });
      if (message) return message;
      toast("Transfer recorded.");
      render(root);
    });
  }

  async function remove(item) {
    if (!confirm(`Delete the transfer of ${brl(item.amountCents)} on ${fmtDate(item.date)}?`)) return;
    if (await call("DELETE", `/api/transfers/${item.id}`)) render(root);
  }
}
