// Importing bills from a spreadsheet saved as CSV (Excel: Arquivo › Salvar como ›
// CSV; Google Sheets: Arquivo › Fazer download › CSV). The file is read here, each
// column is matched to a field (guessed from its title, changeable), the rows are
// checked and shown, and only then sent. The server imports all of them or none.

import { api, fill, h, icon, problem, toast } from "/assets/ui.js";
import {
  accountsFor, activeCompanies, brl, can, categorySelect, closeDialog, downloadCsv, field, fmtDate, lostAccess, openDialog, options, row, state, toCents,
} from "/assets/shared.js";

const normalize = (text) => String(text).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

// What each field may be called in a spreadsheet's first row.
const FIELDS = [
  { key: "description", label: "Descrição", required: true, names: ["descricao", "historico", "descr", "item", "servico", "produto", "referente", "titulo"] },
  { key: "amount", label: "Valor", required: true, names: ["valor", "valor (r$)", "valor r$", "total", "quantia", "valor original", "valor do titulo", "montante"] },
  { key: "due", label: "Vencimento", required: true, names: ["vencimento", "data de vencimento", "venc", "data venc", "dt vencimento", "data vencimento"] },
  { key: "issue", label: "Competência", names: ["competencia", "emissao", "data de emissao", "data emissao", "data", "mes de competencia"] },
  { key: "contact", label: "Fornecedor ou cliente", names: ["fornecedor", "cliente", "contato", "favorecido", "nome", "sacado", "pagador", "beneficiario", "razao social", "empresa"] },
  { key: "category", label: "Categoria", names: ["categoria", "plano de contas", "conta contabil", "classificacao", "natureza", "tipo de despesa", "tipo"] },
  { key: "document", label: "Documento", names: ["documento", "nf", "nota", "nota fiscal", "doc", "numero", "n documento", "numero do documento"] },
  { key: "paid", label: "Pago em", names: ["pago em", "data de pagamento", "data pagamento", "pagamento", "recebido em", "data de recebimento", "baixa", "data da baixa", "quitacao"] },
];

/** The text of a file: UTF-8, or the Windows encoding Excel uses in Brazil. */
async function readText(file) {
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, "");
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Rows of cells. Handles quotes, line breaks inside quotes, and ; , or tab between cells. */
function parseCsv(text) {
  const first = text.split(/\r?\n/, 1)[0];
  const count = (char) => first.split(char).length - 1;
  const sep = [";", "\t", ","].reduce((best, char) => (count(char) > count(best) ? char : best), ";");
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === "") quoted = true;
    else if (char === sep) {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((value) => value.trim() !== ""));
}

/** 31/12/2026, 31/12/26, 2026-12-31 or 31-12-2026 as YYYY-MM-DD; null when it is not a date. */
function toDate(text) {
  const value = String(text).trim();
  let match = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  let [year, month, day] = match ? [match[1], match[2], match[3]] : [];
  if (!match) {
    match = value.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
    if (!match) return null;
    [day, month, year] = [match[1], match[2], match[3].length === 2 ? `20${match[3]}` : match[3]];
  }
  const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const check = new Date(`${iso}T12:00:00Z`);
  return !Number.isNaN(check.getTime()) && check.toISOString().slice(0, 10) === iso ? iso : null;
}

function guess(header) {
  const names = header.map(normalize);
  const used = new Set();
  const map = {};
  for (const item of FIELDS) {
    let index = names.findIndex((name, i) => !used.has(i) && item.names.includes(name));
    if (index < 0) index = names.findIndex((name, i) => !used.has(i) && item.names.some((option) => option.length > 3 && name.startsWith(option)));
    map[item.key] = index;
    if (index >= 0) used.add(index);
  }
  return map;
}

export function importDialog(kind, done) {
  const payable = kind === "pagar";
  const companies = activeCompanies();
  if (companies.length === 0) return toast("Cadastre uma empresa antes.");
  let header = [];
  let lines = [];
  let map = {};

  const file = h("input", { type: "file", accept: ".csv,.txt,text/csv" });
  const company = h("select", null, options(companies, state.company || companies[0].id));
  const fallback = categorySelect(kind, "");
  fallback.options[0].textContent = "Nenhuma: a planilha tem a categoria";
  const account = h("select");
  const drawAccounts = () => fill(account, options(accountsFor(company.value), accountsFor(company.value)[0]?.id, "Escolha"));
  company.addEventListener("change", drawAccounts);
  drawAccounts();
  const mapping = h("div", { class: "map-grid" });
  const preview = h("div");
  const error = h("div", { class: "form-error", role: "alert", hidden: true });
  const send = h("button", { class: "btn primary", type: "button", disabled: true, onclick: () => submit() }, "Importar");
  const accountBox = h("div", { hidden: true }, field(payable ? "Conta bancária das contas já pagas" : "Conta bancária das contas já recebidas", account));

  /** Each line as the values to send, plus what is wrong with it. */
  function readRows() {
    const cell = (cells, key) => (map[key] >= 0 ? String(cells[map[key]] ?? "").trim() : "");
    return lines.map((cells, index) => {
      const line = index + 2;
      const problems = [];
      const description = cell(cells, "description");
      const cents = toCents(cell(cells, "amount").replace(/^\((.*)\)$/, "-$1"));
      const due = toDate(cell(cells, "due"));
      const issueText = cell(cells, "issue");
      const issue = issueText ? toDate(issueText) : null;
      const paidText = cell(cells, "paid");
      const paid = paidText ? toDate(paidText) : null;
      if (!description) problems.push("sem descrição");
      if (cents === null || cents === 0) problems.push(`valor "${cell(cells, "amount")}" não é um número`);
      if (!due) problems.push(`vencimento "${cell(cells, "due")}" não é uma data`);
      if (issueText && !issue) problems.push(`competência "${issueText}" não é uma data`);
      if (paidText && !paid) problems.push(`data de pagamento "${paidText}" não é uma data`);
      return {
        line, problems,
        value: {
          line, description: description.slice(0, 200), amountCents: Math.abs(cents ?? 0), dueDate: due, issueDate: issue || undefined,
          contact: cell(cells, "contact").slice(0, 120), category: cell(cells, "category").slice(0, 80), document: cell(cells, "document").slice(0, 60),
          paidDate: paid || undefined,
        },
      };
    });
  }

  function draw() {
    error.hidden = true;
    if (!header.length) {
      fill(mapping);
      fill(preview);
      send.disabled = true;
      return;
    }
    fill(mapping, FIELDS.map((item) => field(`${item.label}${item.required ? " *" : ""}`, h("select", {
      onchange: (event) => { map[item.key] = Number(event.target.value); draw(); },
    }, h("option", { value: "-1" }, "— não tem —"), header.map((name, index) => h("option", { value: String(index), selected: map[item.key] === index }, name || `Coluna ${index + 1}`))))));
    accountBox.hidden = map.paid < 0;
    const rows = readRows();
    const bad = rows.filter((item) => item.problems.length);
    const total = rows.reduce((sum, item) => sum + item.value.amountCents, 0);
    const missing = FIELDS.filter((item) => item.required && map[item.key] < 0);
    fill(preview,
      missing.length ? h("p", { class: "neg" }, `Escolha a coluna de: ${missing.map((item) => item.label).join(", ")}.`) : [
        h("p", { class: "note" }, `${rows.length} linha${rows.length === 1 ? "" : "s"} · ${brl(total)}`, bad.length ? h("b", { class: "neg" }, ` · ${bad.length} com problema`) : null),
        bad.length ? h("ul", { class: "problems" }, bad.slice(0, 8).map((item) => h("li", null, `Linha ${item.line}: ${item.problems.join(", ")}`)),
          bad.length > 8 ? h("li", null, `e mais ${bad.length - 8}…`) : null) : null,
        h("div", { class: "scroll" }, h("table", { class: "preview" },
          h("thead", null, h("tr", null, ["Linha", "Vencimento", "Descrição", payable ? "Fornecedor" : "Cliente", "Categoria", "Valor", "Pago em"].map((name) => h("th", null, name)))),
          h("tbody", null, rows.slice(0, 6).map((item) => h("tr", { class: item.problems.length ? "bad" : "" },
            h("td", null, item.line), h("td", null, fmtDate(item.value.dueDate) || "?"), h("td", null, item.value.description),
            h("td", null, item.value.contact || "—"), h("td", null, item.value.category || "(padrão)"), h("td", { class: "num" }, brl(item.value.amountCents)),
            h("td", null, fmtDate(item.value.paidDate) || "—")))))),
        rows.length > 6 ? h("p", { class: "muted small" }, `Mostrando 6 de ${rows.length}.`) : null,
      ]);
    send.disabled = missing.length > 0 || bad.length > 0 || rows.length === 0;
    send.textContent = rows.length ? `Importar ${rows.length} conta${rows.length === 1 ? "" : "s"}` : "Importar";
  }

  file.addEventListener("change", async () => {
    const chosen = file.files[0];
    if (!chosen) return;
    if (/\.xlsx?$/i.test(chosen.name)) {
      header = [];
      draw();
      error.hidden = false;
      return fill(error, "Este arquivo é do Excel. No Excel, use Arquivo › Salvar como › CSV e escolha o arquivo .csv aqui.");
    }
    const rows = parseCsv(await readText(chosen));
    header = rows[0] ?? [];
    lines = rows.slice(1);
    map = guess(header);
    draw();
  });

  async function submit() {
    const rows = readRows();
    const body = { kind, companyId: company.value, categoryId: fallback.value || null, rows: rows.map((item) => item.value) };
    if (map.paid >= 0 && rows.some((item) => item.value.paidDate)) body.accountId = account.value || null;
    send.disabled = true;
    const result = await api("POST", "/api/titles/import", body);
    send.disabled = false;
    if (lostAccess(result)) return;
    if (!result.ok) {
      const fields = result.error?.fields ? Object.values(result.error.fields) : [];
      error.hidden = false;
      return fill(error, result.error?.code === "INVALID_ROWS"
        ? [h("b", null, result.error.message), h("ul", { class: "problems" }, fields.slice(0, 12).map((text) => h("li", null, text)))]
        : problem(result));
    }
    closeDialog();
    toast(`${result.data.imported} conta${result.data.imported === 1 ? " importada" : "s importadas"}${result.data.contactsCreated ? `, ${result.data.contactsCreated} contato(s) novo(s)` : ""}.`);
    window.dispatchEvent(new Event("registers-changed"));
    done();
  }

  const template = () => downloadCsv(`modelo-contas-a-${kind}.csv`, ["Descrição", "Valor", "Vencimento", "Competência", payable ? "Fornecedor" : "Cliente", "Categoria", "Documento", payable ? "Pago em" : "Recebido em"], [
    payable ? ["Aluguel do escritório", "2.500,00", "05/01/2027", "01/01/2027", "Imobiliária Central", "Aluguel e condomínio", "", ""]
      : ["Contrato de manutenção", "4.500,00", "10/01/2027", "01/01/2027", "Construtora Alfa", "Prestação de serviços", "NFS-e 1040", ""],
    payable ? ["Conta de luz", "450,90", "12/12/2026", "", "Enel", "Energia, água, telefone e internet", "", "12/12/2026"]
      : ["Venda de mercadorias", "1.200,00", "15/12/2026", "", "Supermercado Boa Compra", "Venda de produtos", "NF-e 8801", "15/12/2026"],
  ]);

  openDialog(payable ? "Importar contas a pagar" : "Importar contas a receber", [
    h("p", { class: "note" }, "Use uma planilha com uma conta por linha e os títulos das colunas na primeira linha. No Excel, salve como ",
      h("b", null, "CSV"), " (Arquivo › Salvar como). Datas como 31/12/2026 e valores como 1.234,56."),
    h("div", { class: "actions" }, h("button", { class: "btn sm", type: "button", onclick: template }, icon("download"), "Baixar planilha modelo"), h("span", { class: "grow" })),
    row(field("Arquivo CSV", file), field("Empresa", company)),
    row(field("Categoria para linhas sem categoria", fallback), accountBox),
    mapping,
    preview,
    h("p", { class: "muted small" }, "Fornecedores e clientes que ainda não existem são cadastrados. As categorias precisam existir em Cadastros (o nome é comparado sem acentos e sem maiúsculas)."
      + (payable && !can("approve") ? " Contas a pagar importadas por você vão para aprovação." : "")),
    error,
    h("div", { class: "actions" }, h("span", { class: "grow" }), h("button", { class: "btn", type: "button", onclick: closeDialog }, "Cancelar"), send),
  ], true);
}
