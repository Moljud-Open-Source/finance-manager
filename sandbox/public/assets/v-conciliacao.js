// Bank reconciliation: import the OFX statement of an account and tie each line to what explains it.

import { fill, h, icon, toast } from "/assets/ui.js";
import {
  accountsFor, addDays, brl, call, can, categorySelect, closeDialog, empty, field, fmtDate, formDialog, nameOf, openDialog, options, state, stat, submit, today, toolbar,
} from "/assets/shared.js";

const f = { account: "", from: addDays(today(), -60), to: today(), show: "pendente" };

export async function render(root) {
  const accounts = accountsFor(state.company);
  if (!accounts.some((item) => item.id === f.account)) f.account = accounts[0]?.id ?? "";
  if (!f.account) return fill(root, empty("Cadastre uma conta bancária em Cadastros para importar extratos."));
  const body = h("div");
  const set = (key) => (event) => { f[key] = event.target.value; load(); };
  const file = h("input", { type: "file", accept: ".ofx,.OFX,application/x-ofx", hidden: true, onchange: upload });
  fill(root,
    h("div", { class: "head-row" },
      toolbar(h("select", { class: "sel", ariaLabel: "Conta bancária", onchange: set("account") }, options(accounts, f.account)),
        h("input", { type: "date", class: "sel", value: f.from, ariaLabel: "De", onchange: set("from") }),
        h("input", { type: "date", class: "sel", value: f.to, ariaLabel: "Até", onchange: set("to") })),
      can("edit") ? h("div", { class: "tools end" }, file, h("button", { class: "btn primary", type: "button", onclick: () => file.click() }, icon("upload"), "Importar extrato OFX")) : null),
    body);

  async function upload() {
    const chosen = file.files[0];
    file.value = "";
    if (!chosen) return;
    if (chosen.size > 5_000_000) return toast("Arquivo grande demais. Exporte um período menor.");
    let text = await chosen.text();
    // Many banks still write OFX in Latin-1: re-read it so accents survive.
    if (text.includes("�")) text = new TextDecoder("windows-1252").decode(await chosen.arrayBuffer());
    const data = await call("POST", `/api/accounts/${f.account}/statement`, { ofx: text });
    if (!data) return;
    toast(`${data.imported} movimentaç${data.imported === 1 ? "ão importada" : "ões importadas"}${data.skipped ? `, ${data.skipped} já existia${data.skipped === 1 ? "" : "m"}` : ""}.`);
    load();
  }

  async function load() {
    const data = await call("GET", `/api/accounts/${f.account}/statement?from=${f.from}&to=${f.to}`);
    if (!data) return;
    const count = (status) => data.lines.filter((line) => line.status === status).length;
    const lines = data.lines.filter((line) => f.show === "todas" || line.status === f.show);
    const chip = (value, label) => h("button", { class: "chip", type: "button", ariaPressed: String(f.show === value), onclick: () => { f.show = value; load(); } }, label);
    fill(body,
      h("div", { class: "cards" },
        stat("Pendentes", String(count("pendente")), count("pendente") ? "warn" : "pos"),
        stat("Conciliadas", String(count("conciliado"))),
        stat("Ignoradas", String(count("ignorado")))),
      h("div", { class: "chips" }, chip("pendente", "Pendentes"), chip("conciliado", "Conciliadas"), chip("ignorado", "Ignoradas"), chip("todas", "Todas")),
      data.lines.length === 0
        ? h("div", { class: "card" }, empty("Nenhuma movimentação neste período."), h("p", { class: "note center" },
          "No internet banking, exporte o extrato da conta em formato OFX (às vezes chamado Money ou Quicken) e importe aqui. As movimentações repetidas são ignoradas."))
        : h("div", { class: "card flush" }, lines.length === 0 ? empty("Nada aqui.") : h("ul", { class: "lines" }, lines.map(lineItem))));
  }

  function lineItem(line) {
    const out = line.amountCents < 0;
    const act = (label, onclick, cls = "btn sm") => (can("edit") ? h("button", { class: cls, type: "button", onclick }, label) : null);
    return h("li", { class: `line ${line.status}` },
      h("div", { class: "line-main" },
        h("span", { class: "date" }, fmtDate(line.date)),
        h("span", { class: "desc" }, line.memo),
        h("b", { class: `num ${out ? "neg" : "pos"}` }, brl(line.amountCents))),
      line.status === "pendente"
        ? h("div", { class: "line-acts" },
          line.suggestions.map((t) => act(h("span", null, icon("link", 14), ` ${t.description}`, h("small", null, ` · ${t.status === "pago" ? `paga ${fmtDate(t.paidDate)}` : `vence ${fmtDate(t.dueDate)}`}`)),
            () => match(line, t.id), "btn sm suggest")),
          act("Buscar conta…", () => findTitle(line)),
          act(out ? "Lançar despesa" : "Lançar receita", () => createFrom(line)),
          act("Transferência", () => transfer(line)),
          act("Ignorar", () => ignore(line, true), "btn ghost sm"))
        : h("div", { class: "line-acts" },
          h("span", { class: "badge st-paid" }, line.status === "ignorado" ? "Ignorada" : line.titleId ? "Conciliada com conta" : "Conciliada com transferência"),
          act("Desfazer", () => ignore(line, false), "btn ghost sm")));
  }

  async function match(line, titleId) {
    if (await call("POST", `/api/bank-lines/${line.id}/match`, { titleId })) {
      toast("Conciliada.");
      closeDialog();
      load();
    }
  }

  async function ignore(line, ignored) {
    if (!ignored && line.titleId && !confirm("Desfazer a conciliação? A conta continua paga; para reabri-la, estorne o pagamento na conta.")) return;
    if (await call("POST", `/api/bank-lines/${line.id}/ignore`, { ignored })) load();
  }

  async function findTitle(line) {
    const kind = line.amountCents < 0 ? "pagar" : "receber";
    const company = state.boot.accounts.find((item) => item.id === f.account)?.companyId ?? "";
    const results = h("div");
    const search = async (q) => {
      const data = await call("GET", `/api/titles?kind=${kind}&status=abertos&company=${company}&q=${encodeURIComponent(q)}`);
      if (!data) return;
      fill(results, data.titles.length === 0 ? empty("Nenhuma conta em aberto encontrada.") : h("ul", { class: "pick" }, data.titles.slice(0, 50).map((t) =>
        h("li", null, h("button", { type: "button", onclick: () => match(line, t.id) },
          h("span", null, t.description, h("small", { class: "sub" }, `${t.contactName ?? t.categoryName} · vence ${fmtDate(t.dueDate)}`)),
          h("b", { class: t.amountCents === Math.abs(line.amountCents) ? "pos" : "" }, brl(t.amountCents)))))));
    };
    let timer;
    const input = h("input", { type: "search", class: "search wide", placeholder: "Buscar por descrição, contato ou documento", oninput: (event) => { clearTimeout(timer); timer = setTimeout(() => search(event.target.value), 300); } });
    openDialog(`Conciliar ${brl(line.amountCents)} de ${fmtDate(line.date)}`, [
      h("p", { class: "note" }, `${line.memo}. Escolha a conta a ${kind} em aberto que esta movimentação paga: ela será baixada com a data e o valor do extrato.`),
      input, results], true);
    input.focus();
    search("");
  }

  function createFrom(line) {
    const kind = line.amountCents < 0 ? "pagar" : "receber";
    const category = categorySelect(kind, "", {});
    const description = h("input", { value: line.memo, maxLength: 200 });
    const contact = h("select", null, options(state.boot.contacts.filter((item) => item.active), "", "Sem contato"));
    const center = h("select", null, options(state.boot.costCenters.filter((item) => item.active), "", "Sem centro de custo"));
    formDialog(kind === "pagar" ? "Lançar despesa do extrato" : "Lançar receita do extrato", [
      h("p", { class: "note" }, `${fmtDate(line.date)} · ${brl(line.amountCents)}. Cria uma conta já ${kind === "pagar" ? "paga" : "recebida"} e a concilia com esta linha.`),
      field("Descrição", description), field("Categoria", category), field("Contato", contact), field("Centro de custo", center),
    ], async () => {
      if (!category.value) return "Escolha a categoria.";
      const message = await submit("POST", `/api/bank-lines/${line.id}/create`, { categoryId: category.value, description: description.value, contactId: contact.value || null, costCenterId: center.value || null });
      if (message) return message;
      toast("Lançada e conciliada.");
      load();
    });
  }

  function transfer(line) {
    const others = state.boot.accounts.filter((item) => item.active && item.id !== f.account);
    if (others.length === 0) return toast("Cadastre a outra conta bancária em Cadastros.");
    const other = h("select", null, options(others.map((item) => ({ ...item, name: `${item.name} · ${nameOf("companies", item.companyId)}` })), others[0].id));
    formDialog("Transferência entre contas", [
      h("p", { class: "note" }, `${brl(Math.abs(line.amountCents))} ${line.amountCents < 0 ? "saiu desta conta para" : "entrou nesta conta vindo de"}:`),
      field("Outra conta", other),
    ], async () => {
      const message = await submit("POST", `/api/bank-lines/${line.id}/transfer`, { otherAccountId: other.value });
      if (message) return message;
      toast("Transferência conciliada.");
      load();
    });
  }

  await load();
}
