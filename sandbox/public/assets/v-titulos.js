// Contas a pagar and contas a receber: the list with filters and totals, selection
// for batch approval and payment, the form, the payment and the detail with history.

import { api, copyText, fill, fmtDateTime, h, icon, problem, toast } from "/assets/ui.js";
import {
  accountsFor, activeCompanies, brl, call, can, card, categorySelect, centsInput, closeDialog, downloadCsv, empty, field, fileSize, fmtDate,
  formDialog, lostAccess, monthBounds, monthName, nameOf, openDialog, options, row, shiftMonth, state, stat, statusTag, submit, today, toCents, toolbar,
  uploadFile,
} from "/assets/shared.js";
import { formatBoleto, readBoleto } from "/assets/boleto.js";

const filters = { pagar: null, receber: null };

function defaults() {
  return { status: "abertos", period: "all", month: today().slice(0, 7), from: "", to: "", by: "due", q: "", category: "", contact: "", costCenter: "" };
}

export async function render(root, kind) {
  const f = (filters[kind] ??= defaults());
  const params = new URLSearchParams(location.hash.split("?")[1] ?? "");
  if (params.get("status")) {
    f.status = params.get("status");
    f.period = "all";
  }
  if (params.has("contact")) f.contact = params.get("contact");
  const openId = params.get("open");
  if (params.toString()) history.replaceState(null, "", `#/${kind}`);
  const payable = kind === "pagar";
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
      stat(`${t.count} conta${t.count === 1 ? "" : "s"}`, brl(t.cents)),
      f.status === "abertos" || f.status === "todos" ? stat("Vencidas", brl(t.overdueCents), t.overdueCents ? "neg" : "") : null,
      payable && (f.status === "abertos" || f.status === "todos") ? stat("Aguardando aprovação", brl(t.awaitingCents), t.awaitingCents ? "warn" : "") : null,
      f.status === "todos" || f.status === "pagos" ? stat(payable ? "Pagas" : "Recebidas", brl(t.paidCents), "pos") : null);
    drawList(data.truncated);
  }

  function drawBulk() {
    const items = list.filter((item) => selected.has(item.id));
    bulk.hidden = items.length === 0;
    if (!items.length) return;
    const cents = items.reduce((sum, item) => sum + item.amountCents, 0);
    const approvable = items.filter((item) => item.status === "aguardando");
    const payableNow = items.filter((item) => item.status === "aberto" || item.status === "vencido");
    const paid = items.filter((item) => item.status === "pago");
    const open = items.filter((item) => item.status !== "pago" && item.status !== "cancelado");
    fill(bulk,
      h("b", null, `${items.length} selecionada${items.length === 1 ? "" : "s"} · ${brl(cents)}`),
      h("span", { class: "grow" }),
      payable && can("approve") && approvable.length ? h("button", { class: "btn sm", type: "button", onclick: () => approve(approvable) }, `Aprovar ${approvable.length}`) : null,
      can("edit") && payableNow.length ? h("button", { class: "btn primary sm", type: "button", onclick: () => payDialog(payableNow) }, `${payable ? "Pagar" : "Receber"} ${payableNow.length} em lote`) : null,
      can("approve") && paid.length ? h("button", { class: "btn sm", type: "button", onclick: () => unpay(paid) }, `Estornar ${paid.length}`) : null,
      can("approve") && open.length ? h("button", { class: "btn danger sm", type: "button", onclick: () => cancel(open, true) }, `Cancelar ${open.length}`) : null,
      h("button", { class: "btn ghost sm", type: "button", onclick: () => { selected.clear(); drawList(); } }, "Limpar"));
  }

  function drawList(truncated) {
    if (list.length === 0) {
      fill(listEl, empty(f.status === "abertos" ? `Nenhuma conta a ${payable ? "pagar" : "receber"} em aberto${f.period === "all" ? "" : " neste período"}.` : "Nenhuma conta com esses filtros."));
      drawBulk();
      return;
    }
    const all = h("input", { type: "checkbox", ariaLabel: "Selecionar todas", checked: list.every((item) => selected.has(item.id)),
      onchange: (event) => { for (const item of list) event.target.checked ? selected.add(item.id) : selected.delete(item.id); drawList(); } });
    fill(listEl,
      h("div", { class: "scroll" }, h("table", null,
        h("thead", null, h("tr", null,
          h("th", { class: "chk" }, all),
          h("th", null, f.status === "pagos" ? (payable ? "Pago em" : "Recebido em") : "Vencimento"),
          h("th", null, "Descrição"),
          h("th", { class: "hide-sm" }, payable ? "Fornecedor" : "Cliente"),
          h("th", { class: "hide-md" }, "Categoria"),
          !state.company && activeCompanies().length > 1 ? h("th", { class: "hide-md" }, "Empresa") : null,
          h("th", null, "Situação"),
          h("th", { class: "num" }, "Valor"))),
        h("tbody", null, list.map((item) => h("tr", { class: `click${selected.has(item.id) ? " sel" : ""}`, onclick: (event) => { if (event.target.type !== "checkbox") detail(item.id); } },
          h("td", { class: "chk" }, h("input", { type: "checkbox", ariaLabel: `Selecionar ${item.description}`, checked: selected.has(item.id),
            onchange: (event) => { event.target.checked ? selected.add(item.id) : selected.delete(item.id); drawList(); } })),
          h("td", { class: "date" }, fmtDate(f.status === "pagos" ? item.paidDate : item.dueDate)),
          h("td", { class: "desc" }, item.description,
            item.installments > 1 ? h("span", { class: "pill" }, `${item.installment}/${item.installments}`) : null,
            item.reconciled ? h("span", { class: "pill", title: "Conciliada com o extrato" }, icon("link", 12)) : null,
            item.attachmentCount ? h("span", { class: "pill", title: `${item.attachmentCount} arquivo(s) anexado(s)` }, icon("clip", 12)) : null,
            item.document ? h("small", { class: "sub" }, `Doc. ${item.document}`) : null),
          h("td", { class: "hide-sm" }, item.contactName ?? "—"),
          h("td", { class: "hide-md" }, item.categoryName),
          !state.company && activeCompanies().length > 1 ? h("td", { class: "hide-md" }, item.companyName) : null,
          h("td", null, statusTag(item)),
          h("td", { class: "num" }, brl(item.status === "pago" ? item.paidCents : item.amountCents))))))),
      truncated ? h("p", { class: "note pad" }, "Mostrando as 2.000 primeiras. Use os filtros para ver as outras.") : null);
    drawBulk();
  }

  // Filters.
  const STATUSES = [["abertos", "Em aberto"], ["vencidos", "Vencidas"], ...(payable ? [["aguardando", "Aguardando aprovação"], ["aprovados", "Aprovadas"]] : []),
    ["pagos", payable ? "Pagas" : "Recebidas"], ["cancelados", "Canceladas"], ["todos", "Todas"]];
  const chips = h("div", { class: "chips" }, STATUSES.map(([value, label]) => h("button", {
    class: "chip", type: "button", ariaPressed: String(f.status === value),
    onclick: () => {
      f.status = value;
      if (value === "pagos" && f.period === "all") {
        f.period = "month";
        f.by = "paid";
      }
      if (value !== "pagos" && f.by === "paid") f.by = "due";
      render(root, kind);
    },
  }, label)));

  const periodBox = h("div", { class: "period" });
  function drawPeriod() {
    const mode = h("select", { class: "sel", ariaLabel: "Período", onchange: (event) => { f.period = event.target.value; drawPeriod(); load(); } },
      h("option", { value: "all", selected: f.period === "all" }, "Qualquer data"),
      h("option", { value: "month", selected: f.period === "month" }, "Por mês"),
      h("option", { value: "range", selected: f.period === "range" }, "Personalizado"));
    const by = h("select", { class: "sel", ariaLabel: "Data usada", onchange: (event) => { f.by = event.target.value; load(); } },
      h("option", { value: "due", selected: f.by === "due" }, "Vencimento"),
      h("option", { value: "paid", selected: f.by === "paid" }, "Pagamento"),
      h("option", { value: "issue", selected: f.by === "issue" }, "Competência"));
    const step = (n) => () => { f.month = shiftMonth(f.month, n); drawPeriod(); load(); };
    fill(periodBox, mode,
      f.period === "month" ? [h("button", { class: "icon-btn", type: "button", ariaLabel: "Mês anterior", onclick: step(-1) }, icon("left")),
        h("span", { class: "month-label" }, monthName(f.month)),
        h("button", { class: "icon-btn", type: "button", ariaLabel: "Próximo mês", onclick: step(1) }, icon("right"))] : null,
      f.period === "range" ? [h("input", { type: "date", class: "sel", value: f.from, ariaLabel: "De", onchange: (event) => { f.from = event.target.value; load(); } }),
        h("input", { type: "date", class: "sel", value: f.to, ariaLabel: "Até", onchange: (event) => { f.to = event.target.value; load(); } })] : null,
      f.period !== "all" ? by : null);
  }
  drawPeriod();

  let timer;
  const search = h("input", { class: "search", type: "search", placeholder: "Buscar descrição, documento, contato ou CNPJ", value: f.q, ariaLabel: "Buscar",
    oninput: (event) => { f.q = event.target.value; clearTimeout(timer); timer = setTimeout(load, 300); } });
  const pick = (key, el) => { el.addEventListener("change", (event) => { f[key] = event.target.value; load(); }); return el; };
  const contacts = state.boot.contacts.filter((item) => item.active && (payable ? item.isSupplier || !item.isCustomer : item.isCustomer || !item.isSupplier));
  const more = h("div", { class: "tools" },
    pick("category", categorySelect(kind, f.category, { class: "sel", ariaLabel: "Categoria" })),
    pick("contact", h("select", { class: "sel", ariaLabel: payable ? "Fornecedor" : "Cliente" }, options(contacts, f.contact, payable ? "Todos os fornecedores" : "Todos os clientes"))),
    state.boot.costCenters.length ? pick("costCenter", h("select", { class: "sel", ariaLabel: "Centro de custo" },
      options([{ id: "none", name: "Sem centro de custo" }, ...state.boot.costCenters], f.costCenter, "Todos os centros de custo"))) : null);
  more.querySelector("select").options[0].textContent = "Todas as categorias";

  const actions = h("div", { class: "tools end" },
    h("button", { class: "btn sm", type: "button", onclick: exportCsv }, icon("download"), "Exportar"),
    can("edit") ? h("button", { class: "btn sm", type: "button", onclick: async () => (await import("/assets/v-importar.js")).importDialog(kind, load) }, icon("upload"), "Importar planilha") : null,
    can("edit") ? h("button", { class: "btn primary", type: "button", onclick: () => titleForm(null) }, icon("plus"), payable ? "Nova conta a pagar" : "Nova conta a receber") : null);

  fill(root, h("div", { class: "head-row" }, chips, actions), toolbar(search, periodBox), more, totalsEl, bulk, listEl);
  await load();
  if (openId) detail(openId);

  function exportCsv() {
    downloadCsv(`contas-a-${kind}.csv`,
      ["Vencimento", "Competência", "Descrição", "Documento", payable ? "Fornecedor" : "Cliente", "Categoria", "Empresa", "Situação", "Valor", "Pago em", "Valor pago", "Conta bancária", "Parcela"],
      list.map((item) => [fmtDate(item.dueDate), fmtDate(item.issueDate), item.description, item.document, item.contactName ?? "", item.categoryName, item.companyName,
        statusTag(item).textContent, item.amountCents / 100, fmtDate(item.paidDate), item.paidCents === null ? "" : item.paidCents / 100, item.accountName ?? "",
        item.installments > 1 ? `${item.installment}/${item.installments}` : ""]));
  }

  // Actions.

  async function approve(items) {
    const data = await call("POST", "/api/titles/approve", { ids: items.map((item) => item.id) });
    if (data) toast(`${data.approved} conta${data.approved === 1 ? " aprovada" : "s aprovadas"}.`);
    closeDialog();
    load();
  }

  async function unpay(items) {
    if (!confirm(`Estornar ${items.length === 1 ? "o pagamento" : `${items.length} pagamentos`}? A conta volta a ficar em aberto.`)) return;
    const data = await call("POST", "/api/titles/unpay", { ids: items.map((item) => item.id) });
    if (data) toast("Pagamento estornado.");
    closeDialog();
    load();
  }

  async function cancel(items, canceled) {
    if (canceled && !confirm(`Cancelar ${items.length === 1 ? "esta conta" : `${items.length} contas`}? Ela${items.length === 1 ? "" : "s"} deixa${items.length === 1 ? "" : "m"} de contar no fluxo de caixa e no DRE.`)) return;
    const data = await call("POST", "/api/titles/cancel", { ids: items.map((item) => item.id), canceled });
    if (data) toast(canceled ? "Cancelado." : "Reativado.");
    closeDialog();
    load();
  }

  function payDialog(items) {
    const companies = [...new Set(items.map((item) => item.companyId))];
    if (companies.length > 1) return toast("Selecione contas de uma empresa só: cada empresa paga pelas próprias contas bancárias.");
    const accounts = accountsFor(companies[0]);
    if (accounts.length === 0) return toast("Esta empresa não tem conta bancária. Cadastre uma em Cadastros.");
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
      if (p === null || i === null || d === null) return fill(summary, h("span", null, "Confira os valores, como 1.234,56."));
      fill(summary, h("span", null, payable ? "Sai da conta bancária" : "Entra na conta bancária"), h("b", null, brl(p + i - d)),
        p > 0 && p < total ? h("small", null, `Pagamento parcial: o saldo de ${brl(total - p)} continua em aberto numa nova conta, com o mesmo vencimento.`) : null);
    };
    for (const input of [principal, interest, discount]) input?.addEventListener("input", drawSummary);
    drawSummary();
    formDialog(single ? `${payable ? "Pagar" : "Receber"}: ${items[0].description}` : `${payable ? "Pagar" : "Receber"} ${items.length} contas`, [
      single ? null : h("ul", { class: "pay-list" }, items.map((item) => h("li", null, h("span", null, item.description), h("b", null, brl(item.amountCents))))),
      row(field(payable ? "Data do pagamento" : "Data do recebimento", date), field("Conta bancária", account)),
      single ? [
        row(field(payable ? "Valor da conta pago agora (R$)" : "Valor da conta recebido agora (R$)", principal, "Diminua para pagar só uma parte."),
          field("Juros e multa (R$)", interest)),
        row(field("Desconto (R$)", discount), h("div", { class: "fld" }, summary)),
      ] : summary,
    ], async () => {
      const body = { ids: items.map((item) => item.id), date: date.value, accountId: account.value };
      let rest = 0;
      if (single) {
        const [p, i, d] = [parse(principal), parse(interest), parse(discount)];
        if (!p || p <= 0) return "Informe quanto da conta está sendo pago, como 1.234,56.";
        if (i === null || i < 0 || d === null || d < 0) return "Informe juros e desconto como 12,34 (ou deixe 0,00).";
        if (p > total) return `O valor da conta é ${brl(total)}. O que passar disso vai em juros e multa.`;
        if (p + i - d <= 0) return "O desconto não pode ser maior que o valor pago.";
        if (p !== total || i || d) Object.assign(body, { principalCents: p, interestCents: i, discountCents: d });
        rest = total - p;
      }
      const message = await submit("POST", "/api/titles/pay", body);
      if (message) return message;
      toast(rest > 0 ? `Pagamento parcial registrado. O saldo de ${brl(rest)} continua em aberto.`
        : single ? (payable ? "Pagamento registrado." : "Recebimento registrado.") : `${items.length} contas baixadas.`);
      load();
    }, { submit: payable ? "Confirmar pagamento" : "Confirmar recebimento" });
  }

  async function detail(id) {
    const data = await call("GET", `/api/titles/${id}`);
    if (!data) return;
    const t = data.title;
    const info = (label, value) => (value ? h("div", null, h("dt", null, label), h("dd", null, value)) : null);
    const editable = t.status !== "cancelado" && can("edit") && (t.status !== "pago" || can("approve"));
    const files = h("div", { class: "files" });
    drawFiles(t.id, files);
    openDialog(t.description, [
      h("div", { class: "detail-head" }, statusTag(t), h("b", { class: "big" }, brl(t.amountCents))),
      h("dl", { class: "info" },
        info("Empresa", t.companyName),
        info(payable ? "Fornecedor" : "Cliente", t.contactName),
        info("Categoria", t.categoryName),
        info("Competência", fmtDate(t.issueDate)),
        info("Vencimento", fmtDate(t.dueDate)),
        info("Parcela", t.installments > 1 ? `${t.installment} de ${t.installments}` : null),
        info("Documento", t.document),
        info("Rateio", t.allocations.length ? t.allocations.map((a) => `${nameOf("costCenters", a.costCenterId)} ${(a.share / 100).toLocaleString("pt-BR")}%`).join(" · ") : null),
        payable ? info("Aprovada por", t.approvedBy ? `${t.approvedBy} em ${fmtDateTime(t.approvedAt)}` : null) : null,
        info(payable ? "Pago em" : "Recebido em", t.paidDate ? `${fmtDate(t.paidDate)} · ${brl(t.paidCents)} · ${t.accountName}${t.reconciled ? " · conciliada" : ""}` : null),
        info("Juros e multa", t.interestCents ? brl(t.interestCents) : null),
        info("Desconto", t.discountCents ? brl(t.discountCents) : null),
        info("Origem", t.splitFrom ? "Saldo que ficou em aberto de um pagamento parcial" : null),
        t.barcode ? h("div", { class: "wide-info" }, h("dt", null, "Código do boleto"), h("dd", { class: "barcode" }, formatBoleto(t.barcode),
          h("button", { class: "btn ghost sm", type: "button", onclick: async () => toast((await copyText(t.barcode)) ? "Código copiado. Cole no aplicativo do banco." : "Não consegui copiar.") },
            icon("copy"), "Copiar"))) : null,
        info("Observações", t.notes)),
      h("div", { class: "actions wrap" },
        can("admin") ? h("button", { class: "btn danger sm", type: "button", onclick: () => remove(t) }, "Excluir") : null,
        h("span", { class: "grow" }),
        can("approve") && t.status === "cancelado" ? h("button", { class: "btn sm", type: "button", onclick: () => cancel([t], false) }, "Reativar") : null,
        can("approve") && t.status !== "pago" && t.status !== "cancelado" ? h("button", { class: "btn sm", type: "button", onclick: () => cancel([t], true) }, "Cancelar conta") : null,
        can("approve") && t.status === "pago" ? h("button", { class: "btn sm", type: "button", onclick: () => unpay([t]) }, "Estornar pagamento") : null,
        editable ? h("button", { class: "btn sm", type: "button", onclick: () => titleForm(t) }, icon("edit"), "Editar") : null,
        can("approve") && t.status === "aguardando" ? h("button", { class: "btn sm", type: "button", onclick: () => approve([t]) }, "Aprovar") : null,
        can("edit") && (t.status === "aberto" || t.status === "vencido") ? h("button", { class: "btn primary sm", type: "button", onclick: () => payDialog([t]) }, payable ? "Pagar" : "Receber") : null),
      h("h3", null, "Arquivos"),
      files,
      h("h3", null, "Histórico"),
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
        if (sent) toast(sent === 1 ? "Arquivo anexado." : `${sent} arquivos anexados.`);
        drawFiles(id, box);
        load();
      } });
    fill(box,
      data.items.length === 0 ? h("p", { class: "muted small" }, "Nenhum arquivo. Anexe o boleto, a nota fiscal ou o comprovante.") :
        h("ul", { class: "file-list" }, data.items.map((item) => h("li", null,
          icon("clip"),
          h("a", { href: `/api/attachments/${item.id}`, target: "_blank", rel: "noopener" }, item.name),
          h("small", { class: "muted" }, `${fileSize(item.size)} · ${item.createdBy.split("@")[0]}`),
          can("edit") && (can("approve") || item.createdBy === state.boot.me.email) ? h("button", { class: "icon-btn", type: "button", ariaLabel: `Remover ${item.name}`, title: "Remover",
            onclick: async () => {
              if (!confirm(`Remover o arquivo "${item.name}"?`)) return;
              if (await call("DELETE", `/api/attachments/${item.id}`)) {
                drawFiles(id, box);
                load();
              }
            } }, icon("x")) : null))),
      can("edit") ? h("label", { class: "btn sm" }, picker, icon("upload"), "Anexar arquivo") : null);
  }

  async function remove(t) {
    if (!confirm(`Excluir "${t.description}" de vez? Isso não pode ser desfeito. Para só tirá-la das contas, use Cancelar.`)) return;
    if (await call("DELETE", `/api/titles/${t.id}`)) toast("Conta excluída.");
    closeDialog();
    load();
  }

  function titleForm(t) {
    const company = h("select", { name: "company" }, options(activeCompanies(), t?.companyId ?? (state.company || activeCompanies()[0]?.id)));
    const contactSel = h("select", { name: "contact" });
    const drawContacts = (chosen) => fill(contactSel, options(state.boot.contacts.filter((item) => item.active || item.id === chosen), chosen, "Sem contato"));
    drawContacts(t?.contactId ?? "");
    const addContact = h("button", { class: "btn sm", type: "button", onclick: async () => {
      const name = prompt(payable ? "Nome do fornecedor:" : "Nome do cliente:");
      if (!name || !name.trim()) return;
      const data = await call("POST", "/api/contacts", { name, isSupplier: payable, isCustomer: !payable });
      if (!data) return;
      state.boot.contacts.push(data.item);
      state.boot.contacts.sort((a, b) => a.name.localeCompare(b.name));
      drawContacts(data.item.id);
    } }, icon("plus"), "Novo");
    const category = categorySelect(kind, t?.categoryId ?? "", { name: "category" });
    const description = h("input", { name: "description", maxLength: 200, value: t?.description ?? "", autocomplete: "off" });
    const document = h("input", { name: "document", maxLength: 60, value: t?.document ?? "", placeholder: "NF, boleto…", autocomplete: "off" });
    const amount = h("input", { name: "amount", inputmode: "decimal", placeholder: "0,00", value: t ? centsInput(t.amountCents) : "", autocomplete: "off" });
    const due = h("input", { type: "date", name: "due", value: t?.dueDate ?? today() });
    const issue = h("input", { type: "date", name: "issue", value: t?.issueDate ?? today() });
    const notes = h("textarea", { name: "notes", rows: 2, maxLength: 1000 }, t?.notes ?? "");

    // The boleto's "linha digitável": typed or pasted, it fills the amount and the due date.
    const HINT = "Cole a linha digitável: o valor e o vencimento são preenchidos sozinhos.";
    const barcode = h("input", { name: "barcode", value: t?.barcode ? formatBoleto(t.barcode) : "", inputmode: "numeric", autocomplete: "off", placeholder: "00000.00000 00000.000000 00000.000000 0 00000000000000" });
    const barcodeHint = h("small", { class: "hint" }, HINT);
    const readCode = () => {
      const read = readBoleto(barcode.value, today());
      barcodeHint.className = "hint";
      if (!barcode.value.trim()) return fill(barcodeHint, HINT);
      if (!read) return fill(barcodeHint, "Continue: a linha digitável tem 47 números (contas de consumo e impostos, 48).");
      if (!read.ok) {
        barcodeHint.className = "hint neg";
        return fill(barcodeHint, "Algum número está errado: os dígitos de verificação não batem. Confira com o boleto.");
      }
      barcodeHint.className = "hint pos";
      if (read.amountCents) amount.value = centsInput(read.amountCents);
      if (read.dueDate) due.value = read.dueDate;
      fill(barcodeHint, `Lido do boleto: ${read.amountCents ? brl(read.amountCents) : "sem valor no código"}${read.dueDate ? `, vencimento ${fmtDate(read.dueDate)}` : ""}.`);
    };
    barcode.addEventListener("input", readCode);
    const attach = t ? null : h("input", { type: "file", multiple: true, accept: ".pdf,.xml,.png,.jpg,.jpeg,.webp,.gif,.txt,.csv,.xlsx,.docx,.zip" });

    // Cost center split.
    const splits = h("div", { class: "splits" });
    const shares = (t?.allocations ?? []).map((a) => ({ costCenterId: a.costCenterId, percent: String(a.share / 100).replace(".", ",") }));
    function drawSplits() {
      fill(splits, shares.map((item, index) => h("div", { class: "split" },
        h("select", { ariaLabel: "Centro de custo", onchange: (event) => (item.costCenterId = event.target.value) },
          options(state.boot.costCenters.filter((c) => c.active || c.id === item.costCenterId), item.costCenterId, "Escolha")),
        h("input", { value: item.percent, inputmode: "decimal", ariaLabel: "Percentual", oninput: (event) => (item.percent = event.target.value) }),
        h("span", null, "%"),
        h("button", { class: "icon-btn", type: "button", ariaLabel: "Remover", onclick: () => { shares.splice(index, 1); drawSplits(); } }, icon("x")))),
      state.boot.costCenters.length ? h("button", { class: "btn sm", type: "button", onclick: () => {
        const used = shares.reduce((sum, item) => sum + (Number(item.percent.replace(",", ".")) || 0), 0);
        shares.push({ costCenterId: "", percent: String(Math.max(0, 100 - used)).replace(".", ",") });
        drawSplits();
      } }, icon("plus"), "Centro de custo") : h("small", { class: "hint" }, "Cadastre centros de custo em Cadastros para ratear."));
    }
    drawSplits();

    const fields = [
      row(field("Empresa", company), field(payable ? "Fornecedor" : "Cliente", h("div", { class: "inline" }, contactSel, can("edit") ? addContact : null))),
      field("Descrição", description),
      row(field("Valor (R$)", amount), field("Categoria", category)),
      row(field("Vencimento", due), field("Competência", issue, "Mês em que conta no DRE.")),
      row(field("Documento", document), attach ? field("Anexos (opcional)", attach, "Boleto, nota fiscal, comprovante. Até 5 MB cada.") : h("span")),
      field("Código do boleto", barcode, barcodeHint),
      field("Rateio por centro de custo", splits),
      field("Observações", notes),
    ];

    let count, repeat, payNow, paidDate, account;
    if (!t) {
      count = h("input", { type: "number", min: 1, max: 120, value: 1, name: "count" });
      repeat = h("select", { name: "repeat" }, h("option", { value: "parcelar" }, "Parcelar o valor"), h("option", { value: "repetir" }, "Repetir todo mês (recorrente)"));
      payNow = h("input", { type: "checkbox", name: "payNow" });
      paidDate = h("input", { type: "date", value: today() });
      account = h("select", null);
      const drawAccounts = () => fill(account, options(accountsFor(company.value), accountsFor(company.value)[0]?.id));
      drawAccounts();
      company.addEventListener("change", drawAccounts);
      const payBox = h("div", { class: "row", hidden: true }, field(payable ? "Pago em" : "Recebido em", paidDate), field("Conta bancária", account));
      payNow.addEventListener("change", () => (payBox.hidden = !payNow.checked));
      fields.splice(4, 0, row(field("Vezes", count, "1 = conta única"), field("Como", repeat)));
      if (!payable || can("approve")) fields.push(h("label", { class: "check" }, payNow, payable ? " Já foi paga" : " Já foi recebida"), payBox);
    }

    formDialog(t ? "Editar conta" : payable ? "Nova conta a pagar" : "Nova conta a receber", fields, async () => {
      const cents = toCents(amount.value);
      if (!description.value.trim()) return "Escreva uma descrição.";
      if (!cents || cents <= 0) return "Informe um valor maior que zero, como 1.234,56.";
      if (!category.value) return "Escolha a categoria.";
      const allocations = [];
      for (const item of shares) {
        const share = Math.round(Number(item.percent.replace(",", ".")) * 100);
        if (!item.costCenterId || !share) return "Complete o rateio: centro de custo e percentual.";
        allocations.push({ costCenterId: item.costCenterId, share });
      }
      if (allocations.length && allocations.reduce((sum, item) => sum + item.share, 0) !== 10000) return "O rateio precisa somar 100%.";
      if (barcode.value.trim()) {
        const read = readBoleto(barcode.value, today());
        if (!read) return "A linha digitável está incompleta: são 47 números (contas de consumo, 48).";
        if (!read.ok) return "Confira a linha digitável: um dos números não bate.";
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
      if (lostAccess(result)) return "Sua sessão terminou.";
      if (!result.ok) return problem(result);
      // Files chosen in the form go to the new bill (the first one, when there are installments).
      let sent = 0;
      if (attach) for (const file of attach.files) if (await uploadFile(`/api/titles/${result.data.titles[0].id}/attachments`, file)) sent++;
      toast((t ? "Conta salva." : body.installments > 1 ? `${body.installments} contas criadas.` : "Conta criada.") + (sent ? ` ${sent} arquivo(s) anexado(s).` : ""));
      load();
    }, { wide: true });
  }
}
