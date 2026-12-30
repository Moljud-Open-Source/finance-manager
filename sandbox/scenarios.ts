import type { Server } from "../deps/server.ts";
import { signedIn } from "./auth.ts";
import { addMonths, audit, Reader, today } from "./check.ts";
import type { Ctx } from "./http.ts";
import { fail, json, readBody } from "./http.ts";
import { accountsOf, balances, incomeStatement } from "./reports.ts";

// Planning from what the company has been doing. The base is the average of its
// last complete months, by accrual: gross revenue, the expenses that follow sales
// (variable) and those that do not (fixed), as each category says.
//
// Break-even point: the revenue at which the contribution margin pays exactly
// the fixed expenses, so the result is zero.
//
// Scenarios: twelve months ahead under three sets of assumptions (pessimistic,
// realistic, optimistic), each a change against the base. They project the
// result and the cash; they do not read the open bills, which the cash flow does.

export type Month = { month: string; revenueCents: number; variableCents: number; fixedCents: number };
export type Base = { revenueCents: number; variableCents: number; fixedCents: number };

/** The last `count` complete months before this one, oldest first. */
async function history(ctx: Ctx, company: string | null, count: number): Promise<Month[]> {
  const first = addMonths(`${today().slice(0, 7)}-01`, -count);
  const years = new Map<number, Awaited<ReturnType<typeof incomeStatement>>>();
  const out: Month[] = [];
  for (let index = 0; index < count; index++) {
    const month = addMonths(first, index).slice(0, 7);
    const year = Number(month.slice(0, 4));
    if (!years.has(year)) years.set(year, await incomeStatement(ctx, { company, year, basis: "accrual", center: null }));
    const data = years.get(year)!;
    const at = Number(month.slice(5, 7)) - 1;
    out.push({ month, revenueCents: (data.lines[0] as { values: number[] }).values[at], variableCents: data.contribution.variable[at], fixedCents: data.contribution.fixed[at] });
  }
  return out;
}

export function average(months: Month[]): Base {
  const mean = (key: "revenueCents" | "variableCents" | "fixedCents") => (months.length ? Math.round(months.reduce((sum, item) => sum + item[key], 0) / months.length) : 0);
  return { revenueCents: mean("revenueCents"), variableCents: mean("variableCents"), fixedCents: mean("fixedCents") };
}

/** The revenue that pays `fixedCents` when `marginRate` of each real sold is left after the variable expenses. Null when nothing is left. */
export const breakEven = (fixedCents: number, marginRate: number): number | null => (marginRate > 0 ? Math.round(fixedCents / marginRate) : null);

/** Changes against the base, in percent, and how many months customers take to pay. */
export type Assumptions = { revenuePercent: number; growthPercent: number; variablePercent: number; fixedPercent: number; defaultPercent: number; delayMonths: number };

/**
 * Twelve months under one set of assumptions, starting at `startMonth` with `cashCents` in the bank.
 * Revenue starts at the base changed by `revenuePercent` and grows `growthPercent` a month. Variable
 * expenses keep their share of revenue, changed by `variablePercent`; fixed ones are the base changed
 * by `fixedPercent`. `defaultPercent` of what is sold is never received, and the rest comes in
 * `delayMonths` later (the first months receive what the base sold). Expenses are paid in their month.
 */
export function project(base: Base, a: Assumptions, startMonth: string, cashCents: number) {
  const rate = (base.revenueCents ? base.variableCents / base.revenueCents : 0) * (1 + a.variablePercent / 100);
  const fixed = Math.round(base.fixedCents * (1 + a.fixedPercent / 100));
  const sold = (index: number) => (index < 0 ? base.revenueCents : Math.round(base.revenueCents * (1 + a.revenuePercent / 100) * (1 + a.growthPercent / 100) ** index));
  const kept = 1 - a.defaultPercent / 100;
  let cash = cashCents;
  const months = Array.from({ length: 12 }, (_, index) => {
    const revenueCents = sold(index);
    const variableCents = Math.round(revenueCents * rate);
    const lossCents = Math.round(revenueCents * (1 - kept));
    const receivedCents = Math.round(sold(index - a.delayMonths) * kept);
    cash += receivedCents - variableCents - fixed;
    return { month: addMonths(`${startMonth}-01`, index).slice(0, 7), revenueCents, variableCents, fixedCents: fixed, lossCents, resultCents: revenueCents - variableCents - fixed - lossCents, receivedCents, cashCents: cash };
  });
  const lowest = months.reduce((low, item) => (item.cashCents < low.cashCents ? item : low), months[0]);
  const total = (key: "revenueCents" | "resultCents") => months.reduce((sum, item) => sum + item[key], 0);
  return {
    months,
    totals: { revenueCents: total("revenueCents"), resultCents: total("resultCents") },
    // What must be sold a month for the result to be zero, with the losses from customers who do not pay.
    breakEvenCents: breakEven(fixed, kept - rate),
    lowestCashCents: lowest.cashCents,
    lowestCashMonth: lowest.month,
    // The first month the cash ends below zero, or null when it never does.
    negativeMonth: months.find((item) => item.cashCents < 0)?.month ?? null,
  };
}

const SCENARIOS = [["pessimistic", "Pessimistic"], ["realistic", "Realistic"], ["optimistic", "Optimistic"]] as const;

type Row = { key: string; revenue_bp: number; growth_bp: number; variable_bp: number; fixed_bp: number; default_bp: number; delay_months: number };

const assumptionsOf = (row: Row): Assumptions => ({
  revenuePercent: row.revenue_bp / 100, growthPercent: row.growth_bp / 100, variablePercent: row.variable_bp / 100,
  fixedPercent: row.fixed_bp / 100, defaultPercent: row.default_bp / 100, delayMonths: row.delay_months,
});

function readMonths(params: URLSearchParams): number | null {
  const value = Number(params.get("months") ?? 6);
  return [3, 6, 12].includes(value) ? value : null;
}

/** The base, the cash today and the three scenarios, for one company or all of them. */
export async function scenarios(ctx: Ctx, company: string | null, count: number) {
  const base = average(await history(ctx, company, count));
  const now = today();
  const cash = [...(await balances(ctx, await accountsOf(ctx, company, null), now)).values()].reduce((sum, value) => sum + value, 0);
  const rows = await ctx.db.query<Row>("SELECT * FROM scenarios");
  return {
    base, baseMonths: count, startMonth: now.slice(0, 7), startingCashCents: cash,
    scenarios: SCENARIOS.map(([key, label]) => {
      const assumptions = assumptionsOf(rows.find((row) => row.key === key)!);
      return { key, label, assumptions, ...project(base, assumptions, now.slice(0, 7), cash) };
    }),
  };
}

export function scenarioRoutes(server: Server, ctx: Ctx): void {
  const { db } = ctx;

  // What the company did in each of the last months, and the break-even point of their average.
  server.route("GET", "/api/break-even", signedIn(ctx, async (request) => {
    const params = new URL(request.url).searchParams;
    const count = readMonths(params);
    if (!count) return fail(400, "INVALID_PERIOD", "Choose 3, 6 or 12 months.");
    const months = await history(ctx, params.get("company") || null, count);
    const base = average(months);
    const marginRate = base.revenueCents ? (base.revenueCents - base.variableCents) / base.revenueCents : 0;
    return json({ months, average: base, marginPercent: base.revenueCents ? Math.round(marginRate * 1000) / 10 : null, breakEvenCents: breakEven(base.fixedCents, marginRate) });
  }));

  server.route("GET", "/api/scenarios", signedIn(ctx, async (request) => {
    const params = new URL(request.url).searchParams;
    const count = readMonths(params);
    if (!count) return fail(400, "INVALID_PERIOD", "Choose 3, 6 or 12 months.");
    return json(await scenarios(ctx, params.get("company") || null, count));
  }));

  server.route("PUT", "/api/scenarios/:key", signedIn(ctx, async (request, user, { key }) => {
    const scenario = SCENARIOS.find(([name]) => name === key);
    if (!scenario) return fail(404, "NOT_FOUND", "That scenario does not exist.");
    const input = new Reader((await readBody(request)) ?? {});
    // A percentage with up to two decimals, kept in hundredths of a percent.
    const percent = (name: string, min: number, max: number) => {
      const value = input.raw(name);
      if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
        input.fail(name, `Enter a percentage from ${min} to ${max}.`);
        return 0;
      }
      return Math.round(value * 100);
    };
    const values = [percent("revenuePercent", -100, 500), percent("growthPercent", -50, 50), percent("variablePercent", -100, 500), percent("fixedPercent", -100, 500), percent("defaultPercent", 0, 100),
      input.int("delayMonths", 0, 6, 0, "Choose from 0 to 6 months.")];
    if (!input.ok) return fail(422, "INVALID_FIELDS", "Check the assumptions.", input.fields);
    await db.batch([
      ["UPDATE scenarios SET revenue_bp = ?, growth_bp = ?, variable_bp = ?, fixed_bp = ?, default_bp = ?, delay_months = ? WHERE key = ?", ...values, key],
      audit(user, "edited", "scenarios", key, `assumptions of the ${scenario[1].toLowerCase()} scenario`),
    ]);
    return json({ ok: true });
  }, "edit"));
}
