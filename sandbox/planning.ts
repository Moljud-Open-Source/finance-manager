import type { SqlParam } from "../deps/databases.ts";
import type { Server } from "../deps/server.ts";
import { signedIn } from "./auth.ts";
import { audit, brl, MAX_CENTS, Reader, today } from "./check.ts";
import type { Ctx } from "./http.ts";
import { fail, json, readBody } from "./http.ts";

// Two reports for planning ahead:
//   - Overdue ("inadimplência"): who owes, how much and for how long, in age
//     brackets. The same for bills to pay that are late.
//   - Budget ("orçamento"): how much each category should earn or spend each month,
//     next to what it did, by competence date (the same basis as the DRE).

export function planningRoutes(server: Server, ctx: Ctx): void {
  const { db } = ctx;

  server.route("GET", "/api/aging", signedIn(ctx, async (request) => {
    const params = new URL(request.url).searchParams;
    const kind = params.get("kind") === "pagar" ? "pagar" : "receber";
    const company = params.get("company") || null;
    const now = today();
    const companyClause = company ? "AND t.company_id = ?" : "";
    const companyParams = company ? [company] : [];
    // A bill to pay still waiting for approval is not late money: it is not counted.
    const awaiting = kind === "pagar" ? "AND t.approved_by IS NOT NULL" : "";
    const age = "(julianday(?) - julianday(t.due_date))";
    const [rows, [upcoming]] = await db.batch([
      [`SELECT t.contact_id AS contact, ct.name, ct.document, ct.email, ct.phone,
          COUNT(*) AS n, SUM(t.amount_cents) AS total, MIN(t.due_date) AS oldest,
          SUM(CASE WHEN ${age} <= 30 THEN t.amount_cents ELSE 0 END) AS d30,
          SUM(CASE WHEN ${age} > 30 AND ${age} <= 60 THEN t.amount_cents ELSE 0 END) AS d60,
          SUM(CASE WHEN ${age} > 60 AND ${age} <= 90 THEN t.amount_cents ELSE 0 END) AS d90,
          SUM(CASE WHEN ${age} > 90 THEN t.amount_cents ELSE 0 END) AS older
        FROM titles t LEFT JOIN contacts ct ON ct.id = t.contact_id
        WHERE t.kind = ? AND t.paid_date IS NULL AND t.canceled = 0 AND t.due_date < ? ${awaiting} ${companyClause}
        GROUP BY t.contact_id ORDER BY total DESC LIMIT 500`,
        now, now, now, now, now, now, kind, now, ...companyParams],
      [`SELECT COALESCE(SUM(t.amount_cents), 0) AS cents FROM titles t
        WHERE t.kind = ? AND t.paid_date IS NULL AND t.canceled = 0 AND t.due_date >= ? ${awaiting} ${companyClause}`, kind, now, ...companyParams],
    ]);
    const items = rows.map((row) => ({
      contactId: row.contact, name: row.name ?? "Sem contato", document: row.document ?? "", email: row.email ?? "", phone: row.phone ?? "",
      count: row.n, totalCents: row.total, oldestDue: row.oldest,
      days: Math.round((Date.parse(now) - Date.parse(row.oldest as string)) / 86_400_000),
      bracketsCents: [row.d30, row.d60, row.d90, row.older],
    }));
    const overdue = items.reduce((sum, item) => sum + (item.totalCents as number), 0);
    const brackets = [0, 1, 2, 3].map((index) => items.reduce((sum, item) => sum + (item.bracketsCents[index] as number), 0));
    return json({ today: now, kind, items, overdueCents: overdue, upcomingCents: upcoming.cents, bracketsCents: brackets });
  }));

  server.route("GET", "/api/budget", signedIn(ctx, async (request) => {
    const params = new URL(request.url).searchParams;
    const year = Number(params.get("year") ?? today().slice(0, 4));
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return fail(400, "INVALID_YEAR", "Escolha um ano válido.");
    const company = params.get("company") || null;
    const companyClause = company ? "AND company_id = ?" : "";
    const companyParams = company ? [company] : [];
    const [budget, actual] = await db.batch([
      [`SELECT category_id AS category, CAST(substr(month, 6, 2) AS INTEGER) AS m, SUM(amount_cents) AS cents FROM budgets
        WHERE month >= ? AND month <= ? ${companyClause} GROUP BY category_id, m`, `${year}-01`, `${year}-12`, ...companyParams],
      [`SELECT category_id AS category, CAST(substr(issue_date, 6, 2) AS INTEGER) AS m, SUM(amount_cents) AS cents FROM titles
        WHERE canceled = 0 AND issue_date >= ? AND issue_date <= ? ${companyClause} GROUP BY category_id, m`, `${year}-01-01`, `${year}-12-31`, ...companyParams],
    ]);
    const items = new Map<string, { categoryId: string; budget: number[]; actual: number[] }>();
    const at = (id: string) => {
      const item = items.get(id) ?? { categoryId: id, budget: Array(12).fill(0), actual: Array(12).fill(0) };
      items.set(id, item);
      return item;
    };
    for (const row of budget) at(row.category as string).budget[(row.m as number) - 1] = row.cents as number;
    for (const row of actual) at(row.category as string).actual[(row.m as number) - 1] = row.cents as number;
    return json({ year, items: [...items.values()] });
  }));

  // The budget of one category for a whole year, in one company: twelve amounts.
  server.route("PUT", "/api/budget", signedIn(ctx, async (request, user) => {
    const input = new Reader((await readBody(request)) ?? {});
    const companyId = input.id("companyId", "Empresa") ?? "";
    const categoryId = input.id("categoryId", "Categoria") ?? "";
    const year = input.int("year", 2000, 2100, 0, "Escolha um ano válido.");
    const months = input.raw("months");
    if (!Array.isArray(months) || months.length !== 12 || !months.every((cents) => Number.isInteger(cents) && cents >= 0 && cents <= MAX_CENTS)) {
      input.fail("months", "Informe um valor para cada mês (zero quando não houver).");
    }
    if (!input.ok) return fail(422, "INVALID_FIELDS", "Confira o orçamento.", input.fields);
    const [[company], [category]] = await db.batch([
      ["SELECT name FROM companies WHERE id = ?", companyId],
      ["SELECT name FROM categories WHERE id = ?", categoryId],
    ]);
    if (!company) return fail(422, "INVALID_FIELDS", "Confira o orçamento.", { companyId: "Escolha uma empresa no topo da tela." });
    if (!category) return fail(422, "INVALID_FIELDS", "Confira o orçamento.", { categoryId: "Essa categoria não existe." });
    const values = months as number[];
    const total = values.reduce((sum, cents) => sum + cents, 0);
    await db.batch([
      ["DELETE FROM budgets WHERE company_id = ? AND category_id = ? AND month >= ? AND month <= ?", companyId, categoryId, `${year}-01`, `${year}-12`],
      ...values.flatMap((cents, index): [string, ...SqlParam[]][] => cents > 0
        ? [["INSERT INTO budgets (company_id, category_id, month, amount_cents) VALUES (?, ?, ?, ?)", companyId, categoryId, `${year}-${String(index + 1).padStart(2, "0")}`, cents]]
        : []),
      audit(user, "orçou", "budgets", categoryId, `${category.name} em ${year} (${company.name}): ${brl(total)} no ano`),
    ]);
    return json({ ok: true });
  }, "approve"));
}
