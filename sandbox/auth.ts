import type { Server } from "../deps/server.ts";
import { ChancelaError, configProblems, resolveApiToken, resolveSession, type Can, type Identity, type Permission, type Refusal, type Role, type Trouble } from "./chancela.ts";
import type { Ctx } from "./http.ts";
import { cookie, empty, fail, ownOrigin, sameOrigin } from "./http.ts";

// Who is making a request. Nothing is stored here: the browser holds a token
// that Chancela issued for this app (a cookie), a script holds a personal API
// token made in Chancela (`Authorization: Bearer cht_…`), and either way
// Chancela is asked on every request. Signing out there, being deactivated or
// losing the `role` prop or a flag takes effect at once.

/** The e-mail is the id of a person. `username` is the part before the @, used as the name on screen. `can` is what they may do (see `Permission`). */
export type User = { id: string; role: Role; can: Can; username: string; email: string };

/** The cookie Chancela's sign-in gives this app. Its name and attributes come from Chancela. */
export const SESSION_COOKIE = "chancela_app_session";
const TOKEN = /^[A-Za-z0-9_-]{20,100}$/;
const API_TOKEN = /^cht_[A-Za-z0-9_-]{20,100}$/;

export const nameOf = (email: string): string => email.split("@")[0];

export function sessionToken(request: Request): string | null {
  const token = cookie(request, SESSION_COOKIE);
  return token && TOKEN.test(token) ? token : null;
}

export function clearCookie(name: string, request: Request, ctx: Ctx): string {
  return `${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${ownOrigin(request, ctx.secrets).startsWith("https:") ? "; Secure" : ""}`;
}

const TROUBLES: Record<Trouble, [code: string, message: string]> = {
  NOT_CONFIGURED: ["CHANCELA_NOT_CONFIGURED", "Sign-in is not set up yet. Open the home page to see the steps."],
  REFUSED: ["CHANCELA_REFUSED", "Chancela refused this app. Open the home page to see why."],
  UNAVAILABLE: ["CHANCELA_UNAVAILABLE", "Could not reach Chancela right now. Try again in a moment."],
};

/** Why Chancela said no, in one sentence. The front page says the same, with the steps to fix it. */
export const REFUSALS: Record<Refusal, string> = {
  CREDENTIAL: "Chancela refused this app's credential: the value of CHANCELA_API_KEY does not belong to any app registered there (it was mistyped, replaced, or the app was deleted).",
  SITE: "Chancela accepted the credential but refused this app's address: it is not among the app's sites in Chancela.",
  NO_SITE: "Chancela accepted the credential, but the app has no site registered there.",
};

/** The API answer for a failure to reach Chancela; anything else is rethrown. */
export function troubleResponse(error: unknown): Response {
  if (!(error instanceof ChancelaError)) throw error;
  const [code, message] = TROUBLES[error.trouble];
  return fail(503, code, error.refusal ? `${REFUSALS[error.refusal]} Open the home page to see the steps.` : message);
}

/** The API token of an `Authorization: Bearer` header: null without one, "" when it is malformed. */
function bearer(request: Request): string | null {
  const header = request.headers.get("Authorization") ?? "";
  if (!/^Bearer /i.test(header)) return null;
  const token = header.slice(7).trim();
  return API_TOKEN.test(token) ? token : "";
}

const NEEDS: Record<Permission, string> = {
  read: "Your user has no access to this app.",
  edit: "Your user may not register or pay bills. Ask a Chancela administrator for the flag finance.editAll.",
  approve: "Your user may not approve, cancel or undo payments. Ask a Chancela administrator for the flag finance.approve.",
  admin: "Only administrators may do this.",
};

type Guarded = (request: Request, user: User, params: Record<string, string>) => Response | Promise<Response>;

/**
 * Wraps a route so it runs only for someone Chancela vouches for, and only for
 * someone who may do `needed`. A request with `Authorization: Bearer` is
 * judged by that token alone: a bad one never falls back to the cookie.
 */
export function signedIn(ctx: Ctx, handler: Guarded, needed: Permission = "read") {
  return async (request: Request, params: Record<string, string>): Promise<Response> => {
    if (request.method !== "GET" && !sameOrigin(request, ctx.secrets)) return fail(403, "FORBIDDEN_ORIGIN", "Request from another origin.");
    if (configProblems(ctx).length > 0) return troubleResponse(new ChancelaError("NOT_CONFIGURED"));
    const apiToken = bearer(request);
    let who: Identity | null = null;
    try {
      if (apiToken !== null) who = apiToken ? await resolveApiToken(ctx, apiToken) : null;
      else {
        const token = sessionToken(request);
        who = token ? (await resolveSession(ctx, token)).who : null;
      }
    } catch (error) {
      return troubleResponse(error);
    }
    if (!who && apiToken !== null) return fail(401, "INVALID_TOKEN", "Invalid, expired or revoked API token. Create another one in your Chancela profile.");
    if (!who) return fail(401, "NOT_SIGNED_IN", "Your session ended. Sign in again.");
    if (!who.role) return fail(403, "NO_ROLE", "Your user has no access to this app. Ask a Chancela administrator to set the prop role and to give this app permission to read it.");
    if (!who.can.read) return fail(403, "NO_ACCESS", "Your user has no access to this app. Ask a Chancela administrator for one of the flags finance.readAll, finance.editAll or finance.approve, and to give this app permission to read it.");
    if (!who.can[needed]) return fail(403, "FORBIDDEN", NEEDS[needed]);
    return handler(request, { id: who.email, role: who.role, can: who.can, username: nameOf(who.email), email: who.email }, params);
  };
}

export function authRoutes(server: Server, ctx: Ctx): void {
  // Signs out of this app only: the session at Chancela goes on (see the /signed-out page).
  server.route("POST", "/api/logout", (request) => {
    if (!sameOrigin(request, ctx.secrets)) return fail(403, "FORBIDDEN_ORIGIN", "Request from another origin.");
    const response = empty();
    response.headers.append("Set-Cookie", clearCookie(SESSION_COOKIE, request, ctx));
    return response;
  });
}
