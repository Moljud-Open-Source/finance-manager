import type { Cron } from "../deps/cron.ts";
import type { Server } from "../deps/server.ts";
import type { User } from "./auth.ts";
import { signedIn } from "./auth.ts";
import { addDays, audit, brl, Reader, today } from "./check.ts";
import type { Ctx } from "./http.ts";
import { APP_NAME, escape, fail, json, ownOrigin, readBody } from "./http.ts";

// Due-date alerts by e-mail. Once a day, at the hour an administrator chooses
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
const SYSTEM: User = { id: "sistema", role: "administrador", can: { read: true, edit: true, approve: true, admin: true }, username: "sistema", email: "sistema (aviso automático)" };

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

/** Whether the key is set. Its value never leaves this file. */
function keyOf(ctx: Ctx): string | null {
  try {
    return ctx.secrets.get(RESEND_KEY).trim() || null;
  } catch {
    return null;
  }
}

const EMAIL = /^[^\s@<>"',;:()[\]\\]+@[^\s@<>"',;:()[\]\\]+\.[a-z]{2,}$/i;

/** "financeiro@empresa.com" or "Moljud Financeiro <financeiro@empresa.com>", or null. */
export function cleanSender(text: string): string | null {
  const named = /^([^<>"\r\n]{1,80}?)\s*<([^<>\s]+)>$/.exec(text);
  if (named) return EMAIL.test(named[2]) ? `${named[1].trim()} <${named[2]}>` : null;
  return EMAIL.test(text) ? text : null;
}

// ---- The e-mail ----

const SECTIONS = [
  ["pagar_vencido", "Contas a pagar vencidas", "pagar"],
  ["pagar_hoje", "Contas a pagar que vencem hoje", "pagar"],
  ["aguardando", "Contas a pagar aguardando aprovação", "pagar"],
  ["pagar_proximos", "A pagar nos próximos dias", "pagar"],
  ["receber_vencido", "A receber em atraso", "receber"],
  ["receber_hoje", "A receber hoje", "receber"],
  ["receber_proximos", "A receber nos próximos dias", "receber"],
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
      WHEN t.kind = 'pagar' AND t.approved_by IS NULL THEN 'aguardando'
      WHEN t.due_date < ? THEN t.kind || '_vencido'
      WHEN t.due_date = ? THEN t.kind || '_hoje'
      ELSE t.kind || '_proximos' END AS section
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
  const late = of("pagar_vencido");
  const parts = [
    late ? `${late} ${late === 1 ? "conta vencida" : "contas vencidas"}` : "",
    of("pagar_hoje") ? `${of("pagar_hoje")} a pagar hoje` : "",
    of("aguardando") ? `${of("aguardando")} aguardando aprovação` : "",
    of("receber_vencido") ? `${of("receber_vencido")} a receber em atraso` : "",
  ].filter(Boolean);
  const subject = `${APP_NAME} · ${br(date)}: ${parts.length ? parts.join(", ") : count ? "vencimentos dos próximos dias" : "nada vencendo"}`;

  const ahead = daysAhead === 1 ? "amanhã" : `os próximos ${daysAhead} dias`;
  const titleOf = (section: Section) => (section.key.endsWith("_proximos") ? section.title.replace("os próximos dias", ahead) : section.title);
  const line = (item: Record<string, any>) =>
    `${br(item.due)}  ${brl(item.cents)}  ${item.description}${item.contact ? ` (${item.contact})` : ""}${companies > 1 ? ` · ${item.company}` : ""}`;

  const text = [
    `${APP_NAME}: avisos de ${br(date)}`,
    "",
    ...(count === 0 ? [`Nada vencido, vencendo hoje ou nos próximos ${daysAhead} dias.`] : sections.flatMap((section) => [
      `${titleOf(section).toUpperCase()}: ${section.count} · ${brl(section.cents)}`,
      ...section.items.map(line),
      ...(section.count > section.items.length ? [`… e mais ${section.count - section.items.length}`] : []),
      "",
    ])),
    ...(appUrl ? [`Abrir o sistema: ${appUrl}/`] : []),
    "",
    "Aviso automático. Um administrador muda quem recebe em Avisos por e-mail.",
  ].join("\n");

  const cell = "padding:6px 8px;border-bottom:1px solid #e6e8ef;font-size:14px;vertical-align:top;text-align:left";
  const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>${escape(subject)}</title></head>
<body style="margin:0;padding:24px;background:#f4f5f9;font-family:Arial,Helvetica,sans-serif;color:#1b1f2a">
<div style="max-width:680px;margin:0 auto;background:#ffffff;border-radius:10px;padding:24px">
<p style="margin:0 0 4px;font-size:12px;letter-spacing:.08em;color:#c2410c;font-weight:bold">${escape(APP_NAME.toUpperCase())}</p>
<h1 style="margin:0 0 16px;font-size:20px">Avisos de ${br(date)}</h1>
${count === 0 ? `<p>Nada vencido, vencendo hoje ou nos próximos ${daysAhead} dias.</p>` : sections.map((section) => `
<h2 style="margin:24px 0 8px;font-size:16px;color:${section.key.endsWith("vencido") ? "#b42318" : "#1b1f2a"}">${escape(titleOf(section))}
<span style="font-weight:normal;color:#6b7183">· ${section.count} · ${escape(brl(section.cents))}</span></h2>
<table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;border-collapse:collapse">
${section.items.map((item) => `<tr><td style="${cell};white-space:nowrap;width:1%">${br(item.due)}</td>
<td style="${cell};width:100%">${escape(item.description)}${item.contact ? `<br><span style="color:#6b7183;font-size:12px">${escape(item.contact)}</span>` : ""}${companies > 1 ? `<br><span style="color:#6b7183;font-size:12px">${escape(item.company)}</span>` : ""}</td>
<td style="${cell};text-align:right;white-space:nowrap;width:1%">${escape(brl(item.cents))}</td></tr>`).join("\n")}
</table>${section.count > section.items.length ? `<p style="margin:6px 0 0;font-size:13px;color:#6b7183">… e mais ${section.count - section.items.length}${appUrl ? ` · <a href="${escape(`${appUrl}/#/${section.view}`)}">ver todas</a>` : ""}</p>` : ""}`).join("\n")}
${appUrl ? `<p style="margin:28px 0 0"><a href="${escape(`${appUrl}/`)}" style="display:inline-block;background:#1b1f2a;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-size:14px">Abrir o ${escape(APP_NAME)}</a></p>` : ""}
<p style="margin:24px 0 0;font-size:12px;color:#6b7183">Aviso automático. Um administrador muda quem recebe em Avisos por e-mail.</p>
</div></body></html>`;
  return { subject, html, text, count };
}

/** Sends through Resend. The answer is a sentence for people, never the key. */
async function deliver(ctx: Ctx, settings: Settings, mail: Mail, idempotencyKey?: string): Promise<{ ok: boolean; message: string }> {
  const key = keyOf(ctx);
  if (!key) return { ok: false, message: `A chave do Resend não está configurada (segredo ${RESEND_KEY}).` };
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
    return { ok: false, message: "Não foi possível falar com o Resend agora. Tente de novo mais tarde." };
  }
  if (response.ok) return { ok: true, message: `Enviado para ${settings.recipients.join(", ")}.` };
  const data = (await response.json().catch(() => null)) as { message?: unknown } | null;
  const detail = typeof data?.message === "string" ? data.message.replace(/\s+/g, " ").slice(0, 300) : "";
  const hint = response.status === 401 || response.status === 403
    ? ` Confira a chave ${RESEND_KEY} e se o domínio do remetente está verificado no Resend.`
    : "";
  return { ok: false, message: `O Resend recusou o envio (${response.status})${detail ? `: ${detail}` : "."}${hint}` };
}

const stamp = (time: number) => new Date(time - 3 * 3600_000).toISOString().slice(0, 16).replace(/(\d+)-(\d+)-(\d+)T/, "$3/$2/$1 às ");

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
    await ctx.db.query("UPDATE email_settings SET last_result = ? WHERE id = 1", `${stamp(time.getTime())}: nada a avisar, nenhum e-mail enviado.`);
    return;
  }
  const result = await deliver(ctx, settings, mail, `aviso-${date}`);
  await ctx.db.batch([
    ["UPDATE email_settings SET last_result = ? WHERE id = 1", `${stamp(time.getTime())}: ${result.message}`],
    audit(SYSTEM, result.ok ? "enviou" : "falhou", "email", "email_settings", `Aviso de vencimentos de ${br(date)} (${mail.count} contas): ${result.message}`),
  ]);
}

export function emailRoutes(server: Server, ctx: Ctx, cron: Cron): void {
  const { db } = ctx;
  cron.schedule("0 * * * *", (time) => dailyAlert(ctx, time));

  const shown = (settings: Settings) => ({
    enabled: settings.enabled,
    sender: settings.sender,
    recipients: settings.recipients,
    hour: settings.hour,
    daysAhead: settings.daysAhead,
    weekdaysOnly: settings.weekdaysOnly,
    lastSent: settings.lastSent,
    lastResult: settings.lastResult,
    keyConfigured: keyOf(ctx) !== null,
  });

  server.route("GET", "/api/email-settings", signedIn(ctx, async () => json(shown(await load(ctx))), "admin"));

  server.route("PUT", "/api/email-settings", signedIn(ctx, async (request, user) => {
    const body = await readBody(request);
    if (!body) return fail(400, "INVALID_BODY", "Envie os dados em JSON.");
    const input = new Reader(body);
    const enabled = input.bool("enabled", false);
    const senderText = input.text("sender", "Remetente", 200).replace(/[\r\n]/g, "");
    const sender = senderText === "" ? "" : cleanSender(senderText);
    if (sender === null) input.fail("sender", "Remetente: use um e-mail, ou Nome <email@dominio.com>.");
    const raw = input.raw("recipients");
    const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\s,;]+/) : [];
    const recipients = [...new Set(list.filter((item): item is string => typeof item === "string").map((item) => item.trim().toLowerCase()).filter(Boolean))];
    const wrong = recipients.filter((item) => !EMAIL.test(item));
    if (wrong.length) input.fail("recipients", `E-mail inválido: ${wrong.slice(0, 3).join(", ")}.`);
    else if (recipients.length > MAX_RECIPIENTS) input.fail("recipients", `Até ${MAX_RECIPIENTS} destinatários.`);
    const hour = input.int("hour", 0, 23, 8, "Escolha uma hora entre 0 e 23.");
    const daysAhead = input.int("daysAhead", 0, 15, 3, "Escolha de 0 a 15 dias.");
    const weekdaysOnly = input.bool("weekdaysOnly", true);
    if (enabled && !sender) input.fail("sender", "Preencha o remetente para ligar os avisos.");
    if (enabled && recipients.length === 0) input.fail("recipients", "Informe ao menos um destinatário para ligar os avisos.");
    if (!input.ok) return fail(422, "INVALID_FIELDS", "Confira os campos.", input.fields);
    await db.batch([
      [`UPDATE email_settings SET enabled = ?, sender = ?, recipients = ?, hour = ?, days_ahead = ?, weekdays_only = ?, app_url = ? WHERE id = 1`,
        enabled ? 1 : 0, sender ?? "", recipients.join("\n"), hour, daysAhead, weekdaysOnly ? 1 : 0, ownOrigin(request, ctx.secrets)],
      audit(user, "alterou", "email", "email_settings",
        `Avisos por e-mail ${enabled ? "ligados" : "desligados"}: às ${hour}h${weekdaysOnly ? " em dias úteis" : " todos os dias"}, ${daysAhead} dias à frente, para ${recipients.length} destinatário(s)`),
    ]);
    return json(shown(await load(ctx)));
  }, "admin"));

  // What today's e-mail would say, as text, without sending it.
  server.route("GET", "/api/email-settings/preview", signedIn(ctx, async () => {
    const settings = await load(ctx);
    const mail = await buildMail(ctx, today(), settings.daysAhead, settings.appUrl);
    return json({ subject: mail.subject, text: mail.text, count: mail.count });
  }, "admin"));

  // Sends today's e-mail now, marked as a test, to the saved recipients.
  server.route("POST", "/api/email-settings/test", signedIn(ctx, async (_request, user) => {
    const settings = await load(ctx);
    if (!settings.sender || settings.recipients.length === 0) return fail(422, "NOT_CONFIGURED", "Salve o remetente e ao menos um destinatário antes de testar.");
    const mail = await buildMail(ctx, today(), settings.daysAhead, settings.appUrl);
    const result = await deliver(ctx, settings, { ...mail, subject: `[Teste] ${mail.subject}` });
    await db.batch([audit(user, result.ok ? "testou" : "falhou", "email", "email_settings", `E-mail de teste: ${result.message}`)]);
    return result.ok ? json({ sent: true, message: result.message }) : fail(502, "EMAIL_FAILED", result.message);
  }, "admin"));
}
