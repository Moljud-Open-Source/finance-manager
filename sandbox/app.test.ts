import type { App, Tests } from "../deps/testing.ts";
import { accessOf, administers } from "./chancela.ts";
import { addMonths, today } from "./check.ts";
import { LABEL } from "./label.ts";
import { monthCost, terminationCost, worksIn } from "./payroll.ts";
import { breakEven, project } from "./scenarios.ts";

// The users come from Chancela, so every test answers this app's calls to it with a
// small stand-in: who exists and which tokens open what.

const URL_ = "https://chancela.example.com";
const KEY = "chk_madeupmadeupmadeupmadeupmadeupmadeupmade"; // made up for tests
const secrets = { CHANCELA_URL: `${URL_}/`, CHANCELA_API_KEY: KEY };
const ANA = "ana@example.com";
const BIA = "bia@example.com";

type Json = Record<string, any>;
type Fake = {
  users: Map<string, { active: boolean; admin?: boolean; root?: unknown; props: Json }>;
  schemas: Json[]; // what the app sent to PUT /api/v1/schema
  sessions: Map<string, string>; // this app's cookie token -> e-mail
  codes: Map<string, string>; // one-time code -> e-mail
  apiTokens: Map<string, string>; // cht_… -> e-mail
  origins: string[]; // the sites registered for this app; empty: any address is accepted
  down: boolean;
  calls: string[];
  mails: Json[]; // what was sent to Resend, with the headers that matter
  resendStatus: number; // what Resend answers
  asked: Json[]; // what was sent to Anthropic, with the key it came with
  anthropicStatus: number; // what Anthropic answers
};

function answer(fake: Fake, request: Request, body: Json | null): Response {
  const url = new URL(request.url);
  fake.calls.push(`${request.method} ${url.pathname}`);
  if (url.origin === "https://api.resend.com" && url.pathname === "/emails") {
    fake.mails.push({ ...body, authorization: request.headers.get("Authorization"), idempotencyKey: request.headers.get("Idempotency-Key") });
    return fake.resendStatus === 200
      ? Response.json({ id: `email_${fake.mails.length}` })
      : Response.json({ statusCode: fake.resendStatus, name: "validation_error", message: "The example.com domain is not verified." }, { status: fake.resendStatus });
  }
  if (url.origin === "https://api.anthropic.com" && url.pathname === "/v1/messages") {
    fake.asked.push({ ...body, authorization: request.headers.get("Authorization") });
    return fake.anthropicStatus === 200
      ? Response.json({ id: "msg_made_up", type: "message", role: "assistant", model: body?.model, content: [{ type: "text", text: "Cash is tight in the next days.\n- Pay the rent on 05/03/2026." }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } })
      : Response.json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, { status: fake.anthropicStatus });
  }
  if (fake.down) return new Response("bad gateway", { status: 502 });
  if (url.origin !== URL_) return new Response("not chancela", { status: 404 });
  if (request.headers.get("Authorization") !== `Bearer ${KEY}`) return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
  const seen = (email: string | undefined) => {
    const user = email ? fake.users.get(email) : undefined;
    return user?.active ? { valid: true, email, expires_at: Date.now() + 3_600_000, admin: user.admin === true, root: user.root ?? false, props: user.props } : null;
  };
  if (url.pathname === "/api/v1/schema" && request.method === "PUT") {
    fake.schemas.push(body ?? {});
    return Response.json({ ok: true, keys: Object.keys(body?.properties ?? {}).length, created: [], updated: [], unchanged: [], removed: [], dropped: 0 });
  }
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

/** Adds the person to the stand-in (an administrator of Chancela, or with this app's props) and returns the cookie of a browser where they are signed in. */
function signIn(fake: Fake, email: string, access: "admin" | Json = {}): string {
  fake.users.set(email, access === "admin" ? { active: true, admin: true, props: {} } : { active: true, props: { ...access } });
  const token = `session-token-of-${email.split("@")[0]}-0000`;
  fake.sessions.set(token, email);
  return `chancela_app_session=${token}`;
}

// The props of this app.
const READS = { readAll: true };
const WRITES = { writeAll: true };

const RESEND_KEY = "re_madeupmadeupmadeupmadeup"; // made up for tests

const RENT = { kind: "payable", companyId: "co_main", categoryId: "cat_rent", description: "Rent", amountCents: 250_000, issueDate: "2026-03-01", dueDate: "2026-03-05" };

export default function ({ test, assert }: Tests) {
  /** A test with the two secrets set and the stand-in answering as Chancela. */
  function chancela(name: string, run: (app: App, fake: Fake) => Promise<void>, withSecrets: Record<string, string> = secrets) {
    const fake: Fake = { users: new Map(), schemas: [], sessions: new Map(), codes: new Map(), apiTokens: new Map(), origins: [], down: false, calls: [], mails: [], resendStatus: 200, asked: [], anthropicStatus: 200 };
    test(name, { secrets: withSecrets, http: async (request) => answer(fake, request, request.method === "GET" ? null : ((await request.json().catch(() => null)) as Json | null)) },
      (app) => run(app, fake));
  }
  const send = (app: App, method: string, path: string, body?: unknown, cookie = "") =>
    app.fetch(path, { method, headers: cookie ? { Cookie: cookie } : {}, body: body === undefined ? undefined : JSON.stringify(body) });
  const get = async (app: App, path: string, cookie: string) => (await (await app.fetch(path, { headers: { Cookie: cookie } })).json()) as Json;
  const cookiesOf = (response: Response) => response.headers.getSetCookie().map((line) => line.split(";")[0]);

  test("being an administrator of Chancela, or this app's props with the value true, decide what one may do", () => {
    const none = { read: false, edit: false };
    const all = { read: true, edit: true };
    const reads = { read: true, edit: false };
    // An administrator of Chancela may do everything, whatever the props say.
    assert.equal(accessOf(true, {}), { admin: true, can: all });
    assert.equal(accessOf(true, { readAll: false, writeAll: false }), { admin: true, can: all });
    assert.equal(accessOf(true, null), { admin: true, can: all });
    // Anyone else: writeAll does everything too, readAll only reads, nothing else gets in.
    assert.equal(accessOf(false, { ...WRITES }), { admin: false, can: all });
    assert.equal(accessOf(false, { ...READS, ...WRITES }), { admin: false, can: all });
    assert.equal(accessOf(false, { ...READS }), { admin: false, can: reads });
    assert.equal(accessOf(false, { ...READS, writeAll: false }), { admin: false, can: reads });
    assert.equal(accessOf(false, {}), { admin: false, can: none });
    // Only the boolean true grants; "admin" has to be the boolean true too.
    for (const value of [false, "true", 1, "1", null, {}, [true]]) {
      for (const prop of ["readAll", "writeAll"]) assert.equal(accessOf(false, { [prop]: value }).can, none, `${prop}: ${JSON.stringify(value)}`);
      assert.equal(accessOf(value, { ...WRITES }).admin, false, `admin: ${JSON.stringify(value)}`);
    }
    // Anything that is not one of this app's props gives nothing, the old names included.
    for (const prop of ["finance.readAll", "finance.editAll", "finance.approve", "role", "admin", "ReadAll", "write_all"]) {
      assert.equal(accessOf(false, { [prop]: true, role: "admin" }).can, none, prop);
    }
    for (const props of [null, "admin", ["writeAll"], 7]) assert.equal(accessOf(false, props), { admin: false, can: none }, JSON.stringify(props));
  });

  test("an administrator or the root of Chancela administers here; only the boolean true counts", () => {
    for (const answer of [{ admin: true }, { root: true }, { admin: false, root: true }, { admin: true, root: false }]) {
      assert.equal(administers(answer), true, JSON.stringify(answer));
    }
    for (const answer of [{}, { admin: false, root: false }, { admin: "true" }, { root: 1 }, { props: { admin: true, root: true } }, null, undefined, "root", [true]]) {
      assert.equal(administers(answer), false, JSON.stringify(answer));
    }
  });

  chancela("the app sends its schema to Chancela once, before the first question about a person", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    assert.equal((await app.fetch("/api/titles", { headers: { Cookie: ana } })).status, 200);
    assert.equal((await app.fetch("/api/titles", { headers: { Cookie: ana } })).status, 200);
    assert.equal(fake.calls.filter((call) => call === "PUT /api/v1/schema").length <= 1, true, "at most once per instance");
    if (fake.schemas.length > 0) {
      const [schema] = fake.schemas;
      assert.equal(Object.keys(schema.properties).sort(), ["readAll", "writeAll"]);
      for (const key of ["readAll", "writeAll"]) assert.equal([schema.properties[key].type, schema.properties[key].default], ["boolean", false], key);
    }
    assert(fake.calls.indexOf("PUT /api/v1/schema") < fake.calls.indexOf("POST /api/v1/sessions/resolve") || fake.schemas.length === 0, "the schema goes first");
  });

  chancela("who may do what: an administrator of Chancela and writeAll do everything, readAll only sees", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const leo = signIn(fake, "leo@example.com", READS);
    const edu = signIn(fake, "edu@example.com", WRITES);
    const months = Array(12).fill(1_000_00);
    const budget = { companyId: "co_main", categoryId: "cat_services", year: 2026, months };

    // Everyone with a prop reads.
    for (const cookie of [ana, leo, edu]) {
      assert.equal((await app.fetch("/api/titles", { headers: { Cookie: cookie } })).status, 200);
      assert.equal((await app.fetch("/", { headers: { Cookie: cookie } })).status, 200);
    }
    assert.equal((await get(app, "/api/bootstrap", edu)).me, { id: "edu@example.com", admin: false, can: { read: true, edit: true }, username: "edu", email: "edu@example.com" });

    // readAll only reads.
    assert.equal((await send(app, "POST", "/api/titles", RENT, leo)).status, 403);
    assert.equal((await send(app, "POST", "/api/contacts", { name: "Supplier" }, leo)).status, 403);
    assert.equal((await send(app, "PUT", "/api/budget", budget, leo)).status, 403);

    // writeAll registers, pays, approves, cancels, undoes and sets the budget.
    const { titles: [bill] } = (await (await send(app, "POST", "/api/titles", RENT, edu)).json()) as Json;
    assert.equal([bill.status !== "awaiting", bill.approvedBy], [true, "edu@example.com"], "registered by someone who may approve: born approved");
    assert.equal((await send(app, "POST", "/api/titles", { ...RENT, payNow: true, paidDate: "2026-03-05", accountId: "ac_cash" }, edu)).status, 201);
    assert.equal((await send(app, "POST", "/api/contacts", { name: "Supplier" }, edu)).status, 201);
    const pay = { ids: [bill.id], date: "2026-03-05", accountId: "ac_cash" };
    assert.equal((await send(app, "POST", "/api/titles/pay", pay, edu)).status, 200);
    assert.equal(((await (await send(app, "POST", "/api/titles/unpay", { ids: [bill.id] }, edu)).json()) as Json).undone, 1);
    assert.equal(((await (await send(app, "POST", "/api/titles/cancel", { ids: [bill.id] }, edu)).json()) as Json).changed, 1);
    assert.equal((await send(app, "PUT", "/api/budget", budget, edu)).status, 200);

    // Every way of changing something: refused to readAll with the name of the missing prop, open to writeAll,
    // to an administrator and to the root of Chancela (even when the answer says admin false).
    const rosa = signIn(fake, "rosa@example.com");
    fake.users.set("rosa@example.com", { active: true, admin: false, root: true, props: {} });
    const writes: [string, string, unknown?][] = [
      ["POST", "/api/titles", RENT], ["PUT", `/api/titles/${bill.id}`, RENT], ["DELETE", `/api/titles/${bill.id}`],
      ["POST", "/api/titles/approve", { ids: [bill.id] }], ["POST", "/api/titles/pay", pay], ["POST", "/api/titles/unpay", { ids: [bill.id] }], ["POST", "/api/titles/cancel", { ids: [bill.id] }],
      ["POST", "/api/companies", { name: "Branch" }], ["POST", "/api/accounts", {}], ["POST", "/api/categories", {}], ["POST", "/api/cost-centers", {}], ["POST", "/api/contacts", {}],
      ["PUT", "/api/companies/co_main/closing", { closedUntil: "2020-01-31" }], ["PUT", "/api/email-settings", {}], ["POST", "/api/email-settings/test"],
      ["PUT", "/api/budget", budget], ["POST", "/api/demo"], ["DELETE", "/api/demo"],
    ];
    for (const [method, path, body] of writes) {
      const refused = await send(app, method, path, body, leo);
      const { error } = (await refused.json()) as Json;
      assert.equal([refused.status, error.code], [403, "FORBIDDEN"], `readAll: ${method} ${path}`);
      assert(error.message.includes("writeAll") && error.message.includes("Chancela administrator"), "says what is missing and who grants it");
      for (const [who, cookie] of [["writeAll", edu], ["admin", ana], ["root", rosa]]) {
        const status = (await send(app, method, path, body, cookie)).status;
        assert(![401, 403, 405].includes(status), `${who}: ${method} ${path} answered ${status}`);
      }
    }
    // Everything is visible to readAll, the e-mail alerts included.
    for (const path of ["/api/email-settings", "/api/email-settings/preview", "/api/audit", "/api/bootstrap"]) assert.equal((await app.fetch(path, { headers: { Cookie: leo } })).status, 200, path);
    // A root that is not the boolean true is nothing.
    fake.users.get("leo@example.com")!.root = "true";
    assert.equal((await send(app, "POST", "/api/companies", { name: "Branch" }, leo)).status, 403);
    // A bad Authorization is never saved by a good cookie.
    for (const Authorization of ["Basic YTpi", "Bearer nope", `Bearer cht_${"z".repeat(43)}`]) {
      assert.equal((await app.fetch("/api/titles", { headers: { Cookie: ana, Authorization } })).status, 401, Authorization);
    }
  });

  chancela("without one of this app's props set to true, and not an administrator: no access", async (app, fake) => {
    const ana = signIn(fake, ANA);
    const refused = async (code: string, label: string) => {
      const api = await app.fetch("/api/titles", { headers: { Cookie: ana } });
      assert.equal([api.status, ((await api.json()) as Json).error.code], [403, code], label);
      const page = await app.fetch("/", { headers: { Cookie: ana } });
      assert.equal(page.status, 403, label);
      const html = await page.text();
      assert(html.includes("No access") && !html.includes("app.js"), label);
    };
    for (const props of [{}, { role: "admin" }, { "finance.readAll": true, "finance.editAll": true, "finance.approve": true }, { readAll: false, writeAll: false }, { readAll: "true", writeAll: 1 }]) {
      fake.users.get(ANA)!.props = props;
      await refused("NO_ACCESS", JSON.stringify(props));
    }
    // A prop that is not the boolean true does not add to one that is.
    fake.users.get(ANA)!.props = { ...READS, writeAll: "true" };
    assert.equal((await send(app, "POST", "/api/titles", RENT, ana)).status, 403);
    assert.equal((await send(app, "POST", "/api/titles/approve", { ids: ["t_x"] }, ana)).status, 403);
  });

  chancela("the front page sends a signed-out person to Chancela and takes them back in with the code", async (app, fake) => {
    fake.users.set(ANA, { active: true, admin: true, props: {} });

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
    assert.equal((await get(app, "/api/bootstrap", session)).me, { id: ANA, admin: true, can: { read: true, edit: true }, username: "ana", email: ANA });

    // A code that reaches another browser (no matching state) is not traded.
    fake.codes.set("one-time-code-1111111111", ANA);
    const planted = await app.fetch(`/?s=${state}&chancela_code=one-time-code-1111111111`);
    assert.equal([planted.status, new URL(planted.headers.get("Location") ?? "").origin], [302, URL_]);
    assert(fake.codes.has("one-time-code-1111111111"), "the planted code was never sent to Chancela");

    // Signing out of this app drops its cookie; the page after it does not sign in again by itself.
    const out = await send(app, "POST", "/api/logout", undefined, session);
    assert.equal(out.status, 204);
    assert(out.headers.getSetCookie()[0].startsWith("chancela_app_session=; "));
    const bye = await app.fetch("/signed-out");
    assert.equal(bye.status, 200);
    assert((await bye.text()).includes(`${URL_}/me`));
  });

  chancela("access follows Chancela at once: signed out, demoted, deactivated or without a prop", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    assert.equal((await app.fetch("/api/titles")).status, 401);
    assert.equal((await send(app, "POST", "/api/titles", RENT)).status, 401);
    const foreign = await app.fetch("/api/titles", { method: "POST", headers: { Cookie: ana, Origin: "https://evil.example" }, body: JSON.stringify(RENT) });
    assert.equal(foreign.status, 403);

    // Demoted in Chancela: the very next request only sees.
    fake.users.get(ANA)!.admin = false;
    fake.users.get(ANA)!.props = { ...READS };
    assert.equal((await send(app, "POST", "/api/titles", RENT, ana)).status, 403);

    // No prop: no access, and the front page says why instead of looping.
    for (const props of [{}, { readAll: false }]) {
      fake.users.get(ANA)!.props = props;
      const refused = await app.fetch("/api/titles", { headers: { Cookie: ana } });
      assert.equal([refused.status, ((await refused.json()) as Json).error.code], [403, "NO_ACCESS"]);
      const page = await app.fetch("/", { headers: { Cookie: ana } });
      assert.equal(page.status, 403);
      const html = await page.text();
      assert(html.includes(ANA) && html.includes("<code>readAll</code>") && html.includes("<code>writeAll</code>") && !html.includes("app.js"));
    }

    fake.users.get(ANA)!.admin = true;
    fake.users.get(ANA)!.active = false;
    assert.equal((await app.fetch("/api/titles", { headers: { Cookie: ana } })).status, 401);
    const again = await app.fetch("/", { headers: { Cookie: ana } });
    assert.equal([again.status, new URL(again.headers.get("Location") ?? "").origin], [302, URL_], "back to Chancela's sign-in");
  });

  chancela("a personal API token does what its owner may do", async (app, fake) => {
    signIn(fake, ANA, "admin");
    signIn(fake, BIA, READS);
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
    for (const expected of ["CHANCELA_URL", "CHANCELA_API_KEY", "PUBLIC_ORIGIN", "<code>readAll</code>", "<code>writeAll</code>", "Variables and Secrets"]) {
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
    assert((await refused.text()).includes("refused this app&#39;s address"));

    fake.down = true;
    const down = await app.fetch("/");
    assert.equal(down.status, 503);
    assert((await down.text()).includes("Chancela is down"));
    const api = await app.fetch("/api/titles", { headers: { Cookie: signIn(fake, ANA, "admin") } });
    assert.equal([api.status, ((await api.json()) as Json).error.code], [503, "CHANCELA_UNAVAILABLE"]);
  });

  chancela("bills to pay: registered already approved, then paid in a batch, undone and deleted by who may", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const bia = signIn(fake, BIA, WRITES);
    const cia = signIn(fake, "cia@example.com", WRITES);
    const leo = signIn(fake, "leo@example.com", READS);

    // Whoever registers may also approve, so a bill is born approved.
    const created = await send(app, "POST", "/api/titles", { ...RENT, allocations: [{ costCenterId: "cc_x", share: 10000 }] }, bia);
    assert.equal(created.status, 422, "a cost center that does not exist");
    const { titles: [rent] } = (await (await send(app, "POST", "/api/titles", RENT, bia)).json()) as Json;
    assert.equal([rent.status !== "awaiting", rent.approvedBy, rent.categoryName], [true, BIA, "Rent and building fees"]);
    const pay = { ids: [rent.id], date: "2026-03-05", accountId: "ac_cash" };
    assert.equal((await send(app, "POST", "/api/titles/pay", pay, leo)).status, 403, "a reader does not pay");
    assert.equal((await send(app, "POST", "/api/titles/approve", { ids: [rent.id] }, leo)).status, 403, "nor approves");

    // Three installments of a purchase, registered by an administrator: already approved.
    const { titles: parts } = (await (await send(app, "POST", "/api/titles", { ...RENT, categoryId: "cat_suppliers", description: "Laptops", amountCents: 1_000_00, installments: 3 }, ana)).json()) as Json;
    assert.equal(parts.map((item: Json) => [item.amountCents, item.dueDate, `${item.installment}/${item.installments}`, item.status === "awaiting"]),
      [[33334, "2026-03-05", "1/3", false], [33333, "2026-04-05", "2/3", false], [33333, "2026-05-05", "3/3", false]]);

    const paid = await send(app, "POST", "/api/titles/pay", { ...pay, ids: [rent.id, parts[0].id] }, bia);
    assert.equal(((await paid.json()) as Json).cents, 250_000 + 33334);

    const list = await get(app, "/api/titles?kind=payable&status=paid", ana);
    assert.equal(list.titles.length, 2);
    assert.equal(list.titles.every((item: Json) => item.status === "paid" && item.accountName === "Cash" && item.paidBy === BIA), true);
    const open = await get(app, "/api/titles?kind=payable&status=open&from=2026-04-01&to=2026-04-30", ana);
    assert.equal(open.titles.map((item: Json) => item.description), ["Laptops"]);

    // The history says who did what.
    const detail = await get(app, `/api/titles/${rent.id}`, ana);
    assert.equal(detail.history.map((item: Json) => [item.who, item.action]), [[BIA, "paid"], [BIA, "created"]]);

    // Undoing a payment and deleting need writeAll.
    assert.equal((await send(app, "POST", "/api/titles/unpay", { ids: [rent.id] }, leo)).status, 403);
    assert.equal(((await (await send(app, "POST", "/api/titles/unpay", { ids: [rent.id] }, cia)).json()) as Json).undone, 1);
    assert.equal((await send(app, "DELETE", `/api/titles/${rent.id}`, undefined, leo)).status, 403);
    assert.equal((await send(app, "DELETE", `/api/titles/${rent.id}`, undefined, cia)).status, 204);

    // Changing an approved bill keeps it approved: whoever edits may also approve.
    const edited = await send(app, "PUT", `/api/titles/${parts[1].id}`, { ...RENT, categoryId: "cat_suppliers", description: "Laptops", amountCents: 40_000, dueDate: "2026-04-05" }, bia);
    assert.equal(((await edited.json()) as Json).title.status !== "awaiting", true);
  });

  chancela("the registers: whoever has writeAll changes them", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const bia = signIn(fake, BIA, WRITES);
    assert.equal((await send(app, "POST", "/api/companies", { name: "Branch" }, signIn(fake, "leo@example.com", READS))).status, 403);
    const company = await send(app, "POST", "/api/companies", { name: "Branch SP", cnpj: "10.000.098/0001-00" }, ana);
    assert.equal(company.status, 201);
    const { item } = (await company.json()) as Json;
    assert.equal([item.name, item.cnpj, item.active], ["Branch SP", "10000098000100", true]);
    assert.equal((await send(app, "POST", "/api/companies", { name: "X", cnpj: "123" }, ana)).status, 422);
    assert.equal((await send(app, "POST", "/api/categories", { kind: "payable", name: "Fretes", statementGroup: "gross_revenue" }, ana)).status, 422, "a DRE line of the other kind");
    assert.equal((await send(app, "POST", "/api/contacts", { name: "Central Stationery", document: "10.000.097/0001-00", isSupplier: true }, bia)).status, 201);

    const boot = await get(app, "/api/bootstrap", bia);
    assert.equal(boot.companies.map((c: Json) => c.name), ["Branch SP", "Main company"]);
    assert.equal(boot.contacts[0].isSupplier, true);
    assert(boot.categories.length > 20, "the starting chart of categories");

    // A bill of one company cannot be paid from another company's account.
    const { item: account } = (await (await send(app, "POST", "/api/accounts", { companyId: item.id, name: "Bank A", openingCents: 10_000_00, openingDate: "2026-01-01" }, ana)).json()) as Json;
    const { titles: [rent] } = (await (await send(app, "POST", "/api/titles", RENT, ana)).json()) as Json;
    const refused = await send(app, "POST", "/api/titles/pay", { ids: [rent.id], date: "2026-03-05", accountId: account.id }, ana);
    assert.equal(refused.status, 409);
    assert(((await refused.json()) as Json).error.message.includes("another company"));
  });

  chancela("cash flow, DRE and cost centers add up", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const { item: center } = (await (await send(app, "POST", "/api/cost-centers", { name: "Sales" }, ana)).json()) as Json;
    const { item: other } = (await (await send(app, "POST", "/api/cost-centers", { name: "Operations" }, ana)).json()) as Json;
    await send(app, "PUT", "/api/accounts/ac_cash", { companyId: "co_main", name: "Cash", openingCents: 1_000_00, openingDate: "2026-01-01" }, ana);
    const make = async (body: Json) => ((await (await send(app, "POST", "/api/titles", { ...RENT, ...body }, ana)).json()) as Json).titles[0];
    const sale = await make({ kind: "receivable", categoryId: "cat_services", description: "Consulting", amountCents: 5_000_00, issueDate: "2026-03-10", dueDate: "2026-03-10",
      allocations: [{ costCenterId: center.id, share: 6000 }, { costCenterId: other.id, share: 4000 }], payNow: true, paidDate: "2026-03-12", accountId: "ac_cash" });
    assert.equal(sale.status, "paid");
    await make({ amountCents: 2_000_00, payNow: true, paidDate: "2026-03-05", accountId: "ac_cash" }); // rent, March
    await make({ categoryId: "cat_sales_taxes", description: "Simples", amountCents: 300_00, issueDate: "2026-03-31", dueDate: "2026-04-20" }); // open

    const flow = await get(app, "/api/cashflow?from=2026-03-01&to=2026-04-30&group=month", ana);
    assert.equal(flow.openingCents, 1_000_00);
    assert.equal(flow.rows.map((row: Json) => [row.period, row.inRealized, row.outRealized]), [["2026-03", 5_000_00, 2_000_00], ["2026-04", 0, 0]]);

    const dre = await get(app, "/api/income-statement?year=2026", ana);
    const line = (key: string) => dre.lines.find((item: Json) => item.key === key);
    assert.equal(line("gross_revenue").values[2], 5_000_00);
    assert.equal(line("net_revenue").values[2], 4_700_00, "accrual: the tax counts in March");
    assert.equal(line("net_profit").total, 2_700_00);
    // Contribution margin: the tax follows sales (variable), the rent does not (fixed).
    assert.equal([dre.contribution.variable[2], dre.contribution.margin[2], dre.contribution.fixed[2], dre.contribution.marginPercent[2]], [300_00, 4_700_00, 2_000_00, 94]);
    const rentCategory = (await get(app, "/api/bootstrap", ana)).categories.find((item: Json) => item.id === "cat_rent");
    assert.equal([rentCategory.behavior, (await get(app, "/api/bootstrap", ana)).categories.find((item: Json) => item.id === "cat_commissions").behavior], ["fixed", "variable"]);
    assert.equal((await send(app, "PUT", "/api/categories/cat_rent", { kind: "payable", name: "Rent", statementGroup: "administrative", behavior: "sometimes" }, ana)).status, 422);
    assert.equal((await send(app, "PUT", "/api/categories/cat_rent", { kind: "payable", name: "Rent", statementGroup: "administrative", behavior: "variable" }, ana)).status, 200);
    const moved = await get(app, "/api/income-statement?year=2026", ana);
    assert.equal([moved.contribution.variable[2], moved.contribution.fixed[2]], [2_300_00, 0], "the rent now counts as variable");
    assert.equal((await send(app, "PUT", "/api/categories/cat_rent", { kind: "payable", name: "Rent", statementGroup: "administrative" }, ana)).status, 200, "left out, it follows the line");
    const cash = await get(app, "/api/income-statement?year=2026&basis=cash", ana);
    assert.equal(cash.lines.find((item: Json) => item.key === "net_profit").total, 3_000_00, "cash: the open tax does not count");
    const onlyCenter = await get(app, `/api/income-statement?year=2026&costCenter=${center.id}`, ana);
    assert.equal(onlyCenter.lines[0].total, 3_000_00, "60% of the sale");

    const centers = await get(app, "/api/cost-center-report?from=2026-03-01&to=2026-03-31", ana);
    assert.equal(centers.items.find((item: Json) => item.costCenterId === center.id).incomeCents, 3_000_00);
    assert.equal(centers.items.find((item: Json) => item.costCenterId === null).resultCents, -(2_000_00 + 300_00), "rent and tax have no split");

    const board = await get(app, "/api/dashboard", ana);
    assert.equal(board.totalCents, 4_000_00);
  });

  chancela("a bank statement is imported once and reconciled", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const { titles: [rent] } = (await (await send(app, "POST", "/api/titles", RENT, ana)).json()) as Json;
    const ofx = `OFXHEADER:100
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260306120000[-3:BRT]<TRNAMT>-2500.00<FITID>A1<MEMO>PIX SENT REALTY</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260307<TRNAMT>-12,90<FITID>A2<MEMO>PACKAGE FEE</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20260308<TRNAMT>100.00<FITID>A3<MEMO>PIX RECEIVED</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
    const first = (await (await send(app, "POST", "/api/accounts/ac_cash/statement", { ofx }, ana)).json()) as Json;
    assert.equal([first.imported, first.skipped], [3, 0]);
    const again = (await (await send(app, "POST", "/api/accounts/ac_cash/statement", { ofx }, ana)).json()) as Json;
    assert.equal([again.imported, again.skipped], [0, 3]);

    const statement = await get(app, "/api/accounts/ac_cash/statement?from=2026-03-01&to=2026-03-31", ana);
    const [credit, fee, pix] = statement.lines;
    assert.equal([pix.amountCents, fee.amountCents, credit.amountCents], [-2_500_00, -1290, 100_00]);
    assert.equal(pix.suggestions.map((item: Json) => item.id), [rent.id], "the open rent of the same amount");

    assert.equal((await send(app, "POST", `/api/bank-lines/${credit.id}/match`, { titleId: rent.id }, ana)).status, 409, "money in does not pay a bill to pay");
    assert.equal((await send(app, "POST", `/api/bank-lines/${pix.id}/match`, { titleId: rent.id }, ana)).status, 200);
    const paid = (await get(app, `/api/titles/${rent.id}`, ana)).title;
    assert.equal([paid.status, paid.paidDate, paid.paidCents, paid.reconciled], ["paid", "2026-03-06", 2_500_00, true]);

    assert.equal((await send(app, "POST", `/api/bank-lines/${fee.id}/create`, { categoryId: "cat_bank_fees" }, ana)).status, 201);
    assert.equal((await send(app, "POST", `/api/bank-lines/${credit.id}/ignore`, {}, ana)).status, 200);
    const after = await get(app, "/api/accounts/ac_cash/statement?from=2026-03-01&to=2026-03-31", ana);
    assert.equal(after.lines.map((line: Json) => line.status), ["ignored", "matched", "matched"]);
    assert.equal((await get(app, "/api/titles?status=paid", ana)).titles.find((item: Json) => item.categoryId === "cat_bank_fees").paidCents, 1290);
  });

  chancela("a bill that makes no sense is refused, field by field", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const bad: [Json, string][] = [
      [{ kind: "transfer" }, "kind"],
      [{ description: "   " }, "description"],
      [{ amountCents: 0 }, "amountCents"],
      [{ amountCents: 10.5 }, "amountCents"],
      [{ dueDate: "2026-02-30" }, "dueDate"],
      [{ categoryId: "cat_services" }, "categoryId"],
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
    assert.equal((await get(app, "/api/titles?status=all", ana)).titles, []);
  });

  chancela("example data is loaded and removed by whoever has writeAll, leaving real data alone", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const bia = signIn(fake, BIA, WRITES);
    const { titles: [real] } = (await (await send(app, "POST", "/api/titles", RENT, ana)).json()) as Json;
    assert.equal((await send(app, "POST", "/api/demo", undefined, signIn(fake, "leo@example.com", READS))).status, 403);
    assert.equal((await send(app, "POST", "/api/demo", undefined, ana)).status, 201);
    assert.equal((await send(app, "POST", "/api/demo", undefined, ana)).status, 409, "only once");
    const board = await get(app, "/api/dashboard", ana);
    assert.equal([board.demo, board.accounts.length, board.unreconciled], [true, 4, 5]);
    const all = await get(app, "/api/titles?status=all", ana);
    assert(all.titles.length > 60, "months of bills");
    for (const status of ["paid", "open", "awaiting"]) assert(all.titles.some((t: Json) => t.status === status), status);
    const dre = await get(app, "/api/income-statement?year=2026&company=co_demo_services", ana);
    assert(dre.lines[0].total > 0, "revenue in the DRE");

    assert.equal((await send(app, "DELETE", "/api/demo", undefined, ana)).status, 200);
    const after = await get(app, "/api/titles?status=all", ana);
    assert.equal(after.titles.map((t: Json) => t.id), [real.id]);
    const boot = await get(app, "/api/bootstrap", ana);
    assert.equal([boot.companies.length, boot.accounts.length, boot.contacts.length, boot.costCenters.length], [1, 1, 0, 0]);
    assert.equal((await get(app, "/api/dashboard", ana)).demo, false);
  });

  chancela("a bill paid in part, with interest or a discount: the rest stays open and the DRE shows each part", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const cia = signIn(fake, "cia@example.com", WRITES);
    const { item: center } = (await (await send(app, "POST", "/api/cost-centers", { name: "Adm" }, ana)).json()) as Json;
    const { titles: [rent] } = (await (await send(app, "POST", "/api/titles", { ...RENT, allocations: [{ costCenterId: center.id, share: 10000 }] }, ana)).json()) as Json;
    const pay = { ids: [rent.id], date: "2026-03-10", accountId: "ac_cash" };

    assert.equal((await send(app, "POST", "/api/titles/pay", { ...pay, principalCents: 3_000_00 }, ana)).status, 422, "more than the bill is interest, not principal");
    assert.equal((await send(app, "POST", "/api/titles/pay", { ...pay, principalCents: 100_00, discountCents: 200_00 }, ana)).status, 422, "a discount above what is paid");

    // R$ 1.000 of the R$ 2.500 rent, late: R$ 30 of interest and fines.
    const partial = (await (await send(app, "POST", "/api/titles/pay", { ...pay, principalCents: 1_000_00, interestCents: 30_00 }, ana)).json()) as Json;
    assert.equal([partial.cents, partial.restCents], [1_030_00, 1_500_00]);
    const paid = (await get(app, `/api/titles/${rent.id}`, ana)).title;
    assert.equal([paid.status, paid.amountCents, paid.paidCents, paid.interestCents], ["paid", 1_000_00, 1_030_00, 30_00]);
    const [rest] = (await get(app, "/api/titles?kind=payable&status=open", ana)).titles;
    assert.equal([rest.amountCents, rest.splitFrom, rest.dueDate, rest.status, rest.allocations.length], [1_500_00, rent.id, "2026-03-05", "overdue", 1]);

    // The rest, paid with a R$ 50 discount.
    assert.equal((await send(app, "POST", "/api/titles/pay", { ids: [rest.id], date: "2026-03-20", accountId: "ac_cash", principalCents: 1_500_00, discountCents: 50_00 }, ana)).status, 200);
    const dre = await get(app, "/api/income-statement?year=2026&basis=cash", ana);
    const line = (key: string) => dre.lines.find((item: Json) => item.key === key);
    assert.equal(line("administrative").values[2], 2_500_00, "the rent itself, in full");
    assert.equal(line("financial_expenses").categories.map((c: Json) => [c.name, c.total]), [["Interest and fines paid", 30_00]]);
    assert.equal(line("financial_income").categories.map((c: Json) => [c.name, c.total]), [["Discounts obtained", 50_00]]);
    assert.equal(line("net_profit").total, -(2_500_00 + 30_00 - 50_00));
    assert.equal((await get(app, "/api/dashboard", ana)).totalCents, -(1_030_00 + 1_450_00), "the bank saw what was really paid");

    // Reversing the first payment while its rest is paid is refused; reversing both joins them again.
    assert.equal((await send(app, "POST", "/api/titles/unpay", { ids: [rent.id] }, cia)).status, 409);
    assert.equal((await send(app, "POST", "/api/titles/unpay", { ids: [rest.id] }, cia)).status, 200);
    assert.equal((await send(app, "POST", "/api/titles/unpay", { ids: [rent.id] }, cia)).status, 200);
    const all = (await get(app, "/api/titles?status=all", ana)).titles;
    assert.equal(all.map((t: Json) => [t.id, t.amountCents, t.status, t.interestCents]), [[rent.id, 2_500_00, "overdue", 0]]);

    // Several bills at once are paid in full; the old paidCents still means "the total".
    const { titles: [other] } = (await (await send(app, "POST", "/api/titles", RENT, ana)).json()) as Json;
    assert.equal((await send(app, "POST", "/api/titles/pay", { ids: [rent.id, other.id], date: "2026-03-10", accountId: "ac_cash", interestCents: 1 }, ana)).status, 422);
    await send(app, "POST", "/api/titles/pay", { ids: [other.id], date: "2026-03-10", accountId: "ac_cash", paidCents: 2_520_00 }, ana);
    assert.equal((await get(app, `/api/titles/${other.id}`, ana)).title.interestCents, 20_00);
  });

  chancela("files are attached to a bill, opened safely and removed by who may", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const bia = signIn(fake, BIA, WRITES);
    const dan = signIn(fake, "dan@example.com", WRITES);
    const eve = signIn(fake, "eve@example.com", READS);
    const { titles: [rent] } = (await (await send(app, "POST", "/api/titles", RENT, bia)).json()) as Json;
    const upload = (body: BodyInit, name: string, cookie: string, type = "application/octet-stream") =>
      app.fetch(`/api/titles/${rent.id}/attachments?name=${encodeURIComponent(name)}`, { method: "POST", headers: { Cookie: cookie, "Content-Type": type }, body });

    const pdf = new TextEncoder().encode("%PDF-1.4 example boleto");
    assert.equal((await upload(pdf, "boleto.pdf", eve)).status, 403, "a viewer only sees");
    const sent = await upload(pdf, "Boleto march.pdf", bia);
    assert.equal(sent.status, 201);
    const { item } = (await sent.json()) as Json;
    assert.equal([item.name, item.contentType, item.size], ["Boleto march.pdf", "application/pdf", pdf.length]);

    // A page disguised as an image is kept as a download, never shown as a page.
    const { item: fake1 } = (await (await upload("<script>alert(1)</script>", "photo.png", bia, "image/png")).json()) as Json;
    assert.equal(fake1.contentType, "application/octet-stream");
    const download = await app.fetch(`/api/attachments/${fake1.id}`, { headers: { Cookie: eve } });
    assert.equal([download.headers.get("Content-Type"), download.headers.get("Content-Disposition")?.startsWith("attachment"), download.headers.get("X-Content-Type-Options")],
      ["application/octet-stream", true, "nosniff"]);

    // A file bigger than 1 MB comes back whole.
    const big = new Uint8Array(2_500_000).map((_, index) => index % 251);
    big.set([0x89, 0x50, 0x4e, 0x47]);
    const { item: image } = (await (await upload(big, "photo.png", bia)).json()) as Json;
    const back = await app.fetch(`/api/attachments/${image.id}`, { headers: { Cookie: eve } });
    assert.equal(back.headers.get("Content-Type"), "image/png");
    const bytes = new Uint8Array(await back.arrayBuffer());
    assert.equal([bytes.length, bytes[1000], bytes[2_499_999]], [big.length, big[1000], big[2_499_999]]);
    assert.equal((await upload(new Uint8Array(5 * 1024 * 1024 + 1), "huge.pdf", bia)).status, 413);

    const listed = await get(app, `/api/titles/${rent.id}/attachments`, eve);
    assert.equal(listed.items.length, 3);
    assert.equal((await get(app, `/api/titles/${rent.id}`, eve)).title.attachmentCount, 3);
    assert.equal((await send(app, "DELETE", `/api/attachments/${item.id}`, undefined, eve)).status, 403, "a reader removes nothing");
    assert.equal((await send(app, "DELETE", `/api/attachments/${item.id}`, undefined, dan)).status, 204, "someone else with writeAll may remove it");
    assert((await get(app, `/api/titles/${rent.id}`, ana)).history.some((h: Json) => h.action === "attached"));

    // Deleting the bill takes its files with it.
    assert.equal((await send(app, "DELETE", `/api/titles/${rent.id}`, undefined, ana)).status, 204);
    assert.equal((await app.fetch(`/api/attachments/${image.id}`, { headers: { Cookie: ana } })).status, 404);
  });

  chancela("bills are imported from a spreadsheet all at once, or not at all", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const bia = signIn(fake, BIA, WRITES);
    const leo = signIn(fake, "leo@example.com", READS);
    const base = { kind: "payable", companyId: "co_main" };
    const rows = [
      { line: 2, description: "Power bill", amountCents: 450_00, dueDate: "2026-03-10", category: "power, water, phone and internet", contact: "PowerCo" },
      { line: 3, description: "Rent", amountCents: 2_500_00, dueDate: "2026-03-05", category: "Rent and Building Fees", contact: "powerco " },
      { line: 4, description: "Coffee", amountCents: 80_00, dueDate: "2026-03-07" },
    ];
    const missing = await send(app, "POST", "/api/titles/import", { ...base, rows }, bia);
    assert.equal(missing.status, 422);
    assert.equal(Object.values(((await missing.json()) as Json).error.fields), ["Line 4: The category is missing: fill it in the spreadsheet or choose a default category."]);
    const wrong = await send(app, "POST", "/api/titles/import", { ...base, categoryId: "cat_supplies", rows: [...rows, { line: 5, description: "X", amountCents: 1, dueDate: "2026-02-30", category: "Nothing" }] }, bia);
    assert.equal(((await wrong.json()) as Json).error.fields["line 5"], "Line 5: Due date: enter a valid date.");
    assert.equal((await get(app, "/api/titles?status=all", ana)).titles, [], "nothing was imported");

    const done = await send(app, "POST", "/api/titles/import", { ...base, categoryId: "cat_supplies", rows }, bia);
    assert.equal([done.status, ((await done.json()) as Json).contactsCreated], [201, 1]);
    const list = (await get(app, "/api/titles?status=all", ana)).titles;
    assert.equal(list.map((t: Json) => [t.description, t.categoryId, t.contactName, t.status !== "awaiting", t.approvedBy]), [
      ["Rent", "cat_rent", "PowerCo", true, BIA], ["Coffee", "cat_supplies", null, true, BIA], ["Power bill", "cat_utilities", "PowerCo", true, BIA]]);

    // Already paid bills to pay need writeAll and the bank account.
    const paid = [{ description: "Internet", amountCents: 99_90, dueDate: "2026-02-10", paidDate: "2026-02-10", category: "cat" }];
    assert.equal((await send(app, "POST", "/api/titles/import", { ...base, categoryId: "cat_utilities", accountId: "ac_cash", rows: [{ ...paid[0], category: "" }] }, leo)).status, 403);
    assert.equal((await send(app, "POST", "/api/titles/import", { ...base, categoryId: "cat_utilities", rows: [{ ...paid[0], category: "" }] }, ana)).status, 422);
    assert.equal((await send(app, "POST", "/api/titles/import", { ...base, categoryId: "cat_utilities", accountId: "ac_cash", rows: [{ ...paid[0], category: "" }] }, ana)).status, 201);
    assert.equal((await get(app, "/api/titles?status=paid", ana)).titles[0].paidCents, 99_90);
  });

  chancela("a closed month cannot change until an administrator reopens it", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const cia = signIn(fake, "cia@example.com", WRITES);
    const { titles: [rent] } = (await (await send(app, "POST", "/api/titles", RENT, ana)).json()) as Json; // accrual date 01/03
    const { titles: [paid] } = (await (await send(app, "POST", "/api/titles", { ...RENT, description: "Power", payNow: true, paidDate: "2026-03-10", accountId: "ac_cash" }, ana)).json()) as Json;

    assert.equal((await send(app, "PUT", "/api/companies/co_main/closing", { closedUntil: "2026-03-31" }, cia)).status, 200, "writeAll closes a period");
    assert.equal((await get(app, "/api/bootstrap", ana)).companies[0].closedUntil, "2026-03-31");

    const closed = async (response: Promise<Response>) => assert.equal((await response).status, 409);
    await closed(send(app, "POST", "/api/titles", { ...RENT, issueDate: "2026-03-15" }, ana));
    await closed(send(app, "POST", "/api/titles/pay", { ids: [rent.id], date: "2026-03-20", accountId: "ac_cash" }, ana));
    await closed(send(app, "POST", "/api/titles/unpay", { ids: [paid.id] }, ana));
    await closed(send(app, "POST", "/api/titles/cancel", { ids: [rent.id] }, ana));
    await closed(send(app, "PUT", `/api/titles/${rent.id}`, { ...RENT, amountCents: 3_000_00 }, ana));
    await closed(send(app, "DELETE", `/api/titles/${paid.id}`, undefined, ana));
    const { item: bank } = (await (await send(app, "POST", "/api/accounts", { companyId: "co_main", name: "Bank", openingDate: "2026-01-01" }, ana)).json()) as Json;
    await closed(send(app, "POST", "/api/transfers", { fromAccountId: "ac_cash", toAccountId: bank.id, amountCents: 100_00, date: "2026-03-15" }, ana));

    // What does not change the reports still may: a new due date, and paying the old bill this month.
    assert.equal((await send(app, "PUT", `/api/titles/${rent.id}`, { ...RENT, dueDate: "2026-04-10", description: "Rent, renegotiated" }, ana)).status, 200);
    assert.equal((await send(app, "POST", "/api/titles/pay", { ids: [rent.id], date: "2026-04-10", accountId: "ac_cash" }, ana)).status, 200);

    assert.equal((await send(app, "PUT", "/api/companies/co_main/closing", { closedUntil: null }, ana)).status, 200);
    assert.equal((await send(app, "POST", "/api/titles/unpay", { ids: [paid.id] }, ana)).status, 200);
    const history = await get(app, "/api/audit", ana);
    assert.equal(history.items.filter((item: Json) => item.entity === "companies").map((item: Json) => item.action), ["reopened", "closed"]);
  });

  chancela("overdue report and budget", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const bia = signIn(fake, BIA, READS);
    const { item: client } = (await (await send(app, "POST", "/api/contacts", { name: "Late Customer", isCustomer: true }, ana)).json()) as Json;
    const sale = { kind: "receivable", companyId: "co_main", contactId: client.id, categoryId: "cat_services", description: "Service", amountCents: 1_000_00, issueDate: "2026-01-05" };
    const day = (offset: number) => new Date(Date.now() - 3 * 3600_000 - offset * 86_400_000).toISOString().slice(0, 10);
    await send(app, "POST", "/api/titles", { ...sale, dueDate: day(10) }, ana);
    await send(app, "POST", "/api/titles", { ...sale, dueDate: day(100), amountCents: 500_00 }, ana);
    await send(app, "POST", "/api/titles", { ...sale, contactId: null, dueDate: day(-5), amountCents: 300_00 }, ana); // not due yet

    const aging = await get(app, "/api/aging?kind=receivable", bia);
    assert.equal(aging.items.map((item: Json) => [item.name, item.count, item.totalCents, item.days, item.bracketsCents]),
      [["Late Customer", 2, 1_500_00, 100, [1_000_00, 0, 0, 500_00]]]);
    assert.equal([aging.overdueCents, aging.upcomingCents], [1_500_00, 300_00]);

    const months = Array(12).fill(0);
    months[0] = 2_000_00;
    assert.equal((await send(app, "PUT", "/api/budget", { companyId: "co_main", categoryId: "cat_services", year: 2026, months }, bia)).status, 403);
    assert.equal((await send(app, "PUT", "/api/budget", { companyId: "co_main", categoryId: "cat_services", year: 2026, months: [1] }, ana)).status, 422);
    assert.equal((await send(app, "PUT", "/api/budget", { companyId: "co_main", categoryId: "cat_services", year: 2026, months }, ana)).status, 200);
    const budget = await get(app, "/api/budget?year=2026&company=co_main", bia);
    const services = budget.items.find((item: Json) => item.categoryId === "cat_services");
    assert.equal([services.budget[0], services.actual[0], services.budget[1]], [2_000_00, 1_800_00, 0]);
  });

  chancela("the daily e-mail goes once, at the chosen hour, with what is late and due", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const bia = signIn(fake, BIA, WRITES);
    assert.equal((await app.fetch("/api/email-settings", { headers: { Cookie: bia } })).status, 200, "whoever reads sees the settings");
    const initial = await get(app, "/api/email-settings", ana);
    assert.equal([initial.enabled, initial.keyConfigured, initial.recipients], [false, true, []]);

    // Thursday 05/03/2026. Due today, due tomorrow, late to receive, and one too far ahead.
    await send(app, "POST", "/api/titles", RENT, ana);
    await send(app, "POST", "/api/titles", { ...RENT, description: "Internet <fiber>", amountCents: 199_90, dueDate: "2026-03-06" }, bia);
    await send(app, "POST", "/api/titles", { kind: "receivable", companyId: "co_main", categoryId: "cat_services", description: "Consulting", amountCents: 800_00, issueDate: "2026-02-01", dueDate: "2026-03-01" }, ana);
    await send(app, "POST", "/api/titles", { ...RENT, description: "Insurance", dueDate: "2026-03-20" }, ana);

    const refused = await send(app, "PUT", "/api/email-settings", { enabled: true, sender: "not an email", recipients: "ana@example.com, wrong" }, ana);
    assert.equal(refused.status, 422);
    assert.equal(Object.keys(((await refused.json()) as Json).error.fields).sort(), ["recipients", "sender"]);
    const saved = await send(app, "PUT", "/api/email-settings",
      { enabled: true, sender: "Finance <finance@example.com>", recipients: "ANA@example.com, bia@example.com; ana@example.com", hour: 8, daysAhead: 3, weekdaysOnly: true }, ana);
    assert.equal(saved.status, 200);
    assert.equal(((await saved.json()) as Json).recipients, [ANA, BIA]);

    await app.runCron("2026-03-05T10:00:00Z"); // 07h in Brasília: not yet
    assert.equal(fake.mails.length, 0);
    await app.runCron("2026-03-05T11:00:00Z"); // 08h
    await app.runCron("2026-03-05T11:00:00Z"); // the same hour again sends nothing more
    assert.equal(fake.mails.length, 1);
    const [mail] = fake.mails;
    assert.equal([mail.authorization, mail.idempotencyKey, mail.from, mail.to], [`Bearer ${RESEND_KEY}`, "alert-2026-03-05", "Finance <finance@example.com>", [ANA, BIA]]);
    assert.equal(mail.subject, `${LABEL.name} · 05/03/2026: 1 to pay today, 1 overdue to receive`);
    assert(mail.text.includes("05/03/2026  R$ 2.500,00  Rent") && mail.text.includes("Consulting") && !mail.text.includes("Insurance"), mail.text);
    assert(mail.html.includes("Internet &#60;fiber&#62;") && !mail.html.includes("<fiber>"), "text from people is escaped in the e-mail");
    const after = await get(app, "/api/email-settings", ana);
    assert.equal(after.lastSent, "2026-03-05");
    assert(after.lastResult.includes("Sent to"), after.lastResult);

    await app.runCron("2026-03-07T11:00:00Z"); // Saturday: weekdays only
    assert.equal(fake.mails.length, 1);

    // The test button says plainly when Resend refuses.
    fake.resendStatus = 403;
    const failed = await send(app, "POST", "/api/email-settings/test", undefined, ana);
    assert.equal(failed.status, 502);
    assert(((await failed.json()) as Json).error.message.includes("sender's domain"));
    fake.resendStatus = 200;
    assert.equal((await send(app, "POST", "/api/email-settings/test", undefined, ana)).status, 200);
    assert(fake.mails.at(-1)!.subject.startsWith("[Test] "));
    assert.equal((await send(app, "POST", "/api/email-settings/test", undefined, signIn(fake, "leo@example.com", READS))).status, 403);
  }, { ...secrets, RESEND_API_KEY: RESEND_KEY });

  chancela("without the Resend key nothing is sent, and the screen says why", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    assert.equal((await get(app, "/api/email-settings", ana)).keyConfigured, false);
    await send(app, "PUT", "/api/email-settings", { enabled: true, sender: "finance@example.com", recipients: [ANA], hour: 8 }, ana);
    const failed = await send(app, "POST", "/api/email-settings/test", undefined, ana);
    assert.equal(failed.status, 502);
    assert(((await failed.json()) as Json).error.message.includes("RESEND_API_KEY"));
    assert.equal(fake.mails.length, 0);
  });

  chancela("keys typed in the app go in and never come out", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const leo = signIn(fake, "leo@example.com", READS);
    const AI_KEY = "sk-ant-madeupmadeupmadeup-9xYz"; // made up for tests
    assert.equal((await send(app, "PUT", "/api/keys/anthropic", { value: AI_KEY }, leo)).status, 403);
    assert.equal((await send(app, "PUT", "/api/keys/anthropic", { value: "short" }, ana)).status, 422);
    assert.equal((await send(app, "PUT", "/api/keys/unknown", { value: AI_KEY }, ana)).status, 404);
    assert.equal((await send(app, "PUT", "/api/keys/anthropic", { value: ` ${AI_KEY} ` }, ana)).status, 200);

    const listed = await (await send(app, "GET", "/api/keys", undefined, leo)).text();
    assert(!listed.includes(AI_KEY) && !listed.includes("madeup"), "the list never carries a key");
    const item = (JSON.parse(listed) as Json).items.find((key: Json) => key.name === "anthropic");
    assert.equal([item.configured, item.usable, item.hint, item.updatedBy], [true, true, "9xYz", ANA]);
    assert(!(await (await send(app, "GET", "/api/audit", undefined, ana)).text()).includes("madeup"), "nor does the history");

    // The Resend key typed here sends the e-mails when the secret is not set.
    assert.equal((await send(app, "PUT", "/api/keys/resend", { value: RESEND_KEY }, ana)).status, 200);
    assert.equal((await get(app, "/api/email-settings", ana)).keyConfigured, true);
    await send(app, "PUT", "/api/email-settings", { enabled: true, sender: "finance@example.com", recipients: [ANA], hour: 8 }, ana);
    assert.equal((await send(app, "POST", "/api/email-settings/test", undefined, ana)).status, 200);
    assert.equal(fake.mails.at(-1)!.authorization, `Bearer ${RESEND_KEY}`);

    assert.equal((await send(app, "DELETE", "/api/keys/resend", undefined, ana)).status, 204);
    assert.equal((await get(app, "/api/email-settings", ana)).keyConfigured, false);
  });

  chancela("the CFO agent writes a briefing from the numbers and the owner's context", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const leo = signIn(fake, "leo@example.com", READS);
    const AI_KEY = "sk-ant-madeupmadeupmadeup-9xYz"; // made up for tests
    assert.equal((await get(app, "/api/agent", leo)).keyConfigured, false);
    assert.equal((await send(app, "POST", "/api/agent/briefing", undefined, ana)).status, 409, "no key yet");
    assert.equal(fake.asked.length, 0);

    await send(app, "PUT", "/api/keys/anthropic", { value: AI_KEY }, ana);
    assert.equal((await send(app, "PUT", "/api/agent", { context: "We sell consulting. Keep it short." }, leo)).status, 403);
    assert.equal((await send(app, "PUT", "/api/agent", { context: "x".repeat(8001) }, ana)).status, 422);
    assert.equal((await send(app, "PUT", "/api/agent", { context: "We sell consulting. Keep it short." }, ana)).status, 200);
    await send(app, "POST", "/api/titles", RENT, ana);

    assert.equal((await send(app, "POST", "/api/agent/briefing", undefined, leo)).status, 403, "a briefing costs money");
    const written = await send(app, "POST", "/api/agent/briefing", undefined, ana);
    assert.equal(written.status, 201);
    const { briefing } = (await written.json()) as Json;
    assert(briefing.text.includes("Pay the rent") && briefing.by === ANA, briefing.text);
    const [asked] = fake.asked;
    assert.equal(asked.authorization, `Bearer ${AI_KEY}`);
    assert(asked.system.includes("We sell consulting") && asked.system.includes(LABEL.name), "the context and the brand reach the model");
    const numbers = JSON.parse(asked.messages[0].content.split("as JSON:")[1]) as Json;
    assert.equal([numbers.billsToPay.totalOpen, numbers.billsToPay.overdueOrDueInNext7Days[0].description], [2500, "Rent"]);
    assert.equal((await get(app, "/api/agent", leo)).briefing.text, briefing.text, "whoever reads sees the latest one");

    // A refused key is said plainly, and the key is not in the answer.
    fake.anthropicStatus = 401;
    const failed = await send(app, "POST", "/api/agent/briefing", undefined, ana);
    assert.equal(failed.status, 502);
    const body = await failed.text();
    assert(body.includes("refused the key") && !body.includes("madeup"), body);
  });

  test("a scenario projects result and cash from the base and its assumptions", () => {
    const base = { revenueCents: 100_000_00, variableCents: 30_000_00, fixedCents: 50_000_00 };
    assert.equal(breakEven(50_000_00, 0.7), 71_428_57);
    assert.equal(breakEven(50_000_00, 0), null, "nothing is left of each sale");
    const same = project(base, { revenuePercent: 0, growthPercent: 0, variablePercent: 0, fixedPercent: 0, defaultPercent: 0, delayMonths: 0 }, "2026-11", 10_000_00);
    assert.equal([same.months[0].month, same.months[11].month, same.months[0].resultCents, same.months[11].cashCents], ["2026-11", "2027-10", 20_000_00, 250_000_00]);
    assert.equal([same.totals.resultCents, same.breakEvenCents, same.negativeMonth], [240_000_00, 71_428_57, null]);

    // Half the sales, paid a month late: the first month still receives what the base sold.
    const bad = project(base, { revenuePercent: -50, growthPercent: 0, variablePercent: 0, fixedPercent: 0, defaultPercent: 0, delayMonths: 1 }, "2026-11", 10_000_00);
    assert.equal(bad.months.slice(0, 5).map((item) => item.cashCents), [45_000_00, 30_000_00, 15_000_00, 0, -15_000_00]);
    assert.equal([bad.months[0].resultCents, bad.negativeMonth, bad.lowestCashMonth], [-15_000_00, "2027-03", "2027-10"]);

    // Growth compounds, and what is never paid is a loss in the result and in the cash.
    const good = project(base, { revenuePercent: 10, growthPercent: 10, variablePercent: 0, fixedPercent: 10, defaultPercent: 10, delayMonths: 0 }, "2026-11", 0);
    assert.equal([good.months[0].revenueCents, good.months[1].revenueCents, good.months[0].fixedCents, good.months[0].lossCents], [110_000_00, 121_000_00, 55_000_00, 11_000_00]);
    assert.equal([good.months[0].resultCents, good.months[0].cashCents], [11_000_00, 11_000_00]);
  });

  chancela("break-even point and scenarios come from the last complete months", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const leo = signIn(fake, "leo@example.com", READS);
    const last = addMonths(`${today().slice(0, 7)}-01`, -1); // the first day of last month
    const make = (body: Json) => send(app, "POST", "/api/titles", { ...RENT, issueDate: last, dueDate: last, ...body }, ana);
    await make({ kind: "receivable", categoryId: "cat_services", description: "Consulting", amountCents: 9_000_00 });
    await make({ amountCents: 3_000_00 }); // rent: fixed
    await make({ categoryId: "cat_sales_taxes", description: "Simples", amountCents: 900_00 }); // variable
    await make({ kind: "receivable", categoryId: "cat_services", description: "This month does not count", amountCents: 50_000_00, issueDate: today(), dueDate: today() });

    const even = await get(app, "/api/break-even?months=3", leo);
    assert.equal(even.months.map((item: Json) => item.revenueCents), [0, 0, 9_000_00]);
    assert.equal([even.months[2].month, even.months[2].variableCents, even.months[2].fixedCents], [last.slice(0, 7), 900_00, 3_000_00]);
    assert.equal([even.average, even.marginPercent, even.breakEvenCents], [{ revenueCents: 3_000_00, variableCents: 300_00, fixedCents: 1_000_00 }, 90, 1_111_11]);
    assert.equal((await send(app, "GET", "/api/break-even?months=5", undefined, leo)).status, 400);

    const zero = { revenuePercent: 0, growthPercent: 0, variablePercent: 0, fixedPercent: 0, defaultPercent: 0, delayMonths: 0 };
    assert.equal((await send(app, "PUT", "/api/scenarios/realistic", zero, leo)).status, 403);
    assert.equal((await send(app, "PUT", "/api/scenarios/realistic", { ...zero, defaultPercent: 120 }, ana)).status, 422);
    assert.equal((await send(app, "PUT", "/api/scenarios/likely", zero, ana)).status, 404);
    assert.equal((await send(app, "PUT", "/api/scenarios/realistic", { ...zero, growthPercent: 2.5 }, ana)).status, 200);

    const plan = await get(app, "/api/scenarios?months=3", leo);
    assert.equal([plan.startMonth, plan.startingCashCents, plan.base.revenueCents], [today().slice(0, 7), 0, 3_000_00]);
    assert.equal(plan.scenarios.map((item: Json) => item.key), ["pessimistic", "realistic", "optimistic"]);
    const realistic = plan.scenarios[1];
    assert.equal([realistic.assumptions.growthPercent, realistic.months.length, realistic.months[0].resultCents, realistic.months[1].revenueCents], [2.5, 12, 1_700_00, 3_075_00]);
    assert(plan.scenarios[0].totals.resultCents < realistic.totals.resultCents && realistic.totals.resultCents < plan.scenarios[2].totals.resultCents, "worse, expected, better");
  });

  test("what an employee costs a month, and what dismissing them would cost", () => {
    const simples = { fgts: 800, employer: 0, fine: 4000, notice: 0 };
    const cost = monthCost("clt", 3_000_00, simples);
    // 13th: 1/12. Vacation: 1/12 plus a third. FGTS on both: 8%. Fine: 40% of the month's FGTS.
    assert.equal([cost.thirteenthCents, cost.vacationCents, cost.chargesCents, cost.terminationCents], [250_00, 333_33, 46_67, 114_67]);
    assert.equal([cost.fgtsCents, cost.employerCents, cost.provisionsCents, cost.totalCents], [240_00, 0, 744_67, 3_984_67]);
    const presumido = monthCost("clt", 3_000_00, { ...simples, employer: 2780 });
    assert.equal([presumido.employerCents, presumido.chargesCents], [834_00, 208_83], "outside the Simples the payroll also pays employer INSS");
    assert.equal(monthCost("pj", 3_000_00, simples).totalCents, 3_000_00, "a contractor costs the fee");

    const ana = { admission_date: "2026-03-16", termination_date: null as string | null, salary_cents: 3_000_00 };
    assert.equal([worksIn(ana, "2026-02"), worksIn(ana, "2026-03"), worksIn({ ...ana, admission_date: "2026-03-17" }, "2026-03")], [false, true, false], "a month counts with 15 days or more");
    assert.equal([worksIn({ ...ana, termination_date: "2026-06-14" }, "2026-06"), worksIn({ ...ana, termination_date: "2026-06-15" }, "2026-06")], [false, true]);

    // Two years and a half: notice of 36 days, the fine on 30 months of FGTS (with the 13th), half a vacation.
    const leaving = terminationCost({ admission_date: "2024-01-01", termination_date: null, salary_cents: 3_000_00 }, simples, "2026-07-01");
    assert.equal([leaving.noticeCents, leaving.fineCents, leaving.thirteenthCents, leaving.vacationCents], [3_600_00, 3_120_00, 1_750_00, 2_000_00]);
    assert.equal(leaving.totalCents, 10_470_00);
  });

  chancela("employees: their provisions go into the income statement by accrual", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const leo = signIn(fake, "leo@example.com", READS);
    const year = Number(today().slice(0, 4));
    const worker = { companyId: "co_main", name: "Caio Example", kind: "clt", role: "Developer", salaryCents: 3_000_00, admissionDate: `${year - 1}-01-01` };
    assert.equal((await send(app, "POST", "/api/employees", worker, leo)).status, 403);
    assert.equal((await send(app, "POST", "/api/employees", { ...worker, kind: "intern" }, ana)).status, 422);
    assert.equal((await send(app, "POST", "/api/employees", { ...worker, terminationDate: `${year - 2}-01-01` }, ana)).status, 422);
    const created = await send(app, "POST", "/api/employees", worker, ana);
    assert.equal(created.status, 201);
    const { item } = (await created.json()) as Json;
    assert.equal((await send(app, "POST", "/api/employees", { ...worker, name: "Dora Example", kind: "pj", salaryCents: 5_000_00, admissionDate: `${year}-07-01` }, ana)).status, 201);

    const payroll = await get(app, `/api/payroll?year=${year}`, leo);
    assert.equal(payroll.employees.map((person: Json) => [person.name, person.monthly.totalCents, person.termination === null]), [["Caio Example", 3_984_67, false], ["Dora Example", 5_000_00, true]]);
    assert.equal([payroll.months[0].people, payroll.months[0].totalCents, payroll.months[6].people, payroll.months[6].totalCents], [1, 3_984_67, 2, 8_984_67]);

    // By accrual the four provisions are personnel expenses; by cash nothing was paid yet.
    const dre = await get(app, `/api/income-statement?year=${year}`, leo);
    const personnel = dre.lines.find((line: Json) => line.key === "personnel");
    assert.equal([personnel.values[0], personnel.total, personnel.categories.length, dre.contribution.fixed[0]], [744_67, 744_67 * 12, 4, 744_67]);
    const cash = await get(app, `/api/income-statement?year=${year}&basis=cash`, leo);
    assert.equal(cash.lines.find((line: Json) => line.key === "personnel").total, 0);

    // Paying the 13th salary: outside the result by accrual (it was provisioned), a personnel expense by cash.
    const paid = { ...RENT, categoryId: "cat_provisions_paid", description: "13th salary", amountCents: 3_000_00, issueDate: `${year}-01-20`, dueDate: `${year}-01-20`, payNow: true, paidDate: `${year}-01-20`, accountId: "ac_cash" };
    assert.equal((await send(app, "POST", "/api/titles", paid, ana)).status, 201);
    const after = await get(app, `/api/income-statement?year=${year}`, leo);
    assert.equal([after.lines.find((line: Json) => line.key === "personnel").values[0], after.outside.find((line: Json) => line.key === "provision_payments").values[0]], [744_67, 3_000_00]);
    assert.equal((await get(app, `/api/income-statement?year=${year}&basis=cash`, leo)).lines.find((line: Json) => line.key === "personnel").values[0], 3_000_00);

    // Another regime changes the charges; someone who left stops counting.
    assert.equal((await send(app, "PUT", "/api/payroll-settings", { regime: "presumido", fgtsPercent: 8, employerPercent: 27.8, finePercent: 40, noticePercent: 0 }, leo)).status, 403);
    assert.equal((await send(app, "PUT", "/api/payroll-settings", { regime: "presumido", fgtsPercent: 8, employerPercent: 27.8, finePercent: 40, noticePercent: 0 }, ana)).status, 200);
    assert.equal((await get(app, `/api/payroll?year=${year}`, leo)).employees[0].monthly.employerCents, 834_00);
    assert.equal((await send(app, "PUT", `/api/employees/${item.id}`, { ...worker, terminationDate: `${year}-03-31` }, ana)).status, 200);
    assert.equal((await get(app, `/api/payroll?year=${year}`, leo)).months.map((month: Json) => month.people).slice(0, 5), [1, 1, 1, 0, 0]);
  });

  chancela("the platform sends customers and sales, and sending twice changes nothing", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const leo = signIn(fake, "leo@example.com", READS);
    const customer = { name: "Clinic Example", document: "10.000.096/0001-00", email: "pay@clinic.example.com" };
    assert.equal((await send(app, "PUT", "/api/integration/customers/usr_77", customer, leo)).status, 403);
    assert.equal((await send(app, "PUT", "/api/integration/customers/bad id", customer, ana)).status, 400);
    assert.equal((await send(app, "PUT", "/api/integration/customers/usr_77", { name: "" }, ana)).status, 422);
    const first = await send(app, "PUT", "/api/integration/customers/usr_77", customer, ana);
    assert.equal(first.status, 201);
    const again = await send(app, "PUT", "/api/integration/customers/usr_77", { ...customer, name: "Clinic Example Ltd" }, ana);
    assert.equal([again.status, ((await again.json()) as Json).id], [200, ((await first.json()) as Json).id]);

    // Someone typed here before, with the same CNPJ, becomes the platform's customer instead of a second one.
    await send(app, "POST", "/api/contacts", { name: "Bakery Example", document: "10.000.095/0001-00", isCustomer: true }, ana);
    assert.equal((await send(app, "PUT", "/api/integration/customers/usr_78", { name: "Bakery Example", document: "10000095000100" }, ana)).status, 200);
    const contacts = (await get(app, "/api/bootstrap", ana)).contacts;
    assert.equal(contacts.map((contact: Json) => [contact.name, contact.isCustomer]), [["Bakery Example", true], ["Clinic Example Ltd", true]]);

    const sale = { customerExternalId: "usr_77", description: "Credits: 100", amountCents: 500_00, issueDate: "2026-03-10", dueDate: "2026-03-20" };
    assert.equal((await send(app, "PUT", "/api/integration/sales/ord_1", { ...sale, customerExternalId: "usr_unknown" }, ana)).status, 422, "the customer comes first");
    const made = await send(app, "PUT", "/api/integration/sales/ord_1", sale, ana);
    assert.equal([made.status, ((await made.json()) as Json).status], [201, "open"]);
    const same = await send(app, "PUT", "/api/integration/sales/ord_1", sale, ana);
    assert.equal([same.status, ((await same.json()) as Json).changed], [200, false]);
    assert.equal((await get(app, "/api/titles?kind=receivable&status=all", ana)).titles.length, 1, "one bill, not two");
    const flow = await get(app, "/api/cashflow?from=2026-03-01&to=2027-12-31&group=month", ana);
    assert.equal(flow.rows.reduce((sum: number, row: Json) => sum + row.inPlanned, 0), 500_00, "the sale is in the forecast");

    // The amount changes while open; then the money arrives.
    assert.equal((await send(app, "PUT", "/api/integration/sales/ord_1", { ...sale, amountCents: 600_00 }, ana)).status, 200);
    const paid = await send(app, "PUT", "/api/integration/sales/ord_1", { ...sale, amountCents: 600_00, status: "paid", paidDate: "2026-03-18" }, ana);
    assert.equal([paid.status, ((await paid.json()) as Json).status], [200, "paid"]);
    const { title } = await get(app, "/api/integration/sales/ord_1", leo);
    assert.equal([title.status, title.paidCents, title.accountId, title.contactName], ["paid", 600_00, "ac_cash", "Clinic Example Ltd"]);
    assert.equal(((await (await send(app, "PUT", "/api/integration/sales/ord_1", { ...sale, amountCents: 600_00, status: "paid", paidDate: "2026-03-18" }, ana)).json()) as Json).changed, false);
    assert.equal((await send(app, "PUT", "/api/integration/sales/ord_1", { ...sale, status: "canceled" }, ana)).status, 409, "what was received is not undone from outside");

    // A sale may bring its customer along, be born paid, or be canceled while open.
    const born = await send(app, "PUT", "/api/integration/sales/ord_2", { ...sale, customerExternalId: "usr_79", customer: { name: "Studio Example" }, status: "paid", paidDate: "2026-03-11", paidCents: 480_00 }, ana);
    assert.equal(born.status, 201);
    assert.equal((await get(app, "/api/integration/sales/ord_2", ana)).title.discountCents, 20_00, "the fee the gateway kept is a discount given");
    await send(app, "PUT", "/api/integration/sales/ord_3", sale, ana);
    assert.equal((await send(app, "PUT", "/api/integration/sales/ord_3", { ...sale, status: "canceled" }, ana)).status, 200);
    assert.equal((await get(app, "/api/integration/sales/ord_3", ana)).title.status, "canceled");
    assert.equal((await send(app, "GET", "/api/integration/sales/ord_9", undefined, ana)).status, 404);
  });

  chancela("the CFO agent e-mails its briefing once a day when asked to", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    await send(app, "PUT", "/api/keys/anthropic", { value: "sk-ant-madeupmadeupmadeup-9xYz" }, ana); // made up for tests
    await send(app, "PUT", "/api/email-settings", { enabled: false, sender: "finance@example.com", recipients: [ANA], hour: 8 }, ana);
    await app.runCron("2026-03-05T10:00:00Z");
    assert.equal(fake.asked.length, 0, "off until someone turns it on");

    assert.equal((await send(app, "PUT", "/api/agent", { context: "Short.", daily: true, hour: 7, weekdaysOnly: true }, ana)).status, 200);
    await app.runCron("2026-03-05T11:00:00Z"); // 08:00 in Brasília: not the hour
    await app.runCron("2026-03-07T10:00:00Z"); // Saturday
    assert.equal(fake.asked.length, 0);
    await app.runCron("2026-03-05T10:00:00Z"); // 07:00 on a Thursday
    await app.runCron("2026-03-05T10:00:00Z"); // again the same day: nothing
    assert.equal([fake.asked.length, fake.mails.length], [1, 1]);
    const mail = fake.mails[0];
    assert.equal([mail.subject, mail.to, mail.idempotencyKey], ["CFO briefing for 05/03/2026", [ANA], "briefing-2026-03-05"]);
    assert(mail.text.includes("Pay the rent") && mail.html.includes("Pay the rent"), mail.text);
    const agent = await get(app, "/api/agent", ana);
    assert(agent.daily && agent.lastResult.includes("Sent to") && agent.briefing.by.includes("CFO agent"), agent.lastResult);
  }, { ...secrets, RESEND_API_KEY: RESEND_KEY });
}
