// Aging report (overdue bills): who owes money (or whom the company owes), how much and for how
// long, in age brackets. A row opens that contact's overdue bills.

import { fill, h, icon } from "/assets/ui.js";
import { brl, call, downloadCsv, empty, fmtDate, fmtDoc, stat, state, toolbar } from "/assets/shared.js";

const f = { kind: "receivable" };
const BRACKETS = ["1 to 30 days", "31 to 60 days", "61 to 90 days", "Over 90 days"];

export async function render(root) {
  const body = h("div");
  const receivable = () => f.kind === "receivable";
  const tabs = h("div", { class: "chips" }, [["receivable", "Customers who owe"], ["payable", "Late bills to pay"]].map(([value, label]) =>
    h("button", { class: "chip", type: "button", ariaPressed: String(f.kind === value), onclick: () => { f.kind = value; render(root); } }, label)));
  let data;
  fill(root, h("div", { class: "head-row" }, tabs, h("div", { class: "tools end" },
    h("button", { class: "btn sm", type: "button", onclick: () => exportCsv() }, icon("download"), "Export"))), body);

  data = await call("GET", `/api/aging?kind=${f.kind}${state.company ? `&company=${encodeURIComponent(state.company)}` : ""}`);
  if (!data) return fill(body, empty("Could not build the report."));
  const book = data.overdueCents + data.upcomingCents;
  const share = book ? Math.round((data.overdueCents / book) * 1000) / 10 : 0;

  fill(body,
    h("div", { class: "cards" },
      stat(receivable() ? "Overdue to receive" : "Overdue to pay", brl(data.overdueCents), data.overdueCents ? "neg" : "",
        `${data.items.reduce((sum, item) => sum + item.count, 0)} bill(s) from ${data.items.length} ${receivable() ? "customer(s)" : "supplier(s)"}`),
      stat("Of all that is open", `${share.toLocaleString("pt-BR")}%`, share > 10 ? "warn" : "", `Not yet due: ${brl(data.upcomingCents)}`),
      ...data.bracketsCents.map((cents, index) => stat(BRACKETS[index], brl(cents), cents && index >= 2 ? "neg" : ""))),
    data.items.length === 0 ? h("div", { class: "card" }, empty(receivable() ? "No customer has an overdue bill. Great." : "No late bills to pay.")) :
      h("div", { class: "card flush" }, h("div", { class: "scroll" }, h("table", null,
        h("thead", null, h("tr", null,
          h("th", null, receivable() ? "Customer" : "Supplier"),
          h("th", { class: "hide-md" }, "Contact"),
          h("th", { class: "num" }, "Bills"),
          h("th", { class: "hide-sm" }, "Oldest"),
          BRACKETS.map((label) => h("th", { class: "num hide-sm" }, label.replace(" to ", "–").replace(" days", "d").replace("Over ", "+"))),
          h("th", { class: "num" }, "Total"))),
        h("tbody", null, data.items.map((item) => h("tr", { class: "click", onclick: () => (location.hash = `#/${f.kind}s?status=overdue&contact=${item.contactId ?? ""}`) },
          h("td", { class: "desc" }, item.name, item.document ? h("small", { class: "sub" }, fmtDoc(item.document)) : null),
          h("td", { class: "hide-md" }, [item.phone, item.email].filter(Boolean).join(" · ") || "—"),
          h("td", { class: "num" }, item.count),
          h("td", { class: `hide-sm ${item.days > 60 ? "neg" : ""}` }, `${fmtDate(item.oldestDue)} (${item.days} day${item.days === 1 ? "" : "s"})`),
          item.bracketsCents.map((cents) => h("td", { class: "num hide-sm" }, cents ? brl(cents) : "—")),
          h("td", { class: "num strong" }, brl(item.totalCents)))))))),
    h("p", { class: "note" }, receivable()
      ? "Bills to receive that are overdue and not received, by customer. Click a customer to see the bills and record the receipt."
      : "Approved bills to pay that are overdue and not paid yet. Bills awaiting approval are left out."));

  function exportCsv() {
    if (!data) return;
    downloadCsv(`aging-${f.kind}.csv`, [receivable() ? "Customer" : "Supplier", "CPF/CNPJ", "Phone", "E-mail", "Bills", "Oldest", "Days", ...BRACKETS, "Total"],
      data.items.map((item) => [item.name, fmtDoc(item.document), item.phone, item.email, item.count, fmtDate(item.oldestDue), item.days,
        ...item.bracketsCents.map((cents) => cents / 100), item.totalCents / 100]));
  }
}
