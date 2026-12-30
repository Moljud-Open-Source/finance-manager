import type { SqlParam } from "../deps/databases.ts";
import type { Server } from "../deps/server.ts";
import { signedIn } from "./auth.ts";
import { addDays, audit, brl, marks, Reader, today, validDate } from "./check.ts";
import { closedProblem, closings } from "./closing.ts";
import { OUTSIDE, STATEMENT_GROUPS } from "./db.ts";
import { hasDemo } from "./demo.ts";
import type { Ctx } from "./http.ts";
import { empty, fail, json, readBody } from "./http.ts";
import { randomId } from "./ids.ts";
import { provisions } from "./payroll.ts";
import { shownTitle, TITLE_SELECT, type TitleRow } from "./titles.ts";

// What the money says: account balances, the dashboard, the cash flow (what was
// paid plus what is still due), the income statement and the result of each
// cost center. Also the transfers between accounts, which move money without
// being income or expense.

type Account = { id: string; name: string; company_id: string; opening_cents: number; opening_date: string };

/** The accounts of one company, or of all of them; just one when `account` is given. */
export async function accountsOf(ctx: Ctx, company: string | null, account: string | null): Promise<Account[]> {
  if (account) return ctx.db.query<Account>("SELECT id, name, company_id, opening_cents, opening_date FROM accounts WHERE id = ?", account);
  if (company) return ctx.db.query<Account>("SELECT id, name, company_id, opening_cents, opening_date FROM accounts WHERE company_id = ? AND active = 1 ORDER BY name", company);
  return ctx.db.query<Account>("SELECT id, name, company_id, opening_cents, opening_date FROM accounts WHERE active = 1 ORDER BY name");
}

/** The balance of each account at the end of `date`. Only movements from the opening date on count. */
export async function balances(ctx: Ctx, accounts: Account[], date: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (accounts.length === 0) return out;
  const ids = accounts.map((item) => item.id);
  const [paid, incoming, outgoing] = await ctx.db.batch([
    [`SELECT t.account_id AS id, SUM(CASE t.kind WHEN 'receivable' THEN t.paid_cents ELSE -t.paid_cents END) AS cents
      FROM titles t JOIN accounts a ON a.id = t.account_id
      WHERE t.account_id IN (${marks(ids.length)}) AND t.paid_date IS NOT NULL AND t.canceled = 0 AND t.paid_date >= a.opening_date AND t.paid_date <= ?
      GROUP BY t.account_id`, ...ids, date],
    [`SELECT x.to_account_id AS id, SUM(x.amount_cents) AS cents FROM transfers x JOIN accounts a ON a.id = x.to_account_id
      WHERE x.to_account_id IN (${marks(ids.length)}) AND x.date >= a.opening_date AND x.date <= ? GROUP BY x.to_account_id`, ...ids, date],
    [`SELECT x.from_account_id AS id, SUM(x.amount_cents) AS cents FROM transfers x JOIN accounts a ON a.id = x.from_account_id
      WHERE x.from_account_id IN (${marks(ids.length)}) AND x.date >= a.opening_date AND x.date <= ? GROUP BY x.from_account_id`, ...ids, date],
  ]);
  for (const account of accounts) out.set(account.id, account.opening_date <= date ? account.opening_cents : 0);
  for (const row of paid) out.set(row.id as string, (out.get(row.id as string) ?? 0) + (row.cents as number));
  for (const row of incoming) out.set(row.id as string, (out.get(row.id as string) ?? 0) + (row.cents as number));
  for (const row of outgoing) out.set(row.id as string, (out.get(row.id as string) ?? 0) - (row.cents as number));
  return out;
}

type FlowRow = { period: string; inRealized: number; outRealized: number; inPlanned: number; outPlanned: number; balance: number };

/**
 * The cash flow between two dates, by day or by month. Realized: what was paid,
 * from the chosen accounts. Planned: what is still open, on its due date, or
 * today when it is overdue. Planned money is not tied to an account, so it is
 * left out when one account is chosen.
 */
export async function cashflow(ctx: Ctx, options: { company: string | null; account: string | null; from: string; to: string; group: "day" | "month" }) {
  const { company, account, from, to, group } = options;
  const accounts = await accountsOf(ctx, company, account);
  const ids = accounts.map((item) => item.id);
  const inSet = new Set(ids);
  const opening = [...(await balances(ctx, accounts, addDays(from, -1))).values()].reduce((sum, value) => sum + value, 0);
  const now = today();
  const key = (date: string) => (group === "day" ? date : date.slice(0, 7));

  const rows = new Map<string, FlowRow>();
  for (let date = from; date <= to && rows.size < 800; date = group === "day" ? addDays(date, 1) : `${addDays(`${date.slice(0, 7)}-28`, 5).slice(0, 7)}-01`) {
    rows.set(key(date), { period: key(date), inRealized: 0, outRealized: 0, inPlanned: 0, outPlanned: 0, balance: 0 });
  }

  const none = ids.length === 0;
  const [paid, moved, open] = await ctx.db.batch([
    [`SELECT t.kind, t.paid_date AS date, t.paid_cents AS cents FROM titles t JOIN accounts a ON a.id = t.account_id
      WHERE ${none ? "0" : `t.account_id IN (${marks(ids.length)})`} AND t.canceled = 0 AND t.paid_date >= ? AND t.paid_date <= ? AND t.paid_date >= a.opening_date`, ...ids, from, to],
    [`SELECT from_account_id AS source, to_account_id AS target, amount_cents AS cents, date FROM transfers
      WHERE ${none ? "0" : `(from_account_id IN (${marks(ids.length)}) OR to_account_id IN (${marks(ids.length)}))`} AND date >= ? AND date <= ?`, ...ids, ...ids, from, to],
    [`SELECT kind, due_date AS date, amount_cents AS cents FROM titles
      WHERE ${account ? "0" : "1"} AND paid_date IS NULL AND canceled = 0 AND due_date <= ? ${company ? "AND company_id = ?" : ""}`, to, ...(company ? [company] : [])],
  ]);
  for (const row of paid) {
    const target = rows.get(key(row.date as string));
    if (!target) continue;
    if (row.kind === "receivable") target.inRealized += row.cents as number;
    else target.outRealized += row.cents as number;
  }
  for (const row of moved) {
    const target = rows.get(key(row.date as string));
    const into = inSet.has(row.target as string);
    const out = inSet.has(row.source as string);
    if (!target || into === out) continue; // between two accounts of the set: no money came in or went out
    if (into) target.inRealized += row.cents as number;
    else target.outRealized += row.cents as number;
  }
  for (const row of open) {
    const date = (row.date as string) < now ? now : (row.date as string);
    const target = date >= from ? rows.get(key(date)) : undefined;
    if (!target) continue;
    if (row.kind === "receivable") target.inPlanned += row.cents as number;
    else target.outPlanned += row.cents as number;
  }
  let balance = opening;
  const list = [...rows.values()];
  for (const row of list) {
    balance += row.inRealized - row.outRealized + row.inPlanned - row.outPlanned;
    row.balance = balance;
  }
  return { openingCents: opening, rows: list, plannedIncluded: !account };
}

const STATEMENT = [
  { key: "gross_revenue", sign: 1 },
  { key: "deductions", sign: -1 },
  { total: "net_revenue", label: "Net revenue" },
  { key: "costs", sign: -1 },
  { total: "gross_profit", label: "Gross profit" },
  { key: "personnel", sign: -1 },
  { key: "administrative", sign: -1 },
  { key: "selling", sign: -1 },
  { total: "operating_result", label: "Operating result (EBITDA)" },
  { key: "financial_income", sign: 1 },
  { key: "financial_expenses", sign: -1 },
  { key: "other_income", sign: 1 },
  { key: "other_expenses", sign: -1 },
  { total: "result_before_tax", label: "Result before IRPJ and CSLL" },
  { key: "income_tax", sign: -1 },
  { total: "net_profit", label: "Net profit" },
] as const;

/** The lines of the income statement that are expenses: each of their categories is fixed or variable. */
const EXPENSES = new Set<string>(STATEMENT.flatMap((item) => ("key" in item && item.sign < 0 ? [item.key] : [])));

/** Accrual: by the accrual date of the bill. Cash: by the day it was paid. */
type Basis = "accrual" | "cash";

/** "SUM(amount × share)" pieces for one cost center filter: all, none, or one. */
function centerFilter(center: string | null): { join: string; factor: string; where: string; params: SqlParam[] } {
  if (!center) return { join: "", factor: "1.0", where: "", params: [] };
  if (center === "none") return { join: "", factor: "1.0", where: "AND NOT EXISTS (SELECT 1 FROM allocations x WHERE x.title_id = t.id)", params: [] };
  return { join: "JOIN allocations al ON al.title_id = t.id AND al.cost_center_id = ?", factor: "al.share / 10000.0", where: "", params: [center] };
}

/**
 * Where interest, fines and discounts of payments go in the income statement: they are
 * financial results, apart from the category of the bill, in the month they were paid.
 */
const FINANCIAL = {
  payable: { interest: ["financial_expenses", "_interest_paid", "Interest and fines paid"], discount: ["financial_income", "_discounts_obtained", "Discounts obtained"] },
  receivable: { interest: ["financial_income", "_interest_received", "Interest and fines received"], discount: ["financial_expenses", "_discounts_given", "Discounts given"] },
} as const;

/** The income statement of a year, month by month. */
export async function incomeStatement(ctx: Ctx, options: { company: string | null; year: number; basis: Basis; center: string | null }) {
  const { company, year, basis, center } = options;
  const date = basis === "cash" ? "t.paid_date" : "t.issue_date";
  // By cash, a category gets what the payment settled of the bill; interest and discounts go apart.
  const value = basis === "cash" ? "(t.paid_cents - t.interest_cents + t.discount_cents)" : "t.amount_cents";
  const filter = centerFilter(center);
  const companyParams = company ? [company] : [];
  const [rows, financial] = await ctx.db.batch([
    [`SELECT CAST(substr(${date}, 6, 2) AS INTEGER) AS month, cat.id, cat.name, cat.statement_group AS grp, cat.behavior, SUM(${value} * ${filter.factor}) AS cents
      FROM titles t JOIN categories cat ON cat.id = t.category_id ${filter.join}
      WHERE t.canceled = 0 AND ${date} >= ? AND ${date} <= ? ${basis === "cash" ? "AND t.paid_date IS NOT NULL" : ""}
        ${company ? "AND t.company_id = ?" : ""} ${filter.where}
      GROUP BY month, cat.id ORDER BY cat.name COLLATE NOCASE`,
      ...filter.params, `${year}-01-01`, `${year}-12-31`, ...companyParams],
    [`SELECT CAST(substr(t.paid_date, 6, 2) AS INTEGER) AS month, t.kind, SUM(t.interest_cents * ${filter.factor}) AS interest, SUM(t.discount_cents * ${filter.factor}) AS discount
      FROM titles t ${filter.join}
      WHERE t.canceled = 0 AND t.paid_date >= ? AND t.paid_date <= ? AND (t.interest_cents > 0 OR t.discount_cents > 0)
        ${company ? "AND t.company_id = ?" : ""} ${filter.where}
      GROUP BY month, t.kind`,
      ...filter.params, `${year}-01-01`, `${year}-12-31`, ...companyParams],
  ]);
  const zero = () => Array(12).fill(0) as number[];
  const groups = new Map<string, { values: number[]; categories: Map<string, { id: string; name: string; values: number[] }> }>();
  for (const item of STATEMENT_GROUPS) groups.set(item.key, { values: zero(), categories: new Map() });
  // Expenses of the result, apart from its lines: those that follow sales and those that do not.
  const variable = zero();
  const fixed = zero();
  const put = (key: string, id: string, name: string, month: number, amount: number, behavior = "fixed") => {
    const group = groups.get(key);
    const cents = Math.round(amount);
    if (!group || !cents) return;
    group.values[month - 1] += cents;
    if (EXPENSES.has(key)) (behavior === "variable" ? variable : fixed)[month - 1] += cents;
    const category = group.categories.get(id) ?? { id, name, values: zero() };
    category.values[month - 1] += cents;
    group.categories.set(id, category);
  };
  for (const row of rows) {
    // By cash, paying a 13th salary or a vacation is a personnel expense like any other; by accrual it was counted before, month by month.
    const key = basis === "cash" && row.grp === "provision_payments" ? "personnel" : (row.grp as string);
    put(key, row.id as string, row.name as string, row.month as number, row.cents as number, row.behavior as string);
  }
  if (basis === "accrual") {
    for (const item of await provisions(ctx, { company, year, center })) {
      item.values.forEach((cents, index) => put("personnel", item.id, item.name, index + 1, cents));
    }
  }
  for (const row of financial) {
    const where = FINANCIAL[row.kind as "payable" | "receivable"];
    put(where.interest[0], where.interest[1], where.interest[2], row.month as number, row.interest as number);
    put(where.discount[0], where.discount[1], where.discount[2], row.month as number, row.discount as number);
  }
  const label = (key: string) => STATEMENT_GROUPS.find((item) => item.key === key)!.label;
  const line = (key: string, sign: number) => {
    const group = groups.get(key)!;
    return {
      key, type: "group", sign, label: label(key), values: group.values, total: group.values.reduce((a, b) => a + b, 0),
      categories: [...group.categories.values()].map((item) => ({ ...item, total: item.values.reduce((a, b) => a + b, 0) })),
    };
  };
  const running = zero();
  const lines: unknown[] = [];
  for (const item of STATEMENT) {
    if ("key" in item) {
      const built = line(item.key, item.sign);
      built.values.forEach((cents, index) => (running[index] += item.sign * cents));
      lines.push(built);
    } else {
      lines.push({ key: item.total, type: "total", label: item.label, values: [...running], total: running.reduce((a, b) => a + b, 0) });
    }
  }
  const gross = groups.get("gross_revenue")!.values;
  const margin = gross.map((cents, index) => cents - variable[index]);
  return {
    year, basis, lines,
    // Contribution margin: what is left of the revenue, after the expenses that follow sales, to pay the fixed ones.
    contribution: {
      variable, fixed, margin,
      marginPercent: margin.map((cents, index) => (gross[index] ? Math.round((cents / gross[index]) * 1000) / 10 : null)),
    },
    outside: OUTSIDE.map((key) => line(key, STATEMENT_GROUPS.find((item) => item.key === key)!.kind === "receivable" ? 1 : -1)),
    marginPercent: running.map((cents, index) => (gross[index] ? Math.round((cents / gross[index]) * 1000) / 10 : null)),
  };
}

function readFilters(params: URLSearchParams) {
  const company = params.get("company") || null;
  const account = params.get("account") || null;
  return { company, account };
}

export function reportRoutes(server: Server, ctx: Ctx): void {
  const { db } = ctx;

  server.route("GET", "/api/dashboard", signedIn(ctx, async (request) => {
    const { company } = readFilters(new URL(request.url).searchParams);
    const now = today();
    const week = addDays(now, 7);
    const accounts = await accountsOf(ctx, company, null);
    const balance = await balances(ctx, accounts, now);
    const companyClause = company ? "AND t.company_id = ?" : "";
    const companyParams = company ? [company] : [];
    const month = now.slice(0, 7);
    const [summary, realized, upcoming, unreconciled] = await db.batch([
      [`SELECT t.kind,
          SUM(CASE WHEN t.due_date < ? AND NOT (t.kind = 'payable' AND t.approved_by IS NULL) THEN t.amount_cents ELSE 0 END) AS overdue,
          SUM(CASE WHEN t.due_date < ? AND NOT (t.kind = 'payable' AND t.approved_by IS NULL) THEN 1 ELSE 0 END) AS overdue_count,
          SUM(CASE WHEN t.due_date = ? THEN t.amount_cents ELSE 0 END) AS today,
          SUM(CASE WHEN t.due_date = ? THEN 1 ELSE 0 END) AS today_count,
          SUM(CASE WHEN t.due_date > ? AND t.due_date <= ? THEN t.amount_cents ELSE 0 END) AS week,
          SUM(CASE WHEN t.due_date > ? AND t.due_date <= ? THEN 1 ELSE 0 END) AS week_count,
          SUM(CASE WHEN t.kind = 'payable' AND t.approved_by IS NULL THEN t.amount_cents ELSE 0 END) AS awaiting,
          SUM(CASE WHEN t.kind = 'payable' AND t.approved_by IS NULL THEN 1 ELSE 0 END) AS awaiting_count,
          SUM(t.amount_cents) AS open
        FROM titles t WHERE t.paid_date IS NULL AND t.canceled = 0 ${companyClause} GROUP BY t.kind`,
        now, now, now, now, now, week, now, week, ...companyParams],
      [`SELECT t.kind, SUM(t.paid_cents) AS cents FROM titles t
        WHERE t.paid_date >= ? AND t.paid_date <= ? AND t.canceled = 0 ${companyClause} GROUP BY t.kind`, `${month}-01`, `${month}-31`, ...companyParams],
      [`${TITLE_SELECT} WHERE t.paid_date IS NULL AND t.canceled = 0 AND t.due_date <= ? ${companyClause} ORDER BY t.due_date, t.created_at LIMIT 12`, week, ...companyParams],
      [`SELECT COUNT(*) AS n FROM bank_lines bl JOIN accounts a ON a.id = bl.account_id
        WHERE bl.title_id IS NULL AND bl.transfer_id IS NULL AND bl.ignored = 0 ${company ? "AND a.company_id = ?" : ""}`, ...companyParams],
    ]);
    const side = (kind: string) => {
      const row = summary.find((item) => item.kind === kind) ?? {};
      const n = (name: string) => (row[name] as number) ?? 0;
      return {
        overdueCents: n("overdue"), overdueCount: n("overdue_count"), todayCents: n("today"), todayCount: n("today_count"),
        weekCents: n("week"), weekCount: n("week_count"), awaitingCents: n("awaiting"), awaitingCount: n("awaiting_count"), openCents: n("open"),
      };
    };
    const flow = await cashflow(ctx, { company, account: null, from: now, to: addDays(now, 30), group: "day" });
    return json({
      today: now,
      accounts: accounts.map((item) => ({ id: item.id, name: item.name, companyId: item.company_id, balanceCents: balance.get(item.id) ?? 0 })),
      totalCents: [...balance.values()].reduce((sum, value) => sum + value, 0),
      payable: side("payable"),
      receivable: side("receivable"),
      month: {
        incomeCents: (realized.find((item) => item.kind === "receivable")?.cents as number) ?? 0,
        expenseCents: (realized.find((item) => item.kind === "payable")?.cents as number) ?? 0,
      },
      upcoming: (upcoming as TitleRow[]).map((row) => shownTitle(row, now)),
      unreconciled: unreconciled[0].n,
      demo: await hasDemo(ctx),
      projection: flow.rows.map((row) => ({ date: row.period, balanceCents: row.balance })),
    });
  }));

  server.route("GET", "/api/cashflow", signedIn(ctx, async (request) => {
    const params = new URL(request.url).searchParams;
    const { company, account } = readFilters(params);
    const from = params.get("from") ?? "";
    const to = params.get("to") ?? "";
    const group = params.get("group") === "month" ? "month" : "day";
    if (!validDate(from) || !validDate(to) || from > to) return fail(400, "INVALID_DATES", "Choose a valid period.");
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (group === "day" && days > 370) return fail(400, "TOO_LONG", "By day, choose a period of up to one year. For longer periods, view by month.");
    if (days > 366 * 5) return fail(400, "TOO_LONG", "Choose a period of up to five years.");
    return json(await cashflow(ctx, { company, account, from, to, group }));
  }));

  server.route("GET", "/api/income-statement", signedIn(ctx, async (request) => {
    const params = new URL(request.url).searchParams;
    const year = Number(params.get("year") ?? today().slice(0, 4));
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return fail(400, "INVALID_YEAR", "Choose a valid year.");
    const basis = params.get("basis") === "cash" ? "cash" : "accrual";
    return json(await incomeStatement(ctx, { company: params.get("company") || null, year, basis, center: params.get("costCenter") || null }));
  }));

  // Income, expense and result of each cost center in a period. Bills without a split count under "No cost center".
  server.route("GET", "/api/cost-center-report", signedIn(ctx, async (request) => {
    const params = new URL(request.url).searchParams;
    const from = params.get("from") ?? "";
    const to = params.get("to") ?? "";
    if (!validDate(from) || !validDate(to) || from > to) return fail(400, "INVALID_DATES", "Choose a valid period.");
    const basis = params.get("basis") === "cash" ? "cash" : "accrual";
    const company = params.get("company") || null;
    const date = basis === "cash" ? "t.paid_date" : "t.issue_date";
    // What each bill cost or earned, interest and discounts included.
    const value = basis === "cash" ? "t.paid_cents" : "(t.amount_cents + t.interest_cents - t.discount_cents)";
    const rows = await db.query(
      `SELECT al.cost_center_id AS center, t.kind, SUM(${value} * COALESCE(al.share, 10000) / 10000.0) AS cents
       FROM titles t JOIN categories cat ON cat.id = t.category_id LEFT JOIN allocations al ON al.title_id = t.id
       WHERE t.canceled = 0 AND ${date} >= ? AND ${date} <= ? ${basis === "cash" ? "AND t.paid_date IS NOT NULL" : ""}
         AND cat.statement_group NOT IN (${marks(OUTSIDE.length)}) ${company ? "AND t.company_id = ?" : ""}
       GROUP BY al.cost_center_id, t.kind`,
      from, to, ...OUTSIDE, ...(company ? [company] : []),
    );
    const out = new Map<string, { costCenterId: string | null; incomeCents: number; expenseCents: number }>();
    for (const row of rows) {
      const id = (row.center as string | null) ?? "";
      const item = out.get(id) ?? { costCenterId: id || null, incomeCents: 0, expenseCents: 0 };
      if (row.kind === "receivable") item.incomeCents += Math.round(row.cents as number);
      else item.expenseCents += Math.round(row.cents as number);
      out.set(id, item);
    }
    return json({ items: [...out.values()].map((item) => ({ ...item, resultCents: item.incomeCents - item.expenseCents })) });
  }));

  server.route("GET", "/api/transfers", signedIn(ctx, async (request) => {
    const params = new URL(request.url).searchParams;
    const from = params.get("from") ?? "2000-01-01";
    const to = params.get("to") ?? "2100-12-31";
    const rows = await db.query(
      `SELECT x.*, fa.name AS from_name, ta.name AS to_name FROM transfers x
       JOIN accounts fa ON fa.id = x.from_account_id JOIN accounts ta ON ta.id = x.to_account_id
       WHERE x.date >= ? AND x.date <= ? ORDER BY x.date DESC, x.created_at DESC LIMIT 500`, from, to);
    return json({
      items: rows.map((row) => ({
        id: row.id, fromAccountId: row.from_account_id, fromName: row.from_name, toAccountId: row.to_account_id, toName: row.to_name,
        amountCents: row.amount_cents, date: row.date, description: row.description, createdBy: row.created_by,
      })),
    });
  }));

  server.route("POST", "/api/transfers", signedIn(ctx, async (request, user) => {
    const input = new Reader((await readBody(request)) ?? {});
    const source = input.id("fromAccountId", "Source account");
    const target = input.id("toAccountId", "Destination account");
    const amount = input.cents("amountCents");
    const date = input.date("date", "Date");
    const description = input.text("description", "Description", 200) || "Transfer between accounts";
    if (source && source === target) input.fail("toAccountId", "Choose an account other than the source.");
    if (!input.ok) return fail(422, "INVALID_FIELDS", "Check the fields of the transfer.", input.fields);
    const found = await db.query<{ id: string; name: string; company_id: string }>("SELECT id, name, company_id FROM accounts WHERE id IN (?, ?) AND active = 1", source, target);
    if (found.length !== 2) return fail(422, "INVALID_FIELDS", "Check the fields of the transfer.", { fromAccountId: "Choose two active accounts." });
    const map = await closings(ctx);
    const closed = found.map((item) => closedProblem(map, item.company_id, date)).find(Boolean);
    if (closed) return fail(409, "PERIOD_CLOSED", closed);
    const id = randomId("tr_");
    const name = (account: string | null) => found.find((item) => item.id === account)?.name ?? "";
    await db.batch([
      ["INSERT INTO transfers (id, from_account_id, to_account_id, amount_cents, date, description, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        id, source, target, amount, date, description, user.email, Date.now()],
      audit(user, "transferred", "transfers", id, `${brl(amount)} from ${name(source)} to ${name(target)}`),
    ]);
    return json({ id }, 201);
  }, "edit"));

  server.route("DELETE", "/api/transfers/:id", signedIn(ctx, async (_request, user, { id }) => {
    const [row] = await db.query("SELECT amount_cents, date FROM transfers WHERE id = ?", id);
    if (!row) return fail(404, "NOT_FOUND", "Transfer not found.");
    const companies = await db.query<{ company_id: string }>(
      "SELECT a.company_id FROM transfers x JOIN accounts a ON a.id IN (x.from_account_id, x.to_account_id) WHERE x.id = ?", id);
    const map = await closings(ctx);
    const closed = companies.map((item) => closedProblem(map, item.company_id, row.date as string)).find(Boolean);
    if (closed) return fail(409, "PERIOD_CLOSED", closed);
    await db.batch([
      ["UPDATE bank_lines SET transfer_id = NULL WHERE transfer_id = ?", id],
      ["DELETE FROM transfers WHERE id = ?", id],
      audit(user, "deleted", "transfers", id, `transfer of ${brl(row.amount_cents as number)}`),
    ]);
    return empty();
  }, "edit"));
}
