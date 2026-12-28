// The registers: companies, bank accounts, categories (chart of accounts), cost centers, contacts.
// Nothing is deleted: an item no longer used is deactivated, so old bills keep their names.

import { fill, h, icon, toast } from "/assets/ui.js";
import { brl, can, centsInput, empty, field, fmtDate, fmtDoc, formDialog, nameOf, options, row, state, submit, today, toCents } from "/assets/shared.js";

let tab = "companies";

const TABS = {
  companies: {
    label: "Companies", one: "company", path: "companies", need: "edit",
    note: "Each CNPJ of the group. Bills, bank accounts and reports can be filtered by company at the top of the screen. "
      + "Month closing: once the accountant has closed a month, enter the date here and nothing up to it can be changed.",
    columns: [["Name", (i) => i.name], ["CNPJ", (i) => fmtDoc(i.cnpj) || "—"], ["Closed until", (i) => (i.closedUntil ? fmtDate(i.closedUntil) : "—")]],
    form: (i) => {
      const name = h("input", { value: i?.name ?? "", maxLength: 120 });
      const cnpj = h("input", { value: i ? fmtDoc(i.cnpj) : "", maxLength: 18, inputmode: "numeric", placeholder: "00.000.000/0000-00" });
      const closed = i ? h("input", { type: "date", value: i.closedUntil ?? "" }) : null;
      return [[field("Legal or trade name", name), field("CNPJ", cnpj),
        closed ? field("Closed until", closed, "Bills, payments and transfers dated up to this day can no longer be created, changed or reversed. Leave empty to reopen everything.") : null],
      () => ({ name: name.value, cnpj: cnpj.value }),
      // After saving: the closing date has its own route, and its own line in the history.
      async () => {
        if (!closed || (closed.value || null) === (i.closedUntil ?? null)) return null;
        if (!closed.value && !confirm("Reopen every month of this company?")) return "Closing not changed.";
        return submit("PUT", `/api/companies/${i.id}/closing`, { closedUntil: closed.value || null });
      }];
    },
  },
  accounts: {
    label: "Bank accounts", one: "bank account", path: "accounts", need: "edit",
    note: "The opening balance is the statement balance on the chosen day. Movements before that date do not count in the balance.",
    columns: [["Name", (i) => i.name], ["Company", (i) => nameOf("companies", i.companyId)], ["Bank / branch / account", (i) => i.bank || "—"],
      ["Opening balance", (i) => `${brl(i.openingCents)} on ${fmtDate(i.openingDate)}`]],
    form: (i) => {
      const company = h("select", null, options(state.boot.companies.filter((c) => c.active || c.id === i?.companyId), i?.companyId ?? (state.company || state.boot.companies[0]?.id)));
      const name = h("input", { value: i?.name ?? "", maxLength: 80, placeholder: "Main bank, Cash, Card…" });
      const bank = h("input", { value: i?.bank ?? "", maxLength: 120, placeholder: "Bank 000 · branch 0001 · account 12345-6" });
      const opening = h("input", { value: i ? centsInput(i.openingCents) : "0,00", inputmode: "decimal" });
      const date = h("input", { type: "date", value: i?.openingDate ?? today() });
      return [[field("Company", company), row(field("Name", name), field("Bank, branch and account", bank)), row(field("Opening balance (R$)", opening, "It may be negative."), field("On", date))],
        () => ({ companyId: company.value, name: name.value, bank: bank.value, openingCents: toCents(opening.value) ?? NaN, openingDate: date.value })];
    },
  },
  categories: {
    label: "Categories", one: "category", path: "categories", need: "edit",
    note: "The chart of accounts. Each category goes to one line of the income statement. An expense is variable when it follows sales (taxes on sales, goods, commissions) "
      + "and fixed when it is the same whatever is sold (rent, salaries): the contribution margin and the break-even point come from that.",
    columns: [["Name", (i) => i.name], ["Type", (i) => (i.kind === "payable" ? "Expense" : "Income")], ["Income statement line", (i) => state.boot.statementGroups.find((g) => g.key === i.statementGroup)?.label ?? ""],
      ["Fixed or variable", (i) => (i.kind === "payable" ? (i.behavior === "variable" ? "Variable" : "Fixed") : "—")]],
    sort: (a, b) => a.kind.localeCompare(b.kind) || state.boot.statementGroups.findIndex((g) => g.key === a.statementGroup) - state.boot.statementGroups.findIndex((g) => g.key === b.statementGroup),
    form: (i) => {
      const kind = h("select", { disabled: Boolean(i) }, h("option", { value: "payable", selected: i?.kind !== "receivable" }, "Expense"), h("option", { value: "receivable", selected: i?.kind === "receivable" }, "Income"));
      const group = h("select");
      const draw = () => fill(group, state.boot.statementGroups.filter((g) => g.kind === kind.value).map((g) => h("option", { value: g.key, selected: g.key === i?.statementGroup }, g.label)));
      kind.addEventListener("change", draw);
      draw();
      const name = h("input", { value: i?.name ?? "", maxLength: 80 });
      const behavior = h("select", null, h("option", { value: "fixed" }, "Fixed: the same whatever is sold"), h("option", { value: "variable" }, "Variable: follows sales"));
      const behaviorField = field("Fixed or variable", behavior, "Used by the contribution margin and the break-even point.");
      // A new expense starts as its line usually is; an existing one keeps what was chosen.
      const suggest = () => { behavior.value = ["deductions", "costs"].includes(group.value) ? "variable" : "fixed"; };
      const show = () => { behaviorField.hidden = kind.value !== "payable"; };
      kind.addEventListener("change", () => { suggest(); show(); });
      group.addEventListener("change", suggest);
      if (i) behavior.value = i.behavior ?? "fixed"; else suggest();
      show();
      return [[row(field("Type", kind), field("Income statement line", group)), field("Name", name), behaviorField],
        () => ({ kind: kind.value, statementGroup: group.value, name: name.value, behavior: behavior.value })];
    },
  },
  costCenters: {
    label: "Cost centers", one: "cost center", path: "cost-centers", need: "edit",
    note: "Departments, projects, branches or sites. A bill can be split among several.",
    columns: [["Name", (i) => i.name]],
    form: (i) => {
      const name = h("input", { value: i?.name ?? "", maxLength: 80, placeholder: "Sales, Downtown site, São Paulo branch…" });
      return [[field("Name", name)], () => ({ name: name.value })];
    },
  },
  contacts: {
    label: "Customers and suppliers", one: "contact", path: "contacts", need: "edit",
    note: "Who pays and who gets paid.",
    columns: [["Name", (i) => i.name], ["CPF/CNPJ", (i) => fmtDoc(i.document) || "—"], ["Type", (i) => [i.isCustomer && "Customer", i.isSupplier && "Supplier"].filter(Boolean).join(" and ") || "—"],
      ["Contact", (i) => [i.email, i.phone].filter(Boolean).join(" · ") || "—"], ["Pix", (i) => i.pix || "—"]],
    form: (i) => {
      const name = h("input", { value: i?.name ?? "", maxLength: 120 });
      const document = h("input", { value: i ? fmtDoc(i.document) : "", maxLength: 18, inputmode: "numeric" });
      const email = h("input", { type: "email", value: i?.email ?? "", maxLength: 120 });
      const phone = h("input", { value: i?.phone ?? "", maxLength: 40 });
      const pix = h("input", { value: i?.pix ?? "", maxLength: 120 });
      const customer = h("input", { type: "checkbox", checked: i?.isCustomer ?? false });
      const supplier = h("input", { type: "checkbox", checked: i?.isSupplier ?? true });
      return [[field("Name", name), row(field("CPF or CNPJ", document), field("Pix key", pix)), row(field("E-mail", email), field("Phone", phone)),
        h("div", { class: "row" }, h("label", { class: "check" }, customer, " Customer"), h("label", { class: "check" }, supplier, " Supplier"))],
      () => ({ name: name.value, document: document.value, email: email.value, phone: phone.value, pix: pix.value, isCustomer: customer.checked, isSupplier: supplier.checked })];
    },
  },
};

export async function render(root) {
  const config = TABS[tab];
  const items = [...state.boot[tab]].sort((a, b) => (b.active - a.active) || (config.sort ? config.sort(a, b) : 0) || a.name.localeCompare(b.name));
  const editable = can(config.need);

  const open = (item) => {
    const [fields, read, after] = config.form(item);
    const active = h("input", { type: "checkbox", checked: item ? item.active : true });
    formDialog(item ? `Edit ${config.one}` : `New ${config.one}`,
      [...fields, item ? h("label", { class: "check" }, active, " Active (uncheck to hide it from the menus without deleting it)") : null], async () => {
        const body = { ...read(), active: active.checked };
        if (Number.isNaN(body.openingCents)) return "Enter the opening balance, such as 1.234,56.";
        const message = await submit(item ? "PUT" : "POST", item ? `/api/${config.path}/${item.id}` : `/api/${config.path}`, body);
        if (message) return message;
        const later = after ? await after() : null;
        if (later) return later;
        toast("Saved.");
        window.dispatchEvent(new Event("registers-changed"));
      }, { wide: true });
  };

  fill(root,
    h("div", { class: "tabs", role: "tablist" }, Object.entries(TABS).map(([key, value]) =>
      h("button", { class: "tab", type: "button", role: "tab", ariaSelected: String(key === tab), onclick: () => { tab = key; render(root); } }, value.label))),
    h("div", { class: "head-row" }, h("p", { class: "note" }, config.note),
      editable ? h("button", { class: "btn primary", type: "button", onclick: () => open(null) }, icon("plus"), "Add") : null),
    h("div", { class: "card flush" }, items.length === 0 ? empty("Nothing registered yet.") : h("div", { class: "scroll" }, h("table", null,
      h("thead", null, h("tr", null, config.columns.map(([label]) => h("th", null, label)), editable ? h("th", { class: "act" }) : null)),
      h("tbody", null, items.map((item) => h("tr", { class: item.active ? "" : "off" },
        config.columns.map(([, value], index) => h("td", null, value(item), index === 0 && !item.active ? h("span", { class: "pill" }, "inactive") : null)),
        editable ? h("td", { class: "act" }, h("button", { class: "icon-btn", type: "button", ariaLabel: `Edit ${item.name}`, title: "Edit", onclick: () => open(item) }, icon("edit"))) : null)))))));
}
