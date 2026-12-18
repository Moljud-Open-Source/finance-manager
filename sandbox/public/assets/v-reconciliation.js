// Bank reconciliation: import the OFX statement of an account and tie each line to what explains it.

import { fill, h, icon, toast } from "/assets/ui.js";
import {
  accountsFor, addDays, brl, call, can, categorySelect, closeDialog, empty, field, fmtDate, formDialog, nameOf, openDialog, options, state, stat, submit, today, toolbar,
} from "/assets/shared.js";

const f = { account: "", from: addDays(today(), -60), to: today(), show: "pending" };

export async function render(root) {
  const accounts = accountsFor(state.company);
  if (!accounts.some((item) => item.id === f.account)) f.account = accounts[0]?.id ?? "";
  if (!f.account) return fill(root, empty("Add a bank account in Registers to import statements."));
  const body = h("div");
  const set = (key) => (event) => { f[key] = event.target.value; load(); };
  const file = h("input", { type: "file", accept: ".ofx,.OFX,application/x-ofx", hidden: true, onchange: upload });
  fill(root,
    h("div", { class: "head-row" },
      toolbar(h("select", { class: "sel", ariaLabel: "Bank account", onchange: set("account") }, options(accounts, f.account)),
        h("input", { type: "date", class: "sel", value: f.from, ariaLabel: "From", onchange: set("from") }),
        h("input", { type: "date", class: "sel", value: f.to, ariaLabel: "To", onchange: set("to") })),
      can("edit") ? h("div", { class: "tools end" }, file, h("button", { class: "btn primary", type: "button", onclick: () => file.click() }, icon("upload"), "Import OFX statement")) : null),
    body);

  async function upload() {
    const chosen = file.files[0];
    file.value = "";
    if (!chosen) return;
    if (chosen.size > 5_000_000) return toast("File too large. Export a shorter period.");
    let text = await chosen.text();
    // Many banks still write OFX in Latin-1: re-read it so accents survive.
    if (text.includes("�")) text = new TextDecoder("windows-1252").decode(await chosen.arrayBuffer());
    const data = await call("POST", `/api/accounts/${f.account}/statement`, { ofx: text });
    if (!data) return;
    toast(`${data.imported} transaction${data.imported === 1 ? "" : "s"} imported${data.skipped ? `, ${data.skipped} already there` : ""}.`);
    load();
  }

  async function load() {
    const data = await call("GET", `/api/accounts/${f.account}/statement?from=${f.from}&to=${f.to}`);
    if (!data) return;
    const count = (status) => data.lines.filter((line) => line.status === status).length;
    const lines = data.lines.filter((line) => f.show === "all" || line.status === f.show);
    const chip = (value, label) => h("button", { class: "chip", type: "button", ariaPressed: String(f.show === value), onclick: () => { f.show = value; load(); } }, label);
    fill(body,
      h("div", { class: "cards" },
        stat("Pending", String(count("pending")), count("pending") ? "warn" : "pos"),
        stat("Reconciled", String(count("matched"))),
        stat("Ignored", String(count("ignored")))),
      h("div", { class: "chips" }, chip("pending", "Pending"), chip("matched", "Reconciled"), chip("ignored", "Ignored"), chip("all", "All")),
      data.lines.length === 0
        ? h("div", { class: "card" }, empty("No transactions in this period."), h("p", { class: "note center" },
          "In your online banking, export the account statement as OFX (sometimes called Money or Quicken) and import it here. Transactions already imported are skipped."))
        : h("div", { class: "card flush" }, lines.length === 0 ? empty("Nothing here.") : h("ul", { class: "lines" }, lines.map(lineItem))));
  }

  function lineItem(line) {
    const out = line.amountCents < 0;
    const act = (label, onclick, cls = "btn sm") => (can("edit") ? h("button", { class: cls, type: "button", onclick }, label) : null);
    return h("li", { class: `line ${line.status}` },
      h("div", { class: "line-main" },
        h("span", { class: "date" }, fmtDate(line.date)),
        h("span", { class: "desc" }, line.memo),
        h("b", { class: `num ${out ? "neg" : "pos"}` }, brl(line.amountCents))),
      line.status === "pending"
        ? h("div", { class: "line-acts" },
          line.suggestions.map((t) => act(h("span", null, icon("link", 14), ` ${t.description}`, h("small", null, ` · ${t.status === "paid" ? `paid ${fmtDate(t.paidDate)}` : `due ${fmtDate(t.dueDate)}`}`)),
            () => match(line, t.id), "btn sm suggest")),
          act("Find bill…", () => findTitle(line)),
          act(out ? "Add expense" : "Add income", () => createFrom(line)),
          act("Transfer", () => transfer(line)),
          act("Ignore", () => ignore(line, true), "btn ghost sm"))
        : h("div", { class: "line-acts" },
          h("span", { class: "badge st-paid" }, line.status === "ignored" ? "Ignored" : line.titleId ? "Reconciled with a bill" : "Reconciled with a transfer"),
          act("Undo", () => ignore(line, false), "btn ghost sm")));
  }

  async function match(line, titleId) {
    if (await call("POST", `/api/bank-lines/${line.id}/match`, { titleId })) {
      toast("Reconciled.");
      closeDialog();
      load();
    }
  }

  async function ignore(line, ignored) {
    if (!ignored && line.titleId && !confirm("Undo the reconciliation? The bill stays paid; to open it again, undo its payment on the bill.")) return;
    if (await call("POST", `/api/bank-lines/${line.id}/ignore`, { ignored })) load();
  }

  async function findTitle(line) {
    const kind = line.amountCents < 0 ? "payable" : "receivable";
    const company = state.boot.accounts.find((item) => item.id === f.account)?.companyId ?? "";
    const results = h("div");
    const search = async (q) => {
      const data = await call("GET", `/api/titles?kind=${kind}&status=open&company=${company}&q=${encodeURIComponent(q)}`);
      if (!data) return;
      fill(results, data.titles.length === 0 ? empty("No open bill found.") : h("ul", { class: "pick" }, data.titles.slice(0, 50).map((t) =>
        h("li", null, h("button", { type: "button", onclick: () => match(line, t.id) },
          h("span", null, t.description, h("small", { class: "sub" }, `${t.contactName ?? t.categoryName} · due ${fmtDate(t.dueDate)}`)),
          h("b", { class: t.amountCents === Math.abs(line.amountCents) ? "pos" : "" }, brl(t.amountCents)))))));
    };
    let timer;
    const input = h("input", { type: "search", class: "search wide", placeholder: "Search by description, contact or document", oninput: (event) => { clearTimeout(timer); timer = setTimeout(() => search(event.target.value), 300); } });
    openDialog(`Reconcile ${brl(line.amountCents)} of ${fmtDate(line.date)}`, [
      h("p", { class: "note" }, `${line.memo}. Choose the open bill to ${kind === "payable" ? "pay" : "receive"} that this transaction settles: it is marked as ${kind === "payable" ? "paid" : "received"} with the date and amount of the statement.`),
      input, results], true);
    input.focus();
    search("");
  }

  function createFrom(line) {
    const kind = line.amountCents < 0 ? "payable" : "receivable";
    const category = categorySelect(kind, "", {});
    const description = h("input", { value: line.memo, maxLength: 200 });
    const contact = h("select", null, options(state.boot.contacts.filter((item) => item.active), "", "No contact"));
    const center = h("select", null, options(state.boot.costCenters.filter((item) => item.active), "", "No cost center"));
    formDialog(kind === "payable" ? "Add expense from the statement" : "Add income from the statement", [
      h("p", { class: "note" }, `${fmtDate(line.date)} · ${brl(line.amountCents)}. Creates a bill already ${kind === "payable" ? "paid" : "received"} and reconciles it with this line.`),
      field("Description", description), field("Category", category), field("Contact", contact), field("Cost center", center),
    ], async () => {
      if (!category.value) return "Choose the category.";
      const message = await submit("POST", `/api/bank-lines/${line.id}/create`, { categoryId: category.value, description: description.value, contactId: contact.value || null, costCenterId: center.value || null });
      if (message) return message;
      toast("Added and reconciled.");
      load();
    });
  }

  function transfer(line) {
    const others = state.boot.accounts.filter((item) => item.active && item.id !== f.account);
    if (others.length === 0) return toast("Add the other bank account in Registers.");
    const other = h("select", null, options(others.map((item) => ({ ...item, name: `${item.name} · ${nameOf("companies", item.companyId)}` })), others[0].id));
    formDialog("Transfer between accounts", [
      h("p", { class: "note" }, `${brl(Math.abs(line.amountCents))} ${line.amountCents < 0 ? "left this account for" : "came into this account from"}:`),
      field("Other account", other),
    ], async () => {
      const message = await submit("POST", `/api/bank-lines/${line.id}/transfer`, { otherAccountId: other.value });
      if (message) return message;
      toast("Transfer reconciled.");
      load();
    });
  }

  await load();
}
