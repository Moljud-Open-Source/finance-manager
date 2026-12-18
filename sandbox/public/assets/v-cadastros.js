// The registers: companies, bank accounts, categories (chart of accounts), cost centers, contacts.
// Nothing is deleted: an item no longer used is deactivated, so old bills keep their names.

import { fill, h, icon, toast } from "/assets/ui.js";
import { brl, can, centsInput, empty, field, fmtDate, fmtDoc, formDialog, nameOf, options, row, state, submit, today, toCents } from "/assets/shared.js";

let tab = "companies";

const TABS = {
  companies: {
    label: "Empresas", one: "empresa", path: "companies", need: "admin",
    note: "Cada CNPJ do grupo. Contas, contas bancárias e relatórios podem ser filtrados por empresa no topo da tela. "
      + "Fechamento: depois que a contabilidade fechar um mês, informe a data aqui e nada até ela poderá ser alterado.",
    columns: [["Nome", (i) => i.name], ["CNPJ", (i) => fmtDoc(i.cnpj) || "—"], ["Período fechado até", (i) => (i.closedUntil ? fmtDate(i.closedUntil) : "—")]],
    form: (i) => {
      const name = h("input", { value: i?.name ?? "", maxLength: 120 });
      const cnpj = h("input", { value: i ? fmtDoc(i.cnpj) : "", maxLength: 18, inputmode: "numeric", placeholder: "00.000.000/0000-00" });
      const closed = i ? h("input", { type: "date", value: i.closedUntil ?? "" }) : null;
      return [[field("Razão social ou nome", name), field("CNPJ", cnpj),
        closed ? field("Período fechado até", closed, "Contas, pagamentos e transferências com data até este dia não podem mais ser criados, alterados ou estornados. Deixe vazio para reabrir tudo.") : null],
      () => ({ name: name.value, cnpj: cnpj.value }),
      // After saving: the closing date has its own route, and its own line in the history.
      async () => {
        if (!closed || (closed.value || null) === (i.closedUntil ?? null)) return null;
        if (!closed.value && !confirm("Reabrir todos os meses desta empresa?")) return "Fechamento não alterado.";
        return submit("PUT", `/api/companies/${i.id}/closing`, { closedUntil: closed.value || null });
      }];
    },
  },
  accounts: {
    label: "Contas bancárias", one: "conta bancária", path: "accounts", need: "admin",
    note: "O saldo inicial é o saldo do extrato no dia escolhido. Movimentos antes dessa data não contam no saldo.",
    columns: [["Nome", (i) => i.name], ["Empresa", (i) => nameOf("companies", i.companyId)], ["Banco / agência / conta", (i) => i.bank || "—"],
      ["Saldo inicial", (i) => `${brl(i.openingCents)} em ${fmtDate(i.openingDate)}`]],
    form: (i) => {
      const company = h("select", null, options(state.boot.companies.filter((c) => c.active || c.id === i?.companyId), i?.companyId ?? (state.company || state.boot.companies[0]?.id)));
      const name = h("input", { value: i?.name ?? "", maxLength: 80, placeholder: "Itaú PJ, Caixa, Cartão…" });
      const bank = h("input", { value: i?.bank ?? "", maxLength: 120, placeholder: "341 · ag 0001 · cc 12345-6" });
      const opening = h("input", { value: i ? centsInput(i.openingCents) : "0,00", inputmode: "decimal" });
      const date = h("input", { type: "date", value: i?.openingDate ?? today() });
      return [[field("Empresa", company), row(field("Nome", name), field("Banco, agência e conta", bank)), row(field("Saldo inicial (R$)", opening, "Pode ser negativo."), field("Na data", date))],
        () => ({ companyId: company.value, name: name.value, bank: bank.value, openingCents: toCents(opening.value) ?? NaN, openingDate: date.value })];
    },
  },
  categories: {
    label: "Categorias", one: "categoria", path: "categories", need: "admin",
    note: "O plano de contas. Cada categoria vai para uma linha do DRE.",
    columns: [["Nome", (i) => i.name], ["Tipo", (i) => (i.kind === "pagar" ? "Despesa" : "Receita")], ["Linha do DRE", (i) => state.boot.dreGroups.find((g) => g.key === i.dreGroup)?.label ?? ""]],
    sort: (a, b) => a.kind.localeCompare(b.kind) || state.boot.dreGroups.findIndex((g) => g.key === a.dreGroup) - state.boot.dreGroups.findIndex((g) => g.key === b.dreGroup),
    form: (i) => {
      const kind = h("select", { disabled: Boolean(i) }, h("option", { value: "pagar", selected: i?.kind !== "receber" }, "Despesa"), h("option", { value: "receber", selected: i?.kind === "receber" }, "Receita"));
      const group = h("select");
      const draw = () => fill(group, state.boot.dreGroups.filter((g) => g.kind === kind.value).map((g) => h("option", { value: g.key, selected: g.key === i?.dreGroup }, g.label)));
      kind.addEventListener("change", draw);
      draw();
      const name = h("input", { value: i?.name ?? "", maxLength: 80 });
      return [[row(field("Tipo", kind), field("Linha do DRE", group)), field("Nome", name)], () => ({ kind: kind.value, dreGroup: group.value, name: name.value })];
    },
  },
  costCenters: {
    label: "Centros de custo", one: "centro de custo", path: "cost-centers", need: "admin",
    note: "Departamentos, projetos, filiais ou obras. Uma conta pode ser rateada entre vários.",
    columns: [["Nome", (i) => i.name]],
    form: (i) => {
      const name = h("input", { value: i?.name ?? "", maxLength: 80, placeholder: "Comercial, Obra Centro, Filial SP…" });
      return [[field("Nome", name)], () => ({ name: name.value })];
    },
  },
  contacts: {
    label: "Clientes e fornecedores", one: "contato", path: "contacts", need: "edit",
    note: "Quem paga e quem recebe.",
    columns: [["Nome", (i) => i.name], ["CPF/CNPJ", (i) => fmtDoc(i.document) || "—"], ["Tipo", (i) => [i.isCustomer && "Cliente", i.isSupplier && "Fornecedor"].filter(Boolean).join(" e ") || "—"],
      ["Contato", (i) => [i.email, i.phone].filter(Boolean).join(" · ") || "—"], ["Pix", (i) => i.pix || "—"]],
    form: (i) => {
      const name = h("input", { value: i?.name ?? "", maxLength: 120 });
      const document = h("input", { value: i ? fmtDoc(i.document) : "", maxLength: 18, inputmode: "numeric" });
      const email = h("input", { type: "email", value: i?.email ?? "", maxLength: 120 });
      const phone = h("input", { value: i?.phone ?? "", maxLength: 40 });
      const pix = h("input", { value: i?.pix ?? "", maxLength: 120 });
      const customer = h("input", { type: "checkbox", checked: i?.isCustomer ?? false });
      const supplier = h("input", { type: "checkbox", checked: i?.isSupplier ?? true });
      return [[field("Nome", name), row(field("CPF ou CNPJ", document), field("Chave Pix", pix)), row(field("E-mail", email), field("Telefone", phone)),
        h("div", { class: "row" }, h("label", { class: "check" }, customer, " Cliente"), h("label", { class: "check" }, supplier, " Fornecedor"))],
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
    formDialog(item ? `Editar ${config.one}` : `Nova ${config.one}`.replace("Nova centro", "Novo centro").replace("Nova contato", "Novo contato"),
      [...fields, item ? h("label", { class: "check" }, active, " Ativo (desmarque para esconder dos menus sem apagar)") : null], async () => {
        const body = { ...read(), active: active.checked };
        if (Number.isNaN(body.openingCents)) return "Informe o saldo inicial, como 1.234,56.";
        const message = await submit(item ? "PUT" : "POST", item ? `/api/${config.path}/${item.id}` : `/api/${config.path}`, body);
        if (message) return message;
        const later = after ? await after() : null;
        if (later) return later;
        toast("Salvo.");
        window.dispatchEvent(new Event("registers-changed"));
      }, { wide: true });
  };

  fill(root,
    h("div", { class: "tabs", role: "tablist" }, Object.entries(TABS).map(([key, value]) =>
      h("button", { class: "tab", type: "button", role: "tab", ariaSelected: String(key === tab), onclick: () => { tab = key; render(root); } }, value.label))),
    h("div", { class: "head-row" }, h("p", { class: "note" }, config.note),
      editable ? h("button", { class: "btn primary", type: "button", onclick: () => open(null) }, icon("plus"), "Adicionar") : null),
    h("div", { class: "card flush" }, items.length === 0 ? empty("Nada cadastrado ainda.") : h("div", { class: "scroll" }, h("table", null,
      h("thead", null, h("tr", null, config.columns.map(([label]) => h("th", null, label)), editable ? h("th", { class: "act" }) : null)),
      h("tbody", null, items.map((item) => h("tr", { class: item.active ? "" : "off" },
        config.columns.map(([, value], index) => h("td", null, value(item), index === 0 && !item.active ? h("span", { class: "pill" }, "inativo") : null)),
        editable ? h("td", { class: "act" }, h("button", { class: "icon-btn", type: "button", ariaLabel: `Editar ${item.name}`, title: "Editar", onclick: () => open(item) }, icon("edit"))) : null)))))));
}
