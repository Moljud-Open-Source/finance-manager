import type { Server } from "../deps/server.ts";
import { clearCookie, REFUSALS, SESSION_COOKIE, sessionToken } from "./auth.ts";
import { ChancelaError, chancelaUrl, configProblems, resolveSession, type Refusal, type Session } from "./chancela.ts";
import type { Ctx } from "./http.ts";
import { cookie, escape, ownOrigin, page, redirect } from "./http.ts";
import { randomToken, safeEqual } from "./ids.ts";
import { LABEL } from "./label.ts";

// Pages are answered by routes, not served from public/, because only a route can send
// the security headers. They hold no inline script: scripts and styles are files in
// public/assets/.
//
// There is no sign-in page here. `/` asks Chancela who the browser is and either shows
// the app or sends the person to sign in there (see docs/signin.md in Chancela).

function document(title: string, script: string | null, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="application-name" content="${escape(LABEL.name)}">
<title>${escape(title)}</title>
<link rel="icon" href="${escape(LABEL.favicon)}">
<link rel="stylesheet" href="/assets/app.css">
<link rel="stylesheet" href="/label/theme.css">
${script ? `<script type="module" src="/assets/${script}"></script>` : ""}
</head>
${body}
</html>`;
}

/** The logo, in a version for each theme (the CSS shows the right one), and the product tag. */
const BRAND = `<div class="brand"><img class="logo logo-light" src="${escape(LABEL.logo)}" alt="${escape(LABEL.name)}"><img class="logo logo-dark" src="${escape(LABEL.logoDark)}" alt="${escape(LABEL.name)}"><span class="prod">${escape(LABEL.product)}</span></div>`;

/** A centered card with the logo and a message: no script, no data from the database. `html` is trusted markup. */
function notice(title: string, html: string, status = 200, wide = false): Response {
  return page(document(`${title} · ${LABEL.name}`, null, `<body class="center">
<main class="sheet${wide ? " guide" : ""}">
  ${BRAND}
  <h1>${escape(title)}</h1>
  ${html}
</main>
</body>`), status);
}

/**
 * What whoever installs this app must do in Chancela and in Cloudflare. Shown while a
 * secret is missing or Chancela refuses this app. It names settings, never their values.
 */
function setupGuide(ctx: Ctx, origin: string, refusal: Refusal | null): Response {
  const missing = configProblems(ctx);
  // What to do about each refusal. The sentence before it (REFUSALS) says what was refused.
  const fix: Record<Refusal, string> = {
    CREDENTIAL: `In Chancela, open the app, generate a new credential and save it in <code>CHANCELA_API_KEY</code> (steps 2 and 4). Also check that <code>CHANCELA_URL</code> points to the right Chancela.`,
    SITE: `The refused address was <code>${escape(origin)}</code>. In Chancela, open the app and write that address in <b>Sites of this app</b> (step 2). If that is not the address people open in the browser, set the right one in <code>PUBLIC_ORIGIN</code> (step 4).`,
    NO_SITE: `In Chancela, open the app and write <code>${escape(origin)}</code> in <b>Sites of this app</b> (step 2). The rest of the setup is right.`,
  };
  const why = missing.length > 0
    ? `<p class="note">Still to set: ${missing.map((name) => `<code>${escape(name)}</code>`).join(" and ")}.</p>`
    : refusal
      ? `<p class="note"><b>Reason:</b> ${escape(REFUSALS[refusal])}</p>\n<p class="note">${fix[refusal]}</p>`
      : "";
  return notice("Set up sign-in through Chancela", `${why}
<p class="note">The users of this app come from Chancela. Whoever administers Chancela does steps 1 to 3; whoever publishes this app does step 4.</p>
<ol class="steps">
<li><b>In Chancela, under Schema</b>, create the key <code>role</code> (text, allowed values <code>admin</code>, <code>employee</code> and <code>guest</code>) and this app's flags <code>finance.readAll</code>, <code>finance.editAll</code> and <code>finance.approve</code> (true or false). (Only the first time.)</li>
<li><b>Under Apps → Create app</b>, name it “${escape(LABEL.name)}” and copy the credential <code>chk_…</code>, which is shown only once. Then, in the app:
  <ul>
  <li>tick <b>Read</b> on <code>role</code>, <code>finance.readAll</code>, <code>finance.editAll</code> and <code>finance.approve</code>, and on no other prop (do not tick Write);</li>
  <li>in Sites of this app, write <code>${escape(origin)}</code>;</li>
  <li>tick <b>Allow personal API tokens for this app</b>, if anyone will use the API.</li>
  </ul></li>
<li><b>Under Users</b>, each person needs the prop <code>role</code>. <code>admin</code> does everything, the registers included, with no flag needed. <code>employee</code> and <code>guest</code> do only what the flags set to true give them: <code>finance.readAll</code> gets in and sees everything; <code>finance.editAll</code> registers bills, pays them, reconciles, attaches and imports; <code>finance.approve</code> approves bills to pay, cancels, undoes payments and sets the budget. Without any of these flags, the person cannot get in.</li>
<li><b>In this app's Cloudflare dashboard</b> (Workers &amp; Pages → the Worker → Settings → Variables and Secrets → Add, type Secret), create:
  <ul>
  <li><code>CHANCELA_URL</code>: the address of Chancela, such as <code>https://chancela.example.com</code>;</li>
  <li><code>CHANCELA_API_KEY</code>: the credential <code>chk_…</code> from step 2;</li>
  <li><code>PUBLIC_ORIGIN</code> (optional): the address people open in the browser, such as <code>https://finance.example.com</code>, only the site, nothing after it. Needed only when that address just forwards to the Worker and the address shown in step 2 comes out different (for example, <code>…workers.dev</code>).</li>
  </ul></li>
</ol>
<p class="note">After saving, reload this page.</p>
<p><a class="btn primary" href="/">Try again</a></p>`, 503, true);
}

const NAV: [view: string, label: string][] = [
  ["dashboard", "Dashboard"],
  ["payables", "Bills to pay"],
  ["receivables", "Bills to receive"],
  ["aging", "Aging"],
  ["cashflow", "Cash flow"],
  ["reconciliation", "Bank reconciliation"],
  ["income-statement", "Income statement"],
  ["budget", "Budget"],
  ["cost-centers", "Cost centers"],
  ["transfers", "Transfers"],
  ["registers", "Registers"],
  ["history", "History"],
  ["alerts", "E-mail alerts"],
];

const APP = document(LABEL.name, "app.js", `<body class="shell">
<aside class="side" id="side" aria-label="Menu">
  ${BRAND}
  <nav class="nav" id="nav">
${NAV.map(([view, label]) => `    <a href="#/${view}" data-view="${view}">${label}</a>`).join("\n")}
  </nav>
</aside>
<div class="scrim-side" id="scrim-side" hidden></div>
<div class="page">
  <header class="top">
    <button class="icon-btn menu-btn" id="menu" type="button" aria-label="Open the menu" aria-controls="side" aria-expanded="false"></button>
    <h1 class="view-title" id="view-title"></h1>
    <div class="top-right">
      <select class="sel" id="company" aria-label="Company"></select>
      <span class="who" id="me"></span>
      <button class="icon-btn" id="theme" type="button" aria-label="Switch between light and dark theme" title="Theme"></button>
      <button class="btn ghost sm" id="logout" type="button">Sign out</button>
    </div>
  </header>
  <div class="banner" id="banner" hidden></div>
  <main id="view" aria-live="polite"></main>
</div>
<dialog id="dialog"><div id="dialog-body"></div></dialog>
<div class="toast" id="toast" role="status" aria-live="polite" hidden></div>
<noscript><p class="muted">This page needs JavaScript.</p></noscript>
</body>`);

const STATE_COOKIE = "fin_login";
const STATE_PARAM = "s";

export function pageRoutes(server: Server, ctx: Ctx): void {
  // The whole sign-in. The browser arrives with this app's cookie, with a one-time code
  // from Chancela, or with nothing; Chancela says who it is or where to send it.
  server.route("GET", "/", async (request) => {
    const url = new URL(request.url);
    // The address in the person's browser, which is what Chancela must know and send them back to.
    const origin = ownOrigin(request, ctx.secrets);
    const secure = origin.startsWith("https:");

    // A code is accepted only in the browser that asked for it: the value in the address
    // must match the cookie set before leaving. Otherwise someone could hand a victim a
    // link that signs them in to the attacker's account.
    const code = url.searchParams.get("chancela_code");
    const state = cookie(request, STATE_COOKIE);
    const ours = code !== null && state !== null && state.length >= 20 && safeEqual(state, url.searchParams.get(STATE_PARAM) ?? "");

    let session: Session | null = null;
    let newState = "";
    try {
      if (ours) {
        const traded = await resolveSession(ctx, code, `${origin}/`);
        if (traded.who && traded.setCookie?.startsWith(`${SESSION_COOKIE}=`)) {
          return redirect("/", [traded.setCookie, clearCookie(STATE_COOKIE, request, ctx)]);
        }
      }
      const token = ours ? null : sessionToken(request);
      if (token) session = await resolveSession(ctx, token, `${origin}/`);
      // Nothing that opens a session: ask for the way to sign in, carrying a new state.
      if (!session?.who) {
        newState = randomToken();
        session = await resolveSession(ctx, null, `${origin}/?${STATE_PARAM}=${newState}`);
      }
    } catch (error) {
      if (!(error instanceof ChancelaError)) throw error;
      if (error.trouble !== "UNAVAILABLE") return setupGuide(ctx, origin, error.refusal);
      return notice("Chancela is down", `<p class="note">Sign-in to this app goes through Chancela, which did not answer just now. Try again in a moment.</p>
<p><a class="btn primary" href="/">Try again</a></p>`, 503);
    }

    if (!session.who) {
      if (!session.next) return setupGuide(ctx, origin, "NO_SITE"); // no site registered for this app in Chancela
      return redirect(session.next, [`${STATE_COOKIE}=${newState}; Path=/; Max-Age=600; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`]);
    }
    if (url.search) return redirect("/");
    if (!session.who.role || !session.who.can.read) {
      const why = !session.who.role
        ? `Chancela did not give this app a valid value of the prop <code>role</code> for your user. The accepted values are <code>admin</code>, <code>employee</code> and <code>guest</code>.`
        : `your user is <code>${escape(session.who.role)}</code>, but none of this app's flags (<code>finance.readAll</code>, <code>finance.editAll</code> or <code>finance.approve</code>) is set to true.`;
      return notice("No access", `<p class="note">You signed in as <b>${escape(session.who.email)}</b>, but this user has no access to ${escape(LABEL.name)}.</p>
<p class="note"><b>Reason:</b> ${why}</p>
<p class="note">Ask a Chancela administrator to check two things: that your user has the prop <code>role</code> and the right flags, and that this app has <b>Read</b> ticked on <code>role</code> and on the <code>finance.*</code> flags (without that, Chancela does not show them to this app).</p>
<p><a class="btn primary" href="/">Try again</a> <a class="btn" href="${escape(chancelaUrl(ctx) ?? "/")}/me">Open Chancela</a></p>`, 403);
    }
    return page(APP);
  });

  // After "Sign out". Going straight back to `/` would sign the person in again, because the
  // session at Chancela is still open: only Chancela can end it.
  server.route("GET", "/signed-out", () => {
    const chancela = chancelaUrl(ctx);
    return notice("You signed out", `<p class="note">You signed out of ${escape(LABEL.name)} in this browser.</p>
<p class="note">Your session at Chancela is still open, and it is what opens this and the other apps. On a shared computer, sign out there too.</p>
<p><a class="btn primary" href="/">Sign in again</a>${chancela ? ` <a class="btn" href="${escape(chancela)}/me">Sign out of Chancela</a>` : ""}</p>`);
  });
}
