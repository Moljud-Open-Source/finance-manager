import type { SqlParam } from "../deps/databases.ts";
import type { Server } from "../deps/server.ts";
import { signedIn } from "./auth.ts";
import { audit, brl, Reader } from "./check.ts";
import { closedProblem, closings } from "./closing.ts";
import type { Fields } from "./http.ts";
import { type Ctx, fail, json, readBody } from "./http.ts";
import { randomId } from "./ids.ts";

// Importing bills from a spreadsheet: the screen reads the file (CSV, as Excel and
// Google Sheets save it), lets the person say which column is which, and sends the
// rows here already as values. It is all or nothing: when a row has a problem,
// nothing is imported and every problem is listed with its line number.
//
// Categories and contacts are found by name, ignoring case and accents. A contact
// that does not exist yet is created; a category is not (the chart of categories is
// the administrator's), so an unknown one is a problem to fix in the file.

const MAX_ROWS = 2000;

/** "Energia Elétrica " and "energia eletrica" are the same name. */
export const normalize = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

type Row = { description: string; amountCents: number; dueDate: string; issueDate: string; document: string; contact: string; category: string; paidDate: string | null };

export function importRoutes(server: Server, ctx: Ctx): void {
  const { db } = ctx;

  server.route("POST", "/api/titles/import", signedIn(ctx, async (request, user) => {
    const body = await readBody(request, 2_000_000);
    if (!body) return fail(400, "INVALID_BODY", "A planilha é grande demais para uma vez só. Divida em arquivos de até 2.000 linhas.");
    const input = new Reader(body);
    const kind = input.oneOf("kind", ["pagar", "receber"] as const, "Escolha a pagar ou a receber.");
    const companyId = input.id("companyId", "Empresa") ?? "";
    const accountId = input.id("accountId", "Conta bancária", true);
    const fallbackCategory = input.id("categoryId", "Categoria padrão", true);
    const list = input.raw("rows");
    if (!Array.isArray(list) || list.length === 0) input.fail("rows", "A planilha não tem nenhuma linha para importar.");
    else if (list.length > MAX_ROWS) input.fail("rows", `Importe até ${MAX_ROWS} linhas de cada vez.`);
    if (!input.ok) return fail(422, "INVALID_FIELDS", "Confira a importação.", input.fields);

    const [[company], categories, contacts, [account]] = await db.batch([
      ["SELECT id FROM companies WHERE id = ?", companyId],
      ["SELECT id, name FROM categories WHERE kind = ? AND active = 1", kind],
      ["SELECT id, name FROM contacts WHERE active = 1", ],
      ["SELECT id, name, company_id FROM accounts WHERE id = ? AND active = 1", accountId ?? ""],
    ]);
    if (!company) return fail(422, "INVALID_FIELDS", "Confira a importação.", { companyId: "Essa empresa não existe." });
    const categoryByName = new Map(categories.map((item) => [normalize(item.name as string), item.id as string]));
    const contactByName = new Map(contacts.map((item) => [normalize(item.name as string), item.id as string]));
    if (fallbackCategory && !categories.some((item) => item.id === fallbackCategory)) {
      return fail(422, "INVALID_FIELDS", "Confira a importação.", { categoryId: "Escolha uma categoria do mesmo tipo da conta." });
    }

    // Each row, read and checked. Problems are keyed by the line of the file ("linha 7").
    const problems: Fields = {};
    const rows: Row[] = [];
    (list as unknown[]).forEach((item, index) => {
      const raw = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
      const line = Number.isInteger(raw.line) ? (raw.line as number) : index + 2;
      const row = new Reader(raw);
      const read: Row = {
        description: row.text("description", "Descrição", 200, true),
        amountCents: row.cents("amountCents"),
        dueDate: row.date("dueDate", "Vencimento"),
        issueDate: raw.issueDate ? row.date("issueDate", "Competência") : "",
        document: row.text("document", "Documento", 60),
        contact: row.text("contact", "Contato", 120),
        category: row.text("category", "Categoria", 80),
        paidDate: raw.paidDate ? row.date("paidDate", "Data do pagamento") : null,
      };
      read.issueDate ||= read.dueDate;
      if (row.ok && !read.category && !fallbackCategory) row.fail("category", "Falta a categoria: preencha na planilha ou escolha uma categoria padrão.");
      if (row.ok && read.category && !categoryByName.has(normalize(read.category))) {
        row.fail("category", `A categoria "${read.category}" não existe. Corrija o nome ou cadastre-a em Cadastros.`);
      }
      if (row.ok && read.paidDate && !account) row.fail("paidDate", "Há contas já pagas: escolha a conta bancária em que foram pagas.");
      if (!row.ok && Object.keys(problems).length < 50) problems[`linha ${line}`] = `Linha ${line}: ${Object.values(row.fields)[0]}`;
      rows.push(read);
    });
    if (Object.keys(problems).length > 0) {
      return fail(422, "INVALID_ROWS", `${Object.keys(problems).length === 50 ? "50 ou mais" : Object.keys(problems).length} linha(s) com problema. Nada foi importado.`, problems);
    }
    if (account && account.company_id !== companyId && rows.some((row) => row.paidDate)) {
      return fail(422, "INVALID_FIELDS", "Confira a importação.", { accountId: "Essa conta bancária é de outra empresa." });
    }
    const map = await closings(ctx);
    const closed = rows.map((row) => closedProblem(map, companyId, row.issueDate, row.paidDate)).find(Boolean);
    if (closed) return fail(409, "PERIOD_CLOSED", closed);
    const approver = user.can.approve;
    if (kind === "pagar" && !approver && rows.some((row) => row.paidDate)) {
      return fail(403, "NEEDS_APPROVAL", "Contas a pagar já pagas só podem ser importadas por quem também pode aprovar (flag finance.approve). Tire a coluna de pagamento ou peça a quem aprova.");
    }

    const now = Date.now();
    const statements: [string, ...SqlParam[]][] = [];
    let created = 0;
    for (const row of rows) {
      const key = normalize(row.contact);
      if (key && !contactByName.has(key)) {
        const id = randomId("ct_");
        contactByName.set(key, id);
        created++;
        statements.push(["INSERT INTO contacts (id, name, is_customer, is_supplier, created_at) VALUES (?, ?, ?, ?, ?)", id, row.contact, kind === "receber", kind === "pagar", now]);
      }
    }
    const approved = kind === "pagar" && approver;
    for (const row of rows) {
      const id = randomId("t_");
      const paid = row.paidDate && account;
      statements.push(
        [`INSERT INTO titles (id, kind, company_id, contact_id, category_id, description, document, notes, amount_cents, issue_date, due_date,
            approved_by, approved_at, paid_date, paid_cents, account_id, paid_by, created_by, created_at, updated_by, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'Importada de planilha', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, kind, companyId, row.contact ? contactByName.get(normalize(row.contact)) ?? null : null,
          row.category ? categoryByName.get(normalize(row.category))! : fallbackCategory, row.description, row.document,
          row.amountCents, row.issueDate, row.dueDate, approved || (kind === "pagar" && paid) ? user.email : null, approved || (kind === "pagar" && paid) ? now : null,
          paid ? row.paidDate : null, paid ? row.amountCents : null, paid ? account.id : null, paid ? user.email : null, user.email, now, user.email, now],
        audit(user, "importou", "titles", id, `"${row.description}" de ${brl(row.amountCents)}${paid ? `, paga em ${row.paidDate!.split("-").reverse().join("/")}` : ""}`),
      );
    }
    statements.push(audit(user, "importou", "import", companyId, `${rows.length} conta(s) a ${kind} de uma planilha`));
    await db.batch(statements);
    return json({ imported: rows.length, contactsCreated: created }, 201);
  }, "edit"));
}
