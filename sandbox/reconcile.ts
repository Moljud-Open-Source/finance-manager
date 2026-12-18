import type { SqlParam } from "../deps/databases.ts";
import type { Server } from "../deps/server.ts";
import { signedIn } from "./auth.ts";
import { addDays, audit, brl, MAX_CENTS, Reader, today, validDate } from "./check.ts";
import { closedProblem, closings } from "./closing.ts";
import type { Ctx } from "./http.ts";
import { fail, json, readBody } from "./http.ts";
import { randomId } from "./ids.ts";
import { payStatements, shownTitle, TITLE_SELECT, type TitleRow } from "./titles.ts";

// Bank reconciliation. The statement of an account is imported from an OFX file,
// which every Brazilian bank exports. Each line is then tied to what explains it:
// a bill (paying it if it was still open), a new bill made from the line, or a
// transfer; or it is ignored. Lines already imported are skipped by their bank id.

export type StatementLine = { fitid: string; date: string; amountCents: number; memo: string };

/** The transactions of an OFX file (SGML or XML). Lines that cannot be read are skipped. */
export function parseOfx(text: string): StatementLine[] {
  const out: StatementLine[] = [];
  const blocks = text.split(/<STMTTRN>/i).slice(1);
  blocks.forEach((block, index) => {
    const body = block.split(/<\/STMTTRN>/i)[0];
    const tag = (name: string) => body.match(new RegExp(`<${name}>([^<\\r\\n]*)`, "i"))?.[1]?.trim() ?? "";
    const posted = tag("DTPOSTED").match(/^(\d{4})(\d{2})(\d{2})/);
    let amount = tag("TRNAMT").replace(/\s/g, "");
    if (/,\d{1,2}$/.test(amount)) amount = amount.replaceAll(".", "").replace(",", ".");
    const value = Number(amount);
    if (!posted || amount === "" || !Number.isFinite(value) || value === 0) return;
    const date = `${posted[1]}-${posted[2]}-${posted[3]}`;
    const cents = Math.round(value * 100);
    if (!validDate(date) || Math.abs(cents) > MAX_CENTS) return;
    const memo = (tag("MEMO") || tag("NAME") || "Sem descrição").replace(/&amp;/g, "&").slice(0, 200);
    const fitid = (tag("FITID") || `${date}|${cents}|${memo}|${index}`).slice(0, 120);
    out.push({ fitid, date, amountCents: cents, memo });
  });
  return out;
}

type LineRow = { id: string; account_id: string; fitid: string; date: string; amount_cents: number; memo: string; title_id: string | null; transfer_id: string | null; ignored: number };

function shownLine(row: LineRow) {
  return {
    id: row.id, accountId: row.account_id, date: row.date, amountCents: row.amount_cents, memo: row.memo,
    titleId: row.title_id, transferId: row.transfer_id, ignored: row.ignored === 1,
    status: row.title_id || row.transfer_id ? "conciliado" : row.ignored === 1 ? "ignorado" : "pendente",
  };
}

async function lineOf(ctx: Ctx, id: string): Promise<(LineRow & { company_id: string; account_name: string }) | null> {
  const [row] = await ctx.db.query<LineRow & { company_id: string; account_name: string }>(
    "SELECT bl.*, a.company_id, a.name AS account_name FROM bank_lines bl JOIN accounts a ON a.id = bl.account_id WHERE bl.id = ?", id);
  return row ?? null;
}

const kindOf = (cents: number) => (cents < 0 ? "pagar" : "receber");

export function reconcileRoutes(server: Server, ctx: Ctx): void {
  const { db } = ctx;

  server.route("POST", "/api/accounts/:id/statement", signedIn(ctx, async (request, user, { id }) => {
    const [account] = await db.query("SELECT id, name FROM accounts WHERE id = ?", id);
    if (!account) return fail(404, "NOT_FOUND", "Conta bancária não encontrada.");
    const body = await readBody(request);
    const text = typeof body?.ofx === "string" ? body.ofx : "";
    const lines = parseOfx(text);
    if (lines.length === 0) return fail(422, "INVALID_OFX", "Não encontrei movimentações nesse arquivo. Exporte o extrato do banco no formato OFX (Money/Quicken).");
    if (lines.length > 3000) return fail(422, "TOO_MANY_LINES", "O arquivo tem mais de 3.000 movimentações. Exporte um período menor.");
    const now = Date.now();
    const results = await db.batch([
      ...lines.map((line): [string, ...SqlParam[]] => [
        `INSERT INTO bank_lines (id, account_id, fitid, date, amount_cents, memo, imported_by, imported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (account_id, fitid) DO NOTHING RETURNING id`,
        randomId("bl_"), id, line.fitid, line.date, line.amountCents, line.memo, user.email, now,
      ]),
    ]);
    const imported = results.filter((rows) => rows.length > 0).length;
    if (imported > 0) await db.batch([audit(user, "importou extrato", "accounts", id, `${imported} movimentações em ${account.name}`)]);
    return json({ imported, skipped: lines.length - imported });
  }, "edit"));

  // The lines of an account in a period, each pending one with the bills that may explain it.
  server.route("GET", "/api/accounts/:id/statement", signedIn(ctx, async (request, _user, { id }) => {
    const params = new URL(request.url).searchParams;
    const from = params.get("from") ?? addDays(today(), -60);
    const to = params.get("to") ?? today();
    if (!validDate(from) || !validDate(to)) return fail(400, "INVALID_DATES", "Escolha um período válido.");
    const [account] = await db.query("SELECT id, company_id FROM accounts WHERE id = ?", id);
    if (!account) return fail(404, "NOT_FOUND", "Conta bancária não encontrada.");
    const [lines, candidates, totals] = await db.batch([
      ["SELECT * FROM bank_lines WHERE account_id = ? AND date >= ? AND date <= ? ORDER BY date DESC, id LIMIT 3000", id, from, to],
      // Bills of this company around the period: open ones, and paid ones from this account not tied to a line yet.
      [`${TITLE_SELECT} WHERE t.company_id = ? AND t.canceled = 0 AND (
          (t.paid_date IS NULL AND t.due_date >= ? AND t.due_date <= ?)
          OR (t.account_id = ? AND t.paid_date >= ? AND t.paid_date <= ? AND NOT EXISTS (SELECT 1 FROM bank_lines bl WHERE bl.title_id = t.id)))
        LIMIT 3000`,
        account.company_id, addDays(from, -45), addDays(to, 45), id, addDays(from, -10), addDays(to, 10)],
      ["SELECT COALESCE(SUM(amount_cents), 0) AS cents, COUNT(*) AS n FROM bank_lines WHERE account_id = ? AND date <= ?", id, to],
    ]);
    const now = today();
    const pool = (candidates as TitleRow[]).map((row) => shownTitle(row, now));
    const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
    const out = (lines as unknown as LineRow[]).map((row) => {
      const line = shownLine(row);
      if (line.status !== "pendente") return { ...line, suggestions: [] };
      const kind = kindOf(row.amount_cents);
      const cents = Math.abs(row.amount_cents);
      const suggestions = pool
        .filter((title) => title.kind === kind && (title.status === "pago" ? title.paidCents === cents && days(title.paidDate!, row.date) <= 10 : title.amountCents === cents && days(title.dueDate, row.date) <= 45))
        .sort((a, b) => days(a.paidDate ?? a.dueDate, row.date) - days(b.paidDate ?? b.dueDate, row.date))
        .slice(0, 3);
      return { ...line, suggestions };
    });
    return json({ lines: out, statementBalanceCents: totals[0].cents, count: totals[0].n });
  }));

  // Ties a line to a bill. An open bill is paid with the line's date, amount and account.
  server.route("POST", "/api/bank-lines/:id/match", signedIn(ctx, async (request, user, { id }) => {
    const input = new Reader((await readBody(request)) ?? {});
    const titleId = input.id("titleId", "Conta");
    if (!input.ok || !titleId) return fail(422, "INVALID_FIELDS", "Escolha a conta.", input.fields);
    const line = await lineOf(ctx, id);
    if (!line) return fail(404, "NOT_FOUND", "Movimentação não encontrada.");
    if (line.title_id || line.transfer_id) return fail(409, "ALREADY_MATCHED", "Esta movimentação já está conciliada.");
    const [title] = await db.query<TitleRow>(`${TITLE_SELECT} WHERE t.id = ?`, titleId);
    if (!title) return fail(404, "NOT_FOUND", "Conta não encontrada.");
    if (title.kind !== kindOf(line.amount_cents)) return fail(409, "WRONG_KIND", line.amount_cents < 0 ? "Uma saída do extrato só concilia com uma conta a pagar." : "Uma entrada do extrato só concilia com uma conta a receber.");
    if (title.company_id !== line.company_id) return fail(409, "WRONG_COMPANY", "Essa conta é de outra empresa.");
    if (title.canceled === 1) return fail(409, "CANCELED", "Essa conta está cancelada.");
    const closed = title.paid_date ? null : closedProblem(await closings(ctx), line.company_id, line.date);
    if (closed) return fail(409, "PERIOD_CLOSED", closed);
    const statements: [string, ...SqlParam[]][] = [];
    if (title.paid_date) {
      if (title.account_id !== line.account_id) return fail(409, "OTHER_ACCOUNT", `Essa conta foi paga por outra conta bancária (${title.account_name}).`);
    } else {
      if (title.kind === "pagar" && !title.approved_by) {
        // The money already left the bank: the statement is the approval evidence, recorded as such.
        statements.push(["UPDATE titles SET approved_by = ?, approved_at = ? WHERE id = ?", user.email, Date.now(), title.id]);
      }
      statements.push(...payStatements(user, title, line.date, line.account_id, line.account_name, Math.abs(line.amount_cents)));
    }
    statements.push(["UPDATE bank_lines SET title_id = ?, ignored = 0 WHERE id = ?", title.id, id]);
    statements.push(audit(user, "conciliou", "titles", title.id, `extrato de ${line.date.split("-").reverse().join("/")}: ${line.memo} (${brl(line.amount_cents)})`));
    await db.batch(statements);
    return json({ ok: true });
  }, "edit"));

  // Makes a new bill, already paid, from a line that nothing explains (bank fees, a PIX received...).
  server.route("POST", "/api/bank-lines/:id/create", signedIn(ctx, async (request, user, { id }) => {
    const input = new Reader((await readBody(request)) ?? {});
    const categoryId = input.id("categoryId", "Categoria");
    const contactId = input.id("contactId", "Contato", true);
    const costCenterId = input.id("costCenterId", "Centro de custo", true);
    const description = input.text("description", "Descrição", 200);
    if (!input.ok) return fail(422, "INVALID_FIELDS", "Confira os campos.", input.fields);
    const line = await lineOf(ctx, id);
    if (!line) return fail(404, "NOT_FOUND", "Movimentação não encontrada.");
    if (line.title_id || line.transfer_id) return fail(409, "ALREADY_MATCHED", "Esta movimentação já está conciliada.");
    const closed = closedProblem(await closings(ctx), line.company_id, line.date);
    if (closed) return fail(409, "PERIOD_CLOSED", closed);
    const kind = kindOf(line.amount_cents);
    const [[category], [center], [contact]] = await db.batch([
      ["SELECT kind FROM categories WHERE id = ?", categoryId],
      ["SELECT id FROM cost_centers WHERE id = ?", costCenterId ?? ""],
      ["SELECT id FROM contacts WHERE id = ?", contactId ?? ""],
    ]);
    if (!category || category.kind !== kind) return fail(422, "INVALID_FIELDS", "Confira os campos.", { categoryId: kind === "pagar" ? "Escolha uma categoria de despesa." : "Escolha uma categoria de receita." });
    if (costCenterId && !center) return fail(422, "INVALID_FIELDS", "Confira os campos.", { costCenterId: "Esse centro de custo não existe." });
    if (contactId && !contact) return fail(422, "INVALID_FIELDS", "Confira os campos.", { contactId: "Esse contato não existe." });
    const titleId = randomId("t_");
    const cents = Math.abs(line.amount_cents);
    const now = Date.now();
    const name = description || line.memo;
    await db.batch([
      [`INSERT INTO titles (id, kind, company_id, contact_id, category_id, description, document, notes, amount_cents, issue_date, due_date,
          approved_by, approved_at, created_by, created_at, updated_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        titleId, kind, line.company_id, contactId, categoryId, name, `Criada a partir do extrato: ${line.memo}`, cents, line.date, line.date,
        kind === "pagar" ? user.email : null, kind === "pagar" ? now : null, user.email, now, user.email, now],
      ...(costCenterId ? [["INSERT INTO allocations (title_id, cost_center_id, share) VALUES (?, ?, 10000)", titleId, costCenterId] as [string, ...SqlParam[]]] : []),
      audit(user, "criou", "titles", titleId, `a partir do extrato: ${name} (${brl(cents)})`),
      ...payStatements(user, { id: titleId, kind, description: name, amount_cents: cents }, line.date, line.account_id, line.account_name, cents),
      ["UPDATE bank_lines SET title_id = ?, ignored = 0 WHERE id = ?", titleId, id],
    ]);
    return json({ titleId }, 201);
  }, "edit"));

  // Ties a line to a transfer between accounts, making one when none is given.
  server.route("POST", "/api/bank-lines/:id/transfer", signedIn(ctx, async (request, user, { id }) => {
    const input = new Reader((await readBody(request)) ?? {});
    const other = input.id("otherAccountId", "Outra conta");
    if (!input.ok) return fail(422, "INVALID_FIELDS", "Escolha a outra conta.", input.fields);
    const line = await lineOf(ctx, id);
    if (!line) return fail(404, "NOT_FOUND", "Movimentação não encontrada.");
    if (line.title_id || line.transfer_id) return fail(409, "ALREADY_MATCHED", "Esta movimentação já está conciliada.");
    const [account] = await db.query("SELECT id, name, company_id FROM accounts WHERE id = ? AND active = 1", other);
    if (!account || other === line.account_id) return fail(422, "INVALID_FIELDS", "Escolha outra conta ativa.", { otherAccountId: "Escolha outra conta ativa." });
    const map = await closings(ctx);
    const closed = closedProblem(map, line.company_id, line.date) ?? closedProblem(map, account.company_id as string, line.date);
    if (closed) return fail(409, "PERIOD_CLOSED", closed);
    const cents = Math.abs(line.amount_cents);
    const [source, target] = line.amount_cents < 0 ? [line.account_id, other] : [other, line.account_id];
    // A transfer already registered with the same accounts, amount and date is reused.
    const [existing] = await db.query("SELECT id FROM transfers WHERE from_account_id = ? AND to_account_id = ? AND amount_cents = ? AND date = ?", source, target, cents, line.date);
    const transferId = (existing?.id as string | undefined) ?? randomId("tr_");
    await db.batch([
      ...(existing ? [] : [[
        "INSERT INTO transfers (id, from_account_id, to_account_id, amount_cents, date, description, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        transferId, source, target, cents, line.date, line.memo, user.email, Date.now(),
      ] as [string, ...SqlParam[]]]),
      ["UPDATE bank_lines SET transfer_id = ?, ignored = 0 WHERE id = ?", transferId, id],
      audit(user, "conciliou", "transfers", transferId, `transferência de ${brl(cents)} (${line.memo})`),
    ]);
    return json({ transferId });
  }, "edit"));

  server.route("POST", "/api/bank-lines/:id/ignore", signedIn(ctx, async (request, user, { id }) => {
    const ignored = new Reader((await readBody(request)) ?? {}).bool("ignored", true);
    const line = await lineOf(ctx, id);
    if (!line) return fail(404, "NOT_FOUND", "Movimentação não encontrada.");
    await db.batch([
      ["UPDATE bank_lines SET ignored = ?, title_id = NULL, transfer_id = NULL WHERE id = ?", ignored, id],
      audit(user, ignored ? "ignorou" : "desfez a conciliação", "bank_lines", id, `${line.memo} (${brl(line.amount_cents)})`),
    ]);
    return json({ ok: true });
  }, "edit"));
}
