import type { Cron } from "../deps/cron.ts";
import type { Server } from "../deps/server.ts";
import type { User } from "./auth.ts";
import { signedIn } from "./auth.ts";
import { addDays, audit, brl, Reader, today } from "./check.ts";
import type { Ctx } from "./http.ts";
import { escape, fail, json, ownOrigin, readBody } from "./http.ts";
import { readKey } from "./keys.ts";
import { LABEL } from "./label.ts";

// Due-date alerts by e-mail. Once a day, at the chosen hour
// (Brasília time), the app writes one e-mail with what needs attention: bills to
// pay that are late or due today, bills waiting for approval, what is due in the
// next days, and money to receive that is late. It is sent through Resend
// (resend.com), with the key kept in the secret RESEND_API_KEY. A day with nothing
// to report sends nothing.

export const RESEND_KEY = "RESEND_API_KEY";
const RESEND_URL = "https://api.resend.com/emails";
const MAX_RECIPIENTS = 20;
const PER_SECTION = 10;

/** Who signs the history for what the app does by itself. */
const SYSTEM: User = { id: "system", admin: true, can: { read: true, edit: true }, username: "system", email: "system (automatic alert)" };

type Settings = {
  enabled: boolean;
  sender: string;
  recipients: string[];
  hour: number;
  daysAhead: number;
  weekdaysOnly: boolean;
  appUrl: string;
  lastSent: string | null;
  lastResult: string;
};

async function load(ctx: Ctx): Promise<Settings> {
  const [row] = await ctx.db.query<Record<string, any>>("SELECT * FROM email_settings WHERE id = 1");
  return {
    enabled: row.enabled === 1,
    sender: row.sender,
    recipients: (row.recipients as string).split("\n").filter(Boolean),
    hour: row.hour,
    daysAhead: row.days_ahead,
    weekdaysOnly: row.weekdays_only === 1,
    appUrl: row.app_url,
    lastSent: row.last_sent,
    lastResult: row.last_result,
  };
}

/** The Resend key: the secret when it is set, else the key typed in the app. Null when there is none. */
async function keyOf(ctx: Ctx): Promise<string | null> {
  try {
    const secret = ctx.secrets.get(RESEND_KEY).trim();
    if (secret) return secret;
  } catch {
    // Not set as a secret: it may have been typed in the app.
  }
  return readKey(ctx, "resend");
}

const EMAIL = /^[^\s@<>"',;:()[\]\\]+@[^\s@<>"',;:()[\]\\]+\.[a-z]{2,}$/i;

/** "finance@company.com" or "Finance Manager <finance@company.com>", or null. */
export function cleanSender(text: string): string | null {
  const named = /^([^<>"\r\n]{1,80}?)\s*<([^<>\s]+)>$/.exec(text);
  if (named) return EMAIL.test(named[2]) ? `${named[1].trim()} <${named[2]}>` : null;
  return EMAIL.test(text) ? text : null;
}

// ---- The e-mail ----

// [key, title, screen]. The key is the bill's kind and when it is due, as the query below builds it.
const SECTIONS = [
  ["payable_overdue", "Overdue bills to pay", "payables"],
  ["payable_today", "Bills to pay due today", "payables"],
  ["awaiting", "Bills to pay awaiting approval", "payables"],
  ["payable_upcoming", "To pay in the next days", "payables"],
  ["receivable_overdue", "Overdue to receive", "receivables"],
  ["receivable_today", "To receive today", "receivables"],
  ["receivable_upcoming", "To receive in the next days", "receivables"],
] as const;

type Section = { key: string; title: string; view: string; count: number; cents: number; items: Record<string, any>[] };
export type Mail = { subject: string; html: string; text: string; count: number };

const br = (date: string) => date.split("-").reverse().join("/");

/** What the e-mail of `date` says: every open bill due up to `daysAhead` days later. */
export async function buildMail(ctx: Ctx, date: string, daysAhead: number, appUrl: string): Promise<Mail> {
  const until = addDays(date, daysAhead);
  // A bill to pay nobody approved yet goes to its own section, whatever its date.
  const open = `WITH open AS (
    SELECT t.*, CASE
      WHEN t.kind = 'payable' AND t.approved_by IS NULL THEN 'awaiting'
      WHEN t.due_date < ? THEN t.kind || '_overdue'
      WHEN t.due_date = ? THEN t.kind || '_today'
      ELSE t.kind || '_upcoming' END AS section
    FROM titles t WHERE t.paid_date IS NULL AND t.canceled = 0 AND t.due_date <= ?)`;
  const [totals, rows] = await ctx.db.batch([
    [`${open} SELECT section, COUNT(*) AS n, SUM(amount_cents) AS cents FROM open GROUP BY section`, date, date, until],
    [`${open}, ranked AS (SELECT o.*, ROW_NUMBER() OVER (PARTITION BY section ORDER BY due_date, amount_cents DESC) AS rn FROM open o)
      SELECT r.section, r.description, r.due_date AS due, r.amount_cents AS cents, co.name AS company, ct.name AS contact
      FROM ranked r JOIN companies co ON co.id = r.company_id LEFT JOIN contacts ct ON ct.id = r.contact_id
      WHERE r.rn <= ? ORDER BY r.section, r.rn`, date, date, until, PER_SECTION],
  ]);
  const sections: Section[] = SECTIONS.map(([key, title, view]) => {
    const total = totals.find((row) => row.section === key);
    return { key, title, view, count: (total?.n as number) ?? 0, cents: (total?.cents as number) ?? 0, items: rows.filter((row) => row.section === key) };
  }).filter((section) => section.count > 0);
  const companies = new Set(rows.map((row) => row.company)).size;
  const count = sections.reduce((sum, section) => sum + section.count, 0);

  const of = (key: string) => sections.find((section) => section.key === key)?.count ?? 0;
  const late = of("payable_overdue");
  const parts = [
    late ? `${late} ${late === 1 ? "overdue bill" : "overdue bills"}` : "",
    of("payable_today") ? `${of("payable_today")} to pay today` : "",
    of("awaiting") ? `${of("awaiting")} awaiting approval` : "",
    of("receivable_overdue") ? `${of("receivable_overdue")} overdue to receive` : "",
  ].filter(Boolean);
  const subject = `${LABEL.name} · ${br(date)}: ${parts.length ? parts.join(", ") : count ? "due in the next days" : "nothing due"}`;

  const ahead = daysAhead === 1 ? "tomorrow" : `the next ${daysAhead} days`;
  const titleOf = (section: Section) => (section.key.endsWith("_upcoming") ? section.title.replace("the next days", ahead) : section.title);
  const line = (item: Record<string, any>) =>
    `${br(item.due)}  ${brl(item.cents)}  ${item.description}${item.contact ? ` (${item.contact})` : ""}${companies > 1 ? ` · ${item.company}` : ""}`;

  const text = [
    `${LABEL.name}: alerts for ${br(date)}`,
    "",
    ...(count === 0 ? [`Nothing overdue, due today or in the next ${daysAhead} days.`] : sections.flatMap((section) => [
      `${titleOf(section).toUpperCase()}: ${section.count} · ${brl(section.cents)}`,
      ...section.items.map(line),
      ...(section.count > section.items.length ? [`… and ${section.count - section.items.length} more`] : []),
      "",
    ])),
    ...(appUrl ? [`Open the app: ${appUrl}/`] : []),
    "",
    "Automatic alert. Who receives it is set in E-mail alerts.",
  ].join("\n");

  const cell = "padding:6px 8px;border-bottom:1px solid #e6e8ef;font-size:14px;vertical-align:top;text-align:left";
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${escape(subject)}</title></head>
<body style="margin:0;padding:24px;background:#f4f5f9;font-family:Arial,Helvetica,sans-serif;color:#1b1f2a">
<div style="max-width:680px;margin:0 auto;background:#ffffff;border-radius:10px;padding:24px">
<p style="margin:0 0 4px;font-size:12px;letter-spacing:.08em;color:#c2410c;font-weight:bold">${escape(LABEL.name.toUpperCase())}</p>
<h1 style="margin:0 0 16px;font-size:20px">Alerts for ${br(date)}</h1>
${count === 0 ? `<p>Nothing overdue, due today or in the next ${daysAhead} days.</p>` : sections.map((section) => `
<h2 style="margin:24px 0 8px;font-size:16px;color:${section.key.endsWith("overdue") ? "#b42318" : "#1b1f2a"}">${escape(titleOf(section))}
<span style="font-weight:normal;color:#6b7183">· ${section.count} · ${escape(brl(section.cents))}</span></h2>
<table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;border-collapse:collapse">
${section.items.map((item) => `<tr><td style="${cell};white-space:nowrap;width:1%">${br(item.due)}</td>
<td style="${cell};width:100%">${escape(item.description)}${item.contact ? `<br><span style="color:#6b7183;font-size:12px">${escape(item.contact)}</span>` : ""}${companies > 1 ? `<br><span style="color:#6b7183;font-size:12px">${escape(item.company)}</span>` : ""}</td>
<td style="${cell};text-align:right;white-space:nowrap;width:1%">${escape(brl(item.cents))}</td></tr>`).join("\n")}
</table>${section.count > section.items.length ? `<p style="margin:6px 0 0;font-size:13px;color:#6b7183">… and ${section.count - section.items.length} more${appUrl ? ` · <a href="${escape(`${appUrl}/#/${section.view}`)}">see all</a>` : ""}</p>` : ""}`).join("\n")}
${appUrl ? `<p style="margin:28px 0 0"><a href="${escape(`${appUrl}/`)}" style="display:inline-block;background:#1b1f2a;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-size:14px">Open ${escape(LABEL.name)}</a></p>` : ""}
<p style="margin:24px 0 0;font-size:12px;color:#6b7183">Automatic alert. Who receives it is set in E-mail alerts.</p>
</div></body></html>`;
  return { subject, html, text, count };
}

/** Sends through Resend. The answer is a sentence for people, never the key. */
async function deliver(ctx: Ctx, settings: Settings, mail: Mail, idempotencyKey?: string): Promise<{ ok: boolean; message: string }> {
  const key = await keyOf(ctx);
  if (!key) return { ok: false, message: `The Resend key is not set (secret ${RESEND_KEY}).` };
  const headers: Record<string, string> = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  let response: Response;
  try {
    response = await ctx.http.fetch(RESEND_URL, {
      method: "POST",
      headers,
      body: JSON.stringify({ from: settings.sender, to: settings.recipients, subject: mail.subject, html: mail.html, text: mail.text }),
    });
  } catch {
    return { ok: false, message: "Could not reach Resend right now. Try again later." };
  }
  if (response.ok) return { ok: true, message: `Sent to ${settings.recipients.join(", ")}.` };
  const data = (await response.json().catch(() => null)) as { message?: unknown } | null;
  const detail = typeof data?.message === "string" ? data.message.replace(/\s+/g, " ").slice(0, 300) : "";
  const hint = response.status === 401 || response.status === 403
    ? ` Check the key ${RESEND_KEY} and whether the sender's domain is verified in Resend.`
    : "";
  return { ok: false, message: `Resend refused to send it (${response.status})${detail ? `: ${detail}` : "."}${hint}` };
}

/** Sends a plain text to the sender and recipients of the e-mail alerts: the CFO agent's briefing. */
export async function sendToAlertList(ctx: Ctx, subject: string, text: string, idempotencyKey?: string): Promise<{ ok: boolean; message: string }> {
  const settings = await load(ctx);
  if (!settings.sender || settings.recipients.length === 0) return { ok: false, message: "Set the sender and the recipients in E-mail alerts first." };
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f5f5f7;font-family:Arial,Helvetica,sans-serif;color:#1b1f2a">
<div style="max-width:640px;margin:0 auto;background:#ffffff;border-radius:8px;padding:24px">
<p style="margin:0 0 4px;font-size:12px;letter-spacing:.08em;color:#c2410c;font-weight:bold">${escape(LABEL.name.toUpperCase())}</p>
<h1 style="margin:0 0 16px;font-size:20px">${escape(subject)}</h1>
<div style="white-space:pre-wrap;font-size:14px;line-height:1.6">${escape(text)}</div>
${settings.appUrl ? `<p style="margin:28px 0 0"><a href="${escape(`${settings.appUrl}/#/agent`)}" style="display:inline-block;background:#1b1f2a;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-size:14px">Open ${escape(LABEL.name)}</a></p>` : ""}
<p style="margin:24px 0 0;font-size:12px;color:#6b7183">Written by the CFO agent. Who receives it is set in E-mail alerts.</p>
</div></body></html>`;
  return deliver(ctx, settings, { subject, html, text, count: 0 }, idempotencyKey);
}

const stamp = (time: number) => new Date(time - 3 * 3600_000).toISOString().slice(0, 16).replace(/(\d+)-(\d+)-(\d+)T/, "$3/$2/$1 at ");

/** The hourly job: sends the day's e-mail once, at the chosen hour. */
export async function dailyAlert(ctx: Ctx, time: Date): Promise<void> {
  const settings = await load(ctx);
  const local = new Date(time.getTime() - 3 * 3600_000);
  if (!settings.enabled || settings.recipients.length === 0 || !settings.sender) return;
  if (local.getUTCHours() !== settings.hour) return;
  if (settings.weekdaysOnly && (local.getUTCDay() === 0 || local.getUTCDay() === 6)) return;
  const date = today(time.getTime());
  // Claim the day first: a second run on the same day does nothing.
  const claimed = await ctx.db.query("UPDATE email_settings SET last_sent = ? WHERE id = 1 AND (last_sent IS NULL OR last_sent <> ?) RETURNING id", date, date);
  if (claimed.length === 0) return;
  const mail = await buildMail(ctx, date, settings.daysAhead, settings.appUrl);
  if (mail.count === 0) {
    await ctx.db.query("UPDATE email_settings SET last_result = ? WHERE id = 1", `${stamp(time.getTime())}: nothing to report, no e-mail sent.`);
    return;
  }
  const result = await deliver(ctx, settings, mail, `alert-${date}`);
  await ctx.db.batch([
    ["UPDATE email_settings SET last_result = ? WHERE id = 1", `${stamp(time.getTime())}: ${result.message}`],
    audit(SYSTEM, result.ok ? "sent" : "failed", "email", "email_settings", `Due-date alert for ${br(date)} (${mail.count} bills): ${result.message}`),
  ]);
}

export function emailRoutes(server: Server, ctx: Ctx, cron: Cron): void {
  const { db } = ctx;
  cron.schedule("0 * * * *", (time) => dailyAlert(ctx, time));

  const shown = async (settings: Settings) => ({
    enabled: settings.enabled,
    sender: settings.sender,
    recipients: settings.recipients,
    hour: settings.hour,
    daysAhead: settings.daysAhead,
    weekdaysOnly: settings.weekdaysOnly,
    lastSent: settings.lastSent,
    lastResult: settings.lastResult,
    keyConfigured: (await keyOf(ctx)) !== null,
  });

  server.route("GET", "/api/email-settings", signedIn(ctx, async () => json(await shown(await load(ctx)))));

  server.route("PUT", "/api/email-settings", signedIn(ctx, async (request, user) => {
    const body = await readBody(request);
    if (!body) return fail(400, "INVALID_BODY", "Send the data as JSON.");
    const input = new Reader(body);
    const enabled = input.bool("enabled", false);
    const senderText = input.text("sender", "Sender", 200).replace(/[\r\n]/g, "");
    const sender = senderText === "" ? "" : cleanSender(senderText);
    if (sender === null) input.fail("sender", "Sender: use an e-mail address, or Name <email@domain.com>.");
    const raw = input.raw("recipients");
    const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\s,;]+/) : [];
    const recipients = [...new Set(list.filter((item): item is string => typeof item === "string").map((item) => item.trim().toLowerCase()).filter(Boolean))];
    const wrong = recipients.filter((item) => !EMAIL.test(item));
    if (wrong.length) input.fail("recipients", `Invalid e-mail: ${wrong.slice(0, 3).join(", ")}.`);
    else if (recipients.length > MAX_RECIPIENTS) input.fail("recipients", `Up to ${MAX_RECIPIENTS} recipients.`);
    const hour = input.int("hour", 0, 23, 8, "Choose an hour between 0 and 23.");
    const daysAhead = input.int("daysAhead", 0, 15, 3, "Choose from 0 to 15 days.");
    const weekdaysOnly = input.bool("weekdaysOnly", true);
    if (enabled && !sender) input.fail("sender", "Fill in the sender to turn the alerts on.");
    if (enabled && recipients.length === 0) input.fail("recipients", "Enter at least one recipient to turn the alerts on.");
    if (!input.ok) return fail(422, "INVALID_FIELDS", "Check the fields.", input.fields);
    await db.batch([
      [`UPDATE email_settings SET enabled = ?, sender = ?, recipients = ?, hour = ?, days_ahead = ?, weekdays_only = ?, app_url = ? WHERE id = 1`,
        enabled ? 1 : 0, sender ?? "", recipients.join("\n"), hour, daysAhead, weekdaysOnly ? 1 : 0, ownOrigin(request, ctx.secrets)],
      audit(user, "changed", "email", "email_settings",
        `E-mail alerts ${enabled ? "on" : "off"}: at ${hour}:00${weekdaysOnly ? " on weekdays" : " every day"}, ${daysAhead} days ahead, to ${recipients.length} recipient(s)`),
    ]);
    return json(await shown(await load(ctx)));
  }, "edit"));

  // What today's e-mail would say, as text, without sending it.
  server.route("GET", "/api/email-settings/preview", signedIn(ctx, async () => {
    const settings = await load(ctx);
    const mail = await buildMail(ctx, today(), settings.daysAhead, settings.appUrl);
    return json({ subject: mail.subject, text: mail.text, count: mail.count });
  }));

  // Sends today's e-mail now, marked as a test, to the saved recipients.
  server.route("POST", "/api/email-settings/test", signedIn(ctx, async (_request, user) => {
    const settings = await load(ctx);
    if (!settings.sender || settings.recipients.length === 0) return fail(422, "NOT_CONFIGURED", "Save the sender and at least one recipient before testing.");
    const mail = await buildMail(ctx, today(), settings.daysAhead, settings.appUrl);
    const result = await deliver(ctx, settings, { ...mail, subject: `[Test] ${mail.subject}` });
    await db.batch([audit(user, result.ok ? "tested" : "failed", "email", "email_settings", `Test e-mail: ${result.message}`)]);
    return result.ok ? json({ sent: true, message: result.message }) : fail(502, "EMAIL_FAILED", result.message);
  }, "edit"));
}
