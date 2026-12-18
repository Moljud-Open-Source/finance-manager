import type { SqlParam } from "../deps/databases.ts";
import type { Server } from "../deps/server.ts";
import { signedIn } from "./auth.ts";
import { audit } from "./check.ts";
import type { Ctx } from "./http.ts";
import { empty, fail, iso, json } from "./http.ts";
import { randomId } from "./ids.ts";

// Files attached to a bill: the boleto, the invoice (PDF or XML), the receipt, a photo.
// They live in the database, in pieces of 1 MB, so the app needs no other storage
// set up. The upload is the file itself as the request body, with its name in
// `?name=`. What kind of file it is comes from its first bytes, never from what the
// browser says: only PDFs and images open in the browser; anything else downloads.

export const MAX_FILE = 5 * 1024 * 1024;
const PART = 1024 * 1024;
const MAX_PER_TITLE = 20;

/** The type of a file from its first bytes; null when it is none of those shown in the browser. */
function sniff(bytes: Uint8Array): string | null {
  const starts = (...values: number[]) => values.every((value, index) => bytes[index] === value);
  if (starts(0x25, 0x50, 0x44, 0x46)) return "application/pdf"; // %PDF
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return null;
}

function cleanName(text: string | null): string {
  // oxlint-disable-next-line no-control-regex -- removing control characters on purpose
  const clean = (text ?? "").replace(/[\u0000-\u001f\u007f/\\]/g, "").trim().slice(0, 120);
  return clean || "arquivo";
}

type AttachmentRow = { id: string; title_id: string; name: string; content_type: string; size: number; created_by: string; created_at: number };

const shown = (row: AttachmentRow) => ({
  id: row.id, name: row.name, contentType: row.content_type, size: row.size, createdBy: row.created_by, createdAt: iso(row.created_at),
});

/** The statements that remove every file of the bills matched by `where` (a condition on titles, as `t`). */
export function deleteAttachmentsOf(where: string, ...params: SqlParam[]): [string, ...SqlParam[]][] {
  return [
    [`DELETE FROM attachment_parts WHERE attachment_id IN (SELECT f.id FROM attachments f JOIN titles t ON t.id = f.title_id WHERE ${where})`, ...params],
    [`DELETE FROM attachments WHERE title_id IN (SELECT t.id FROM titles t WHERE ${where})`, ...params],
  ];
}

export function attachmentRoutes(server: Server, ctx: Ctx): void {
  const { db } = ctx;

  server.route("GET", "/api/titles/:id/attachments", signedIn(ctx, async (_request, _user, { id }) => {
    const rows = await db.query<AttachmentRow>("SELECT * FROM attachments WHERE title_id = ? ORDER BY created_at", id);
    return json({ items: rows.map(shown) });
  }));

  server.route("POST", "/api/titles/:id/attachments", signedIn(ctx, async (request, user, { id }) => {
    const declared = Number(request.headers.get("Content-Length") ?? "0");
    if (declared > MAX_FILE) return fail(413, "TOO_LARGE", "O arquivo passa de 5 MB. Envie um PDF ou uma foto menor.");
    const [title] = await db.query<{ description: string; n: number }>(
      "SELECT t.description, (SELECT COUNT(*) FROM attachments f WHERE f.title_id = t.id) AS n FROM titles t WHERE t.id = ?", id);
    if (!title) return fail(404, "NOT_FOUND", "Conta não encontrada. Ela pode ter sido excluída.");
    if (title.n >= MAX_PER_TITLE) return fail(409, "TOO_MANY", `Uma conta guarda até ${MAX_PER_TITLE} arquivos. Remova algum antes de anexar outro.`);
    const body = await request.arrayBuffer().catch(() => null);
    if (!body || body.byteLength === 0) return fail(400, "EMPTY_FILE", "O arquivo está vazio.");
    if (body.byteLength > MAX_FILE) return fail(413, "TOO_LARGE", "O arquivo passa de 5 MB. Envie um PDF ou uma foto menor.");

    const name = cleanName(new URL(request.url).searchParams.get("name"));
    const type = sniff(new Uint8Array(body, 0, Math.min(16, body.byteLength))) ?? "application/octet-stream";
    const fileId = randomId("f_");
    const statements: [string, ...SqlParam[]][] = [
      ["INSERT INTO attachments (id, title_id, name, content_type, size, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        fileId, id, name, type, body.byteLength, user.email, Date.now()],
    ];
    for (let start = 0, part = 0; start < body.byteLength; start += PART, part++) {
      statements.push(["INSERT INTO attachment_parts (attachment_id, part, data) VALUES (?, ?, ?)", fileId, part, body.slice(start, start + PART)]);
    }
    statements.push(audit(user, "anexou", "titles", id, `o arquivo "${name}" (${Math.ceil(body.byteLength / 1024)} KB)`));
    await db.batch(statements);
    const [row] = await db.query<AttachmentRow>("SELECT * FROM attachments WHERE id = ?", fileId);
    return json({ item: shown(row) }, 201);
  }, "edit"));

  // The file. PDFs and images open in the browser; anything else, or ?download=1, downloads.
  server.route("GET", "/api/attachments/:id", signedIn(ctx, async (request, _user, { id }) => {
    const [row] = await db.query<AttachmentRow>("SELECT * FROM attachments WHERE id = ?", id);
    if (!row) return fail(404, "NOT_FOUND", "Arquivo não encontrado. Ele pode ter sido removido.");
    const parts = await db.query<{ data: ArrayBuffer }>("SELECT data FROM attachment_parts WHERE attachment_id = ? ORDER BY part", id);
    const viewable = row.content_type !== "application/octet-stream" && new URL(request.url).searchParams.get("download") !== "1";
    const ascii = row.name.replace(/[^\x20-\x7e]|["\\;]/g, "_");
    const headers = new Headers({
      "Content-Type": row.content_type,
      "Content-Disposition": `${viewable ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    // A PDF needs the browser's viewer, which a sandbox would block; images and downloads get none of the page's powers.
    if (row.content_type !== "application/pdf") headers.set("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    return new Response(new Blob(parts.map((part) => part.data)), { headers });
  }));

  // Removing is part of attaching (finance.editAll): whoever attached a file may remove it;
  // who may also approve (and administrators) may remove any.
  server.route("DELETE", "/api/attachments/:id", signedIn(ctx, async (_request, user, { id }) => {
    const [row] = await db.query<AttachmentRow>("SELECT * FROM attachments WHERE id = ?", id);
    if (!row) return fail(404, "NOT_FOUND", "Arquivo não encontrado. Ele pode já ter sido removido.");
    if (row.created_by !== user.email && !user.can.approve) return fail(403, "FORBIDDEN", "Só quem anexou o arquivo, quem também pode aprovar e os administradores podem removê-lo.");
    await db.batch([
      ["DELETE FROM attachment_parts WHERE attachment_id = ?", id],
      ["DELETE FROM attachments WHERE id = ?", id],
      audit(user, "removeu o anexo", "titles", row.title_id, `"${row.name}"`),
    ]);
    return empty();
  }, "edit"));
}
