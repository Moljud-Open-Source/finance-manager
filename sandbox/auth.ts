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
  NOT_CONFIGURED: ["CHANCELA_NOT_CONFIGURED", "O login ainda não foi configurado. Abra a página inicial para ver os passos."],
  REFUSED: ["CHANCELA_REFUSED", "O Chancela recusou este sistema. Abra a página inicial para ver o motivo."],
  UNAVAILABLE: ["CHANCELA_UNAVAILABLE", "Não foi possível falar com o Chancela agora. Tente de novo em instantes."],
};

/** Why Chancela said no, in one sentence. The front page says the same, with the steps to fix it. */
export const REFUSALS: Record<Refusal, string> = {
  CREDENTIAL: "O Chancela recusou a credencial deste sistema: o valor de CHANCELA_API_KEY não é de nenhum app cadastrado lá (foi digitado errado, trocado, ou o app foi excluído).",
  SITE: "O Chancela aceitou a credencial, mas recusou o endereço deste sistema: ele não está entre os Sites do app no Chancela.",
  NO_SITE: "O Chancela aceitou a credencial, mas o app não tem nenhum site cadastrado lá.",
};

/** The API answer for a failure to reach Chancela; anything else is rethrown. */
export function troubleResponse(error: unknown): Response {
  if (!(error instanceof ChancelaError)) throw error;
  const [code, message] = TROUBLES[error.trouble];
  return fail(503, code, error.refusal ? `${REFUSALS[error.refusal]} Abra a página inicial para ver os passos.` : message);
}

/** The API token of an `Authorization: Bearer` header: null without one, "" when it is malformed. */
function bearer(request: Request): string | null {
  const header = request.headers.get("Authorization") ?? "";
  if (!/^Bearer /i.test(header)) return null;
  const token = header.slice(7).trim();
  return API_TOKEN.test(token) ? token : "";
}

const NEEDS: Record<Permission, string> = {
  read: "Seu usuário não tem acesso a este sistema.",
  edit: "Seu usuário não pode lançar nem dar baixa. Peça a um administrador do Chancela a flag finance.editAll.",
  approve: "Seu usuário não pode aprovar, cancelar nem estornar. Peça a um administrador do Chancela a flag finance.approve.",
  admin: "Só administradores podem fazer isso.",
};

type Guarded = (request: Request, user: User, params: Record<string, string>) => Response | Promise<Response>;

/**
 * Wraps a route so it runs only for someone Chancela vouches for, and only for
 * someone who may do `needed`. A request with `Authorization: Bearer` is
 * judged by that token alone: a bad one never falls back to the cookie.
 */
export function signedIn(ctx: Ctx, handler: Guarded, needed: Permission = "read") {
  return async (request: Request, params: Record<string, string>): Promise<Response> => {
    if (request.method !== "GET" && !sameOrigin(request, ctx.secrets)) return fail(403, "FORBIDDEN_ORIGIN", "Requisição de outra origem.");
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
    if (!who && apiToken !== null) return fail(401, "INVALID_TOKEN", "Token de API inválido, expirado ou revogado. Crie outro no seu perfil do Chancela.");
    if (!who) return fail(401, "NOT_SIGNED_IN", "Sua sessão terminou. Entre de novo.");
    if (!who.role) return fail(403, "NO_ROLE", "Seu usuário não tem acesso a este sistema. Peça a um administrador do Chancela para definir a prop role e dar a este sistema permissão de leitura sobre ela.");
    if (!who.can.read) return fail(403, "NO_ACCESS", "Seu usuário não tem acesso a este sistema. Peça a um administrador do Chancela uma das flags finance.readAll, finance.editAll ou finance.approve, e que este sistema tenha permissão de leitura sobre ela.");
    if (!who.can[needed]) return fail(403, "FORBIDDEN", NEEDS[needed]);
    return handler(request, { id: who.email, role: who.role, can: who.can, username: nameOf(who.email), email: who.email }, params);
  };
}

export function authRoutes(server: Server, ctx: Ctx): void {
  // Signs out of this app only: the session at Chancela goes on (see the /saiu page).
  server.route("POST", "/api/logout", (request) => {
    if (!sameOrigin(request, ctx.secrets)) return fail(403, "FORBIDDEN_ORIGIN", "Requisição de outra origem.");
    const response = empty();
    response.headers.append("Set-Cookie", clearCookie(SESSION_COOKIE, request, ctx));
    return response;
  });
}
