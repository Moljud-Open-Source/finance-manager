import type { App, Tests } from "../deps/testing.ts";
import { accessOf } from "./chancela.ts";

// The users come from Chancela, so every test answers this app's calls to it with a
// small stand-in: who exists and which tokens open what.

const URL_ = "https://chancela.exemplo.com";
const KEY = "chk_madeupmadeupmadeupmadeupmadeupmadeupmade"; // made up for tests
const secrets = { CHANCELA_URL: `${URL_}/`, CHANCELA_API_KEY: KEY };
const ANA = "ana@exemplo.com";
const BIA = "bia@exemplo.com";

type Json = Record<string, any>;
type Fake = {
  users: Map<string, { active: boolean; props: Json }>;
  sessions: Map<string, string>; // this app's cookie token -> e-mail
  codes: Map<string, string>; // one-time code -> e-mail
  apiTokens: Map<string, string>; // cht_… -> e-mail
  origins: string[]; // the sites registered for this app; empty: any address is accepted
  down: boolean;
  calls: string[];
  mails: Json[]; // what was sent to Resend, with the headers that matter
  resendStatus: number; // what Resend answers
};

function answer(fake: Fake, request: Request, body: Json | null): Response {
  const url = new URL(request.url);
  fake.calls.push(`${request.method} ${url.pathname}`);
  if (url.origin === "https://api.resend.com" && url.pathname === "/emails") {
    fake.mails.push({ ...body, authorization: request.headers.get("Authorization"), idempotencyKey: request.headers.get("Idempotency-Key") });
    return fake.resendStatus === 200
      ? Response.json({ id: `email_${fake.mails.length}` })
      : Response.json({ statusCode: fake.resendStatus, name: "validation_error", message: "The exemplo.com domain is not verified." }, { status: fake.resendStatus });
  }
  if (fake.down) return new Response("bad gateway", { status: 502 });
  if (url.origin !== URL_) return new Response("not chancela", { status: 404 });
  if (request.headers.get("Authorization") !== `Bearer ${KEY}`) return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
  const seen = (email: string | undefined) => {
    const user = email ? fake.users.get(email) : undefined;
    return user?.active ? { valid: true, email, expires_at: Date.now() + 3_600_000, props: user.props } : null;
  };
  if (url.pathname === "/api/v1/sessions/resolve") {
    const back = body?.return_url as string | undefined;
    if (back && fake.origins.length > 0 && !fake.origins.includes(new URL(back).origin)) return Response.json({ error: { code: "return_url_not_allowed" } }, { status: 422 });
    const login = back ? `${URL_}/auth/app/start?app=app_fin&return=${encodeURIComponent(back)}` : null;
    const token = body?.token as string | null;
    const byCode = token ? fake.codes.get(token) : undefined;
    if (byCode) {
      fake.codes.delete(token as string);
      const issued = `issued-token-for-${byCode.split("@")[0]}-000000`;
      fake.sessions.set(issued, byCode);
      const who = seen(byCode);
      return Response.json(who ? { ...who, token: issued, next: back, set_cookie: `chancela_app_session=${issued}; Path=/; Max-Age=43200; HttpOnly; SameSite=Lax; Secure` } : { valid: false, next: login });
    }
    const who = seen(token ? fake.sessions.get(token) : undefined);
    return Response.json(who ? { ...who, next: null } : { valid: false, next: login });
  }
  if (url.pathname === "/api/v1/tokens/resolve") return Response.json(seen(fake.apiTokens.get(body?.token)) ?? { valid: false });
  return Response.json({ error: { code: "not_found" } }, { status: 404 });
}

/** Adds the person to the stand-in and returns the cookie of a browser where they are signed in. */
function signIn(fake: Fake, email: string, role?: string, flags: Json = {}): string {
  fake.users.set(email, { active: true, props: role === undefined ? { ...flags } : { role, ...flags } });
  const token = `session-token-of-${email.split("@")[0]}-0000`;
  fake.sessions.set(token, email);
  return `chancela_app_session=${token}`;
}

// The flags of this app, and how the old roles map to them (the owner's migration):
// aprovador → funcionario + editAll + approve; funcionario → funcionario + editAll; visitante → visitante + readAll.
const READS = { "finance.readAll": true };
const EDITS = { "finance.editAll": true };
const APPROVES = { "finance.approve": true };
const EDITS_AND_APPROVES = { ...EDITS, ...APPROVES };

const RESEND_KEY = "re_madeupmadeupmadeupmadeup"; // made up for tests

const RENT = { kind: "pagar", companyId: "co_principal", categoryId: "cat_aluguel", description: "Aluguel", amountCents: 250_000, issueDate: "2026-03-01", dueDate: "2026-03-05" };

export default function ({ test, assert }: Tests) {
  /** A test with the two secrets set and the stand-in answering as Chancela. */
  function chancela(name: string, run: (app: App, fake: Fake) => Promise<void>, withSecrets: Record<string, string> = secrets) {
    const fake: Fake = { users: new Map(), sessions: new Map(), codes: new Map(), apiTokens: new Map(), origins: [], down: false, calls: [], mails: [], resendStatus: 200 };
    test(name, { secrets: withSecrets, http: async (request) => answer(fake, request, request.method === "GET" ? null : ((await request.json().catch(() => null)) as Json | null)) },
      (app) => run(app, fake));
  }
  const send = (app: App, method: string, path: string, body?: unknown, cookie = "") =>
    app.fetch(path, { method, headers: cookie ? { Cookie: cookie } : {}, body: body === undefined ? undefined : JSON.stringify(body) });
  const get = async (app: App, path: string, cookie: string) => (await (await app.fetch(path, { headers: { Cookie: cookie } })).json()) as Json;
  const cookiesOf = (response: Response) => response.headers.getSetCookie().map((line) => line.split(";")[0]);

  test("the prop role and only this app's flags, with the value true, decide what one may do", () => {
    const none = { read: false, edit: false, approve: false, admin: false };
    const all = { read: true, edit: true, approve: true, admin: true };
    // An administrator may do everything, with no flag and whatever the flags say.
    assert.equal(accessOf({ role: "administrador" }), { role: "administrador", can: all });
    assert.equal(accessOf({ role: "administrador", "finance.readAll": false, "finance.editAll": false, "finance.approve": false }), { role: "administrador", can: all });
    // Without a flag of this app, funcionario and visitante do not get in.
    assert.equal(accessOf({ role: "funcionario" }), { role: "funcionario", can: none });
    assert.equal(accessOf({ role: "visitante" }), { role: "visitante", can: none });
    // Each flag gives only what is its own; a write flag alone also reads.
    assert.equal(accessOf({ role: "visitante", ...READS }).can, { read: true, edit: false, approve: false, admin: false });
    assert.equal(accessOf({ role: "funcionario", ...EDITS }).can, { read: true, edit: true, approve: false, admin: false });
    assert.equal(accessOf({ role: "funcionario", ...APPROVES }).can, { read: true, edit: false, approve: true, admin: false });
    assert.equal(accessOf({ role: "visitante", ...EDITS_AND_APPROVES }).can, { read: true, edit: true, approve: true, admin: false });
    // Flags of other apps, false, or anything that is not the boolean true give nothing.
    for (const value of [false, "true", 1, "1", null, {}, [true]]) {
      for (const flag of ["finance.readAll", "finance.editAll", "finance.approve"]) {
        assert.equal(accessOf({ role: "funcionario", [flag]: value }).can, none, `${flag}: ${JSON.stringify(value)}`);
      }
    }
    for (const flag of ["plataform.readAll", "plataform.editAll", "hml-plataform.editAll", "tasks.editAll", "research.readAll", "finance.admin", "finance", "readAll"]) {
      assert.equal(accessOf({ role: "funcionario", [flag]: true }).can, none, flag);
    }
    assert.equal(accessOf({ role: "funcionario", finance: { readAll: true, editAll: true } }).can, none, "the dot does not nest");
    // A missing or unknown role, the old aprovador included, is no access, whatever the flags.
    for (const props of [{}, { role: "aprovador" }, { role: "admin" }, { role: "Administrador" }, { role: ["administrador"] }, { role: "constructor" }, null, "administrador", { other: "administrador" }]) {
      assert.equal(accessOf(props), { role: null, can: none }, JSON.stringify(props));
      if (typeof props === "object" && props !== null) assert.equal(accessOf({ ...props, ...READS, ...EDITS_AND_APPROVES }).can, none, JSON.stringify(props));
    }
  });

  chancela("who may do what: administrador with no flag does everything, each flag only its part", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrador");
    const leo = signIn(fake, "leo@exemplo.com", "visitante", READS);
    const edu = signIn(fake, "edu@exemplo.com", "funcionario", EDITS);
    const apo = signIn(fake, "apo@exemplo.com", "funcionario", APPROVES);
    const months = Array(12).fill(1_000_00);
    const budget = { companyId: "co_principal", categoryId: "cat_servicos", year: 2026, months };

    // Everyone with a flag reads.
    for (const cookie of [ana, leo, edu, apo]) {
      assert.equal((await app.fetch("/api/titles", { headers: { Cookie: cookie } })).status, 200);
      assert.equal((await app.fetch("/", { headers: { Cookie: cookie } })).status, 200);
    }
    assert.equal((await get(app, "/api/bootstrap", edu)).me.can, { read: true, edit: true, approve: false, admin: false });

    // readAll only reads.
    assert.equal((await send(app, "POST", "/api/titles", RENT, leo)).status, 403);
    assert.equal((await send(app, "POST", "/api/contacts", { name: "Fornecedor" }, leo)).status, 403);
    assert.equal((await send(app, "PUT", "/api/budget", budget, leo)).status, 403);

    // editAll alone registers and pays, but does not approve, cancel, undo or set the budget.
    const { titles: [bill] } = (await (await send(app, "POST", "/api/titles", RENT, edu)).json()) as Json;
    assert.equal(bill.status, "aguardando", "registered by who cannot approve: it waits");
    assert.equal((await send(app, "POST", "/api/titles", { ...RENT, payNow: true, paidDate: "2026-03-05", accountId: "ac_caixa" }, edu)).status, 403);
    assert.equal((await send(app, "POST", "/api/titles/approve", { ids: [bill.id] }, edu)).status, 403);
    assert.equal((await send(app, "POST", "/api/titles/cancel", { ids: [bill.id] }, edu)).status, 403);
    assert.equal((await send(app, "PUT", "/api/budget", budget, edu)).status, 403);
    assert.equal((await send(app, "POST", "/api/contacts", { name: "Fornecedor" }, edu)).status, 201);

    // approve alone approves, cancels, undoes and sets the budget, but does not register or pay.
    assert.equal((await send(app, "POST", "/api/titles", RENT, apo)).status, 403);
    assert.equal((await send(app, "PUT", `/api/titles/${bill.id}`, RENT, apo)).status, 403);
    assert.equal((await send(app, "POST", "/api/contacts", { name: "Outro" }, apo)).status, 403);
    assert.equal(((await (await send(app, "POST", "/api/titles/approve", { ids: [bill.id] }, apo)).json()) as Json).approved, 1);
    const pay = { ids: [bill.id], date: "2026-03-05", accountId: "ac_caixa" };
    assert.equal((await send(app, "POST", "/api/titles/pay", pay, apo)).status, 403);
    assert.equal((await send(app, "POST", "/api/titles/pay", pay, edu)).status, 200, "the one who registers pays once approved");
    assert.equal((await send(app, "POST", "/api/titles/unpay", { ids: [bill.id] }, edu)).status, 403);
    assert.equal(((await (await send(app, "POST", "/api/titles/unpay", { ids: [bill.id] }, apo)).json()) as Json).undone, 1);
    assert.equal(((await (await send(app, "POST", "/api/titles/cancel", { ids: [bill.id] }, apo)).json()) as Json).changed, 1);
    assert.equal((await send(app, "PUT", "/api/budget", budget, apo)).status, 200);

    // Only administrador: registers, deleting bills, closing a period, e-mail settings, example data.
    for (const cookie of [leo, edu, apo]) {
      assert.equal((await send(app, "POST", "/api/companies", { name: "Filial" }, cookie)).status, 403);
      assert.equal((await send(app, "DELETE", `/api/titles/${bill.id}`, undefined, cookie)).status, 403);
      assert.equal((await send(app, "PUT", "/api/companies/co_principal/closing", { closedUntil: "2026-01-31" }, cookie)).status, 403);
      assert.equal((await app.fetch("/api/email-settings", { headers: { Cookie: cookie } })).status, 403);
    }
    assert.equal((await send(app, "POST", "/api/titles", RENT, ana)).status, 201);
    assert.equal((await send(app, "PUT", "/api/budget", budget, ana)).status, 200);
    assert.equal((await send(app, "POST", "/api/companies", { name: "Filial" }, ana)).status, 201);
    assert.equal((await send(app, "PUT", "/api/companies/co_principal/closing", { closedUntil: "2026-01-31" }, ana)).status, 200);
    assert.equal((await app.fetch("/api/email-settings", { headers: { Cookie: ana } })).status, 200);
    assert.equal((await send(app, "DELETE", `/api/titles/${bill.id}`, undefined, ana)).status, 204);
  });

  chancela("without a flag of this app, a missing or unknown role, or the old aprovador: no access", async (app, fake) => {
    const ana = signIn(fake, ANA);
    const refused = async (code: string, label: string) => {
      const api = await app.fetch("/api/titles", { headers: { Cookie: ana } });
      assert.equal([api.status, ((await api.json()) as Json).error.code], [403, code], label);
      const page = await app.fetch("/", { headers: { Cookie: ana } });
      assert.equal(page.status, 403, label);
      const html = await page.text();
      assert(html.includes("Sem acesso") && !html.includes("app.js"), label);
    };
    for (const role of ["funcionario", "visitante"]) {
      for (const flags of [{}, { "plataform.readAll": true, "plataform.editAll": true, "tasks.editAll": true, "hml-plataform.readAll": true },
        { "finance.readAll": false, "finance.editAll": false, "finance.approve": false }, { "finance.readAll": "true", "finance.editAll": 1 }]) {
        fake.users.get(ANA)!.props = { role, ...flags };
        await refused("NO_ACCESS", `${role} ${JSON.stringify(flags)}`);
      }
    }
    for (const props of [{ ...EDITS_AND_APPROVES }, { role: "aprovador", ...EDITS_AND_APPROVES }, { role: "gerente", ...READS }]) {
      fake.users.get(ANA)!.props = props;
      await refused("NO_ROLE", JSON.stringify(props));
    }
    // A flag that is not the boolean true does not add to one that is.
    fake.users.get(ANA)!.props = { role: "funcionario", ...READS, "finance.editAll": "true", "finance.approve": 1 };
    assert.equal((await send(app, "POST", "/api/titles", RENT, ana)).status, 403);
    assert.equal((await send(app, "POST", "/api/titles/approve", { ids: ["t_x"] }, ana)).status, 403);
  });

  chancela("the front page sends a signed-out person to Chancela and takes them back in with the code", async (app, fake) => {
    fake.users.set(ANA, { active: true, props: { role: "administrador" } });

    const first = await app.fetch("/");
    assert.equal(first.status, 302);
    const login = new URL(first.headers.get("Location") ?? "");
    assert.equal([login.origin, login.pathname], [URL_, "/auth/app/start"]);
    const state = new URL(login.searchParams.get("return") ?? "").searchParams.get("s") ?? "";
    assert.equal(cookiesOf(first), [`fin_login=${state}`]);
    assert(state.length === 43, "a fresh random state");

    // Chancela sends the person back with a one-time code.
    fake.codes.set("one-time-code-0000000000", ANA);
    const returned = await app.fetch(`/?s=${state}&chancela_code=one-time-code-0000000000`, { headers: { Cookie: `fin_login=${state}` } });
    assert.equal([returned.status, returned.headers.get("Location")], [302, "/"]);
    const session = cookiesOf(returned).find((pair) => pair.startsWith("chancela_app_session="))!;

    const page = await app.fetch("/", { headers: { Cookie: session } });
    assert.equal(page.status, 200);
    assert((await page.text()).includes("/assets/app.js"));
    assert((page.headers.get("Content-Security-Policy") ?? "").includes("frame-ancestors 'none'"));
    assert.equal((await get(app, "/api/bootstrap", session)).me, { id: ANA, role: "administrador", can: { read: true, edit: true, approve: true, admin: true }, username: "ana", email: ANA });

    // A code that reaches another browser (no matching state) is not traded.
    fake.codes.set("one-time-code-1111111111", ANA);
    const planted = await app.fetch(`/?s=${state}&chancela_code=one-time-code-1111111111`);
    assert.equal([planted.status, new URL(planted.headers.get("Location") ?? "").origin], [302, URL_]);
    assert(fake.codes.has("one-time-code-1111111111"), "the planted code was never sent to Chancela");

    // Signing out of this app drops its cookie; the page after it does not sign in again by itself.
    const out = await send(app, "POST", "/api/logout", undefined, session);
    assert.equal(out.status, 204);
    assert(out.headers.getSetCookie()[0].startsWith("chancela_app_session=; "));
    const bye = await app.fetch("/saiu");
    assert.equal(bye.status, 200);
    assert((await bye.text()).includes(`${URL_}/me`));
  });

  chancela("access follows Chancela at once: signed out, demoted, deactivated or without a valid role", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrador");
    assert.equal((await app.fetch("/api/titles")).status, 401);
    assert.equal((await send(app, "POST", "/api/titles", RENT)).status, 401);
    const foreign = await app.fetch("/api/titles", { method: "POST", headers: { Cookie: ana, Origin: "https://evil.example" }, body: JSON.stringify(RENT) });
    assert.equal(foreign.status, 403);

    // Demoted in Chancela: the very next request only sees.
    fake.users.get(ANA)!.props.role = "visitante";
    assert.equal((await send(app, "POST", "/api/titles", RENT, ana)).status, 403);

    // No valid role: no access, and the front page says why instead of looping.
    for (const props of [{}, { role: "manager" }]) {
      fake.users.get(ANA)!.props = props;
      const refused = await app.fetch("/api/titles", { headers: { Cookie: ana } });
      assert.equal([refused.status, ((await refused.json()) as Json).error.code], [403, "NO_ROLE"]);
      const page = await app.fetch("/", { headers: { Cookie: ana } });
      assert.equal(page.status, 403);
      const html = await page.text();
      assert(html.includes(ANA) && html.includes("<code>role</code>") && !html.includes("app.js"));
    }

    fake.users.get(ANA)!.props = { role: "administrador" };
    fake.users.get(ANA)!.active = false;
    assert.equal((await app.fetch("/api/titles", { headers: { Cookie: ana } })).status, 401);
    const again = await app.fetch("/", { headers: { Cookie: ana } });
    assert.equal([again.status, new URL(again.headers.get("Location") ?? "").origin], [302, URL_], "back to Chancela's sign-in");
  });

  chancela("a personal API token does what its owner may do", async (app, fake) => {
    signIn(fake, ANA, "administrador");
    signIn(fake, BIA, "visitante", READS);
    fake.apiTokens.set("cht_tokenofanatokenofanatokenofana", ANA);
    fake.apiTokens.set("cht_tokenofbiatokenofbiatokenofbia", BIA);
    const as = (token: string, method = "GET", body?: unknown) =>
      app.fetch("/api/titles", { method, headers: { Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });

    assert.equal((await as("cht_tokenofanatokenofanatokenofana", "POST", RENT)).status, 201);
    assert.equal((await as("cht_tokenofbiatokenofbiatokenofbia")).status, 200);
    assert.equal((await as("cht_tokenofbiatokenofbiatokenofbia", "POST", RENT)).status, 403);
    assert.equal((await as("cht_unknownunknownunknownunknown00")).status, 401);
  });

  chancela("without the secrets, the front page explains how to set Chancela up", async (app, fake) => {
    const page = await app.fetch("/");
    assert.equal(page.status, 503);
    const html = await page.text();
    for (const expected of ["CHANCELA_URL", "CHANCELA_API_KEY", "PUBLIC_ORIGIN", "<code>role</code>", "<code>administrador</code>", "Variables and Secrets"]) {
      assert(html.includes(expected), expected);
    }
    const refused = await app.fetch("/api/titles");
    assert.equal([refused.status, ((await refused.json()) as Json).error.code], [503, "CHANCELA_NOT_CONFIGURED"]);
    assert.equal(fake.calls, [], "nothing is sent anywhere");
  }, {});

  chancela("Chancela down, or refusing this app's site, is said plainly", async (app, fake) => {
    fake.origins = ["https://somewhere-else.example"];
    const refused = await app.fetch("/");
    assert.equal(refused.status, 503);
    assert((await refused.text()).includes("recusou o endereço deste sistema"));

    fake.down = true;
    const down = await app.fetch("/");
    assert.equal(down.status, 503);
    assert((await down.text()).includes("Chancela fora do ar"));
    const api = await app.fetch("/api/titles", { headers: { Cookie: signIn(fake, ANA, "administrador") } });
    assert.equal([api.status, ((await api.json()) as Json).error.code], [503, "CHANCELA_UNAVAILABLE"]);
  });

  chancela("bills to pay: an employee registers, an approver approves, then it is paid in a batch", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrador");
    const bia = signIn(fake, BIA, "funcionario", EDITS);
    const cia = signIn(fake, "cia@exemplo.com", "funcionario", EDITS_AND_APPROVES);

    // Registered by an employee: it waits for approval and cannot be paid yet.
    const created = await send(app, "POST", "/api/titles", { ...RENT, allocations: [{ costCenterId: "cc_x", share: 10000 }] }, bia);
    assert.equal(created.status, 422, "a cost center that does not exist");
    const { titles: [rent] } = (await (await send(app, "POST", "/api/titles", RENT, bia)).json()) as Json;
    assert.equal([rent.status, rent.approvedBy, rent.categoryName], ["aguardando", null, "Aluguel e condomínio"]);
    const pay = { ids: [rent.id], date: "2026-03-05", accountId: "ac_caixa" };
    const early = await send(app, "POST", "/api/titles/pay", pay, bia);
    assert.equal(early.status, 409);
    assert.equal((await send(app, "POST", "/api/titles/approve", { ids: [rent.id] }, bia)).status, 403, "an employee does not approve");

    // Three installments of a purchase, registered by an administrator: already approved.
    const { titles: parts } = (await (await send(app, "POST", "/api/titles", { ...RENT, categoryId: "cat_fornecedores", description: "Notebooks", amountCents: 1_000_00, installments: 3 }, ana)).json()) as Json;
    assert.equal(parts.map((item: Json) => [item.amountCents, item.dueDate, `${item.installment}/${item.installments}`, item.status === "aguardando"]),
      [[33334, "2026-03-05", "1/3", false], [33333, "2026-04-05", "2/3", false], [33333, "2026-05-05", "3/3", false]]);

    assert.equal(((await (await send(app, "POST", "/api/titles/approve", { ids: [rent.id] }, cia)).json()) as Json).approved, 1);
    const paid = await send(app, "POST", "/api/titles/pay", { ...pay, ids: [rent.id, parts[0].id] }, bia);
    assert.equal(((await paid.json()) as Json).cents, 250_000 + 33334);

    const list = await get(app, "/api/titles?kind=pagar&status=pagos", ana);
    assert.equal(list.titles.length, 2);
    assert.equal(list.titles.every((item: Json) => item.status === "pago" && item.accountName === "Caixa" && item.paidBy === BIA), true);
    const open = await get(app, "/api/titles?kind=pagar&status=abertos&from=2026-04-01&to=2026-04-30", ana);
    assert.equal(open.titles.map((item: Json) => item.description), ["Notebooks"]);

    // The history says who did what.
    const detail = await get(app, `/api/titles/${rent.id}`, ana);
    assert.equal(detail.history.map((item: Json) => [item.who, item.action]), [[BIA, "pagou"], ["cia@exemplo.com", "aprovou"], [BIA, "criou"]]);

    // Undoing a payment needs an approver; deleting needs an administrator.
    assert.equal((await send(app, "POST", "/api/titles/unpay", { ids: [rent.id] }, bia)).status, 403);
    assert.equal(((await (await send(app, "POST", "/api/titles/unpay", { ids: [rent.id] }, cia)).json()) as Json).undone, 1);
    assert.equal((await send(app, "DELETE", `/api/titles/${rent.id}`, undefined, cia)).status, 403);
    assert.equal((await send(app, "DELETE", `/api/titles/${rent.id}`, undefined, ana)).status, 204);

    // An employee who changes an approved bill sends it back to approval.
    const edited = await send(app, "PUT", `/api/titles/${parts[1].id}`, { ...RENT, categoryId: "cat_fornecedores", description: "Notebooks", amountCents: 40_000, dueDate: "2026-04-05" }, bia);
    assert.equal(((await edited.json()) as Json).title.status, "aguardando");
  });

  chancela("the registers: only administrators change them, employees add contacts", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrador");
    const bia = signIn(fake, BIA, "funcionario", EDITS);
    assert.equal((await send(app, "POST", "/api/companies", { name: "Filial" }, bia)).status, 403);
    const company = await send(app, "POST", "/api/companies", { name: "Filial SP", cnpj: "12.345.678/0001-90" }, ana);
    assert.equal(company.status, 201);
    const { item } = (await company.json()) as Json;
    assert.equal([item.name, item.cnpj, item.active], ["Filial SP", "12345678000190", true]);
    assert.equal((await send(app, "POST", "/api/companies", { name: "X", cnpj: "123" }, ana)).status, 422);
    assert.equal((await send(app, "POST", "/api/categories", { kind: "pagar", name: "Fretes", dreGroup: "receita_bruta" }, ana)).status, 422, "a DRE line of the other kind");
    assert.equal((await send(app, "POST", "/api/contacts", { name: "Papelaria Central", document: "11.222.333/0001-44", isSupplier: true }, bia)).status, 201);

    const boot = await get(app, "/api/bootstrap", bia);
    assert.equal(boot.companies.map((c: Json) => c.name), ["Empresa principal", "Filial SP"]);
    assert.equal(boot.contacts[0].isSupplier, true);
    assert(boot.categories.length > 20, "the starting chart of categories");

    // A bill of one company cannot be paid from another company's account.
    const { item: account } = (await (await send(app, "POST", "/api/accounts", { companyId: item.id, name: "Itaú", openingCents: 10_000_00, openingDate: "2026-01-01" }, ana)).json()) as Json;
    const { titles: [rent] } = (await (await send(app, "POST", "/api/titles", RENT, ana)).json()) as Json;
    const refused = await send(app, "POST", "/api/titles/pay", { ids: [rent.id], date: "2026-03-05", accountId: account.id }, ana);
    assert.equal(refused.status, 409);
    assert(((await refused.json()) as Json).error.message.includes("outra empresa"));
  });

  chancela("cash flow, DRE and cost centers add up", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrador");
    const { item: center } = (await (await send(app, "POST", "/api/cost-centers", { name: "Comercial" }, ana)).json()) as Json;
    const { item: other } = (await (await send(app, "POST", "/api/cost-centers", { name: "Operações" }, ana)).json()) as Json;
    await send(app, "PUT", "/api/accounts/ac_caixa", { companyId: "co_principal", name: "Caixa", openingCents: 1_000_00, openingDate: "2026-01-01" }, ana);
    const make = async (body: Json) => ((await (await send(app, "POST", "/api/titles", { ...RENT, ...body }, ana)).json()) as Json).titles[0];
    const sale = await make({ kind: "receber", categoryId: "cat_servicos", description: "Consultoria", amountCents: 5_000_00, issueDate: "2026-03-10", dueDate: "2026-03-10",
      allocations: [{ costCenterId: center.id, share: 6000 }, { costCenterId: other.id, share: 4000 }], payNow: true, paidDate: "2026-03-12", accountId: "ac_caixa" });
    assert.equal(sale.status, "pago");
    await make({ amountCents: 2_000_00, payNow: true, paidDate: "2026-03-05", accountId: "ac_caixa" }); // rent, March
    await make({ categoryId: "cat_impostos_vendas", description: "Simples", amountCents: 300_00, issueDate: "2026-03-31", dueDate: "2026-04-20" }); // open

    const flow = await get(app, "/api/cashflow?from=2026-03-01&to=2026-04-30&group=month", ana);
    assert.equal(flow.openingCents, 1_000_00);
    assert.equal(flow.rows.map((row: Json) => [row.period, row.inRealized, row.outRealized]), [["2026-03", 5_000_00, 2_000_00], ["2026-04", 0, 0]]);

    const dre = await get(app, "/api/dre?year=2026", ana);
    const line = (key: string) => dre.lines.find((item: Json) => item.key === key);
    assert.equal(line("receita_bruta").values[2], 5_000_00);
    assert.equal(line("receita_liquida").values[2], 4_700_00, "competência: the tax counts in March");
    assert.equal(line("lucro_liquido").total, 2_700_00);
    const cash = await get(app, "/api/dre?year=2026&regime=caixa", ana);
    assert.equal(cash.lines.find((item: Json) => item.key === "lucro_liquido").total, 3_000_00, "caixa: the open tax does not count");
    const onlyCenter = await get(app, `/api/dre?year=2026&costCenter=${center.id}`, ana);
    assert.equal(onlyCenter.lines[0].total, 3_000_00, "60% of the sale");

    const centers = await get(app, "/api/cost-center-report?from=2026-03-01&to=2026-03-31", ana);
    assert.equal(centers.items.find((item: Json) => item.costCenterId === center.id).incomeCents, 3_000_00);
    assert.equal(centers.items.find((item: Json) => item.costCenterId === null).resultCents, -(2_000_00 + 300_00), "rent and tax have no split");

    const board = await get(app, "/api/dashboard", ana);
    assert.equal(board.totalCents, 4_000_00);
  });

  chancela("a bank statement is imported once and reconciled", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrador");
    const { titles: [rent] } = (await (await send(app, "POST", "/api/titles", RENT, ana)).json()) as Json;
    const ofx = `OFXHEADER:100
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260306120000[-3:BRT]<TRNAMT>-2500.00<FITID>A1<MEMO>PIX ENVIADO IMOBILIARIA</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260307<TRNAMT>-12,90<FITID>A2<MEMO>TARIFA PACOTE</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20260308<TRNAMT>100.00<FITID>A3<MEMO>PIX RECEBIDO</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
    const first = (await (await send(app, "POST", "/api/accounts/ac_caixa/statement", { ofx }, ana)).json()) as Json;
    assert.equal([first.imported, first.skipped], [3, 0]);
    const again = (await (await send(app, "POST", "/api/accounts/ac_caixa/statement", { ofx }, ana)).json()) as Json;
    assert.equal([again.imported, again.skipped], [0, 3]);

    const statement = await get(app, "/api/accounts/ac_caixa/statement?from=2026-03-01&to=2026-03-31", ana);
    const [credit, fee, pix] = statement.lines;
    assert.equal([pix.amountCents, fee.amountCents, credit.amountCents], [-2_500_00, -1290, 100_00]);
    assert.equal(pix.suggestions.map((item: Json) => item.id), [rent.id], "the open rent of the same amount");

    assert.equal((await send(app, "POST", `/api/bank-lines/${credit.id}/match`, { titleId: rent.id }, ana)).status, 409, "money in does not pay a bill to pay");
    assert.equal((await send(app, "POST", `/api/bank-lines/${pix.id}/match`, { titleId: rent.id }, ana)).status, 200);
    const paid = (await get(app, `/api/titles/${rent.id}`, ana)).title;
    assert.equal([paid.status, paid.paidDate, paid.paidCents, paid.reconciled], ["pago", "2026-03-06", 2_500_00, true]);

    assert.equal((await send(app, "POST", `/api/bank-lines/${fee.id}/create`, { categoryId: "cat_tarifas" }, ana)).status, 201);
    assert.equal((await send(app, "POST", `/api/bank-lines/${credit.id}/ignore`, {}, ana)).status, 200);
    const after = await get(app, "/api/accounts/ac_caixa/statement?from=2026-03-01&to=2026-03-31", ana);
    assert.equal(after.lines.map((line: Json) => line.status), ["ignorado", "conciliado", "conciliado"]);
    assert.equal((await get(app, "/api/titles?status=pagos", ana)).titles.find((item: Json) => item.categoryId === "cat_tarifas").paidCents, 1290);
  });

  chancela("a bill that makes no sense is refused, field by field", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrador");
    const bad: [Json, string][] = [
      [{ kind: "transferencia" }, "kind"],
      [{ description: "   " }, "description"],
      [{ amountCents: 0 }, "amountCents"],
      [{ amountCents: 10.5 }, "amountCents"],
      [{ dueDate: "2026-02-30" }, "dueDate"],
      [{ categoryId: "cat_servicos" }, "categoryId"],
      [{ companyId: "co_nope" }, "companyId"],
      [{ allocations: [{ costCenterId: "cc_a", share: 5000 }] }, "allocations"],
      [{ installments: 500 }, "installments"],
    ];
    for (const [change, field] of bad) {
      const refused = await send(app, "POST", "/api/titles", { ...RENT, ...change }, ana);
      const { error } = (await refused.json()) as Json;
      assert.equal([refused.status, Object.keys(error.fields)], [422, [field]], JSON.stringify(change));
    }
    assert.equal((await send(app, "POST", "/api/titles", "not json", ana)).status, 400);
    assert.equal((await get(app, "/api/titles?status=todos", ana)).titles, []);
  });

  chancela("example data is loaded and removed by an administrator, leaving real data alone", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrador");
    const bia = signIn(fake, BIA, "funcionario", EDITS);
    const { titles: [real] } = (await (await send(app, "POST", "/api/titles", RENT, ana)).json()) as Json;
    assert.equal((await send(app, "POST", "/api/demo", undefined, bia)).status, 403);
    assert.equal((await send(app, "POST", "/api/demo", undefined, ana)).status, 201);
    assert.equal((await send(app, "POST", "/api/demo", undefined, ana)).status, 409, "only once");
    const board = await get(app, "/api/dashboard", ana);
    assert.equal([board.demo, board.accounts.length, board.unreconciled], [true, 4, 5]);
    const all = await get(app, "/api/titles?status=todos", ana);
    assert(all.titles.length > 60, "months of bills");
    for (const status of ["pago", "aberto", "aguardando"]) assert(all.titles.some((t: Json) => t.status === status), status);
    const dre = await get(app, "/api/dre?year=2026&company=co_demo_servicos", ana);
    assert(dre.lines[0].total > 0, "revenue in the DRE");

    assert.equal((await send(app, "DELETE", "/api/demo", undefined, ana)).status, 200);
    const after = await get(app, "/api/titles?status=todos", ana);
    assert.equal(after.titles.map((t: Json) => t.id), [real.id]);
    const boot = await get(app, "/api/bootstrap", ana);
    assert.equal([boot.companies.length, boot.accounts.length, boot.contacts.length, boot.costCenters.length], [1, 1, 0, 0]);
    assert.equal((await get(app, "/api/dashboard", ana)).demo, false);
  });

  chancela("a bill paid in part, with interest or a discount: the rest stays open and the DRE shows each part", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrador");
    const cia = signIn(fake, "cia@exemplo.com", "funcionario", EDITS_AND_APPROVES);
    const { item: center } = (await (await send(app, "POST", "/api/cost-centers", { name: "Adm" }, ana)).json()) as Json;
    const { titles: [rent] } = (await (await send(app, "POST", "/api/titles", { ...RENT, allocations: [{ costCenterId: center.id, share: 10000 }] }, ana)).json()) as Json;
    const pay = { ids: [rent.id], date: "2026-03-10", accountId: "ac_caixa" };

    assert.equal((await send(app, "POST", "/api/titles/pay", { ...pay, principalCents: 3_000_00 }, ana)).status, 422, "more than the bill is interest, not principal");
    assert.equal((await send(app, "POST", "/api/titles/pay", { ...pay, principalCents: 100_00, discountCents: 200_00 }, ana)).status, 422, "a discount above what is paid");

    // R$ 1.000 of the R$ 2.500 rent, late: R$ 30 of interest and fines.
    const partial = (await (await send(app, "POST", "/api/titles/pay", { ...pay, principalCents: 1_000_00, interestCents: 30_00 }, ana)).json()) as Json;
    assert.equal([partial.cents, partial.restCents], [1_030_00, 1_500_00]);
    const paid = (await get(app, `/api/titles/${rent.id}`, ana)).title;
    assert.equal([paid.status, paid.amountCents, paid.paidCents, paid.interestCents], ["pago", 1_000_00, 1_030_00, 30_00]);
    const [rest] = (await get(app, "/api/titles?kind=pagar&status=abertos", ana)).titles;
    assert.equal([rest.amountCents, rest.splitFrom, rest.dueDate, rest.status, rest.allocations.length], [1_500_00, rent.id, "2026-03-05", "vencido", 1]);

    // The rest, paid with a R$ 50 discount.
    assert.equal((await send(app, "POST", "/api/titles/pay", { ids: [rest.id], date: "2026-03-20", accountId: "ac_caixa", principalCents: 1_500_00, discountCents: 50_00 }, ana)).status, 200);
    const dre = await get(app, "/api/dre?year=2026&regime=caixa", ana);
    const line = (key: string) => dre.lines.find((item: Json) => item.key === key);
    assert.equal(line("despesas_administrativas").values[2], 2_500_00, "the rent itself, in full");
    assert.equal(line("despesa_financeira").categories.map((c: Json) => [c.name, c.total]), [["Juros e multas pagos", 30_00]]);
    assert.equal(line("receita_financeira").categories.map((c: Json) => [c.name, c.total]), [["Descontos obtidos", 50_00]]);
    assert.equal(line("lucro_liquido").total, -(2_500_00 + 30_00 - 50_00));
    assert.equal((await get(app, "/api/dashboard", ana)).totalCents, -(1_030_00 + 1_450_00), "the bank saw what was really paid");

    // Reversing the first payment while its rest is paid is refused; reversing both joins them again.
    assert.equal((await send(app, "POST", "/api/titles/unpay", { ids: [rent.id] }, cia)).status, 409);
    assert.equal((await send(app, "POST", "/api/titles/unpay", { ids: [rest.id] }, cia)).status, 200);
    assert.equal((await send(app, "POST", "/api/titles/unpay", { ids: [rent.id] }, cia)).status, 200);
    const all = (await get(app, "/api/titles?status=todos", ana)).titles;
    assert.equal(all.map((t: Json) => [t.id, t.amountCents, t.status, t.interestCents]), [[rent.id, 2_500_00, "vencido", 0]]);

    // Several bills at once are paid in full; the old paidCents still means "the total".
    const { titles: [other] } = (await (await send(app, "POST", "/api/titles", RENT, ana)).json()) as Json;
    assert.equal((await send(app, "POST", "/api/titles/pay", { ids: [rent.id, other.id], date: "2026-03-10", accountId: "ac_caixa", interestCents: 1 }, ana)).status, 422);
    await send(app, "POST", "/api/titles/pay", { ids: [other.id], date: "2026-03-10", accountId: "ac_caixa", paidCents: 2_520_00 }, ana);
    assert.equal((await get(app, `/api/titles/${other.id}`, ana)).title.interestCents, 20_00);
  });

  chancela("files are attached to a bill, opened safely and removed by who may", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrador");
    const bia = signIn(fake, BIA, "funcionario", EDITS);
    const dan = signIn(fake, "dan@exemplo.com", "funcionario", EDITS);
    const eve = signIn(fake, "eve@exemplo.com", "visitante", READS);
    const { titles: [rent] } = (await (await send(app, "POST", "/api/titles", RENT, bia)).json()) as Json;
    const upload = (body: BodyInit, name: string, cookie: string, type = "application/octet-stream") =>
      app.fetch(`/api/titles/${rent.id}/attachments?name=${encodeURIComponent(name)}`, { method: "POST", headers: { Cookie: cookie, "Content-Type": type }, body });

    const pdf = new TextEncoder().encode("%PDF-1.4 boleto de exemplo");
    assert.equal((await upload(pdf, "boleto.pdf", eve)).status, 403, "a viewer only sees");
    const sent = await upload(pdf, "Boleto março.pdf", bia);
    assert.equal(sent.status, 201);
    const { item } = (await sent.json()) as Json;
    assert.equal([item.name, item.contentType, item.size], ["Boleto março.pdf", "application/pdf", pdf.length]);

    // A page disguised as an image is kept as a download, never shown as a page.
    const { item: fake1 } = (await (await upload("<script>alert(1)</script>", "foto.png", bia, "image/png")).json()) as Json;
    assert.equal(fake1.contentType, "application/octet-stream");
    const download = await app.fetch(`/api/attachments/${fake1.id}`, { headers: { Cookie: eve } });
    assert.equal([download.headers.get("Content-Type"), download.headers.get("Content-Disposition")?.startsWith("attachment"), download.headers.get("X-Content-Type-Options")],
      ["application/octet-stream", true, "nosniff"]);

    // A file bigger than 1 MB comes back whole.
    const big = new Uint8Array(2_500_000).map((_, index) => index % 251);
    big.set([0x89, 0x50, 0x4e, 0x47]);
    const { item: image } = (await (await upload(big, "foto.png", bia)).json()) as Json;
    const back = await app.fetch(`/api/attachments/${image.id}`, { headers: { Cookie: eve } });
    assert.equal(back.headers.get("Content-Type"), "image/png");
    const bytes = new Uint8Array(await back.arrayBuffer());
    assert.equal([bytes.length, bytes[1000], bytes[2_499_999]], [big.length, big[1000], big[2_499_999]]);
    assert.equal((await upload(new Uint8Array(5 * 1024 * 1024 + 1), "enorme.pdf", bia)).status, 413);

    const listed = await get(app, `/api/titles/${rent.id}/attachments`, eve);
    assert.equal(listed.items.length, 3);
    assert.equal((await get(app, `/api/titles/${rent.id}`, eve)).title.attachmentCount, 3);
    assert.equal((await send(app, "DELETE", `/api/attachments/${item.id}`, undefined, dan)).status, 403, "someone else's file");
    assert.equal((await send(app, "DELETE", `/api/attachments/${item.id}`, undefined, bia)).status, 204);
    assert((await get(app, `/api/titles/${rent.id}`, ana)).history.some((h: Json) => h.action === "anexou"));

    // Deleting the bill takes its files with it.
    assert.equal((await send(app, "DELETE", `/api/titles/${rent.id}`, undefined, ana)).status, 204);
    assert.equal((await app.fetch(`/api/attachments/${image.id}`, { headers: { Cookie: ana } })).status, 404);
  });

  chancela("bills are imported from a spreadsheet all at once, or not at all", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrador");
    const bia = signIn(fake, BIA, "funcionario", EDITS);
    const base = { kind: "pagar", companyId: "co_principal" };
    const rows = [
      { line: 2, description: "Conta de luz", amountCents: 450_00, dueDate: "2026-03-10", category: "energia, agua, telefone e internet", contact: "Enel" },
      { line: 3, description: "Aluguel", amountCents: 2_500_00, dueDate: "2026-03-05", category: "Aluguel e Condomínio", contact: "enel " },
      { line: 4, description: "Café", amountCents: 80_00, dueDate: "2026-03-07" },
    ];
    const missing = await send(app, "POST", "/api/titles/import", { ...base, rows }, bia);
    assert.equal(missing.status, 422);
    assert.equal(Object.values(((await missing.json()) as Json).error.fields), ["Linha 4: Falta a categoria: preencha na planilha ou escolha uma categoria padrão."]);
    const wrong = await send(app, "POST", "/api/titles/import", { ...base, categoryId: "cat_material", rows: [...rows, { line: 5, description: "X", amountCents: 1, dueDate: "2026-02-30", category: "Nada" }] }, bia);
    assert.equal(((await wrong.json()) as Json).error.fields["linha 5"], "Linha 5: Vencimento: informe uma data válida.");
    assert.equal((await get(app, "/api/titles?status=todos", ana)).titles, [], "nothing was imported");

    const done = await send(app, "POST", "/api/titles/import", { ...base, categoryId: "cat_material", rows }, bia);
    assert.equal([done.status, ((await done.json()) as Json).contactsCreated], [201, 1]);
    const list = (await get(app, "/api/titles?status=todos", ana)).titles;
    assert.equal(list.map((t: Json) => [t.description, t.categoryId, t.contactName, t.status]), [
      ["Aluguel", "cat_aluguel", "Enel", "aguardando"], ["Café", "cat_material", null, "aguardando"], ["Conta de luz", "cat_utilidades", "Enel", "aguardando"]]);

    // Already paid bills to pay need an approver and the bank account.
    const paid = [{ description: "Internet", amountCents: 99_90, dueDate: "2026-02-10", paidDate: "2026-02-10", category: "cat" }];
    assert.equal((await send(app, "POST", "/api/titles/import", { ...base, categoryId: "cat_utilidades", accountId: "ac_caixa", rows: [{ ...paid[0], category: "" }] }, bia)).status, 403);
    assert.equal((await send(app, "POST", "/api/titles/import", { ...base, categoryId: "cat_utilidades", rows: [{ ...paid[0], category: "" }] }, ana)).status, 422);
    assert.equal((await send(app, "POST", "/api/titles/import", { ...base, categoryId: "cat_utilidades", accountId: "ac_caixa", rows: [{ ...paid[0], category: "" }] }, ana)).status, 201);
    assert.equal((await get(app, "/api/titles?status=pagos", ana)).titles[0].paidCents, 99_90);
  });

  chancela("a closed month cannot change until an administrator reopens it", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrador");
    const cia = signIn(fake, "cia@exemplo.com", "funcionario", EDITS_AND_APPROVES);
    const { titles: [rent] } = (await (await send(app, "POST", "/api/titles", RENT, ana)).json()) as Json; // competência 01/03
    const { titles: [paid] } = (await (await send(app, "POST", "/api/titles", { ...RENT, description: "Luz", payNow: true, paidDate: "2026-03-10", accountId: "ac_caixa" }, ana)).json()) as Json;

    assert.equal((await send(app, "PUT", "/api/companies/co_principal/closing", { closedUntil: "2026-03-31" }, cia)).status, 403);
    assert.equal((await send(app, "PUT", "/api/companies/co_principal/closing", { closedUntil: "2026-03-31" }, ana)).status, 200);
    assert.equal((await get(app, "/api/bootstrap", ana)).companies[0].closedUntil, "2026-03-31");

    const closed = async (response: Promise<Response>) => assert.equal((await response).status, 409);
    await closed(send(app, "POST", "/api/titles", { ...RENT, issueDate: "2026-03-15" }, ana));
    await closed(send(app, "POST", "/api/titles/pay", { ids: [rent.id], date: "2026-03-20", accountId: "ac_caixa" }, ana));
    await closed(send(app, "POST", "/api/titles/unpay", { ids: [paid.id] }, ana));
    await closed(send(app, "POST", "/api/titles/cancel", { ids: [rent.id] }, ana));
    await closed(send(app, "PUT", `/api/titles/${rent.id}`, { ...RENT, amountCents: 3_000_00 }, ana));
    await closed(send(app, "DELETE", `/api/titles/${paid.id}`, undefined, ana));
    const { item: bank } = (await (await send(app, "POST", "/api/accounts", { companyId: "co_principal", name: "Banco", openingDate: "2026-01-01" }, ana)).json()) as Json;
    await closed(send(app, "POST", "/api/transfers", { fromAccountId: "ac_caixa", toAccountId: bank.id, amountCents: 100_00, date: "2026-03-15" }, ana));

    // What does not change the reports still may: a new due date, and paying the old bill this month.
    assert.equal((await send(app, "PUT", `/api/titles/${rent.id}`, { ...RENT, dueDate: "2026-04-10", description: "Aluguel renegociado" }, ana)).status, 200);
    assert.equal((await send(app, "POST", "/api/titles/pay", { ids: [rent.id], date: "2026-04-10", accountId: "ac_caixa" }, ana)).status, 200);

    assert.equal((await send(app, "PUT", "/api/companies/co_principal/closing", { closedUntil: null }, ana)).status, 200);
    assert.equal((await send(app, "POST", "/api/titles/unpay", { ids: [paid.id] }, ana)).status, 200);
    const history = await get(app, "/api/audit", ana);
    assert.equal(history.items.filter((item: Json) => item.entity === "companies").map((item: Json) => item.action), ["reabriu", "fechou"]);
  });

  chancela("overdue report and budget", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrador");
    const bia = signIn(fake, BIA, "funcionario", EDITS);
    const { item: client } = (await (await send(app, "POST", "/api/contacts", { name: "Cliente Atrasado", isCustomer: true }, ana)).json()) as Json;
    const sale = { kind: "receber", companyId: "co_principal", contactId: client.id, categoryId: "cat_servicos", description: "Serviço", amountCents: 1_000_00, issueDate: "2026-01-05" };
    const day = (offset: number) => new Date(Date.now() - 3 * 3600_000 - offset * 86_400_000).toISOString().slice(0, 10);
    await send(app, "POST", "/api/titles", { ...sale, dueDate: day(10) }, ana);
    await send(app, "POST", "/api/titles", { ...sale, dueDate: day(100), amountCents: 500_00 }, ana);
    await send(app, "POST", "/api/titles", { ...sale, contactId: null, dueDate: day(-5), amountCents: 300_00 }, ana); // not due yet

    const aging = await get(app, "/api/aging?kind=receber", bia);
    assert.equal(aging.items.map((item: Json) => [item.name, item.count, item.totalCents, item.days, item.bracketsCents]),
      [["Cliente Atrasado", 2, 1_500_00, 100, [1_000_00, 0, 0, 500_00]]]);
    assert.equal([aging.overdueCents, aging.upcomingCents], [1_500_00, 300_00]);

    const months = Array(12).fill(0);
    months[0] = 2_000_00;
    assert.equal((await send(app, "PUT", "/api/budget", { companyId: "co_principal", categoryId: "cat_servicos", year: 2026, months }, bia)).status, 403);
    assert.equal((await send(app, "PUT", "/api/budget", { companyId: "co_principal", categoryId: "cat_servicos", year: 2026, months: [1] }, ana)).status, 422);
    assert.equal((await send(app, "PUT", "/api/budget", { companyId: "co_principal", categoryId: "cat_servicos", year: 2026, months }, ana)).status, 200);
    const budget = await get(app, "/api/budget?year=2026&company=co_principal", bia);
    const services = budget.items.find((item: Json) => item.categoryId === "cat_servicos");
    assert.equal([services.budget[0], services.actual[0], services.budget[1]], [2_000_00, 1_800_00, 0]);
  });

  chancela("the daily e-mail goes once, at the chosen hour, with what is late and due", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrador");
    const bia = signIn(fake, BIA, "funcionario", EDITS);
    assert.equal((await app.fetch("/api/email-settings", { headers: { Cookie: bia } })).status, 403);
    const initial = await get(app, "/api/email-settings", ana);
    assert.equal([initial.enabled, initial.keyConfigured, initial.recipients], [false, true, []]);

    // Thursday 05/03/2026. Due today (approved), waiting for approval, late to receive, and one too far ahead.
    await send(app, "POST", "/api/titles", RENT, ana);
    await send(app, "POST", "/api/titles", { ...RENT, description: "Internet <fibra>", amountCents: 199_90, dueDate: "2026-03-06" }, bia);
    await send(app, "POST", "/api/titles", { kind: "receber", companyId: "co_principal", categoryId: "cat_servicos", description: "Consultoria", amountCents: 800_00, issueDate: "2026-02-01", dueDate: "2026-03-01" }, ana);
    await send(app, "POST", "/api/titles", { ...RENT, description: "Seguro", dueDate: "2026-03-20" }, ana);

    const refused = await send(app, "PUT", "/api/email-settings", { enabled: true, sender: "nao é email", recipients: "ana@exemplo.com, errado" }, ana);
    assert.equal(refused.status, 422);
    assert.equal(Object.keys(((await refused.json()) as Json).error.fields).sort(), ["recipients", "sender"]);
    const saved = await send(app, "PUT", "/api/email-settings",
      { enabled: true, sender: "Financeiro <financeiro@exemplo.com>", recipients: "ANA@exemplo.com, bia@exemplo.com; ana@exemplo.com", hour: 8, daysAhead: 3, weekdaysOnly: true }, ana);
    assert.equal(saved.status, 200);
    assert.equal(((await saved.json()) as Json).recipients, [ANA, BIA]);

    await app.runCron("2026-03-05T10:00:00Z"); // 07h in Brasília: not yet
    assert.equal(fake.mails.length, 0);
    await app.runCron("2026-03-05T11:00:00Z"); // 08h
    await app.runCron("2026-03-05T11:00:00Z"); // the same hour again sends nothing more
    assert.equal(fake.mails.length, 1);
    const [mail] = fake.mails;
    assert.equal([mail.authorization, mail.idempotencyKey, mail.from, mail.to], [`Bearer ${RESEND_KEY}`, "aviso-2026-03-05", "Financeiro <financeiro@exemplo.com>", [ANA, BIA]]);
    assert.equal(mail.subject, "Moljud Financeiro · 05/03/2026: 1 a pagar hoje, 1 aguardando aprovação, 1 a receber em atraso");
    assert(mail.text.includes("05/03/2026  R$ 2.500,00  Aluguel") && mail.text.includes("Consultoria") && !mail.text.includes("Seguro"), mail.text);
    assert(mail.html.includes("Internet &#60;fibra&#62;") && !mail.html.includes("<fibra>"), "text from people is escaped in the e-mail");
    const after = await get(app, "/api/email-settings", ana);
    assert.equal(after.lastSent, "2026-03-05");
    assert(after.lastResult.includes("Enviado para"), after.lastResult);

    await app.runCron("2026-03-07T11:00:00Z"); // Saturday: weekdays only
    assert.equal(fake.mails.length, 1);

    // The test button says plainly when Resend refuses.
    fake.resendStatus = 403;
    const failed = await send(app, "POST", "/api/email-settings/test", undefined, ana);
    assert.equal(failed.status, 502);
    assert(((await failed.json()) as Json).error.message.includes("domínio do remetente"));
    fake.resendStatus = 200;
    assert.equal((await send(app, "POST", "/api/email-settings/test", undefined, ana)).status, 200);
    assert(fake.mails.at(-1)!.subject.startsWith("[Teste] "));
    assert.equal((await send(app, "POST", "/api/email-settings/test", undefined, bia)).status, 403);
  }, { ...secrets, RESEND_API_KEY: RESEND_KEY });

  chancela("without the Resend key nothing is sent, and the screen says why", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrador");
    assert.equal((await get(app, "/api/email-settings", ana)).keyConfigured, false);
    await send(app, "PUT", "/api/email-settings", { enabled: true, sender: "financeiro@exemplo.com", recipients: [ANA], hour: 8 }, ana);
    const failed = await send(app, "POST", "/api/email-settings/test", undefined, ana);
    assert.equal(failed.status, 502);
    assert(((await failed.json()) as Json).error.message.includes("RESEND_API_KEY"));
    assert.equal(fake.mails.length, 0);
  });
}
