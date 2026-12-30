import type { SqlParam } from "../deps/databases.ts";
import type { Server } from "../deps/server.ts";
import { signedIn } from "./auth.ts";
import { audit, Reader, today } from "./check.ts";
import type { Ctx } from "./http.ts";
import { fail, json, readBody } from "./http.ts";
import { randomId } from "./ids.ts";

// Employees, and what they cost beyond the salary. Someone hired under the CLT earns,
// every month worked, one twelfth of a 13th salary and one twelfth of a vacation with
// its extra third; the company owes FGTS (and, outside the Simples Nacional, employer
// INSS) on both, and a fine of 40% of the FGTS if it dismisses them. None of that is
// paid in the month, but all of it is that month's cost: these are the provisions.
// A contractor (PJ) costs only the monthly fee.
//
// The provisions go into the income statement by accrual, under personnel expenses.
// When the 13th salary, the vacation or the termination is paid, the bill takes the
// category "13th salary, vacation and termination paid", which by accrual is outside
// the result, so the same cost is not counted twice.

/** In hundredths of a percent. `employer`: INSS, RAT and third parties on the payroll, zero in most of the Simples Nacional. */
export type Rates = { fgts: number; employer: number; fine: number; notice: number };

/** What each tax regime usually pays on the payroll; the screen suggests them and each rate can be changed. */
export const REGIMES = {
  simples: { label: "Simples Nacional", employer: 0 },
  presumido: { label: "Lucro Presumido", employer: 2780 },
  real: { label: "Lucro Real", employer: 2780 },
} as const;
type Regime = keyof typeof REGIMES;

const part = (cents: number, bp: number) => Math.round((cents * bp) / 10000);

/** One month of one person. `provisions` is what goes into the income statement besides the bills. */
export function monthCost(kind: "clt" | "pj", salaryCents: number, rates: Rates) {
  if (kind === "pj") return { salaryCents, fgtsCents: 0, employerCents: 0, thirteenthCents: 0, vacationCents: 0, chargesCents: 0, terminationCents: 0, provisionsCents: 0, totalCents: salaryCents };
  const thirteenthCents = Math.round(salaryCents / 12);
  const vacationCents = Math.round((salaryCents / 12) * (4 / 3)); // a twelfth of the vacation plus its third
  const fgtsCents = part(salaryCents, rates.fgts);
  const employerCents = part(salaryCents, rates.employer);
  const chargesCents = part(thirteenthCents + vacationCents, rates.fgts + rates.employer);
  // The fine on the FGTS of the month (salary, 13th and vacation), plus what is set aside for the notice.
  const terminationCents = part(part(salaryCents + thirteenthCents + vacationCents, rates.fgts), rates.fine) + part(salaryCents, rates.notice);
  const provisionsCents = thirteenthCents + vacationCents + chargesCents + terminationCents;
  return { salaryCents, fgtsCents, employerCents, thirteenthCents, vacationCents, chargesCents, terminationCents, provisionsCents, totalCents: salaryCents + fgtsCents + employerCents + provisionsCents };
}

type Period = { admission_date: string; termination_date: string | null };

/** Whether the person counts in the month "YYYY-MM": the CLT counts a month with 15 days or more worked. */
export function worksIn(person: Period, month: string): boolean {
  return person.admission_date <= `${month}-16` && (!person.termination_date || person.termination_date >= `${month}-15`);
}

const monthsBetween = (from: string, to: string) => {
  const whole = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));
  return Math.max(0, to.slice(8) < from.slice(8) ? whole - 1 : whole);
};

/**
 * What dismissing someone without cause on `date` would cost, as an estimate: the notice
 * (30 days plus 3 for each full year, up to 90), the 40% fine on the FGTS deposited since
 * admission, and the 13th salary and vacation of the unfinished periods. It takes the
 * current salary for the whole time and earlier vacations as taken.
 */
export function terminationCost(person: Period & { salary_cents: number }, rates: Rates, date: string) {
  const salary = person.salary_cents;
  const months = monthsBetween(person.admission_date, date);
  const noticeCents = Math.round((salary * Math.min(90, 30 + 3 * Math.floor(months / 12))) / 30);
  const fineCents = part(part(Math.round((salary * months * 13) / 12), rates.fgts), rates.fine);
  const yearStart = `${date.slice(0, 4)}-01-01`;
  const monthsThisYear = Math.min(12, monthsBetween(person.admission_date > yearStart ? person.admission_date : yearStart, date) + 1);
  const thirteenthCents = Math.round((salary * monthsThisYear) / 12);
  const vacationCents = Math.round(((salary * (months % 12)) / 12) * (4 / 3));
  return { noticeCents, fineCents, thirteenthCents, vacationCents, totalCents: noticeCents + fineCents + thirteenthCents + vacationCents };
}

type EmployeeRow = {
  id: string; company_id: string; cost_center_id: string | null; name: string; document: string; kind: "clt" | "pj"; role: string;
  salary_cents: number; admission_date: string; termination_date: string | null; active: number;
};

export async function ratesOf(ctx: Ctx): Promise<Rates & { regime: Regime }> {
  const [row] = await ctx.db.query<{ regime: Regime; fgts_bp: number; employer_bp: number; fine_bp: number; notice_bp: number }>("SELECT * FROM payroll_settings WHERE id = 1");
  return { regime: row.regime, fgts: row.fgts_bp, employer: row.employer_bp, fine: row.fine_bp, notice: row.notice_bp };
}

async function employeesOf(ctx: Ctx, company: string | null, center: string | null = null): Promise<EmployeeRow[]> {
  const where: string[] = ["active = 1"];
  const params: SqlParam[] = [];
  if (company) { where.push("company_id = ?"); params.push(company); }
  if (center === "none") where.push("cost_center_id IS NULL");
  else if (center) { where.push("cost_center_id = ?"); params.push(center); }
  return ctx.db.query<EmployeeRow>(`SELECT * FROM employees WHERE ${where.join(" AND ")} ORDER BY name COLLATE NOCASE`, ...params);
}

const PROVISIONS = [
  ["_provision_thirteenth", "Provision: 13th salary", "thirteenthCents"],
  ["_provision_vacation", "Provision: vacation and its third", "vacationCents"],
  ["_provision_charges", "Provision: FGTS and INSS on 13th salary and vacation", "chargesCents"],
  ["_provision_termination", "Provision: termination", "terminationCents"],
] as const;

/** The provisions of a year, month by month, as lines for the income statement. */
export async function provisions(ctx: Ctx, options: { company: string | null; year: number; center: string | null }) {
  const people = (await employeesOf(ctx, options.company, options.center)).filter((person) => person.kind === "clt");
  if (people.length === 0) return [];
  const rates = await ratesOf(ctx);
  const lines = PROVISIONS.map(([id, name]) => ({ id, name, values: Array(12).fill(0) as number[] }));
  for (const person of people) {
    const cost = monthCost("clt", person.salary_cents, rates);
    for (let index = 0; index < 12; index++) {
      if (!worksIn(person, `${options.year}-${String(index + 1).padStart(2, "0")}`)) continue;
      PROVISIONS.forEach(([, , key], line) => (lines[line].values[index] += cost[key]));
    }
  }
  return lines;
}

const shown = (row: EmployeeRow) => ({
  id: row.id, companyId: row.company_id, costCenterId: row.cost_center_id, name: row.name, document: row.document, kind: row.kind, role: row.role,
  salaryCents: row.salary_cents, admissionDate: row.admission_date, terminationDate: row.termination_date, active: row.active === 1,
});

export function payrollRoutes(server: Server, ctx: Ctx): void {
  const { db } = ctx;

  // Everyone, what each costs a month, and the year month by month.
  server.route("GET", "/api/payroll", signedIn(ctx, async (request) => {
    const params = new URL(request.url).searchParams;
    const now = today();
    const year = Number(params.get("year") ?? now.slice(0, 4));
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return fail(400, "INVALID_YEAR", "Choose a valid year.");
    const company = params.get("company") || null;
    const rates = await ratesOf(ctx);
    const rows = await db.query<EmployeeRow>(`SELECT * FROM employees ${company ? "WHERE company_id = ?" : ""} ORDER BY active DESC, name COLLATE NOCASE`, ...(company ? [company] : []));
    const keys = ["salaryCents", "fgtsCents", "employerCents", "thirteenthCents", "vacationCents", "chargesCents", "terminationCents", "totalCents"] as const;
    const months = Array.from({ length: 12 }, (_, index) => {
      const month = `${year}-${String(index + 1).padStart(2, "0")}`;
      const total = { month, people: 0, ...Object.fromEntries(keys.map((key) => [key, 0])) } as { month: string; people: number } & Record<(typeof keys)[number], number>;
      for (const row of rows) {
        if (row.active !== 1 || !worksIn(row, month)) continue;
        const cost = monthCost(row.kind, row.salary_cents, rates);
        total.people += 1;
        for (const key of keys) total[key] += cost[key];
      }
      return total;
    });
    return json({
      year,
      settings: rates,
      regimes: Object.entries(REGIMES).map(([key, value]) => ({ key, ...value })),
      employees: rows.map((row) => ({
        ...shown(row),
        monthly: monthCost(row.kind, row.salary_cents, rates),
        // Only for who is hired under the CLT and still works here.
        termination: row.kind === "clt" && row.active === 1 && !row.termination_date && row.admission_date <= now ? terminationCost(row, rates, now) : null,
      })),
      months,
    });
  }));

  const save = (id: string | null) => signedIn(ctx, async (request, user) => {
    const input = new Reader((await readBody(request)) ?? {});
    const document = input.text("document", "CPF or CNPJ", 18).replace(/\D/g, "");
    if (document !== "" && document.length !== 11 && document.length !== 14) input.fail("document", "A CPF has 11 digits and a CNPJ, 14.");
    const values = {
      company_id: input.id("companyId", "Company"),
      cost_center_id: input.id("costCenterId", "Cost center", true),
      name: input.text("name", "Name", 120, true),
      document,
      kind: input.oneOf("kind", ["clt", "pj"] as const, "Choose CLT or PJ."),
      role: input.text("role", "Role", 80),
      salary_cents: input.cents("salaryCents", "Salary"),
      admission_date: input.date("admissionDate", "Admission date"),
      termination_date: input.raw("terminationDate") ? input.date("terminationDate", "Termination date") : null,
      active: input.bool("active", true) ? 1 : 0,
    };
    if (input.ok && values.termination_date && values.termination_date < values.admission_date) input.fail("terminationDate", "The termination comes after the admission.");
    if (!input.ok) return fail(422, "INVALID_FIELDS", "Check the fields.", input.fields);
    const [[company], center] = await db.batch([
      ["SELECT 1 AS found FROM companies WHERE id = ?", values.company_id],
      ["SELECT 1 AS found FROM cost_centers WHERE id = ?", values.cost_center_id ?? ""],
    ]);
    if (!company) return fail(422, "INVALID_FIELDS", "Check the fields.", { companyId: "That company does not exist." });
    if (values.cost_center_id && center.length === 0) return fail(422, "INVALID_FIELDS", "Check the fields.", { costCenterId: "That cost center does not exist." });
    const columns = Object.keys(values);
    const newId = id ?? randomId("emp_");
    const [rows] = await db.batch([
      id
        ? [`UPDATE employees SET ${columns.map((column) => `${column} = ?`).join(", ")} WHERE id = ? RETURNING *`, ...Object.values(values), id]
        : [`INSERT INTO employees (id, ${columns.join(", ")}, created_at) VALUES (?, ${columns.map(() => "?").join(", ")}, ?) RETURNING *`, newId, ...Object.values(values), Date.now()],
      audit(user, id ? "edited" : "created", "employees", newId, `employee: ${values.name}`),
    ]);
    if (rows.length === 0) return fail(404, "NOT_FOUND", "That employee was not found.");
    return json({ item: shown(rows[0] as EmployeeRow) }, id ? 200 : 201);
  }, "edit");

  server.route("POST", "/api/employees", save(null));
  server.route("PUT", "/api/employees/:id", (request, params) => save(params.id)(request, params));

  server.route("PUT", "/api/payroll-settings", signedIn(ctx, async (request, user) => {
    const input = new Reader((await readBody(request)) ?? {});
    const regime = input.oneOf("regime", Object.keys(REGIMES) as Regime[], "Choose the tax regime.");
    // A percentage with up to two decimals, kept in hundredths of a percent.
    const percent = (name: string, max: number) => {
      const value = input.raw(name);
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max) {
        input.fail(name, `Enter a percentage from 0 to ${max}.`);
        return 0;
      }
      return Math.round(value * 100);
    };
    const values = [percent("fgtsPercent", 100), percent("employerPercent", 100), percent("finePercent", 100), percent("noticePercent", 100)];
    if (!input.ok) return fail(422, "INVALID_FIELDS", "Check the rates.", input.fields);
    await db.batch([
      ["UPDATE payroll_settings SET regime = ?, fgts_bp = ?, employer_bp = ?, fine_bp = ?, notice_bp = ? WHERE id = 1", regime, ...values],
      audit(user, "edited", "payroll_settings", "rates", `payroll rates (${REGIMES[regime].label})`),
    ]);
    return json({ ok: true });
  }, "edit"));
}
