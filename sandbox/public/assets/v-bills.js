// Bills to pay and bills to receive: the list with filters and totals, selection
// for batch approval and payment, the form, the payment and the detail with history.

import { api, copyText, fill, fmtDateTime, h, icon, problem, toast } from "/assets/ui.js";
import {
  accountsFor, activeCompanies, brl, call, can, card, categorySelect, centsInput, closeDialog, downloadCsv, empty, field, fileSize, fmtDate,
  formDialog, lostAccess, monthBounds, monthName, nameOf, openDialog, options, row, shiftMonth, state, stat, statusTag, submit, today, toCents, toolbar,
  uploadFile,
} from "/assets/shared.js";
import { formatBoleto, readBoleto } from "/assets/boleto.js";

const filters = { payables: null, receivables: null };

function defaults() {
  return { status: "open", period: "all", month: today().slice(0, 7), from: "", to: "", by: "due", q: "", category: "", contact: "", costCenter: "" };
}

export async function render(root, view) {
  // The screen is "payables" or "receivables"; the API calls the kind of a bill "payable" or "receivable".
  const kind = view === "payables" ? "payable" : "receivable";
  const f = (filters[view] ??= defaults());
  const params = new URLSearchParams(location.hash.split("?")[1] ?? "");
  if (params.get("status")) {
    f.status = params.get("status");
    f.period = "all";
  }
  if (params.has("contact")) f.contact = params.get("contact");
  const openId = params.get("open");
  if (params.toString()) history.replaceState(null, "", `#/${view}`);
  const payable = kind === "payable";
  const selected = new Set();
  let list = [];

  const listEl = h("div", { class: "card flush" });
  const totalsEl = h("div", { class: "cards" });
  const bulk = h("div", { class: "bulk", hidden: true });

  async function load() {
    const q = new URLSearchParams({ kind, status: f.status, by: f.by });
    if (state.company) q.set("company", state.company);
    for (const key of ["q", "category", "contact", "costCenter"]) if (f[key]) q.set(key, f[key]);
    if (f.period === "month") {
      const [from, to] = monthBounds(f.month);
      q.set("from", from);
      q.set("to", to);
    } else if (f.period === "range") {
      if (f.from) q.set("from", f.from);
      if (f.to) q.set("to", f.to);
    }
    const data = await call("GET", `/api/titles?${q}`);
    if (!data) return;
    list = data.titles;
    selected.clear();
    const t = data.totals;
    fill(totalsEl,
      stat(`${t.count} bill${t.count === 1 ? "" : "s"}`, brl(t.cents)),
      f.status === "open" || f.status === "all" ? stat("Overdue", brl(t.overdueCents), t.overdueCents ? "neg" : "") : null,
      payable && (f.status === "open" || f.status === "all") ? stat("Awaiting approval", brl(t.awaitingCents), t.awaitingCents ? "warn" : "") : null,
      f.status === "all" || f.status === "paid" ? stat(payable ? "Paid" : "Received", brl(t.paidCents), "pos") : null);
    drawList(data.truncated);
  }

  function drawBulk() {
    const items = list.filter((item) => selected.has(item.id));
    bulk.hidden = items.length === 0;
    if (!items.length) return;
    const cents = items.reduce((sum, item) => sum + item.amountCents, 0);
    const approvable = items.filter((item) => item.status === "awaiting");
    const payableNow = items.filter((item) => item.status === "open" || item.status === "overdue");
    const paid = items.filter((item) => item.status === "paid");
    const open = items.filter((item) => item.status !== "paid" && item.status !== "canceled");
    fill(bulk,
      h("b", null, `${items.length} selected · ${brl(cents)}`),
      h("span", { class: "grow" }),
      payable && can("approve") && approvable.length ? h("button", { class: "btn sm", type: "button", onclick: () => approve(approvable) }, `Approve ${approvable.length}`) : null,
      can("edit") && payableNow.length ? h("button", { class: "btn primary sm", type: "button", onclick: () => payDialog(payableNow) }, `${payable ? "Pay" : "Receive"} ${payableNow.length} at once`) : null,
      can("approve") && paid.length ? h("button", { class: "btn sm", type: "button", onclick: () => unpay(paid) }, `Undo ${paid.length} payment${paid.length === 1 ? "" : "s"}`) : null,
      can("approve") && open.length ? h("button", { class: "btn danger sm", type: "button", onclick: () => cancel(open, true) }, `Cancel ${open.length}`) : null,
      h("button", { class: "btn ghost sm", type: "button", onclick: () => { selected.clear(); drawList(); } }, "Clear"));
  }

  function drawList(truncated) {
    if (list.length === 0) {
      fill(listEl, empty(f.status === "open" ? `No open bills to ${payable ? "pay" : "receive"}${f.period === "all" ? "" : " in this period"}.` : "No bills match these filters."));
      drawBulk();
      return;
    }
    const all = h("input", { type: "checkbox", ariaLabel: "Select all", checked: list.every((item) => selected.has(item.id)),
      onchange: (event) => { for (const item of list) event.target.checked ? selected.add(item.id) : selected.delete(item.id); drawList(); } });
    fill(listEl,
      h("div", { class: "scroll" }, h("table", null,
        h("thead", null, h("tr", null,
          h("th", { class: "chk" }, all),
          h("th", null, f.status === "paid" ? (payable ? "Paid on" : "Received on") : "Due date"),
          h("th", null, "Description"),
          h("th", { class: "hide-sm" }, payable ? "Supplier" : "Customer"),
          h("th", { class: "hide-md" }, "Category"),
          !state.company && activeCompanies().length > 1 ? h("th", { class: "hide-md" }, "Company") : null,
          h("th", null, "Status"),
          h("th", { class: "num" }, "Amount"))),
        h("tbody", null, list.map((item) => h("tr", { class: `click${selected.has(item.id) ? " sel" : ""}`, onclick: (event) => { if (event.target.type !== "checkbox") detail(item.id); } },
          h("td", { class: "chk" }, h("input", { type: "checkbox", ariaLabel: `Select ${item.description}`, checked: selected.has(item.id),
            onchange: (event) => { event.target.checked ? selected.add(item.id) : selected.delete(item.id); drawList(); } })),
          h("td", { class: "date" }, fmtDate(f.status === "paid" ? item.paidDate : item.dueDate)),
          h("td", { class: "desc" }, item.description,
            item.installments > 1 ? h("span", { class: "pill" }, `${item.installment}/${item.installments}`) : null,
            item.reconciled ? h("span", { class: "pill", title: "Reconciled with the bank statement" }, icon("link", 12)) : null,
            item.attachmentCount ? h("span", { class: "pill", title: `${item.attachmentCount} attached file(s)` }, icon("clip", 12)) : null,
            item.document ? h("small", { class: "sub" }, `Doc. ${item.document}`) : null),
          h("td", { class: "hide-sm" }, item.contactName ?? "—"),
          h("td", { class: "hide-md" }, item.categoryName),
          !state.company && activeCompanies().length > 1 ? h("td", { class: "hide-md" }, item.companyName) : null,
          h("td", null, statusTag(item)),
          h("td", { class: "num" }, brl(item.status === "paid" ? item.paidCents : item.amountCents))))))),
      truncated ? h("p", { class: "note pad" }, "Showing the first 2,000. Use the filters to see the others.") : null);
    drawBulk();
  }

  // Filters.
  const STATUSES = [["open", "Open"], ["overdue", "Overdue"], ...(payable ? [["awaiting", "Awaiting approval"], ["approved", "Approved"]] : []),
    ["paid", payable ? "Paid" : "Received"], ["canceled", "Canceled"], ["all", "All"]];
  const chips = h("div", { class: "chips" }, STATUSES.map(([value, label]) => h("button", {
    class: "chip", type: "button", ariaPressed: String(f.status === value),
    onclick: () => {
      f.status = value;
      if (value === "paid" && f.period === "all") {
        f.period = "month";
        f.by = "paid";
      }
      if (value !== "paid" && f.by === "paid") f.by = "due";
      render(root, view);
    },
  }, label)));

  const periodBox = h("div", { class: "period" });
  function drawPeriod() {
    const mode = h("select", { class: "sel", ariaLabel: "Period", onchange: (event) => { f.period = event.target.value; drawPeriod(); load(); } },
      h("option", { value: "all", selected: f.period === "all" }, "Any date"),
      h("option", { value: "month", selected: f.period === "month" }, "By month"),
      h("option", { value: "range", selected: f.period === "range" }, "Custom"));
    const by = h("select", { class: "sel", ariaLabel: "Date used", onchange: (event) => { f.by = event.target.value; load(); } },
      h("option", { value: "due", selected: f.by === "due" }, "Due date"),
      h("option", { value: "paid", selected: f.by === "paid" }, "Payment"),
      h("option", { value: "issue", selected: f.by === "issue" }, "Accrual date"));
    const step = (n) => () => { f.month = shiftMonth(f.month, n); drawPeriod(); load(); };
    fill(periodBox, mode,
      f.period === "month" ? [h("button", { class: "icon-btn", type: "button", ariaLabel: "Previous month", onclick: step(-1) }, icon("left")),
        h("span", { class: "month-label" }, monthName(f.month)),
        h("button", { class: "icon-btn", type: "button", ariaLabel: "Next month", onclick: step(1) }, icon("right"))] : null,
      f.period === "range" ? [h("input", { type: "date", class: "sel", value: f.from, ariaLabel: "From", onchange: (event) => { f.from = event.target.value; load(); } }),
        h("input", { type: "date", class: "sel", value: f.to, ariaLabel: "To", onchange: (event) => { f.to = event.target.value; load(); } })] : null,
      f.period !== "all" ? by : null);
  }
  drawPeriod();

  let timer;
  const search = h("input", { class: "search", type: "search", placeholder: "Search description, document, contact or CNPJ", value: f.q, ariaLabel: "Search",
    oninput: (event) => { f.q = event.target.value; clearTimeout(timer); timer = setTimeout(load, 300); } });
  const pick = (key, el) => { el.addEventListener("change", (event) => { f[key] = event.target.value; load(); }); return el; };
  const contacts = state.boot.contacts.filter((item) => item.active && (payable ? item.isSupplier || !item.isCustomer : item.isCustomer || !item.isSupplier));
  const more = h("div", { class: "tools" },
    pick("category", categorySelect(kind, f.category, { class: "sel", ariaLabel: "Category" })),
    pick("contact", h("select", { class: "sel", ariaLabel: payable ? "Supplier" : "Customer" }, options(contacts, f.contact, payable ? "All suppliers" : "All customers"))),
    state.boot.costCenters.length ? pick("costCenter", h("select", { class: "sel", ariaLabel: "Cost center" },
      options([{ id: "none", name: "No cost center" }, ...state.boot.costCenters], f.costCenter, "All cost centers"))) : null);
  more.querySelector("select").options[0].textContent = "All categories";

  const actions = h("div", { class: "tools end" },
    h("button", { class: "btn sm", type: "button", onclick: exportCsv }, icon("download"), "Export"),
    can("edit") ? h("button", { class: "btn sm", type: "button", onclick: async () => (await import("/assets/v-import.js")).importDialog(kind, load) }, icon("upload"), "Import spreadsheet") : null,
    can("edit") ? h("button", { class: "btn primary", type: "button", onclick: () => titleForm(null) }, icon("plus"), payable ? "New bill to pay" : "New bill to receive") : null);

  fill(root, h("div", { class: "head-row" }, chips, actions), toolbar(search, periodBox), more, totalsEl, bulk, listEl);
  await load();
  if (openId) detail(openId);

  function exportCsv() {
    downloadCsv(`bills-to-${payable ? "pay" : "receive"}.csv`,
      ["Due date", "Accrual date", "Description", "Document", payable ? "Supplier" : "Customer", "Category", "Company", "Status", "Amount", "Paid on", "Amount paid", "Bank account", "Installment"],
      list.map((item) => [fmtDate(item.dueDate), fmtDate(item.issueDate), item.description, item.document, item.contactName ?? "", item.categoryName, item.companyName,
        statusTag(item).textContent, item.amountCents / 100, fmtDate(item.paidDate), item.paidCents === null ? "" : item.paidCents / 100, item.accountName ?? "",
        item.installments > 1 ? `${item.installment}/${item.installments}` : ""]));
  }

  // Actions.

  async function approve(items) {
    const data = await call("POST", "/api/titles/approve", { ids: items.map((item) => item.id) });
    if (data) toast(`${data.approved} bill${data.approved === 1 ? "" : "s"} approved.`);
    closeDialog();
    load();
  }

  async function unpay(items) {
    if (!confirm(`Undo ${items.length === 1 ? "the payment" : `${items.length} payments`}? The bill${items.length === 1 ? " is" : "s are"} open again.`)) return;
    const data = await call("POST", "/api/titles/unpay", { ids: items.map((item) => item.id) });
    if (data) toast("Payment undone.");
    closeDialog();
    load();
  }

  async function cancel(items, canceled) {
    if (canceled && !confirm(`Cancel ${items.length === 1 ? "this bill" : `${items.length} bills`}? ${items.length === 1 ? "It no longer counts" : "They no longer count"} in the cash flow and the income statement.`)) return;
    const data = await call("POST", "/api/titles/cancel", { ids: items.map((item) => item.id), canceled });
    if (data) toast(canceled ? "Canceled." : "Reactivated.");
    closeDialog();
    load();
  }

  function payDialog(items) {
    const companies = [...new Set(items.map((item) => item.companyId))];
    if (companies.length > 1) return toast("Select bills of a single company: each company pays from its own bank accounts.");
    const accounts = accountsFor(companies[0]);
    if (accounts.length === 0) return toast("This company has no bank account. Add one in Registers.");
    const total = items.reduce((sum, item) => sum + item.amountCents, 0);
    const single = items.length === 1;
    const date = h("input", { type: "date", name: "date", value: today(), required: true });
    const account = h("select", { name: "account" }, options(accounts, accounts[0].id));
    // One bill alone: the part of it paid now, interest and fines, and a discount.
    const principal = single ? h("input", { inputmode: "decimal", value: centsInput(total), autocomplete: "off" }) : null;
    const interest = single ? h("input", { inputmode: "decimal", value: "0,00", autocomplete: "off" }) : null;
    const discount = single ? h("input", { inputmode: "decimal", value: "0,00", autocomplete: "off" }) : null;
    const parse = (input) => (input.value.trim() === "" ? 0 : toCents(input.value));
    const summary = h("div", { class: "pay-total" });
    const drawSummary = () => {
      if (!single) return fill(summary, h("span", null, "Total"), h("b", null, brl(total)));
      const [p, i, d] = [parse(principal), parse(interest), parse(discount)];
      if (p === null || i === null || d === null) return fill(summary, h("span", null, "Check the amounts, as in 1.234,56."));
      fill(summary, h("span", null, payable ? "Leaves the bank account" : "Enters the bank account"), h("b", null, brl(p + i - d)),
        p > 0 && p < total ? h("small", null, `Partial payment: the remaining ${brl(total - p)} stays open as a new bill, with the same due date.`) : null);
    };
    for (const input of [principal, interest, discount]) input?.addEventListener("input", drawSummary);
    drawSummary();
    formDialog(single ? `${payable ? "Pay" : "Receive"}: ${items[0].description}` : `${payable ? "Pay" : "Receive"} ${items.length} bills`, [
      single ? null : h("ul", { class: "pay-list" }, items.map((item) => h("li", null, h("span", null, item.description), h("b", null, brl(item.amountCents))))),
      row(field(payable ? "Payment date" : "Receipt date", date), field("Bank account", account)),
      single ? [
        row(field(payable ? "Amount of the bill paid now (R$)" : "Amount of the bill received now (R$)", principal, "Lower it to pay only part of it."),
          field("Interest and fines (R$)", interest)),
        row(field("Discount (R$)", discount), h("div", { class: "fld" }, summary)),
      ] : summary,
    ], async () => {
      const body = { ids: items.map((item) => item.id), date: date.value, accountId: account.value };
      let rest = 0;
      if (single) {
        const [p, i, d] = [parse(principal), parse(interest), parse(discount)];
        if (!p || p <= 0) return "Enter how much of the bill is being paid, as in 1.234,56.";
        if (i === null || i < 0 || d === null || d < 0) return "Enter interest and discount as in 12,34 (or leave 0,00).";
        if (p > total) return `The bill is ${brl(total)}. Anything above that goes in interest and fines.`;
        if (p + i - d <= 0) return "The discount cannot be more than the amount paid.";
        if (p !== total || i || d) Object.assign(body, { principalCents: p, interestCents: i, discountCents: d });
        rest = total - p;
      }
      const message = await submit("POST", "/api/titles/pay", body);
      if (message) return message;
      toast(rest > 0 ? `Partial payment recorded. The remaining ${brl(rest)} stays open.`
        : single ? (payable ? "Payment recorded." : "Receipt recorded.") : `${items.length} bills marked as ${payable ? "paid" : "received"}.`);
      load();
    }, { submit: payable ? "Confirm payment" : "Confirm receipt" });
  }

  async function detail(id) {
    const data = await call("GET", `/api/titles/${id}`);
    if (!data) return;
    const t = data.title;
    const info = (label, value) => (value ? h("div", null, h("dt", null, label), h("dd", null, value)) : null);
    const editable = t.status !== "canceled" && can("edit") && (t.status !== "paid" || can("approve"));
    const files = h("div", { class: "files" });
    drawFiles(t.id, files);
    openDialog(t.description, [
      h("div", { class: "detail-head" }, statusTag(t), h("b", { class: "big" }, brl(t.amountCents))),
      h("dl", { class: "info" },
        info("Company", t.companyName),
        info(payable ? "Supplier" : "Customer", t.contactName),
        info("Category", t.categoryName),
        info("Accrual date", fmtDate(t.issueDate)),
        info("Due date", fmtDate(t.dueDate)),
        info("Installment", t.installments > 1 ? `${t.installment} of ${t.installments}` : null),
        info("Document", t.document),
        info("Split", t.allocations.length ? t.allocations.map((a) => `${nameOf("costCenters", a.costCenterId)} ${(a.share / 100).toLocaleString("pt-BR")}%`).join(" · ") : null),
        payable ? info("Approved by", t.approvedBy ? `${t.approvedBy} on ${fmtDateTime(t.approvedAt)}` : null) : null,
        info(payable ? "Paid on" : "Received on", t.paidDate ? `${fmtDate(t.paidDate)} · ${brl(t.paidCents)} · ${t.accountName}${t.reconciled ? " · reconciled" : ""}` : null),
        info("Interest and fines", t.interestCents ? brl(t.interestCents) : null),
        info("Discount", t.discountCents ? brl(t.discountCents) : null),
        info("Origin", t.splitFrom ? "What was left open by a partial payment" : null),
        t.barcode ? h("div", { class: "wide-info" }, h("dt", null, "Boleto barcode line"), h("dd", { class: "barcode" }, formatBoleto(t.barcode),
          h("button", { class: "btn ghost sm", type: "button", onclick: async () => toast((await copyText(t.barcode)) ? "Code copied. Paste it in your bank's app." : "Could not copy.") },
            icon("copy"), "Copy"))) : null,
        info("Notes", t.notes)),
      h("div", { class: "actions wrap" },
        can("admin") ? h("button", { class: "btn danger sm", type: "button", onclick: () => remove(t) }, "Delete") : null,
        h("span", { class: "grow" }),
        can("approve") && t.status === "canceled" ? h("button", { class: "btn sm", type: "button", onclick: () => cancel([t], false) }, "Reactivate") : null,
        can("approve") && t.status !== "paid" && t.status !== "canceled" ? h("button", { class: "btn sm", type: "button", onclick: () => cancel([t], true) }, "Cancel bill") : null,
        can("approve") && t.status === "paid" ? h("button", { class: "btn sm", type: "button", onclick: () => unpay([t]) }, "Undo payment") : null,
        editable ? h("button", { class: "btn sm", type: "button", onclick: () => titleForm(t) }, icon("edit"), "Edit") : null,
        can("approve") && t.status === "awaiting" ? h("button", { class: "btn sm", type: "button", onclick: () => approve([t]) }, "Approve") : null,
        can("edit") && (t.status === "open" || t.status === "overdue") ? h("button", { class: "btn primary sm", type: "button", onclick: () => payDialog([t]) }, payable ? "Pay" : "Receive") : null),
      h("h3", null, "Files"),
      files,
      h("h3", null, "History"),
      h("ul", { class: "history" }, data.history.map((item) => h("li", null, h("span", { class: "when" }, fmtDateTime(item.at)), h("b", null, item.who.split("@")[0]), ` ${item.action} `, h("span", { class: "muted" }, item.detail)))),
    ], true);
  }

  // The files of a bill: open, attach (several at once) and remove.
  async function drawFiles(id, box) {
    const data = await call("GET", `/api/titles/${id}/attachments`);
    if (!data) return;
    const picker = h("input", { type: "file", multiple: true, class: "visually-hidden", accept: ".pdf,.xml,.png,.jpg,.jpeg,.webp,.gif,.txt,.csv,.xlsx,.docx,.zip",
      onchange: async (event) => {
        const chosen = [...event.target.files];
        let sent = 0;
        for (const file of chosen) if (await uploadFile(`/api/titles/${id}/attachments`, file)) sent++;
        if (sent) toast(sent === 1 ? "File attached." : `${sent} files attached.`);
        drawFiles(id, box);
        load();
      } });
    fill(box,
      data.items.length === 0 ? h("p", { class: "muted small" }, "No files. Attach the boleto, the invoice or the receipt.") :
        h("ul", { class: "file-list" }, data.items.map((item) => h("li", null,
          icon("clip"),
          h("a", { href: `/api/attachments/${item.id}`, target: "_blank", rel: "noopener" }, item.name),
          h("small", { class: "muted" }, `${fileSize(item.size)} · ${item.createdBy.split("@")[0]}`),
          can("edit") && (can("approve") || item.createdBy === state.boot.me.email) ? h("button", { class: "icon-btn", type: "button", ariaLabel: `Remove ${item.name}`, title: "Remove",
            onclick: async () => {
              if (!confirm(`Remove the file "${item.name}"?`)) return;
              if (await call("DELETE", `/api/attachments/${item.id}`)) {
                drawFiles(id, box);
                load();
              }
            } }, icon("x")) : null))),
      can("edit") ? h("label", { class: "btn sm" }, picker, icon("upload"), "Attach file") : null);
  }

  async function remove(t) {
    if (!confirm(`Delete "${t.description}" for good? This cannot be undone. To only take it out of the accounts, use Cancel.`)) return;
    if (await call("DELETE", `/api/titles/${t.id}`)) toast("Bill deleted.");
    closeDialog();
    load();
  }

  function titleForm(t) {
    const company = h("select", { name: "company" }, options(activeCompanies(), t?.companyId ?? (state.company || activeCompanies()[0]?.id)));
    const contactSel = h("select", { name: "contact" });
    const drawContacts = (chosen) => fill(contactSel, options(state.boot.contacts.filter((item) => item.active || item.id === chosen), chosen, "No contact"));
    drawContacts(t?.contactId ?? "");
    const addContact = h("button", { class: "btn sm", type: "button", onclick: async () => {
      const name = prompt(payable ? "Supplier name:" : "Customer name:");
      if (!name || !name.trim()) return;
      const data = await call("POST", "/api/contacts", { name, isSupplier: payable, isCustomer: !payable });
      if (!data) return;
      state.boot.contacts.push(data.item);
      state.boot.contacts.sort((a, b) => a.name.localeCompare(b.name));
      drawContacts(data.item.id);
    } }, icon("plus"), "New");
    const category = categorySelect(kind, t?.categoryId ?? "", { name: "category" });
    const description = h("input", { name: "description", maxLength: 200, value: t?.description ?? "", autocomplete: "off" });
    const document = h("input", { name: "document", maxLength: 60, value: t?.document ?? "", placeholder: "Invoice, boleto…", autocomplete: "off" });
    const amount = h("input", { name: "amount", inputmode: "decimal", placeholder: "0,00", value: t ? centsInput(t.amountCents) : "", autocomplete: "off" });
    const due = h("input", { type: "date", name: "due", value: t?.dueDate ?? today() });
    const issue = h("input", { type: "date", name: "issue", value: t?.issueDate ?? today() });
    const notes = h("textarea", { name: "notes", rows: 2, maxLength: 1000 }, t?.notes ?? "");

    // The boleto's barcode line ("linha digitável"): typed or pasted, it fills the amount and the due date.
    const HINT = "Paste the barcode line: the amount and the due date are filled in for you.";
    const barcode = h("input", { name: "barcode", value: t?.barcode ? formatBoleto(t.barcode) : "", inputmode: "numeric", autocomplete: "off", placeholder: "00000.00000 00000.000000 00000.000000 0 00000000000000" });
    const barcodeHint = h("small", { class: "hint" }, HINT);
    const readCode = () => {
      const read = readBoleto(barcode.value, today());
      barcodeHint.className = "hint";
      if (!barcode.value.trim()) return fill(barcodeHint, HINT);
      if (!read) return fill(barcodeHint, "Keep going: the barcode line has 47 digits (utility bills and taxes, 48).");
      if (!read.ok) {
        barcodeHint.className = "hint neg";
        return fill(barcodeHint, "A digit is wrong: the check digits do not match. Compare it with the boleto.");
      }
      barcodeHint.className = "hint pos";
      if (read.amountCents) amount.value = centsInput(read.amountCents);
      if (read.dueDate) due.value = read.dueDate;
      fill(barcodeHint, `Read from the boleto: ${read.amountCents ? brl(read.amountCents) : "no amount in the code"}${read.dueDate ? `, due ${fmtDate(read.dueDate)}` : ""}.`);
    };
    barcode.addEventListener("input", readCode);
    const attach = t ? null : h("input", { type: "file", multiple: true, accept: ".pdf,.xml,.png,.jpg,.jpeg,.webp,.gif,.txt,.csv,.xlsx,.docx,.zip" });

    // Cost center split.
    const splits = h("div", { class: "splits" });
    const shares = (t?.allocations ?? []).map((a) => ({ costCenterId: a.costCenterId, percent: String(a.share / 100).replace(".", ",") }));
    function drawSplits() {
      fill(splits, shares.map((item, index) => h("div", { class: "split" },
        h("select", { ariaLabel: "Cost center", onchange: (event) => (item.costCenterId = event.target.value) },
          options(state.boot.costCenters.filter((c) => c.active || c.id === item.costCenterId), item.costCenterId, "Choose")),
        h("input", { value: item.percent, inputmode: "decimal", ariaLabel: "Percentage", oninput: (event) => (item.percent = event.target.value) }),
        h("span", null, "%"),
        h("button", { class: "icon-btn", type: "button", ariaLabel: "Remove", onclick: () => { shares.splice(index, 1); drawSplits(); } }, icon("x")))),
      state.boot.costCenters.length ? h("button", { class: "btn sm", type: "button", onclick: () => {
        const used = shares.reduce((sum, item) => sum + (Number(item.percent.replace(",", ".")) || 0), 0);
        shares.push({ costCenterId: "", percent: String(Math.max(0, 100 - used)).replace(".", ",") });
        drawSplits();
      } }, icon("plus"), "Cost center") : h("small", { class: "hint" }, "Add cost centers in Registers to split bills among them."));
    }
    drawSplits();

    const fields = [
      row(field("Company", company), field(payable ? "Supplier" : "Customer", h("div", { class: "inline" }, contactSel, can("edit") ? addContact : null))),
      field("Description", description),
      row(field("Amount (R$)", amount), field("Category", category)),
      row(field("Due date", due), field("Accrual date", issue, "The month it counts in the income statement.")),
      row(field("Document", document), attach ? field("Attachments (optional)", attach, "Boleto, invoice, receipt. Up to 5 MB each.") : h("span")),
      field("Boleto barcode line", barcode, barcodeHint),
      field("Split by cost center", splits),
      field("Notes", notes),
    ];

    let count, repeat, payNow, paidDate, account;
    if (!t) {
      count = h("input", { type: "number", min: 1, max: 120, value: 1, name: "count" });
      repeat = h("select", { name: "repeat" }, h("option", { value: "split" }, "Split the amount into installments"), h("option", { value: "monthly" }, "Repeat every month (recurring)"));
      payNow = h("input", { type: "checkbox", name: "payNow" });
      paidDate = h("input", { type: "date", value: today() });
      account = h("select", null);
      const drawAccounts = () => fill(account, options(accountsFor(company.value), accountsFor(company.value)[0]?.id));
      drawAccounts();
      company.addEventListener("change", drawAccounts);
      const payBox = h("div", { class: "row", hidden: true }, field(payable ? "Paid on" : "Received on", paidDate), field("Bank account", account));
      payNow.addEventListener("change", () => (payBox.hidden = !payNow.checked));
      fields.splice(4, 0, row(field("Times", count, "1 = a single bill"), field("How", repeat)));
      if (!payable || can("approve")) fields.push(h("label", { class: "check" }, payNow, payable ? " Already paid" : " Already received"), payBox);
    }

    formDialog(t ? "Edit bill" : payable ? "New bill to pay" : "New bill to receive", fields, async () => {
      const cents = toCents(amount.value);
      if (!description.value.trim()) return "Write a description.";
      if (!cents || cents <= 0) return "Enter an amount above zero, as in 1.234,56.";
      if (!category.value) return "Choose the category.";
      const allocations = [];
      for (const item of shares) {
        const share = Math.round(Number(item.percent.replace(",", ".")) * 100);
        if (!item.costCenterId || !share) return "Complete the split: cost center and percentage.";
        allocations.push({ costCenterId: item.costCenterId, share });
      }
      if (allocations.length && allocations.reduce((sum, item) => sum + item.share, 0) !== 10000) return "The split must add up to 100%.";
      if (barcode.value.trim()) {
        const read = readBoleto(barcode.value, today());
        if (!read) return "The barcode line is incomplete: it has 47 digits (utility bills, 48).";
        if (!read.ok) return "Check the barcode line: one of the digits does not match.";
      }
      const body = {
        kind, companyId: company.value, contactId: contactSel.value || null, categoryId: category.value, description: description.value,
        document: document.value, notes: notes.value, amountCents: cents, dueDate: due.value, issueDate: issue.value, allocations, barcode: barcode.value,
      };
      if (!t) {
        body.installments = Number(count.value) || 1;
        body.repeat = repeat.value;
        if (payNow.checked) Object.assign(body, { payNow: true, paidDate: paidDate.value, accountId: account.value });
      }
      const result = await api(t ? "PUT" : "POST", t ? `/api/titles/${t.id}` : "/api/titles", body);
      if (lostAccess(result)) return "Your session has ended.";
      if (!result.ok) return problem(result);
      // Files chosen in the form go to the new bill (the first one, when there are installments).
      let sent = 0;
      if (attach) for (const file of attach.files) if (await uploadFile(`/api/titles/${result.data.titles[0].id}/attachments`, file)) sent++;
      toast((t ? "Bill saved." : body.installments > 1 ? `${body.installments} bills created.` : "Bill created.") + (sent ? ` ${sent} file(s) attached.` : ""));
      load();
    }, { wide: true });
  }
}
