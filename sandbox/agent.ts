import Anthropic from "@anthropic-ai/sdk";
import type { Cron } from "../deps/cron.ts";
import type { Server } from "../deps/server.ts";
import type { User } from "./auth.ts";
import { signedIn } from "./auth.ts";
import { addDays, audit, Reader, today } from "./check.ts";
import type { Ctx } from "./http.ts";
import { fail, json, readBody } from "./http.ts";
import { sendToAlertList } from "./email.ts";
import { readKey } from "./keys.ts";
import { LABEL } from "./label.ts";
import { cashflow, incomeStatement } from "./reports.ts";
import { breakEven, scenarios } from "./scenarios.ts";

// The CFO agent. It reads the company's numbers (balances, the next 30 days of
// cash, open and overdue bills, the income statement) together with what the
// owner told it about the company, and writes a briefing: how the company is
// doing and what needs attention. The writing is done by Claude, through
// Anthropic's API, with the key kept in keys.ts.
//
// A briefing sends those numbers, and the descriptions and names on the open
// bills, to Anthropic. Nothing is sent before someone with writeAll asks for one.

const MODEL = "claude-opus-5-6";
const MAX_CONTEXT = 8000;

const reais = (cents: number) => Math.round(cents) / 100;

/** What the agent is given to read: every company together, amounts in reais. */
async function snapshot(ctx: Ctx) {
  const now = today();
  const year = Number(now.slice(0, 4));
  const week = addDays(now, 7);
  const [companies, summary, payables, late] = await ctx.db.batch([
    ["SELECT name FROM companies WHERE active = 1 ORDER BY name"],
    [`SELECT kind,
        SUM(CASE WHEN due_date < ? THEN amount_cents ELSE 0 END) AS overdue, SUM(CASE WHEN due_date < ? THEN 1 ELSE 0 END) AS overdue_count,
        SUM(CASE WHEN due_date >= ? AND due_date <= ? THEN amount_cents ELSE 0 END) AS week, SUM(CASE WHEN due_date >= ? AND due_date <= ? THEN 1 ELSE 0 END) AS week_count,
        SUM(amount_cents) AS open, COUNT(*) AS open_count
      FROM titles WHERE paid_date IS NULL AND canceled = 0 GROUP BY kind`, now, now, now, week, now, week],
    [`SELECT t.description, t.due_date, t.amount_cents, c.name AS contact, co.name AS company FROM titles t
      LEFT JOIN contacts c ON c.id = t.contact_id JOIN companies co ON co.id = t.company_id
      WHERE t.kind = 'payable' AND t.paid_date IS NULL AND t.canceled = 0 AND t.due_date <= ? ORDER BY t.due_date, t.amount_cents DESC LIMIT 30`, week],
    [`SELECT t.description, t.due_date, t.amount_cents, c.name AS contact, co.name AS company FROM titles t
      LEFT JOIN contacts c ON c.id = t.contact_id JOIN companies co ON co.id = t.company_id
      WHERE t.kind = 'receivable' AND t.paid_date IS NULL AND t.canceled = 0 AND t.due_date < ? ORDER BY t.amount_cents DESC LIMIT 20`, now],
  ]);
  const side = (kind: string) => {
    const row = summary.find((item) => item.kind === kind) ?? {};
    const n = (name: string) => (row[name] as number) ?? 0;
    return { overdue: reais(n("overdue")), overdueCount: n("overdue_count"), dueInNext7Days: reais(n("week")), dueInNext7DaysCount: n("week_count"), totalOpen: reais(n("open")), totalOpenCount: n("open_count") };
  };
  const bill = (row: Record<string, unknown>) => ({ description: row.description, dueDate: row.due_date, amount: reais(row.amount_cents as number), contact: row.contact ?? null, company: row.company });

  const flow = await cashflow(ctx, { company: null, account: null, from: now, to: addDays(now, 30), group: "day" });
  const lowest = flow.rows.reduce((low, row) => (row.balance < low.balance ? row : low), flow.rows[0]);
  const statement = async (of: number) => {
    const data = await incomeStatement(ctx, { company: null, year: of, basis: "accrual", center: null });
    const lines = data.lines as { label: string; values: number[] }[];
    return {
      year: of,
      monthsJanuaryToDecember: Object.fromEntries(lines.map((line) => [line.label, line.values.map(reais)])),
      variableCostsAndExpenses: data.contribution.variable.map(reais),
      fixedCostsAndExpenses: data.contribution.fixed.map(reais),
      contributionMargin: data.contribution.margin.map(reais),
    };
  };
  const plan = await scenarios(ctx, null, 6);
  const marginRate = plan.base.revenueCents ? (plan.base.revenueCents - plan.base.variableCents) / plan.base.revenueCents : 0;
  const even = breakEven(plan.base.fixedCents, marginRate);
  return {
    today: now,
    currency: "BRL",
    companies: companies.map((row) => row.name),
    cash: {
      balanceToday: reais(flow.rows[0]?.balance ?? flow.openingCents),
      // With every open bill paid and received on its due date (overdue ones today).
      forecastNext30Days: { lowestBalance: reais(lowest?.balance ?? 0), lowestBalanceOn: lowest?.period ?? now, balanceAtTheEnd: reais(flow.rows.at(-1)?.balance ?? 0) },
    },
    billsToPay: { ...side("payable"), overdueOrDueInNext7Days: payables.map(bill) },
    billsToReceive: { ...side("receivable"), largestOverdue: late.map(bill) },
    incomeStatementAccrualBasis: [await statement(year), await statement(year - 1)],
    // From the average of the last 6 complete months.
    breakEven: {
      averageMonthlyRevenue: reais(plan.base.revenueCents), averageMonthlyVariableExpenses: reais(plan.base.variableCents), averageMonthlyFixedExpenses: reais(plan.base.fixedCents),
      monthlyRevenueWhereResultIsZero: even === null ? null : reais(even),
    },
    // The next 12 months under the assumptions the owner set for each scenario (changes against that average).
    scenarios: plan.scenarios.map((item) => ({
      name: item.label, assumptions: item.assumptions, revenueIn12Months: reais(item.totals.revenueCents), resultIn12Months: reais(item.totals.resultCents),
      lowestCash: reais(item.lowestCashCents), lowestCashMonth: item.lowestCashMonth, firstMonthWithNegativeCash: item.negativeMonth,
    })),
  };
}

function instructions(context: string): string {
  return `You are the CFO of the company, or group of companies, whose finances come in the user's message. The data is taken from ${LABEL.name}, the system where the company registers its bills to pay and to receive, its bank balances and its income statement. You are writing to the owner, who wants to understand in a couple of minutes how the company is doing and what needs a decision from them.

Write a briefing. Open with the state of the company in one or two sentences. Then say what needs action in the coming days: payments that are late or due soon, with dates and amounts, and money that is late to come in and is worth chasing. Then say what the numbers show about cash, margins and the trend of revenue and expenses, and what you recommend doing about it.

Everything you state must come from the data. Months without numbers usually mean nothing was registered yet, not that nothing happened: when the data is too thin to support a conclusion, say that instead of guessing. The current month is incomplete, so compare it with care.

The briefing is shown as plain text: use short section titles on their own line and simple lists with a dash, and no Markdown markup such as asterisks, pound signs or tables. Write amounts as R$ 1.234,56 and dates as dd/mm/yyyy. Write in the language the owner's notes below are written in, and in English when there are none.

What the owner told you about the company:
${context || "(nothing yet)"}`;
}

type Written = { ok: true; text: string; model: string } | { ok: false; status: number; message: string };

/** Asks Claude for the briefing. The answer to a failure is a sentence for people, never the key. */
async function write(ctx: Ctx, key: string, context: string): Promise<Written> {
  const client = new Anthropic({ apiKey: key, fetch: (input, init) => ctx.http.fetch(input as string | URL | Request, init), maxRetries: 1, timeout: 180_000 });
  try {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: "medium" },
      // If the model declines, Anthropic's API hands the same request to another model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: instructions(context),
      messages: [{ role: "user", content: `The company's numbers as of today, as JSON:\n\n${JSON.stringify(await snapshot(ctx))}` }],
    });
    if (response.stop_reason === "refusal") return { ok: false, status: 502, message: "The model declined to write this briefing. Check the agent's context and try again." };
    const text = response.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n").trim();
    if (!text) return { ok: false, status: 502, message: "The model answered with nothing. Try again." };
    return { ok: true, text: response.stop_reason === "max_tokens" ? `${text}\n\n(The briefing was cut short: it reached the size limit.)` : text, model: response.model };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) return { ok: false, status: 502, message: "Anthropic refused the key. Save a valid key in Keys, below." };
    if (error instanceof Anthropic.PermissionDeniedError) return { ok: false, status: 502, message: "The Anthropic key may not use this model. Check the key's workspace and permissions in Anthropic's console." };
    if (error instanceof Anthropic.RateLimitError) return { ok: false, status: 502, message: "Anthropic's limit for this key was reached. Wait a little and try again." };
    if (error instanceof Anthropic.APIConnectionError) return { ok: false, status: 502, message: "Could not reach Anthropic right now. Try again later." };
    if (error instanceof Anthropic.APIError) return { ok: false, status: 502, message: `Anthropic refused the request (${error.status ?? "no status"}): ${String(error.message).replace(/\s+/g, " ").slice(0, 300)}` };
    throw error;
  }
}

/** Who signs the history for what the agent does by itself. */
const SYSTEM: User = { id: "system", admin: true, can: { read: true, edit: true }, username: "system", email: "system (CFO agent)" };

/** Writes a briefing and keeps it. */
async function brief(ctx: Ctx, user: User): Promise<Written> {
  const key = await readKey(ctx, "anthropic");
  if (!key) return { ok: false, status: 409, message: "Save the Anthropic key first, in Keys." };
  const [settings] = await ctx.db.query<{ context: string }>("SELECT context FROM agent_settings WHERE id = 1");
  const written = await write(ctx, key, settings.context);
  if (!written.ok) return written;
  await ctx.db.batch([
    ["INSERT INTO agent_briefings (at, who, model, text) VALUES (?, ?, ?, ?)", Date.now(), user.email, written.model, written.text],
    // Only the newest few are kept.
    ["DELETE FROM agent_briefings WHERE id NOT IN (SELECT id FROM agent_briefings ORDER BY id DESC LIMIT 30)"],
    audit(user, "asked", "agent_briefings", "briefing", "briefing from the CFO agent"),
  ]);
  return written;
}

const stamp = (time: number) => new Date(time - 3 * 3600_000).toISOString().slice(0, 16).replace(/(\d+)-(\d+)-(\d+)T/, "$3/$2/$1 at ");

/** The hourly job: once a day, at the chosen hour (Brasília time), writes a briefing and e-mails it. */
export async function dailyBriefing(ctx: Ctx, time: Date): Promise<void> {
  const [settings] = await ctx.db.query<{ daily: number; hour: number; weekdays_only: number }>("SELECT daily, hour, weekdays_only FROM agent_settings WHERE id = 1");
  const local = new Date(time.getTime() - 3 * 3600_000);
  if (settings.daily !== 1 || local.getUTCHours() !== settings.hour) return;
  if (settings.weekdays_only === 1 && (local.getUTCDay() === 0 || local.getUTCDay() === 6)) return;
  const date = today(time.getTime());
  // Claim the day first: a second run on the same day does nothing.
  const claimed = await ctx.db.query("UPDATE agent_settings SET last_sent = ? WHERE id = 1 AND (last_sent IS NULL OR last_sent <> ?) RETURNING id", date, date);
  if (claimed.length === 0) return;
  const written = await brief(ctx, SYSTEM);
  const sent = written.ok ? await sendToAlertList(ctx, `CFO briefing for ${date.split("-").reverse().join("/")}`, written.text, `briefing-${date}`) : { ok: false, message: written.message };
  await ctx.db.batch([
    ["UPDATE agent_settings SET last_result = ? WHERE id = 1", `${stamp(time.getTime())}: ${sent.message}`],
    audit(SYSTEM, sent.ok ? "sent" : "failed", "email", "agent_settings", `CFO briefing by e-mail: ${sent.message}`),
  ]);
}

export function agentRoutes(server: Server, ctx: Ctx, cron: Cron): void {
  const { db } = ctx;
  cron.schedule("0 * * * *", (time) => dailyBriefing(ctx, time));

  const state = async () => {
    const [[settings], [last]] = await db.batch([
      ["SELECT * FROM agent_settings WHERE id = 1"],
      ["SELECT at, who, model, text FROM agent_briefings ORDER BY id DESC LIMIT 1"],
    ]);
    return {
      context: settings.context as string,
      daily: settings.daily === 1, hour: settings.hour as number, weekdaysOnly: settings.weekdays_only === 1, lastResult: settings.last_result as string,
      keyConfigured: (await readKey(ctx, "anthropic")) !== null,
      briefing: last ? { at: last.at, by: last.who, model: last.model, text: last.text } : null,
    };
  };

  server.route("GET", "/api/agent", signedIn(ctx, async () => json(await state())));

  server.route("PUT", "/api/agent", signedIn(ctx, async (request, user) => {
    const input = new Reader((await readBody(request)) ?? {});
    const raw = input.raw("context");
    if (typeof raw !== "string" || raw.length > MAX_CONTEXT) return fail(422, "INVALID_FIELDS", "Check the context.", { context: `Write up to ${MAX_CONTEXT} characters.` });
    const daily = input.bool("daily", false);
    const hour = input.int("hour", 0, 23, 8, "Choose an hour from 0 to 23.");
    const weekdaysOnly = input.bool("weekdaysOnly", true);
    if (!input.ok) return fail(422, "INVALID_FIELDS", "Check the fields.", input.fields);
    await db.batch([
      ["UPDATE agent_settings SET context = ?, daily = ?, hour = ?, weekdays_only = ? WHERE id = 1", raw.trim(), daily ? 1 : 0, hour, weekdaysOnly ? 1 : 0],
      audit(user, "edited", "agent_settings", "context", `CFO agent: context${daily ? `, and a briefing by e-mail every ${weekdaysOnly ? "weekday" : "day"} at ${hour}:00` : ""}`),
    ]);
    return json(await state());
  }, "edit"));

  // Writes a new briefing. Each one is a paid call to Anthropic, so only whoever may change things asks for it.
  server.route("POST", "/api/agent/briefing", signedIn(ctx, async (_request, user) => {
    const written = await brief(ctx, user);
    if (!written.ok) return fail(written.status, written.status === 409 ? "KEY_MISSING" : "AGENT_FAILED", written.message);
    return json(await state(), 201);
  }, "edit"));
}
