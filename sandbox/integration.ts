import type { SqlParam } from "../deps/databases.ts";
import type { Server } from "../deps/server.ts";
import type { User } from "./auth.ts";
import { signedIn } from "./auth.ts";
import { audit, brl, Reader } from "./check.ts";
import { closedProblem, closings } from "./closing.ts";
import type { Ctx, Fields } from "./http.ts";
import { fail, json, readBody } from "./http.ts";
import { randomId } from "./ids.ts";
import { payStatements, shownTitle, titlesById } from "./titles.ts";

// The door for the platform that sells: it tells this app about each customer who signs
// up and each sale, so customers and bills to receive appear here without anyone typing.
//
// The platform calls with a personal API token made in Chancela, of a user with writeAll,
// and names everything by its own ids. Every call is a PUT that says how the thing is
// now, so sending the same one twice changes nothing and a call that failed can simply
// be sent again.

const EXTERNAL = /^[A-Za-z0-9_.:-]{1,80}$/;
const BAD_ID = () => fail(400, "INVALID_ID", "The id in the address may have letters, digits, and . _ : - (up to 80 characters).");

type CustomerInput = { name: string; document: string; email: string; phone: string };

function readCustomer(input: Reader): CustomerInput {
  const document = input.text("document", "CPF or CNPJ", 18).replace(/\D/g, "");
  if (document !== "" && document.length !== 11 && document.length !== 14) input.fail("document", "A CPF has 11 digits and a CNPJ, 14.");
  return { name: input.text("name", "Name", 120, true), document, email: input.text("email", "E-mail", 120), phone: input.text("phone", "Phone", 40) };
}

/**
 * Creates the customer or brings it up to date. Someone registered here by hand before,
 * with the same CPF or CNPJ and not yet tied to the platform, becomes that customer
 * instead of being registered twice.
 */
async function saveCustomer(ctx: Ctx, user: User, externalId: string, customer: CustomerInput): Promise<{ id: string; created: boolean }> {
  const [[known], [same]] = await ctx.db.batch([
    ["SELECT id FROM contacts WHERE external_id = ?", externalId],
    ["SELECT id FROM contacts WHERE document = ? AND document <> '' AND external_id IS NULL ORDER BY created_at LIMIT 1", customer.document],
  ]);
  const existing = (known ?? same) as { id: string } | undefined;
  const values: SqlParam[] = [customer.name, customer.document, customer.email, customer.phone];
  if (existing) {
    await ctx.db.batch([
      ["UPDATE contacts SET name = ?, document = ?, email = ?, phone = ?, is_customer = 1, active = 1, external_id = ? WHERE id = ?", ...values, externalId, existing.id],
      ...(known ? [] : [audit(user, "linked", "contacts", existing.id, `contact: ${customer.name}, now the platform's customer ${externalId}`)]),
    ]);
    return { id: existing.id, created: false };
  }
  const id = randomId("ct_");
  await ctx.db.batch([
    ["INSERT INTO contacts (id, name, document, email, phone, is_customer, external_id, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)", id, ...values, externalId, Date.now()],
    audit(user, "created", "contacts", id, `contact: ${customer.name} (from the platform)`),
  ]);
  return { id, created: true };
}

/** The id when it is given, or the only active one there is; null when there are several to choose from. */
async function onlyOne(ctx: Ctx, table: "companies" | "accounts", given: string | null, company?: string): Promise<string | null> {
  if (given) return given;
  const rows = table === "companies"
    ? await ctx.db.query<{ id: string }>("SELECT id FROM companies WHERE active = 1 LIMIT 2")
    : await ctx.db.query<{ id: string }>("SELECT id FROM accounts WHERE active = 1 AND company_id = ? LIMIT 2", company ?? "");
  return rows.length === 1 ? rows[0].id : null;
}

export function integrationRoutes(server: Server, ctx: Ctx): void {
  const { db } = ctx;
  const invalid = (fields: Fields) => fail(422, "INVALID_FIELDS", "Check the fields.", fields);

  server.route("PUT", "/api/integration/customers/:externalId", signedIn(ctx, async (request, user, { externalId }) => {
    if (!EXTERNAL.test(externalId)) return BAD_ID();
    const input = new Reader((await readBody(request)) ?? {});
    const customer = readCustomer(input);
    if (!input.ok) return invalid(input.fields);
    const saved = await saveCustomer(ctx, user, externalId, customer);
    return json({ id: saved.id, created: saved.created }, saved.created ? 201 : 200);
  }, "edit"));

  // A sale as it is now: open (waiting for the money), paid or canceled. It is a bill to receive here.
  server.route("PUT", "/api/integration/sales/:externalId", signedIn(ctx, async (request, user, { externalId }) => {
    if (!EXTERNAL.test(externalId)) return BAD_ID();
    const body = (await readBody(request)) ?? {};
    const input = new Reader(body);
    const status = input.has("status") ? input.oneOf("status", ["open", "paid", "canceled"] as const, "Send open, paid or canceled.") : "open";
    const description = input.text("description", "Description", 200, true);
    const amount = input.cents("amountCents");
    const issueDate = input.date("issueDate", "Date of the sale");
    const dueDate = input.has("dueDate") ? input.date("dueDate", "Due date") : issueDate;
    const customerId = typeof body.customerExternalId === "string" && EXTERNAL.test(body.customerExternalId) ? body.customerExternalId : null;
    if (!customerId) input.fail("customerExternalId", "Send the platform's id of the customer.");
    const inline = body.customer && typeof body.customer === "object" ? new Reader(body.customer as Record<string, unknown>) : null;
    const customer = inline ? readCustomer(inline) : null;
    const paidDate = status === "paid" ? input.date("paidDate", "Payment date") : null;
    const paidCents = status === "paid" && input.has("paidCents") ? input.cents("paidCents", "Amount paid") : amount;
    const givenCompany = input.id("companyId", "Company", true);
    const givenAccount = input.id("accountId", "Bank account", true);
    const category = input.id("categoryId", "Category", true) ?? "cat_services";
    if (!input.ok || (inline && !inline.ok)) return invalid({ ...input.fields, ...(inline ? Object.fromEntries(Object.entries(inline.fields).map(([key, value]) => [`customer.${key}`, value])) : {}) });

    const [current] = await db.query<{ id: string }>("SELECT id FROM titles WHERE external_id = ?", externalId);
    const [row] = current ? await titlesById(ctx, [current.id]) : [];

    const companyId = row?.company_id ?? (await onlyOne(ctx, "companies", givenCompany));
    if (!companyId) return invalid({ companyId: "There is more than one company: send companyId." });
    const [[company], [categoryRow]] = await db.batch([
      ["SELECT 1 AS found FROM companies WHERE id = ?", companyId],
      ["SELECT kind FROM categories WHERE id = ?", category],
    ]);
    if (!company) return invalid({ companyId: "That company does not exist." });
    if (categoryRow?.kind !== "receivable") return invalid({ categoryId: "Send an income category that exists." });

    // The customer comes along with the sale, or was sent before.
    let contactId: string;
    if (customer) contactId = (await saveCustomer(ctx, user, customerId!, customer)).id;
    else {
      const [contact] = await db.query<{ id: string }>("SELECT id FROM contacts WHERE external_id = ?", customerId);
      if (!contact) return invalid({ customerExternalId: "That customer was not sent yet: send it first, or send it along in customer." });
      contactId = contact.id;
    }

    if (row?.paid_date) {
      // What was received is not undone from outside: a refund is registered in the app.
      if (status === "paid") return json({ id: row.id, status: "paid", changed: false });
      return fail(409, "ALREADY_PAID", "This sale was already received here. Undo the payment in the app before changing it.");
    }

    const map = await closings(ctx);
    const closed = closedProblem(map, companyId, issueDate, paidDate) ?? (row ? closedProblem(map, companyId, row.issue_date) : null);
    if (closed) return fail(409, "PERIOD_CLOSED", closed);

    let account: { id: string; name: string } | null = null;
    if (status === "paid") {
      const accountId = await onlyOne(ctx, "accounts", givenAccount, companyId);
      if (!accountId) return invalid({ accountId: "The company has more than one bank account: send accountId." });
      const [found] = await db.query<{ id: string; name: string }>("SELECT id, name FROM accounts WHERE id = ? AND company_id = ? AND active = 1", accountId, companyId);
      if (!found) return invalid({ accountId: "That bank account does not exist in the company, or is deactivated." });
      account = found;
    }

    const now = Date.now();
    const id = row?.id ?? randomId("t_");
    const canceled = status === "canceled" ? 1 : 0;
    const statements: [string, ...SqlParam[]][] = [];
    if (row) {
      const same = row.contact_id === contactId && row.category_id === category && row.description === description && row.amount_cents === amount
        && row.issue_date === issueDate && row.due_date === dueDate && row.canceled === canceled;
      if (same && status !== "paid") return json({ id, status: canceled ? "canceled" : "open", changed: false });
      if (!same) {
        statements.push(
          ["UPDATE titles SET contact_id = ?, category_id = ?, description = ?, amount_cents = ?, issue_date = ?, due_date = ?, canceled = ?, updated_by = ?, updated_at = ? WHERE id = ?",
            contactId, category, description, amount, issueDate, dueDate, canceled, user.email, now, id],
          audit(user, canceled && row.canceled !== 1 ? "canceled" : "edited", "titles", id, `bill to receive "${description}" of ${brl(amount)} (from the platform)`));
      }
    } else {
      statements.push(
        [`INSERT INTO titles (id, kind, company_id, contact_id, category_id, description, document, amount_cents, issue_date, due_date, canceled, external_id, created_by, created_at, updated_by, updated_at)
          VALUES (?, 'receivable', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, companyId, contactId, category, description, externalId.slice(0, 60), amount, issueDate, dueDate, canceled, externalId, user.email, now, user.email, now],
        audit(user, "created", "titles", id, `bill to receive "${description}" of ${brl(amount)} (from the platform)`));
    }
    if (account && paidDate) statements.push(...payStatements(user, { id, kind: "receivable", description, amount_cents: amount }, paidDate, account.id, account.name, paidCents));
    await db.batch(statements);
    return json({ id, status, changed: true }, row ? 200 : 201);
  }, "edit"));

  // How a sale is here, to check or to reconcile the two sides.
  server.route("GET", "/api/integration/sales/:externalId", signedIn(ctx, async (_request, _user, { externalId }) => {
    const [current] = await db.query<{ id: string }>("SELECT id FROM titles WHERE external_id = ?", externalId);
    if (!current) return fail(404, "NOT_FOUND", "That sale was not sent yet.");
    const [row] = await titlesById(ctx, [current.id]);
    return json({ title: shownTitle(row) });
  }));
}
