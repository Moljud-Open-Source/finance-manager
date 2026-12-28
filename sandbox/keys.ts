import type { Server } from "../deps/server.ts";
import { signedIn } from "./auth.ts";
import { audit, Reader } from "./check.ts";
import type { Ctx } from "./http.ts";
import { empty, fail, json, readBody } from "./http.ts";

// Keys of outside services, typed in the app by whoever has writeAll instead of
// being set as secrets where the app is published. A key goes in and never comes
// out: no route returns it, the history records that it changed and never its
// value, and the screens show only its last characters.
//
// The database holds each key encrypted (AES-GCM) with a key derived from the
// secret CHANCELA_API_KEY, which the database does not hold: a copy of the
// database alone does not reveal them. If that secret changes, the stored keys
// can no longer be opened and must be typed again.

/** The keys the app knows what to do with. */
export const KEYS = [
  { name: "anthropic", label: "Anthropic (Claude)", use: "The CFO agent, which reads the numbers and writes the briefing.", where: "platform.claude.com → API keys" },
  { name: "resend", label: "Resend", use: "The e-mail alerts. The secret RESEND_API_KEY, when set, is used instead.", where: "resend.com → API Keys" },
] as const;

export type KeyName = (typeof KEYS)[number]["name"];

const SEED = "CHANCELA_API_KEY";

async function vault(ctx: Ctx): Promise<CryptoKey | null> {
  let seed: string;
  try {
    seed = ctx.secrets.get(SEED);
  } catch {
    return null;
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`stored keys v1\n${seed}`));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

async function seal(ctx: Ctx, value: string): Promise<string | null> {
  const key = await vault(ctx);
  if (!key) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value)));
  return `${toBase64(iv)}.${toBase64(sealed)}`;
}

async function open(ctx: Ctx, sealed: string): Promise<string | null> {
  const key = await vault(ctx);
  if (!key) return null;
  try {
    const [iv, data] = sealed.split(".").map(fromBase64);
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data));
  } catch {
    return null; // sealed with another CHANCELA_API_KEY: it must be typed again
  }
}

/** The key typed in the app, for the code that calls that service. Null when there is none or it can no longer be opened. */
export async function readKey(ctx: Ctx, name: KeyName): Promise<string | null> {
  const [row] = await ctx.db.query<{ sealed: string }>("SELECT sealed FROM stored_keys WHERE name = ?", name);
  return row ? open(ctx, row.sealed) : null;
}

export function keyRoutes(server: Server, ctx: Ctx): void {
  const { db } = ctx;
  const known = (name: string) => KEYS.find((item) => item.name === name);

  // Which keys exist, never their values.
  server.route("GET", "/api/keys", signedIn(ctx, async () => {
    const rows = await db.query<{ name: string; sealed: string; hint: string; updated_by: string; updated_at: number }>("SELECT * FROM stored_keys");
    const items = [];
    for (const item of KEYS) {
      const row = rows.find((stored) => stored.name === item.name);
      items.push({
        ...item,
        configured: Boolean(row),
        // False when it was saved under another CHANCELA_API_KEY and has to be typed again.
        usable: row ? (await open(ctx, row.sealed)) !== null : false,
        hint: row?.hint ?? "",
        updatedBy: row?.updated_by ?? "",
        updatedAt: row?.updated_at ?? null,
      });
    }
    return json({ items });
  }));

  server.route("PUT", "/api/keys/:name", signedIn(ctx, async (request, user, { name }) => {
    const item = known(name);
    if (!item) return fail(404, "NOT_FOUND", "That key is not used by this app.");
    const input = new Reader((await readBody(request)) ?? {});
    const raw = input.raw("value");
    const value = typeof raw === "string" ? raw.trim() : "";
    if (value.length < 8 || value.length > 500 || /\s/.test(value)) return fail(422, "INVALID_FIELDS", "Check the key.", { value: "Paste the whole key, with no spaces." });
    const sealed = await seal(ctx, value);
    if (!sealed) return fail(503, "NOT_CONFIGURED", "Keys cannot be kept before sign-in through Chancela is set up.");
    await db.batch([
      ["INSERT INTO stored_keys (name, sealed, hint, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET sealed = excluded.sealed, hint = excluded.hint, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
        item.name, sealed, value.slice(-4), user.email, Date.now()],
      audit(user, "saved", "stored_keys", item.name, `key of ${item.label}`),
    ]);
    return json({ ok: true });
  }, "edit"));

  server.route("DELETE", "/api/keys/:name", signedIn(ctx, async (_request, user, { name }) => {
    const item = known(name);
    if (!item) return fail(404, "NOT_FOUND", "That key is not used by this app.");
    await db.batch([
      ["DELETE FROM stored_keys WHERE name = ?", item.name],
      audit(user, "removed", "stored_keys", item.name, `key of ${item.label}`),
    ]);
    return empty();
  }, "edit"));
}
