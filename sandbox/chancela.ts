import type { Ctx } from "./http.ts";
import { PUBLIC_ORIGIN, publicOrigin } from "./http.ts";

// The only file that talks to Chancela (https://github.com/Moljud-Open-Source/Chancela),
// the organization's user directory. This app keeps no accounts, passwords or sessions
// of its own: on every request it asks Chancela who the person is, whether they are an
// administrator there, and the two props of this app, `readAll` and `writeAll`.
//
// Two secrets configure it (see the README, "Setup"):
//   CHANCELA_URL      the address of the Chancela installation
//   CHANCELA_API_KEY  the credential (chk_…) of this app, created in Chancela's panel

/**
 * What a person may do here. Each is a separate yes or no:
 * - read: get in and see everything;
 * - edit: register bills, pay them, reconcile, attach files, import spreadsheets;
 * - approve: approve bills to pay, cancel them, undo payments, set the budget;
 * - admin: the registers (companies, bank accounts, categories, cost centers),
 *   deleting bills, closing a period, the e-mail settings and the example data.
 * `writeAll` gives `edit` and `approve` together; an administrator of Chancela has all four.
 */
export type Permission = "read" | "edit" | "approve" | "admin";
export type Can = Record<Permission, boolean>;

/** The props of this app in Chancela. The app defines them itself (see `SCHEMA`); nothing else is read. */
export const PROPS = { read: "readAll", write: "writeAll" } as const;

/**
 * The schema this app sends to Chancela when it starts (`PUT /api/v1/schema`). It is
 * the definition of this app's props: Chancela keeps it and administrators fill the
 * values in, per user, in its panel. Sending the same document again changes nothing.
 */
export const SCHEMA = {
  type: "object",
  properties: {
    [PROPS.read]: { type: "boolean", default: false, description: "Signs in and sees everything.", "x-chancela-selfVisible": true },
    [PROPS.write]: {
      type: "boolean", default: false, "x-chancela-selfVisible": true,
      description: "Registers, pays, approves and cancels bills, reconciles, attaches files, imports spreadsheets and sets the budget. Includes readAll.",
    },
  },
} as const;

const NOTHING: Can = { read: false, edit: false, approve: false, admin: false };
const EVERYTHING: Can = { read: true, edit: true, approve: true, admin: true };

/**
 * Whether Chancela's answer about a person says they administer Chancela: an administrator
 * (`admin`) or the root (`root`). Chancela says the root is also an administrator, but either
 * one is enough here. Only the boolean `true` counts.
 */
export const administers = (answer: unknown): boolean =>
  typeof answer === "object" && answer !== null && ((answer as Record<string, unknown>).admin === true || (answer as Record<string, unknown>).root === true);

/** `admin` is whether Chancela says the person is one of its administrators or its root. */
export type Identity = { email: string; admin: boolean; can: Can };

/**
 * What Chancela's answer gives: an administrator or the root of Chancela (`administers`) may do everything here;
 * anyone else only what this app's props give. A prop grants only when its value is
 * the boolean `true`.
 */
export function accessOf(admin: unknown, props: unknown): { admin: boolean; can: Can } {
  if (admin === true) return { admin: true, can: EVERYTHING };
  const all = typeof props === "object" && props !== null && !Array.isArray(props) ? (props as Record<string, unknown>) : {};
  const flag = (name: string) => Object.hasOwn(all, name) && all[name] === true;
  const write = flag(PROPS.write);
  return { admin: false, can: write ? { read: true, edit: true, approve: true, admin: false } : flag(PROPS.read) ? { ...NOTHING, read: true } : NOTHING };
}

/**
 * Why Chancela could not answer:
 * - NOT_CONFIGURED: a secret is missing or CHANCELA_URL is not an address;
 * - REFUSED: Chancela answered and said no (see `Refusal` for what it refused);
 * - UNAVAILABLE: it did not answer, or answered something unexpected.
 */
export type Trouble = "NOT_CONFIGURED" | "REFUSED" | "UNAVAILABLE";

/**
 * What exactly Chancela refused:
 * - CREDENTIAL: the credential is not of any app there (wrong, rotated, or the app was deleted);
 * - SITE: the credential is fine, but this app's address is not among the app's sites;
 * - NO_SITE: the credential is fine, but the app has no site at all.
 */
export type Refusal = "CREDENTIAL" | "SITE" | "NO_SITE";

export class ChancelaError extends Error {
  readonly trouble: Trouble;
  /** Set when `trouble` is REFUSED. */
  readonly refusal: Refusal | null;
  constructor(trouble: Trouble, detail = "", refusal: Refusal | null = null) {
    super(`Chancela: ${trouble}${detail ? ` (${detail})` : ""}`);
    this.trouble = trouble;
    this.refusal = refusal;
  }
}

/** The address of Chancela (no trailing slash), or null while it is not configured. Never throws. */
export function chancelaUrl(ctx: Ctx): string | null {
  try {
    const url = new URL(ctx.secrets.get("CHANCELA_URL").trim());
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    return url.protocol === "https:" || (url.protocol === "http:" && local) ? url.origin : null;
  } catch {
    return null;
  }
}

function credential(ctx: Ctx): string | null {
  try {
    const key = ctx.secrets.get("CHANCELA_API_KEY").trim();
    return /^chk_[A-Za-z0-9_-]{20,100}$/.test(key) ? key : null;
  } catch {
    return null;
  }
}

/** The names of the secrets that are missing or not in the expected form (never a value). */
export function configProblems(ctx: Ctx): string[] {
  return [
    ...(chancelaUrl(ctx) ? [] : ["CHANCELA_URL"]),
    ...(credential(ctx) ? [] : ["CHANCELA_API_KEY"]),
    ...(publicOrigin(ctx.secrets) === null ? [PUBLIC_ORIGIN] : []), // optional: a problem only when set to something that is not a site
  ];
}

type Answer = { status: number; data: Record<string, unknown> };

async function call(ctx: Ctx, method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<Answer> {
  const base = chancelaUrl(ctx);
  const key = credential(ctx);
  if (!base || !key || configProblems(ctx).length > 0) throw new ChancelaError("NOT_CONFIGURED");
  let response: Response;
  try {
    response = await ctx.http.fetch(`${base}/api/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ChancelaError("UNAVAILABLE", "no answer");
  }
  if (response.status === 401) throw new ChancelaError("REFUSED", "credential not accepted", "CREDENTIAL");
  const data: unknown = await response.json().catch(() => null);
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new ChancelaError("UNAVAILABLE", `status ${response.status}`);
  return { status: response.status, data: data as Record<string, unknown> };
}

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

function identity(data: Record<string, unknown>): Identity {
  const email = text(data.email);
  if (!email) throw new ChancelaError("UNAVAILABLE", "answer without e-mail");
  return { email: email.toLowerCase(), ...accessOf(administers(data), data.props) };
}

// The schema is sent once per instance of the server, before the first question about
// a person. A failure is forgotten, so the next request tries again, and never stops
// the sign-in: without the schema, Chancela still says who the person is and whether
// they are an administrator.
let schemaSent: Promise<void> | null = null;
function ensureSchema(ctx: Ctx): Promise<void> {
  schemaSent ??= call(ctx, "PUT", "/schema", SCHEMA).then(({ status }) => {
    if (status !== 200) throw new ChancelaError("UNAVAILABLE", `schema refused with status ${status}`);
  }).catch((error) => {
    schemaSent = null;
    throw error;
  });
  return schemaSent.catch(() => undefined);
}

/** Sends this app's schema to Chancela, for the tests and for whoever wants it before the first sign-in. */
export const defineSchema = ensureSchema;

/**
 * What Chancela says about a browser: who is signed in, or where to send them.
 * - `who` is the person, or null when the token opens nothing;
 * - `next` is the address to send the browser to (Chancela's sign-in, or back
 *   here after a code was traded), or null when there is nothing to do;
 * - `setCookie` comes when a one-time code was traded for this app's own token.
 */
export type Session = { who: Identity | null; next: string | null; setCookie: string | null };

/** `token` is this app's own cookie or the one-time code that just arrived; `returnUrl` is where the person is. */
export async function resolveSession(ctx: Ctx, token: string | null, returnUrl?: string): Promise<Session> {
  await ensureSchema(ctx);
  const { status, data } = await call(ctx, "POST", "/sessions/resolve", { token, ...(returnUrl ? { return_url: returnUrl } : {}) });
  // 422: this address is not among the app's sites in Chancela. A setup problem, like a wrong credential.
  if (status === 422) throw new ChancelaError("REFUSED", "site not registered", "SITE");
  if (status !== 200) throw new ChancelaError("UNAVAILABLE", `status ${status}`);
  return { who: data.valid === true ? identity(data) : null, next: text(data.next), setCookie: text(data.set_cookie) };
}

/** Who holds a personal API token (`cht_…`) made in Chancela for this app, or null. */
export async function resolveApiToken(ctx: Ctx, token: string): Promise<Identity | null> {
  await ensureSchema(ctx);
  const { status, data } = await call(ctx, "POST", "/tokens/resolve", { token });
  if (status !== 200) throw new ChancelaError("UNAVAILABLE", `status ${status}`);
  return data.valid === true ? identity(data) : null;
}
