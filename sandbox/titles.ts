import type { SqlParam } from "../deps/databases.ts";
import type { Server } from "../deps/server.ts";
import type { User } from "./auth.ts";
import { signedIn } from "./auth.ts";
import { addMonths, audit, brl, marks, Reader, today, validDate } from "./check.ts";
import { closedProblem, closings } from "./closing.ts";
import type { Ctx, Fields } from "./http.ts";
import { empty, fail, iso, json, readBody } from "./http.ts";
import { randomId } from "./ids.ts";

// Bills to pay (payable) and to receive (receivable). A bill is created open, may need
// an approval (bills to pay registered by someone who cannot approve), is paid from
// a bank account, and can be canceled while open.
//
// Status, worked out on every read:
//   canceled    canceled
//   paid        paid_date is set
//   awaiting    a bill to pay nobody approved yet
//   overdue     open and its due date has passed
//   open        open and not yet due

const KIND_LABEL: Record<string, string> = { payable: "bill to pay", receivable: "bill to receive" };

export const TITLE_SELECT = `SELECT t.*, ct.name AS contact_name, cat.name AS category_name, cat.statement_group AS statement_group,
    a.name AS account_name, co.name AS company_name,
    (SELECT json_group_array(json_object('costCenterId', al.cost_center_id, 'share', al.share)) FROM allocations al WHERE al.title_id = t.id) AS allocation_json,
    (SELECT COUNT(*) FROM bank_lines bl WHERE bl.title_id = t.id) AS reconciled,
    (SELECT COUNT(*) FROM attachments f WHERE f.title_id = t.id) AS attachment_count
  FROM titles t
  JOIN companies co ON co.id = t.company_id
  JOIN categories cat ON cat.id = t.category_id
  LEFT JOIN contacts ct ON ct.id = t.contact_id
  LEFT JOIN accounts a ON a.id = t.account_id`;

// oxlint-disable-next-line no-explicit-any -- a row read with SELECT t.*, typed loosely on purpose
export type TitleRow = Record<string, any>;

export function statusOf(row: TitleRow, now = today()): string {
  if (row.canceled === 1) return "canceled";
  if (row.paid_date) return "paid";
  if (row.kind === "payable" && !row.approved_by) return "awaiting";
  return row.due_date < now ? "overdue" : "open";
}

export function shownTitle(row: TitleRow, now = today()) {
  return {
    id: row.id,
    kind: row.kind,
    status: statusOf(row, now),
    companyId: row.company_id,
    companyName: row.company_name,
    contactId: row.contact_id,
    contactName: row.contact_name,
    categoryId: row.category_id,
    categoryName: row.category_name,
    statementGroup: row.statement_group,
    description: row.description,
    document: row.document,
    notes: row.notes,
    amountCents: row.amount_cents,
    issueDate: row.issue_date,
    dueDate: row.due_date,
    installment: row.installment,
    installments: row.installments,
    groupId: row.group_id,
    approvedBy: row.approved_by,
    approvedAt: iso(row.approved_at),
    paidDate: row.paid_date,
    paidCents: row.paid_cents,
    interestCents: row.interest_cents ?? 0,
    discountCents: row.discount_cents ?? 0,
    barcode: row.barcode ?? "",
    splitFrom: row.split_from ?? null,
    attachmentCount: row.attachment_count ?? 0,
    accountId: row.account_id,
    accountName: row.account_name,
    paidBy: row.paid_by,
    reconciled: row.reconciled > 0,
    allocations: JSON.parse(row.allocation_json ?? "[]") as { costCenterId: string; share: number }[],
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
    updatedBy: row.updated_by,
    updatedAt: iso(row.updated_at),
  };
}

type Allocation = { costCenterId: string; share: number };

type TitleInput = {
  kind: "payable" | "receivable";
  companyId: string;
  contactId: string | null;
  categoryId: string;
  description: string;
  document: string;
  notes: string;
  amountCents: number;
  issueDate: string;
  dueDate: string;
  barcode: string;
  allocations: Allocation[];
};

function readAllocations(input: Reader): Allocation[] {
  const value = input.raw("allocations") ?? [];
  if (!Array.isArray(value) || value.length > 20) {
    input.fail("allocations", "Send the cost center split as a list.");
    return [];
  }
  const out: Allocation[] = [];
  for (const item of value) {
    const id = item?.costCenterId;
    const share = item?.share;
    if (typeof id !== "string" || !/^cc_[a-z0-9_]{1,40}$/.test(id) || !Number.isInteger(share) || share < 1 || share > 10000 || out.some((other) => other.costCenterId === id)) {
      input.fail("allocations", "Check the cost center split: each cost center once, with a percentage above zero.");
      return [];
    }
    out.push({ costCenterId: id, share });
  }
  if (out.length > 0 && out.reduce((sum, item) => sum + item.share, 0) !== 10000) input.fail("allocations", "The cost center split must add up to 100%.");
  return out;
}

function readTitle(input: Reader): TitleInput {
  return {
    kind: input.oneOf("kind", ["payable", "receivable"] as const, "Choose to pay or to receive."),
    companyId: input.id("companyId", "Company") ?? "",
    contactId: input.id("contactId", "Contact", true),
    categoryId: input.id("categoryId", "Category") ?? "",
    description: input.text("description", "Description", 200, true),
    document: input.text("document", "Document", 60),
    notes: input.text("notes", "Notes", 1000),
    amountCents: input.cents("amountCents"),
    issueDate: input.date("issueDate", "Accrual date"),
    dueDate: input.date("dueDate", "Due date"),
    barcode: readBarcode(input),
    allocations: readAllocations(input),
  };
}

/** The barcode line ("linha digitável") of a boleto (47 digits), of a utility bill (48), or the barcode itself (44). Optional. */
function readBarcode(input: Reader): string {
  const digits = input.text("barcode", "Barcode", 80).replace(/[\s.\-]/g, "");
  if (digits !== "" && (!/^\d+$/.test(digits) || ![44, 47, 48].includes(digits.length))) {
    input.fail("barcode", "A boleto barcode line has 47 digits (48 for utility bills and taxes).");
  }
  return digits;
}

/** Checks that what a bill points to exists and fits. */
async function verifyTitle(ctx: Ctx, title: TitleInput): Promise<Fields> {
  const ids = title.allocations.map((item) => item.costCenterId);
  const [company, category, contact, centers] = await ctx.db.batch([
    ["SELECT active FROM companies WHERE id = ?", title.companyId],
    ["SELECT kind, active FROM categories WHERE id = ?", title.categoryId],
    ["SELECT active FROM contacts WHERE id = ?", title.contactId ?? ""],
    [`SELECT COUNT(*) AS n FROM cost_centers WHERE id IN (${marks(ids.length) || "''"})`, ...ids],
  ]);
  const fields: Fields = {};
  if (company.length === 0) fields.companyId = "That company does not exist.";
  if (category.length === 0) fields.categoryId = "That category does not exist.";
  else if (category[0].kind !== title.kind) fields.categoryId = title.kind === "payable" ? "Choose an expense category." : "Choose an income category.";
  if (title.contactId && contact.length === 0) fields.contactId = "That contact does not exist.";
  if (centers[0].n !== ids.length) fields.allocations = "One of the cost centers in the split does not exist.";
  return fields;
}

/** The account of a payment, when it exists; the message to show when it does not. */
async function accountOf(ctx: Ctx, id: string | null): Promise<{ id: string; company_id: string; name: string } | string> {
  if (!id) return "Choose the bank account.";
  const [account] = await ctx.db.query<{ id: string; company_id: string; name: string; active: number }>("SELECT id, company_id, name, active FROM accounts WHERE id = ?", id);
  if (!account) return "That bank account does not exist.";
  if (account.active !== 1) return "That bank account is deactivated.";
  return account;
}

function allocationStatements(id: string, allocations: Allocation[]): [string, ...SqlParam[]][] {
  return [
    ["DELETE FROM allocations WHERE title_id = ?", id],
    ...allocations.map((item): [string, ...SqlParam[]] => ["INSERT INTO allocations (title_id, cost_center_id, share) VALUES (?, ?, ?)", id, item.costCenterId, item.share]),
  ];
}

const describe = (row: TitleRow) =>
  `${KIND_LABEL[row.kind]} "${row.description}" of ${brl(row.amount_cents ?? row.amountCents ?? 0)}`;

export async function titlesById(ctx: Ctx, ids: string[]): Promise<TitleRow[]> {
  if (ids.length === 0) return [];
  return ctx.db.query<TitleRow>(`${TITLE_SELECT} WHERE t.id IN (${marks(ids.length)}) ORDER BY t.due_date, t.created_at`, ...ids);
}

/**
 * The statements that pay one bill, for a batch. `paidCents` is what moved in the
 * bank. Without `parts`, a difference from the bill's amount counts as interest
 * and fines (paid more) or as a discount (paid less).
 */
export function payStatements(
  user: User, row: TitleRow, date: string, accountId: string, accountName: string, paidCents: number, parts?: { interest: number; discount: number },
): [string, ...SqlParam[]][] {
  const amount = row.amount_cents as number;
  const interest = parts ? parts.interest : Math.max(0, paidCents - amount);
  const discount = parts ? parts.discount : Math.max(0, amount - paidCents);
  const extra = [interest ? `interest and fines of ${brl(interest)}` : "", discount ? `a discount of ${brl(discount)}` : ""].filter(Boolean).join(" and ");
  return [
    [`UPDATE titles SET paid_date = ?, paid_cents = ?, interest_cents = ?, discount_cents = ?, account_id = ?, paid_by = ?, updated_by = ?, updated_at = ?
      WHERE id = ? AND paid_date IS NULL AND canceled = 0`,
      date, paidCents, interest, discount, accountId, user.email, user.email, Date.now(), row.id],
    audit(user, row.kind === "payable" ? "paid" : "received", "titles", row.id,
      `${describe(row)}: ${brl(paidCents)}${extra ? ` (with ${extra})` : ""} on ${date.split("-").reverse().join("/")} (${accountName})`),
  ];
}

/**
 * A partial payment: the bill keeps the part paid now, and what is left becomes a
 * new open bill (same contact, category, due date, approval and cost centers)
 * that points back at it. Reversing the payment joins them again.
 */
function splitStatements(user: User, row: TitleRow, settled: number): [string, ...SqlParam[]][] {
  const rest = randomId(String(row.id).includes("_demo_") ? "t_demo_" : "t_");
  const restCents = (row.amount_cents as number) - settled;
  const now = Date.now();
  return [
    [`INSERT INTO titles (id, kind, company_id, contact_id, category_id, description, document, notes, amount_cents, issue_date, due_date,
        installment, installments, group_id, approved_by, approved_at, split_from, created_by, created_at, updated_by, updated_at)
      SELECT ?, kind, company_id, contact_id, category_id, description, document, notes, ?, issue_date, due_date,
        installment, installments, group_id, approved_by, approved_at, id, ?, ?, ?, ? FROM titles WHERE id = ?`,
      rest, restCents, user.email, now, user.email, now, row.id],
    ["INSERT INTO allocations (title_id, cost_center_id, share) SELECT ?, cost_center_id, share FROM allocations WHERE title_id = ?", rest, row.id],
    ["UPDATE titles SET amount_cents = ? WHERE id = ?", settled, row.id],
    audit(user, "split", "titles", row.id, `partial payment of ${brl(settled)}; the remaining ${brl(restCents)} stays open in a new bill`),
    audit(user, "created", "titles", rest, `${KIND_LABEL[row.kind]} "${row.description}" of ${brl(restCents)}: what was left of a partial payment`),
  ];
}

const PERIOD_CLOSED = "PERIOD_CLOSED";

/** Why a bill cannot be paid now, or null. */
export function cannotPay(row: TitleRow, accountCompany: string): string | null {
  if (row.canceled === 1) return `"${row.description}" is canceled.`;
  if (row.paid_date) return `"${row.description}" was already ${row.kind === "payable" ? "paid" : "received"}.`;
  if (row.kind === "payable" && !row.approved_by) return `"${row.description}" has not been approved yet.`;
  if (row.company_id !== accountCompany) return `"${row.description}" belongs to another company: choose a bank account of ${row.company_name}.`;
  return null;
}

export function titleRoutes(server: Server, ctx: Ctx): void {
  const { db } = ctx;

  server.route("GET", "/api/titles", signedIn(ctx, async (request) => {
    const params = new URL(request.url).searchParams;
    const now = today();
    const where: string[] = [];
    const values: SqlParam[] = [];
    const add = (clause: string, ...params: SqlParam[]) => {
      where.push(clause);
      values.push(...params);
    };
    const kind = params.get("kind");
    if (kind === "payable" || kind === "receivable") add("t.kind = ?", kind);
    for (const [param, column] of [["company", "t.company_id"], ["category", "t.category_id"], ["contact", "t.contact_id"], ["account", "t.account_id"]]) {
      const value = params.get(param);
      if (value) add(`${column} = ?`, value);
    }
    const center = params.get("costCenter");
    if (center === "none") add("NOT EXISTS (SELECT 1 FROM allocations al WHERE al.title_id = t.id)");
    else if (center) add("EXISTS (SELECT 1 FROM allocations al WHERE al.title_id = t.id AND al.cost_center_id = ?)", center);

    const open = "t.paid_date IS NULL AND t.canceled = 0";
    const status = params.get("status") ?? "open";
    const STATUS: Record<string, string> = {
      all: "1 = 1",
      open,
      overdue: `${open} AND t.due_date < '${now}' AND NOT (t.kind = 'payable' AND t.approved_by IS NULL)`,
      awaiting: `${open} AND t.kind = 'payable' AND t.approved_by IS NULL`,
      approved: `${open} AND t.kind = 'payable' AND t.approved_by IS NOT NULL`,
      paid: "t.paid_date IS NOT NULL AND t.canceled = 0",
      canceled: "t.canceled = 1",
    };
    if (!Object.hasOwn(STATUS, status)) return fail(400, "INVALID_STATUS", "Unknown status.");
    add(STATUS[status]);

    const by = ({ due: "t.due_date", paid: "t.paid_date", issue: "t.issue_date" } as Record<string, string>)[params.get("by") ?? "due"];
    if (!by) return fail(400, "INVALID_DATE_FIELD", "Choose due date, payment date or accrual date.");
    const from = params.get("from");
    const to = params.get("to");
    if (from) {
      if (!validDate(from)) return fail(400, "INVALID_DATE", "Invalid start date.");
      add(`${by} >= ?`, from);
    }
    if (to) {
      if (!validDate(to)) return fail(400, "INVALID_DATE", "Invalid end date.");
      add(`${by} <= ?`, to);
    }
    const words = (params.get("q") ?? "").trim().slice(0, 100);
    if (words) {
      const like = `%${words.replace(/[%_\\]/g, (char) => `\\${char}`)}%`;
      add("(t.description LIKE ? ESCAPE '\\' OR t.document LIKE ? ESCAPE '\\' OR ct.name LIKE ? ESCAPE '\\' OR ct.document LIKE ? ESCAPE '\\')", like, like, like, like);
    }

    const order = status === "paid" ? "t.paid_date DESC, t.created_at DESC" : "t.due_date, t.created_at";
    const rows = await db.query<TitleRow>(`${TITLE_SELECT} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT 2001`, ...values);
    const titles = rows.slice(0, 2000).map((row) => shownTitle(row, now));
    const sum = (list: typeof titles) => list.reduce((total, item) => total + (item.status === "paid" ? item.paidCents ?? 0 : item.amountCents), 0);
    return json({
      titles,
      truncated: rows.length > 2000,
      totals: {
        count: titles.length,
        cents: sum(titles),
        overdueCents: sum(titles.filter((item) => item.status === "overdue")),
        awaitingCents: sum(titles.filter((item) => item.status === "awaiting")),
        paidCents: sum(titles.filter((item) => item.status === "paid")),
      },
    });
  }));

  server.route("GET", "/api/titles/:id", signedIn(ctx, async (_request, _user, { id }) => {
    const [row] = await titlesById(ctx, [id]);
    if (!row) return fail(404, "NOT_FOUND", "Bill not found. It may have been deleted.");
    const history = await db.query("SELECT at, who, action, detail FROM audit WHERE entity_id = ? ORDER BY id DESC LIMIT 100", id);
    return json({ title: shownTitle(row), history: history.map((item) => ({ ...item, at: iso(item.at as number) })) });
  }));

  // A new bill, or several: split into installments ("split") or repeated every month ("monthly").
  server.route("POST", "/api/titles", signedIn(ctx, async (request, user) => {
    const body = await readBody(request);
    if (!body) return fail(400, "INVALID_BODY", "Send the bill as JSON.");
    const input = new Reader(body);
    const title = readTitle(input);
    const count = input.int("installments", 1, 120, 1, "Choose from 1 to 120 times.");
    const repeat = input.has("repeat") ? input.oneOf("repeat", ["split", "monthly"] as const, "Choose split or monthly.") : "split";
    const payNow = input.bool("payNow", false);
    const paidDate = payNow ? input.date("paidDate", "Payment date") : "";
    const accountId = payNow ? input.id("accountId", "Bank account") : null;
    if (payNow && count > 1) input.fail("payNow", "Only one bill at a time can be created already paid.");
    if (count > 1 && repeat === "split" && title.amountCents < count) input.fail("installments", "The amount is too small for that many installments.");
    if (!input.ok) return fail(422, "INVALID_TITLE", "Check the bill's fields.", input.fields);
    const fields = await verifyTitle(ctx, title);
    if (Object.keys(fields).length > 0) return fail(422, "INVALID_TITLE", "Check the bill's fields.", fields);

    const closed = closedProblem(await closings(ctx), title.companyId, title.issueDate, payNow ? paidDate : null);
    if (closed) return fail(409, PERIOD_CLOSED, closed);

    const approver = user.can.approve;
    if (payNow && title.kind === "payable" && !approver) {
      return fail(403, "NEEDS_APPROVAL", "A bill to pay must be approved before it is paid. Save it without marking it as paid and ask for approval.");
    }
    let account: Awaited<ReturnType<typeof accountOf>> | null = null;
    if (payNow) {
      account = await accountOf(ctx, accountId);
      if (typeof account === "string") return fail(422, "INVALID_TITLE", "Check the bill's fields.", { accountId: account });
      if (account.company_id !== title.companyId) return fail(422, "INVALID_TITLE", "Check the bill's fields.", { accountId: "That bank account belongs to another company." });
    }

    const now = Date.now();
    const group = count > 1 ? randomId("g_") : null;
    const statements: [string, ...SqlParam[]][] = [];
    const ids: string[] = [];
    const base = Math.floor(title.amountCents / count);
    for (let index = 0; index < count; index++) {
      const id = randomId("t_");
      ids.push(id);
      const amount = repeat === "split" ? base + (index === 0 ? title.amountCents - base * count : 0) : title.amountCents;
      const issue = repeat === "monthly" ? addMonths(title.issueDate, index) : title.issueDate;
      const approved = title.kind === "payable" && approver;
      statements.push([
        `INSERT INTO titles (id, kind, company_id, contact_id, category_id, description, document, notes, barcode, amount_cents, issue_date, due_date,
           installment, installments, group_id, approved_by, approved_at, created_by, created_at, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, title.kind, title.companyId, title.contactId, title.categoryId, title.description, title.document, title.notes, index === 0 ? title.barcode : "", amount, issue,
        addMonths(title.dueDate, index), index + 1, count, group, approved ? user.email : null, approved ? now : null, user.email, now, user.email, now,
      ]);
      statements.push(...allocationStatements(id, title.allocations).slice(1));
      statements.push(audit(user, "created", "titles", id, `${describe({ ...title, amountCents: amount })}${count > 1 ? ` (${index + 1}/${count})` : ""}`));
      if (payNow && account && typeof account !== "string") {
        statements.push(...payStatements(user, { id, kind: title.kind, description: title.description, amount_cents: amount }, paidDate, account.id, account.name, amount));
      }
    }
    await db.batch(statements);
    const rows = await titlesById(ctx, ids);
    return json({ titles: rows.map((row) => shownTitle(row)) }, 201);
  }, "edit"));

  server.route("PUT", "/api/titles/:id", signedIn(ctx, async (request, user, { id }) => {
    const body = await readBody(request);
    if (!body) return fail(400, "INVALID_BODY", "Send the bill as JSON.");
    const [current] = await titlesById(ctx, [id]);
    if (!current) return fail(404, "NOT_FOUND", "Bill not found. It may have been deleted.");
    // A paid bill is changed only by who may also undo the payment.
    const approver = user.can.approve;
    if (current.paid_date && !approver) return fail(403, "FORBIDDEN", "A paid bill can only be changed by someone who may also approve and undo payments (flag finance.approve).");
    if (current.canceled === 1) return fail(409, "CANCELED", "This bill is canceled. Reactivate it before changing it.");
    const input = new Reader({ ...body, kind: current.kind });
    const title = readTitle(input);
    if (!input.ok) return fail(422, "INVALID_TITLE", "Check the bill's fields.", input.fields);
    const fields = await verifyTitle(ctx, title);
    if (Object.keys(fields).length > 0) return fail(422, "INVALID_TITLE", "Check the bill's fields.", fields);
    if (current.paid_date && current.company_id !== title.companyId) return fail(422, "INVALID_TITLE", "Check the bill's fields.", { companyId: "Undo the payment before changing the company." });
    if (current.paid_date && current.amount_cents !== title.amountCents) return fail(422, "INVALID_TITLE", "Check the bill's fields.", { amountCents: "Undo the payment before changing the amount." });

    // In a closed period only what does not change the reports may change: due date, contact, description, notes.
    const map = await closings(ctx);
    const sorted = (list: Allocation[]) => JSON.stringify([...list].sort((a, b) => a.costCenterId.localeCompare(b.costCenterId)));
    const touchesReports = current.company_id !== title.companyId || current.category_id !== title.categoryId || current.amount_cents !== title.amountCents
      || current.issue_date !== title.issueDate || sorted(JSON.parse(current.allocation_json ?? "[]")) !== sorted(title.allocations);
    const closed = touchesReports ? closedProblem(map, title.companyId, title.issueDate) ?? closedProblem(map, current.company_id, current.issue_date, current.paid_date) : null;
    if (closed) return fail(409, PERIOD_CLOSED, closed);

    // A bill to pay changed by someone who cannot approve goes back to the approval queue.
    const keepApproval = approver || current.kind !== "payable" || current.paid_date;
    await db.batch([
      [`UPDATE titles SET company_id = ?, contact_id = ?, category_id = ?, description = ?, document = ?, notes = ?, barcode = ?, amount_cents = ?,
          issue_date = ?, due_date = ?, approved_by = ?, approved_at = ?, updated_by = ?, updated_at = ? WHERE id = ?`,
        title.companyId, title.contactId, title.categoryId, title.description, title.document, title.notes, title.barcode, title.amountCents, title.issueDate, title.dueDate,
        keepApproval ? current.approved_by : null, keepApproval ? current.approved_at : null, user.email, Date.now(), id],
      ...allocationStatements(id, title.allocations),
      audit(user, "edited", "titles", id, `${describe(title)}${keepApproval || !current.approved_by ? "" : " (back to approval)"}`),
    ]);
    const [row] = await titlesById(ctx, [id]);
    return json({ title: shownTitle(row) });
  }, "edit"));

  server.route("POST", "/api/titles/approve", signedIn(ctx, async (request, user) => {
    const input = new Reader((await readBody(request)) ?? {});
    const ids = input.ids("ids");
    if (!input.ok) return fail(422, "INVALID_FIELDS", "Choose the bills.", input.fields);
    const rows = (await titlesById(ctx, ids)).filter((row) => row.kind === "payable" && !row.approved_by && row.canceled === 0 && !row.paid_date);
    if (rows.length > 0) {
      const now = Date.now();
      await db.batch(rows.flatMap((row): [string, ...SqlParam[]][] => [
        ["UPDATE titles SET approved_by = ?, approved_at = ? WHERE id = ? AND approved_by IS NULL", user.email, now, row.id],
        audit(user, "approved", "titles", row.id, describe(row)),
      ]));
    }
    return json({ approved: rows.length });
  }, "approve"));

  // Pays (or receives) one bill or many at once, from one account on one date. One bill
  // alone may be paid in part (principalCents: the part of the bill paid now) and with
  // interest and fines or a discount. The older paidCents (the total that moved) still works.
  server.route("POST", "/api/titles/pay", signedIn(ctx, async (request, user) => {
    const input = new Reader((await readBody(request)) ?? {});
    const ids = input.ids("ids");
    const date = input.date("date", "Payment date");
    const accountId = input.id("accountId", "Bank account");
    const principal = input.has("principalCents") ? input.cents("principalCents", "Amount of the bill paid now") : null;
    const interest = input.has("interestCents") ? input.cents("interestCents", "Interest and fines", true) : 0;
    const discount = input.has("discountCents") ? input.cents("discountCents", "Discount", true) : 0;
    const paidCents = input.has("paidCents") ? input.cents("paidCents", "Amount paid") : null;
    const detailed = principal !== null || interest > 0 || discount > 0;
    if ((detailed || paidCents !== null) && ids.length > 1) input.fail("paidCents", "A partial amount, interest or a discount can only be given for one bill at a time.");
    if (detailed && paidCents !== null) input.fail("paidCents", "Send the amount paid or its parts, not both.");
    if (!input.ok) return fail(422, "INVALID_FIELDS", "Check the payment's fields.", input.fields);
    const account = await accountOf(ctx, accountId);
    if (typeof account === "string") return fail(422, "INVALID_FIELDS", "Check the payment's fields.", { accountId: account });
    const rows = await titlesById(ctx, ids);
    if (rows.length !== ids.length) return fail(404, "NOT_FOUND", "One of the bills no longer exists. Reload the page.");
    const problems = rows.map((row) => cannotPay(row, account.company_id)).filter(Boolean);
    if (problems.length > 0) return fail(409, "CANNOT_PAY", problems.slice(0, 3).join(" "));
    const map = await closings(ctx);
    const closed = rows.map((row) => closedProblem(map, row.company_id, date)).find(Boolean);
    if (closed) return fail(409, PERIOD_CLOSED, closed);

    if (rows.length === 1 && (detailed || paidCents !== null)) {
      const [row] = rows;
      const settled = principal ?? row.amount_cents;
      if (settled > row.amount_cents) {
        return fail(422, "INVALID_FIELDS", "Check the payment's fields.", { principalCents: `The bill's amount is ${brl(row.amount_cents)}. Anything above it goes in interest and fines.` });
      }
      const total = paidCents ?? settled + interest - discount;
      if (total < 1) return fail(422, "INVALID_FIELDS", "Check the payment's fields.", { discountCents: "The discount cannot be larger than the amount paid." });
      const statements = settled < row.amount_cents ? splitStatements(user, row, settled) : [];
      statements.push(...payStatements(user, { ...row, amount_cents: settled }, date, account.id, account.name, total, paidCents === null ? { interest, discount } : undefined));
      await db.batch(statements);
      return json({ paid: 1, cents: total, restCents: row.amount_cents - settled });
    }
    await db.batch(rows.flatMap((row) => payStatements(user, row, date, account.id, account.name, row.amount_cents)));
    return json({ paid: rows.length, cents: rows.reduce((sum, row) => sum + row.amount_cents, 0), restCents: 0 });
  }, "edit"));

  // Undoes payments. The rest of a partial payment, while still open, joins its bill again.
  server.route("POST", "/api/titles/unpay", signedIn(ctx, async (request, user) => {
    const input = new Reader((await readBody(request)) ?? {});
    const ids = input.ids("ids");
    if (!input.ok) return fail(422, "INVALID_FIELDS", "Choose the bills.", input.fields);
    const rows = (await titlesById(ctx, ids)).filter((row) => row.paid_date);
    if (rows.length === 0) return json({ undone: 0 });
    const map = await closings(ctx);
    const closed = rows.map((row) => closedProblem(map, row.company_id, row.paid_date)).find(Boolean);
    if (closed) return fail(409, PERIOD_CLOSED, closed);
    const rests = await db.query<TitleRow>(`SELECT * FROM titles WHERE split_from IN (${marks(rows.length)})`, ...rows.map((row) => row.id));
    const paidRest = rests.find((rest) => rest.paid_date);
    if (paidRest) return fail(409, "REST_PAID", `What was left of "${paidRest.description}" was already ${paidRest.kind === "payable" ? "paid" : "received"}. Undo that payment first.`);
    const now = Date.now();
    await db.batch(rows.flatMap((row): [string, ...SqlParam[]][] => [
      [`UPDATE titles SET paid_date = NULL, paid_cents = NULL, interest_cents = 0, discount_cents = 0, account_id = NULL, paid_by = NULL, updated_by = ?, updated_at = ?
        WHERE id = ?`, user.email, now, row.id],
      ["UPDATE bank_lines SET title_id = NULL WHERE title_id = ?", row.id],
      audit(user, "reversed", "titles", row.id, `${describe(row)}: undid the payment of ${row.paid_date.split("-").reverse().join("/")}`),
      ...rests.filter((rest) => rest.split_from === row.id).flatMap((rest): [string, ...SqlParam[]][] => [
        ["UPDATE titles SET amount_cents = amount_cents + ? WHERE id = ?", rest.amount_cents, row.id],
        ["UPDATE attachments SET title_id = ? WHERE title_id = ?", row.id, rest.id],
        ["DELETE FROM allocations WHERE title_id = ?", rest.id],
        ["DELETE FROM titles WHERE id = ?", rest.id],
        audit(user, "merged", "titles", row.id, `the remaining ${brl(rest.amount_cents)}, kept in a separate bill, came back to this one`),
      ]),
    ]));
    return json({ undone: rows.length });
  }, "approve"));

  server.route("POST", "/api/titles/cancel", signedIn(ctx, async (request, user) => {
    const input = new Reader((await readBody(request)) ?? {});
    const ids = input.ids("ids");
    const canceled = input.bool("canceled", true);
    if (!input.ok) return fail(422, "INVALID_FIELDS", "Choose the bills.", input.fields);
    const rows = (await titlesById(ctx, ids)).filter((row) => !row.paid_date && row.canceled !== (canceled ? 1 : 0));
    const map = await closings(ctx);
    const closed = rows.map((row) => closedProblem(map, row.company_id, row.issue_date)).find(Boolean);
    if (closed) return fail(409, PERIOD_CLOSED, closed);
    if (rows.length > 0) {
      await db.batch(rows.flatMap((row): [string, ...SqlParam[]][] => [
        ["UPDATE titles SET canceled = ?, updated_by = ?, updated_at = ? WHERE id = ?", canceled, user.email, Date.now(), row.id],
        audit(user, canceled ? "canceled" : "reactivated", "titles", row.id, describe(row)),
      ]));
    }
    return json({ changed: rows.length });
  }, "approve"));

  server.route("DELETE", "/api/titles/:id", signedIn(ctx, async (_request, user, { id }) => {
    const [row] = await titlesById(ctx, [id]);
    if (!row) return fail(404, "NOT_FOUND", "Bill not found. It may have been deleted already.");
    const closed = closedProblem(await closings(ctx), row.company_id, row.issue_date, row.paid_date);
    if (closed) return fail(409, PERIOD_CLOSED, closed);
    await db.batch([
      ["UPDATE bank_lines SET title_id = NULL WHERE title_id = ?", id],
      ["DELETE FROM allocations WHERE title_id = ?", id],
      ["DELETE FROM attachment_parts WHERE attachment_id IN (SELECT id FROM attachments WHERE title_id = ?)", id],
      ["DELETE FROM attachments WHERE title_id = ?", id],
      ["UPDATE titles SET split_from = NULL WHERE split_from = ?", id],
      ["DELETE FROM titles WHERE id = ?", id],
      audit(user, "deleted", "titles", id, describe(row)),
    ]);
    return empty();
  }, "admin"));

  server.route("GET", "/api/audit", signedIn(ctx, async (request) => {
    const params = new URL(request.url).searchParams;
    const who = params.get("who");
    const rows = await db.query(
      `SELECT at, who, action, entity, entity_id AS entityId, detail FROM audit ${who ? "WHERE who = ?" : ""} ORDER BY id DESC LIMIT 300`,
      ...(who ? [who] : []),
    );
    return json({ items: rows.map((item) => ({ ...item, at: iso(item.at as number) })) });
  }));
}
