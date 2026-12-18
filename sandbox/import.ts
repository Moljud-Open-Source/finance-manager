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

/** "Energia Elétrica " and "energia eletrica" are the same name: case and accents are ignored. */
export const normalize = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

type Row = { description: string; amountCents: number; dueDate: string; issueDate: string; document: string; contact: string; category: string; paidDate: string | null };

export function importRoutes(server: Server, ctx: Ctx): void {
  const { db } = ctx;

  server.route("POST", "/api/titles/import", signedIn(ctx, async (request, user) => {
    const body = await readBody(request, 2_000_000);
    if (!body) return fail(400, "INVALID_BODY", "The spreadsheet is too large for one import. Split it into files of up to 2,000 rows.");
    const input = new Reader(body);
    const kind = input.oneOf("kind", ["payable", "receivable"] as const, "Choose to pay or to receive.");
    const companyId = input.id("companyId", "Company") ?? "";
    const accountId = input.id("accountId", "Bank account", true);
    const fallbackCategory = input.id("categoryId", "Default category", true);
    const list = input.raw("rows");
    if (!Array.isArray(list) || list.length === 0) input.fail("rows", "The spreadsheet has no rows to import.");
    else if (list.length > MAX_ROWS) input.fail("rows", `Import up to ${MAX_ROWS} rows at a time.`);
    if (!input.ok) return fail(422, "INVALID_FIELDS", "Check the import.", input.fields);

    const [[company], categories, contacts, [account]] = await db.batch([
      ["SELECT id FROM companies WHERE id = ?", companyId],
      ["SELECT id, name FROM categories WHERE kind = ? AND active = 1", kind],
      ["SELECT id, name FROM contacts WHERE active = 1", ],
      ["SELECT id, name, company_id FROM accounts WHERE id = ? AND active = 1", accountId ?? ""],
    ]);
    if (!company) return fail(422, "INVALID_FIELDS", "Check the import.", { companyId: "That company does not exist." });
    const categoryByName = new Map(categories.map((item) => [normalize(item.name as string), item.id as string]));
    const contactByName = new Map(contacts.map((item) => [normalize(item.name as string), item.id as string]));
    if (fallbackCategory && !categories.some((item) => item.id === fallbackCategory)) {
      return fail(422, "INVALID_FIELDS", "Check the import.", { categoryId: "Choose a category of the same kind as the bills." });
    }

    // Each row, read and checked. Problems are keyed by the line of the file ("line 7").
    const problems: Fields = {};
    const rows: Row[] = [];
    (list as unknown[]).forEach((item, index) => {
      const raw = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
      const line = Number.isInteger(raw.line) ? (raw.line as number) : index + 2;
      const row = new Reader(raw);
      const read: Row = {
        description: row.text("description", "Description", 200, true),
        amountCents: row.cents("amountCents"),
        dueDate: row.date("dueDate", "Due date"),
        issueDate: raw.issueDate ? row.date("issueDate", "Accrual date") : "",
        document: row.text("document", "Document", 60),
        contact: row.text("contact", "Contact", 120),
        category: row.text("category", "Category", 80),
        paidDate: raw.paidDate ? row.date("paidDate", "Payment date") : null,
      };
      read.issueDate ||= read.dueDate;
      if (row.ok && !read.category && !fallbackCategory) row.fail("category", "The category is missing: fill it in the spreadsheet or choose a default category.");
      if (row.ok && read.category && !categoryByName.has(normalize(read.category))) {
        row.fail("category", `The category "${read.category}" does not exist. Fix the name or add it in Registers.`);
      }
      if (row.ok && read.paidDate && !account) row.fail("paidDate", "Some bills are already paid: choose the bank account they were paid from.");
      if (!row.ok && Object.keys(problems).length < 50) problems[`line ${line}`] = `Line ${line}: ${Object.values(row.fields)[0]}`;
      rows.push(read);
    });
    if (Object.keys(problems).length > 0) {
      return fail(422, "INVALID_ROWS", `${Object.keys(problems).length === 50 ? "50 or more" : Object.keys(problems).length} row(s) with a problem. Nothing was imported.`, problems);
    }
    if (account && account.company_id !== companyId && rows.some((row) => row.paidDate)) {
      return fail(422, "INVALID_FIELDS", "Check the import.", { accountId: "That bank account belongs to another company." });
    }
    const map = await closings(ctx);
    const closed = rows.map((row) => closedProblem(map, companyId, row.issueDate, row.paidDate)).find(Boolean);
    if (closed) return fail(409, "PERIOD_CLOSED", closed);
    const approver = user.can.approve;
    if (kind === "payable" && !approver && rows.some((row) => row.paidDate)) {
      return fail(403, "NEEDS_APPROVAL", "Bills to pay that are already paid can only be imported by someone who may also approve (flag finance.approve). Remove the payment column or ask someone who approves.");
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
        statements.push(["INSERT INTO contacts (id, name, is_customer, is_supplier, created_at) VALUES (?, ?, ?, ?, ?)", id, row.contact, kind === "receivable", kind === "payable", now]);
      }
    }
    const approved = kind === "payable" && approver;
    for (const row of rows) {
      const id = randomId("t_");
      const paid = row.paidDate && account;
      statements.push(
        [`INSERT INTO titles (id, kind, company_id, contact_id, category_id, description, document, notes, amount_cents, issue_date, due_date,
            approved_by, approved_at, paid_date, paid_cents, account_id, paid_by, created_by, created_at, updated_by, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'Imported from a spreadsheet', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, kind, companyId, row.contact ? contactByName.get(normalize(row.contact)) ?? null : null,
          row.category ? categoryByName.get(normalize(row.category))! : fallbackCategory, row.description, row.document,
          row.amountCents, row.issueDate, row.dueDate, approved || (kind === "payable" && paid) ? user.email : null, approved || (kind === "payable" && paid) ? now : null,
          paid ? row.paidDate : null, paid ? row.amountCents : null, paid ? account.id : null, paid ? user.email : null, user.email, now, user.email, now],
        audit(user, "imported", "titles", id, `"${row.description}" of ${brl(row.amountCents)}${paid ? `, paid on ${row.paidDate!.split("-").reverse().join("/")}` : ""}`),
      );
    }
    statements.push(audit(user, "imported", "import", companyId, `${rows.length} bill(s) to ${kind === "payable" ? "pay" : "receive"} from a spreadsheet`));
    await db.batch(statements);
    return json({ imported: rows.length, contactsCreated: created }, 201);
  }, "edit"));
}
