import type { Server } from "../deps/server.ts";
import { signedIn } from "./auth.ts";
import { audit, Reader } from "./check.ts";
import type { Ctx } from "./http.ts";
import { fail, json, readBody } from "./http.ts";

// Month closing. Once the accountant has closed a month, an
// administrator sets the company's closing date, and nothing dated up to that day
// may change: no new bill with a competence date in the closed period, no
// payment, reversal, cancellation or deletion there, no transfer. The reports of
// a closed month stay as they were sent. An administrator can move the date back
// to reopen it; both are written in the history.

export type Closings = Map<string, { name: string; closedUntil: string | null }>;

/** The closing date of every company (a short table: read it whole). */
export async function closings(ctx: Ctx): Promise<Closings> {
  const rows = await ctx.db.query<{ id: string; name: string; closed_until: string | null }>("SELECT id, name, closed_until FROM companies");
  return new Map(rows.map((row) => [row.id, { name: row.name, closedUntil: row.closed_until }]));
}

/** YYYY-MM-DD as DD/MM/YYYY, the format people read. */
const br = (date: string) => date.split("-").reverse().join("/");

/** Why something dated `dates` in this company cannot change, or null. Empty dates are skipped. */
export function closedProblem(map: Closings, companyId: string, ...dates: (string | null | undefined)[]): string | null {
  const company = map.get(companyId);
  const until = company?.closedUntil;
  if (!until || !dates.some((date) => date && date <= until)) return null;
  return `${company.name} is closed until ${br(until)}. Use a later date, or ask an administrator to reopen the period.`;
}

export function closingRoutes(server: Server, ctx: Ctx): void {
  server.route("PUT", "/api/companies/:id/closing", signedIn(ctx, async (request, user, { id }) => {
    const input = new Reader((await readBody(request)) ?? {});
    const until = input.raw("closedUntil") === null || input.raw("closedUntil") === "" ? null : input.date("closedUntil", "Closed until");
    if (!input.ok) return fail(422, "INVALID_FIELDS", "Check the date.", input.fields);
    const [company] = await ctx.db.query<{ name: string; closed_until: string | null }>("SELECT name, closed_until FROM companies WHERE id = ?", id);
    if (!company) return fail(404, "NOT_FOUND", "Company not found.");
    if (company.closed_until !== until) {
      const reopened = until === null || (company.closed_until !== null && until < company.closed_until);
      await ctx.db.batch([
        ["UPDATE companies SET closed_until = ? WHERE id = ?", until, id],
        audit(user, reopened ? "reopened" : "closed", "companies", id,
          until === null ? `${company.name}: period open (no closing)` : `${company.name}: period closed until ${br(until)}`),
      ]);
    }
    return json({ closedUntil: until });
  }, "admin"));
}
