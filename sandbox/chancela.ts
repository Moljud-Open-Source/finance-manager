import type { Ctx } from "./http.ts";
import { PUBLIC_ORIGIN, publicOrigin } from "./http.ts";

// The only file that talks to Chancela (https://github.com/Moljud-Open-Source/Chancela),
// the organization's user directory. This app keeps no accounts, passwords or sessions
// of its own: on every request it asks Chancela who the person is and reads the prop
// `role` and the flags of this app (`finance.*`), nothing else.
//
// Two secrets configure it (see the README, "Setup"):
//   CHANCELA_URL      the address of the Chancela installation
//   CHANCELA_API_KEY  the credential (chk_…) of this app, created in Chancela's panel

/**
 * The values of the prop `role`. Anything else means no access here.
 * - `admin` may do everything;
 * - `employee` and `guest` may do only what this app's flags give them (here they are the same).
 */
export type Role = "admin" | "employee" | "guest";
const ROLES: readonly string[] = ["admin", "employee", "guest"];

/**
 * Earlier Portuguese values of `role`, still accepted so that a directory set up with them
 * keeps working. They mean exactly the same as their English counterparts.
 */
const LEGACY_ROLES: Readonly<Record<string, Role>> = { administrador: "admin", funcionario: "employee", visitante: "guest" };

/** The role a prop value names, or null when it names none. */
export function roleOf(value: unknown): Role | null {
  if (typeof value !== "string") return null;
  if (ROLES.includes(value)) return value as Role;
  return Object.hasOwn(LEGACY_ROLES, value) ? LEGACY_ROLES[value] : null;
}

/**
 * What a person may do here. Each is a separate yes or no:
 * - read: get in and see everything;
 * - edit: register bills, pay them, reconcile, attach files, import spreadsheets;
 * - approve: approve bills to pay, cancel them, undo payments, set the budget;
 * - admin: the registers (companies, bank accounts, categories, cost centers),
 *   deleting bills, closing a period, the e-mail settings and the example data.
 * `edit` and `approve` both include `read`; neither includes the other, so whoever
 * registers a bill is not, by that alone, the one who approves it.
 */
export type Permission = "read" | "edit" | "approve" | "admin";
export type Can = Record<Permission, boolean>;

/** The flags of this app in Chancela. Flags of other apps are never read. */
export const FLAGS = { read: "finance.readAll", edit: "finance.editAll", approve: "finance.approve" } as const;
export const ROLE_PROP = "role";

const NOTHING: Can = { read: false, edit: false, approve: false, admin: false };

/** `role` is null for someone Chancela knows but who has no valid `role` prop: no access here. */
export type Identity = { email: string; role: Role | null; can: Can };

/**
 * The role and the permissions in Chancela's props. `admin` may do everything and
 * its flags are ignored; `employee` and `guest` only what the flags give. A flag
 * grants only when its value is the boolean `true`.
 */
export function accessOf(props: unknown): { role: Role | null; can: Can } {
  const all = typeof props === "object" && props !== null && !Array.isArray(props) ? (props as Record<string, unknown>) : {};
  const role = roleOf(all[ROLE_PROP]);
  if (!role) return { role: null, can: NOTHING };
  if (role === "admin") return { role, can: { read: true, edit: true, approve: true, admin: true } };
  const flag = (name: string) => Object.hasOwn(all, name) && all[name] === true;
  const edit = flag(FLAGS.edit);
  const approve = flag(FLAGS.approve);
  return { role, can: { read: flag(FLAGS.read) || edit || approve, edit, approve, admin: false } };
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

async function call(ctx: Ctx, method: "GET" | "POST", path: string, body?: unknown): Promise<Answer> {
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
  return { email: email.toLowerCase(), ...accessOf(data.props) };
}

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
  const { status, data } = await call(ctx, "POST", "/sessions/resolve", { token, ...(returnUrl ? { return_url: returnUrl } : {}) });
  // 422: this address is not among the app's sites in Chancela. A setup problem, like a wrong credential.
  if (status === 422) throw new ChancelaError("REFUSED", "site not registered", "SITE");
  if (status !== 200) throw new ChancelaError("UNAVAILABLE", `status ${status}`);
  return { who: data.valid === true ? identity(data) : null, next: text(data.next), setCookie: text(data.set_cookie) };
}

/** Who holds a personal API token (`cht_…`) made in Chancela for this app, or null. */
export async function resolveApiToken(ctx: Ctx, token: string): Promise<Identity | null> {
  const { status, data } = await call(ctx, "POST", "/tokens/resolve", { token });
  if (status !== 200) throw new ChancelaError("UNAVAILABLE", `status ${status}`);
  return data.valid === true ? identity(data) : null;
}
