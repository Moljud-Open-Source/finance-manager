import type { Deps } from "../deps/index.ts";
import { attachmentRoutes } from "./attachments.ts";
import { authRoutes } from "./auth.ts";
import { closingRoutes } from "./closing.ts";
import { demoRoutes } from "./demo.ts";
import { agentRoutes } from "./agent.ts";
import { emailRoutes } from "./email.ts";
import { keyRoutes } from "./keys.ts";
import { openDb } from "./db.ts";
import type { Ctx } from "./http.ts";
import { fail } from "./http.ts";
import { integrationRoutes } from "./integration.ts";
import { importRoutes } from "./import.ts";
import { payrollRoutes } from "./payroll.ts";
import { pageRoutes } from "./pages.ts";
import { planningRoutes } from "./planning.ts";
import { reconcileRoutes } from "./reconcile.ts";
import { registryRoutes } from "./registry.ts";
import { reportRoutes } from "./reports.ts";
import { scenarioRoutes } from "./scenarios.ts";
import { titleRoutes } from "./titles.ts";

/**
 * Finance Manager: the finances of a company, or of a group of companies (one per CNPJ).
 *
 * It keeps no users of its own. People sign in at Chancela, the organization's user
 * directory. Its administrators may do everything here; everyone else only what this
 * app's props in Chancela give them: `readAll` and `writeAll`. How to set it up is in the README.
 *
 *   chancela.ts     the only file that talks to Chancela
 *   auth.ts         who is making a request (cookie or API token) and what they may do
 *   db.ts           the schema and the starting chart of categories
 *   registry.ts     companies, bank accounts, categories, cost centers, contacts
 *   titles.ts       bills to pay and to receive: approval, payment (partial, with interest
 *                   or discount), cancellation, history
 *   attachments.ts  files attached to a bill (boleto, invoice, receipt)
 *   import.ts       bills imported from a spreadsheet
 *   closing.ts      month closing: nothing up to the closing date may change
 *   reconcile.ts    bank statements (OFX) and reconciliation
 *   reports.ts      dashboard, cash flow, income statement, cost centers, transfers
 *   planning.ts     overdue receivables (aging) and budget
 *   scenarios.ts    break-even point and the projection in three scenarios
 *   payroll.ts      employees and what their 13th salary, vacation and termination cost each month
 *   integration.ts  customers and sales sent by the platform that sells
 *   email.ts        the daily e-mail with due dates, sent through Resend
 *   keys.ts         keys of outside services typed in the app, kept encrypted
 *   agent.ts        the CFO agent: a briefing on the company written by Claude
 *   demo.ts         example data, loaded and removed with one button
 *   pages.ts        HTML with security headers; `/` is also the sign-in
 *   label.ts        the brand, read from public/label/
 */
export default function main({ server, databases, secrets, http, cron }: Deps) {
  const ctx: Ctx = { db: openDb(databases), secrets, http };
  authRoutes(server, ctx);
  closingRoutes(server, ctx);
  registryRoutes(server, ctx);
  // Fixed paths before "/api/titles/:id", since the first match wins.
  importRoutes(server, ctx);
  attachmentRoutes(server, ctx);
  titleRoutes(server, ctx);
  reconcileRoutes(server, ctx);
  reportRoutes(server, ctx);
  planningRoutes(server, ctx);
  scenarioRoutes(server, ctx);
  emailRoutes(server, ctx, cron);
  keyRoutes(server, ctx);
  agentRoutes(server, ctx, cron);
  integrationRoutes(server, ctx);
  payrollRoutes(server, ctx);
  demoRoutes(server, ctx);
  pageRoutes(server, ctx);
  server.route("*", "/api/*", () => fail(404, "NOT_FOUND", "Route not found."));
}
