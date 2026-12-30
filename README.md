# Finance Manager

The finances of a Brazilian company, or of a group of companies (one per CNPJ): bills to pay and to receive with approval, batch payments, bank reconciliation from OFX statements, actual and forecast cash flow, income statement (DRE), cost centers with splits, overdue receivables, budget, break-even point, projection in three scenarios, an AI agent that briefs you on the company, month closing, daily e-mail alerts and a history of everything that was done.

Finance Manager **keeps no users, passwords or sessions**. All of that comes from [Chancela](https://github.com/Moljud-Open-Source/Chancela), the organization's user directory: someone who signs in to Chancela is signed in here too. On every request Finance Manager asks Chancela who the person is, so signing out there, being deactivated or losing a permission takes effect at once.

It is built on [Redoma](https://github.com/Moljud-Open-Source/Redoma) and runs on Cloudflare Workers (the free plan is enough) or on a Linux server. The interface is in English; money is in Brazilian reais, dates are shown as dd/mm/yyyy and "today" is Brasília time.

## Documentation

| You want to | Read |
|---|---|
| Install Finance Manager | [Setup](#setup), below |
| Know who may do what | [Who may do what](#who-may-do-what-administrators-of-chancela-readall-and-writeall) |
| See what each screen does | [How it works](#how-it-works) |
| Send the daily e-mail | [E-mail alerts (Resend)](#e-mail-alerts-resend) |
| Have the AI agent brief you on the company | [CFO agent and keys](#cfo-agent-and-keys) |
| Have your sales platform send its customers and sales | [Integration with the platform that sells](#integration-with-the-platform-that-sells) |
| Call the API from a script | [API](#api) |
| Know what is protected and what is your responsibility | [SECURITY.md](SECURITY.md) |
| Run, test or publish from a terminal | [On your computer](#on-your-computer) and [redoma/README.md](redoma/README.md) |

## Who may do what: administrators of Chancela, `readAll` and `writeAll`

Finance Manager reads two things from Chancela: whether the person is an **administrator or the root of Chancela**, and its own two props, **`readAll`** and **`writeAll`**. The props belong to this app: Finance Manager defines them in Chancela by itself (it sends its schema the first time it asks Chancela about someone), and a Chancela administrator ticks them per user, under this app, in Chancela's panel.

| In Chancela | What the person does here |
|---|---|
| Administrator or root of Chancela | Everything, whatever the props say |
| `writeAll` | Everything too: bills to pay and to receive (also from a spreadsheet), payments, approvals, cancelling and deleting, attachments, transfers, reconciliation, the budget, the registers (companies, bank accounts, categories, cost centers, customers and suppliers), closing a period, e-mail alerts and example data. Includes `readAll` |
| `readAll` | Signs in and sees everything, e-mail alerts included. Changes nothing |
| Neither, and not an administrator or the root | Does not get in. The front page explains why |

- There is no other level: nothing is only for administrators. The rule is the [Moljud Auth Standard](https://github.com/Moljud-Open-Source/Moljud-Auth-Specs).
- Without identification the answer is 401; without the permission, 403, saying which prop is missing; with Chancela out of reach, 503. A request with an `Authorization` header is judged by it alone, even when the browser is signed in.
- Public, without signing in: only the static files (`/assets/` and `/label/`), the signed-out page and the front page, which sends to Chancela's sign-in or shows the setup steps (the names of what is missing, never a value).
- A prop counts only with the boolean value `true`. Missing, false, the text `"true"` or the number 1 give nothing.
- The server decides; the screen only hides the buttons the person cannot use.
- Bills to pay are born approved, because whoever may register one may also approve it. "Awaiting approval" still exists as a state (a bill can be sent back to it only by data from before this version) and such a bill cannot be paid until someone with `writeAll` approves it.

The e-mail identifies the person, and every bill records who created it and who changed it last.

## Setup

1. **Create your repository.** On [Finance Manager's page on GitHub](https://github.com/Moljud-Open-Source/finance-manager), press **Fork** (public) or **Use this template** → **Create a new repository** (private).

2. **Put your brand in `sandbox/public/label/`.** It comes with Moljud's brand, which is not open source: to redistribute Finance Manager as your own product, replace all of it (see [License](#license)).
   - `label.json`: the name (page titles, e-mails) and the short tag shown next to the logo;
   - `theme.css`: the colors and the fonts, for the light and the dark theme;
   - `logo.svg` (for light backgrounds), `logo-dark.svg` (for dark backgrounds) and `favicon.svg`.

3. **In Chancela** (you need a running [Chancela](https://github.com/Moljud-Open-Source/Chancela)), in **Apps → Create app**, name it (for example "Finance") and copy the credential (`chk_…`), which is shown only once. Then, in the app:
   - in *Sites of this app*, write the address of Finance Manager, such as `https://finance.yourcompany.com`;
   - leave every power unticked: Finance Manager only reads;
   - tick **Allow personal API tokens** if someone will use the [API](#api).

   The props come later: once Finance Manager is published with the secrets of step 5 and someone opens it, it sends its schema (`readAll` and `writeAll`) to Chancela, and the two appear under this app in each user's page. Administrators and the root of Chancela need nothing ticked.

4. **Create the Worker.** In the [Cloudflare dashboard](https://dash.cloudflare.com): **Workers & Pages** → **Create application** → **GitHub** → pick your repository. For the project name, use the `name` written in `wrangler.jsonc`. Leave the build command empty, keep the deploy command it suggests, and press **Save and Deploy**.

5. **Set the settings.** In the Worker: **Settings** → **Variables and Secrets** → **Add**, each with type **Secret**:

   | Name | Value |
   |---|---|
   | `CHANCELA_URL` | the address of Chancela |
   | `CHANCELA_API_KEY` | the credential from step 3 |
   | `PUBLIC_ORIGIN` (optional) | the address people open in the browser, only when it just forwards to the Worker (see [Behind another domain](#behind-another-domain)) |
   | `RESEND_API_KEY` (optional) | the [Resend](https://resend.com) key, only for the e-mail alerts (see [E-mail alerts](#e-mail-alerts-resend)). It may be typed in the app instead, in CFO agent › Keys |

   Press **Deploy** to apply them. While something is missing, the front page shows these steps and says what is missing.

From then on, every push to the main branch publishes the new version. The settings stay.

## How it works

- **Companies**: one per CNPJ. At the top of the screen you pick one company or "All companies" (consolidated view).
- **Bank accounts**: of each company, with an opening balance on a date. Today's balance is the opening balance plus what was paid and received through it, plus and minus the transfers.
- **Categories**: the chart of accounts. A ready-made one comes with the app; each category belongs to a line of the income statement. An expense category is also **fixed** (the same whatever is sold: rent, salaries) or **variable** (it follows sales: taxes on sales, goods, commissions); taxes on sales and costs start as variable, the rest as fixed, and you can change each one.
- **Bills to pay and to receive**: with supplier or customer, category, accrual date (the month it counts in the income statement), due date, document, notes and a split across cost centers (it must add up to 100%). They may be split into installments (the amount is divided) or repeated every month (recurring).
- **Approval**: bills to pay are born approved, since whoever registers one may also approve it. A bill still "Awaiting approval" (from before this version) cannot be paid until someone with `writeAll` approves it.
- **Paying**: pay or receive a bill (or several at once, of the same company) giving the date and the bank account. A single bill may be paid with **interest and fines** or with a **discount**: in the income statement they show up in financial expenses and income ("Interest and fines paid", "Discounts obtained", "Interest and fines received", "Discounts given"), and the bill's category keeps only its own amount.
- **Partial payment**: pay only part of a bill. The paid part stays in the bill and the rest becomes a new open bill, with the same due date, supplier, category, approval and split. Undoing the payment joins the two again (if the rest was already paid, undo that first).
- **Boleto barcode line**: pasting the *linha digitável* in the form fills in the amount and the due date, and the check digits are verified (it catches typos). It works for bank boletos (47 digits) and utility and tax bills (48 digits; for those, the amount only). The code stays in the bill, with a button to copy it when paying at the bank.
- **Attachments**: boleto, invoice, receipt, XML, photo, up to 5 MB each and 20 per bill, kept in the app's own database (nothing to set up in Cloudflare). Large photos are shrunk before sending. PDFs and images open in the browser; other files are downloaded. Anyone with `writeAll` may remove them.
- **Spreadsheet import**: in Bills to pay or to receive, "Import spreadsheet" reads a CSV file (in Excel: File › Save as › CSV). The app guesses which column is which from the titles (in English or Portuguese), shows a preview and points out rows with problems. It imports everything or nothing. New suppliers and customers are created; categories must exist (names are compared ignoring accents and case), or you pick a default category. A template spreadsheet can be downloaded.
- **Bank reconciliation**: imports the OFX statement of a bank account. Lines already imported are skipped. For each line the app suggests the bills with the same amount and a close date; you can reconcile it with a bill (which is paid with the statement's date and amount), create an expense or income from the line, mark it as a transfer, or ignore it.
- **Cash flow**: by day or by month. Actual = what was paid and received; forecast = what is open, on its due date (overdue bills count today).
- **Income statement (DRE)**: per year, month by month, on an accrual or a cash basis, with the detail per category and a cost center filter. Investments, profit distribution and capital contributions stay outside the result. Below the result comes the **contribution margin**: gross revenue minus the variable costs and expenses, in R$ and as a percentage, and the fixed ones. The cells can show the amounts, each line as a **percentage of gross revenue** (vertical analysis) or the **change from the previous month or from the same month last year** (horizontal analysis).
- **Overdue receivables**: who owes, how much and for how long, per customer, in brackets (1 to 30, 31 to 60, 61 to 90 and over 90 days), and how much of the open total is overdue. The other tab shows the late bills to pay. Clicking a customer opens their overdue bills.
- **Budget**: how much each category should earn or spend per month, per company, next to what it did (by accrual date, as in the income statement). You can repeat January's value for the whole year or start from last year's actuals. To edit, pick a company at the top.
- **Break-even point**: how much the company must sell a month for the result to be zero, from the average of its last 3, 6 or 12 complete months (by accrual): fixed expenses divided by the contribution margin. It shows three of them: accounting (pays every fixed expense), financial (also the loan repayments you type) and economic (also the profit you want), how far the average revenue is from each, and by how much sales can fall before a loss.
- **Scenarios**: the next twelve months of result and cash under three sets of assumptions, pessimistic, realistic and optimistic. Each is a change against the same average: revenue against the base, growth a month, variable and fixed expenses, the share of sales never paid and how many months customers take to pay. Someone with `writeAll` edits the assumptions; the screen shows, per scenario, the revenue and the result of the year, the break-even revenue, the lowest cash and the month the cash runs out, if it does. Scenarios project from the average and do not read the open bills (the cash flow does), nor investments, loans, profit distributions or other income.
- **Month closing**: in Registers › Companies, someone with `writeAll` sets "Closed until". From then on nothing dated up to that day may be created, changed, paid, undone, canceled or deleted in that company (the due date, description and notes of an old bill may still change, and it may be paid on a date after the closing). Clearing the date reopens it. Closing and reopening are kept in the history.
- **E-mail alerts**: once a day, at the chosen hour (Brasília time), the app sends one e-mail with the bills to pay that are overdue or due today, those awaiting approval, what is due in the next days and what is late to receive, for all companies. Up to 10 bills per group, with each group's total and a button to open the app. A day with nothing to report sends nothing. Someone with `writeAll` turns it on, chooses the sender, the recipients (up to 20), the hour, how many days ahead and whether to send only on weekdays, sees a preview of today's e-mail and can send a test.
- **CFO agent**: writes a briefing on the company with Claude, Anthropic's AI: how it is doing, what is late or due in the next days and what the cash, the margins and the trend say. It reads the balances, the next 30 days of cash, the open and overdue bills, two years of income statement, the break-even point and the three scenarios, of all companies, together with the **context** you write for it (what the company sells, its goals, how you want to be told; it answers in the language of the context). Someone with `writeAll` saves the Anthropic key, writes the context and asks for a briefing; everyone reads the latest one. See [CFO agent and keys](#cfo-agent-and-keys).
- **Payroll**: the employees, apart from suppliers: hired under the CLT or contractors (PJ), each with salary or fee, admission, company and cost center. For someone under the CLT it works out what each month costs beyond the salary: a twelfth of the 13th salary, a twelfth of the vacation with its third, FGTS and employer INSS on both, and the fine on the FGTS in case of dismissal. These four **provisions** go into the income statement by accrual, under personnel expenses, in every month the person works (a month counts with 15 days or more worked), and so into the break-even point, the scenarios and the CFO agent's briefing. When the 13th salary, a vacation or a termination is paid, the bill goes in the category "13th salary, vacation and termination paid", which by accrual stays outside the result (the cost was counted before) and by cash is a personnel expense. The screen also estimates what dismissing each person today would cost (notice, fine on the FGTS, proportional 13th salary and vacation). **Rates** holds the tax regime and the percentages: it starts as Simples Nacional (FGTS 8%, no employer INSS, fine 40%) and choosing Lucro Presumido or Lucro Real suggests 27,8% of employer charges; every rate can be changed. The salaries themselves, and their monthly FGTS and INSS, are the bills you register.
- **History**: every creation, edit, approval, payment, reversal, cancellation and reconciliation is recorded with who did it and when.
- Amounts are kept in cents, as whole numbers, so sums never drift.

**Example data**: on the Dashboard, someone with `writeAll` can load example data (two made-up companies with bank accounts, customers, suppliers, cost centers, five months of bills, transfers and a statement to reconcile) and remove it later with one button. Everything that is an example has "demo" in its internal id, so removing it does not touch real data.

## E-mail alerts (Resend)

1. Create an account at [resend.com](https://resend.com). In **Domains**, add your company's domain and create the DNS records Resend shows. Once Resend marks the domain as verified, any address of that domain may be the sender, such as `Finance <finance@yourcompany.com>`.
2. In **API Keys**, create a key with "Sending access". It is shown only once.
3. In the Cloudflare dashboard (Workers & Pages → the Worker → Settings → Variables and Secrets → Add, type **Secret**), create `RESEND_API_KEY` with the key. If you publish with `npm run deploy`, you can use `npm run secret set RESEND_API_KEY` instead.
4. In the app, in **E-mail alerts**, click Configure, turn the alerts on, fill in sender and recipients and use "Send a test now".

Before a domain is verified, Resend only accepts the sender `onboarding@resend.dev`, and only delivers to the e-mail of the Resend account itself: good for testing, not for the team. If sending fails, the reason shows on the screen (for the test) and in the history (for the daily e-mail).

## CFO agent and keys

1. Create an account at [platform.claude.com](https://platform.claude.com) and, in **API keys**, create a key. Anthropic charges each briefing to that account.
2. In the app, in **CFO agent › Keys**, press **Set** next to Anthropic and paste the key.
3. In **Context**, write what the agent should know about the company.
4. Press **Write a briefing now**. It takes up to a minute.
5. To receive it without asking, press **Change** under the briefing and turn on the briefing by e-mail: once a day, at the hour you choose (Brasília time), every day or only on weekdays, the agent writes a briefing and sends it to the sender and recipients of [E-mail alerts](#e-mail-alerts-resend), through the Resend key. Each one is charged to the Anthropic account.

A briefing sends the numbers above and the descriptions, names and amounts of the open bills to Anthropic; nothing is sent before someone asks for one. The model is Claude Opus 5.6, which Anthropic offers only to organizations that keep its standard 30-day data retention.

**Keys** is where the keys of outside services are typed in the app: Anthropic's, and Resend's when you would rather not set `RESEND_API_KEY` as a secret (the secret wins when both exist). A key goes in and never comes out: the screens show only its last four characters, and the history records who changed it, never its value. The database holds it encrypted with a key derived from `CHANCELA_API_KEY`, so if that credential is replaced the keys must be typed again.

## Integration with the platform that sells

The system where customers sign up and buy tells Finance Manager about each customer and each sale, so they appear here as contacts and as bills to receive (and in the cash flow forecast) without anyone typing them.

1. In Chancela, create a user for the platform with `writeAll`, and a personal API token for it. Keep the token as a secret of the platform.
2. The platform calls the routes below with `Authorization: Bearer <token>`, naming customers and sales by **its own ids** (letters, digits and `. _ : -`, up to 80 characters).

- `PUT /api/integration/customers/:id` with `{ name, document?, email?, phone? }`: creates the customer or brings it up to date. A contact already registered by hand with the same CPF or CNPJ becomes that customer instead of a second one.
- `PUT /api/integration/sales/:id` with `{ customerExternalId, description, amountCents, issueDate, dueDate?, status?, paidDate?, paidCents?, customer?, companyId?, accountId?, categoryId? }`: the sale as it is now. `status` is `open` (the default: money still to come), `paid` (with `paidDate`; `paidCents` when what arrived differs from the amount, such as after a gateway fee) or `canceled`. `customer` (same fields as above) sends the customer along. `companyId` and `accountId` are needed only when there is more than one company or bank account; `categoryId` defaults to service revenue.
- `GET /api/integration/sales/:id`: how the sale is here.

Each call says how things are now, so sending the same one twice changes nothing and a call that failed can simply be sent again. A sale already received here is not changed from outside (409): a refund is registered in the app. A closed month answers 409 too.

## API

With a personal API token created in Chancela (`cht_…`), sent as `Authorization: Bearer <token>`. The main routes:

- `GET /api/bootstrap`: the registers;
- `GET /api/titles?kind=payable&status=open&from=YYYY-MM-DD&to=YYYY-MM-DD`: the bills (`kind`: `payable` or `receivable`; `status`: `open`, `overdue`, `awaiting`, `approved`, `paid`, `canceled`, `all`);
- `POST /api/titles`, `PUT /api/titles/:id`, `POST /api/titles/approve`, `POST /api/titles/pay` (with `principalCents`, `interestCents` and `discountCents` for a single bill), `POST /api/titles/unpay`, `POST /api/titles/cancel`, `DELETE /api/titles/:id`, `POST /api/titles/import`;
- `GET` and `POST /api/titles/:id/attachments` (the body is the file itself, with `?name=`), `GET` and `DELETE /api/attachments/:id`;
- `GET /api/dashboard`, `GET /api/cashflow`, `GET /api/income-statement` (`basis`: `accrual` or `cash`), `GET /api/cost-center-report`, `GET /api/aging`, `GET` and `PUT /api/budget`, `GET /api/break-even` and `GET /api/scenarios` (`months`: 3, 6 or 12), `PUT /api/scenarios/:key` (`pessimistic`, `realistic` or `optimistic`), `PUT /api/companies/:id/closing`, `GET /api/payroll` (`year`), `POST /api/employees`, `PUT /api/employees/:id`, `PUT /api/payroll-settings`, `GET` and `PUT /api/agent`, `POST /api/agent/briefing`, `GET /api/keys`, `PUT` and `DELETE /api/keys/:name`, `GET` and `PUT /api/email-settings`, `GET /api/email-settings/preview`, `POST /api/email-settings/test`, `GET /api/audit`.

The body of a bill: `{ "kind": "payable", "companyId": "co_main", "categoryId": "cat_rent", "description": "Rent", "amountCents": 250000, "issueDate": "2026-03-01", "dueDate": "2026-03-05" }`.

## Limits

- If Chancela is down, nobody gets in.
- There is no direct integration with banks, DDA or Pix: statements come in as OFX files and payments are made at the bank (the boleto code is read and copied from here).
- It does not issue boletos or invoices.
- The CFO agent writes a briefing when asked, or once a day by e-mail when turned on; it does not pay or change anything.
- Payroll is a management estimate, not the payslip: it does not work out the employee's INSS and income tax, overtime, benefits or raises during the year (the provisions take the current salary), and the dismissal estimate takes earlier vacations as taken. The accountant's numbers are the official ones.
- There is one alert e-mail per day, to the same list of people, with all companies together. Resend's free plan sends up to 100 e-mails per day and 3,000 per month (each recipient counts as one).
- The import reads CSV, not Excel's .xlsx directly (save as CSV first).
- Attachments: up to 5 MB each. They take space in the app's database; on Cloudflare's free plan that is 5 GB in total, enough for many thousands of PDFs.
- Deleting a bill is final (only the line in the history remains). Prefer canceling.

## Behind another domain

Finance Manager tells Chancela its own address, and by default that is the address the server sees. When people reach it through a domain that only forwards to it (a proxy in front of the `workers.dev` address), the two differ and Chancela refuses the site. Set `PUBLIC_ORIGIN` to the address people open, such as `https://finance.yourcompany.com` (only the site, nothing after it), and register that same address in the app's sites in Chancela. A domain attached to the Worker itself (**Settings** → **Domains & Routes**) does not need this.

## On your computer

Needs [Node.js](https://nodejs.org) 22.18 or newer.

```bash
npm install
```

```bash
npm run test
```

```bash
npm run dev
```

`npm run dev` needs the settings on your machine too: run `npm run secret set NAME` for each one; the value is typed at a hidden prompt and stored in `.dev.vars`, which Git ignores. Your Chancela app must list `http://localhost:3000` among its sites. Publishing from a terminal, running as a Linux service and updating the engine are in [redoma/README.md](redoma/README.md).

## Updating

New versions of Finance Manager are published in [its repository](https://github.com/Moljud-Open-Source/finance-manager). On a computer, in your repository's folder, with everything committed:

```bash
node sync/finance-manager.ts
```

It downloads the newest Finance Manager, lists every file that will change, asks you to confirm, applies it and checks that the app still passes. Then commit and push; if you publish through Git, the push publishes the new version. To have the update commit for you when the checks pass:

```bash
node sync/finance-manager.ts --commit
```

`sync/finance-manager.ts` is a short file in your copy, and it is the complete list of what the update writes. Open it to see what an update touches, and edit it to change that:

- **Kept:** your brand in `sandbox/public/label/` (when a new version adds a file there, it is only added if you do not have it), everything in `sync/`, the project's name and settings in `package.json`, `wrangler.jsonc`, and your settings in Cloudflare.
- **Replaced:** what the script lists under `replace`: the app, the engine (`redoma/`, `deps/`), the docs and the root files such as this README. A change you made there is overwritten. To protect a file or folder, add it to `never` in the script.
- **Where from:** Finance Manager's main branch. To follow another repository, branch, tag or commit, edit the address in `sync/sources.ts`.
- **Undo, before committing:** `git checkout HEAD -- . && git clean -fdq && npm install`.

Each Finance Manager version brings the version of [Redoma](https://github.com/Moljud-Open-Source/Redoma), the engine it runs on, that it was tested with. To move only the engine to the newest Redoma there is a separate script, `node sync/redoma.ts`; it is mainly for whoever maintains Finance Manager.

### Updating on GitHub, with a web request

Your copy has a workflow, `.github/workflows/sync.yml`, that runs the same update on GitHub and commits it when the app passes, so no one has to be at a terminal. In a fork, open the **Actions** tab once and enable workflows. Then start it in **Actions** → **Sync** → **Run workflow**, or from anywhere with a request:

```bash
curl -X POST https://api.github.com/repos/OWNER/REPOSITORY/dispatches \
  -H "Authorization: Bearer TOKEN" -H "Accept: application/vnd.github+json" \
  -d '{"event_type":"sync"}'
```

`TOKEN` is a [fine-grained token](https://github.com/settings/personal-access-tokens/new) with **Contents: Read and write** on your repository only. To get a pull request to review instead of a commit, send `{"event_type":"sync","client_payload":{"pull_request":true}}`. An update whose checks fail pushes nothing. The request runs `sync/finance-manager.ts`; `"script":"redoma"` in `client_payload` runs `sync/redoma.ts` instead. The options are in [redoma/README.md](redoma/README.md#updating-on-github).

A copy made before this workflow gets it by running `node sync/finance-manager.ts` once on a computer, after adding `".github/workflows/sync.yml"` to `addOnly` in that script (the update shows you the line).

## Where things are

`sandbox/` is the app. `main.ts` registers the routes. `chancela.ts` is the only file that talks to Chancela. `auth.ts` finds out who makes each request and what they may do. `db.ts` is the database schema and the starting chart of categories. `label.ts` reads the brand from `public/label/`. `registry.ts` holds the registers, `titles.ts` the bills to pay and to receive (partial payment, interest and discount), `attachments.ts` the attachments, `import.ts` the spreadsheet import, `closing.ts` the month closing, `reconcile.ts` the reconciliation, `reports.ts` the dashboard, cash flow, income statement, cost centers and transfers, `planning.ts` the overdue report and the budget, `scenarios.ts` the break-even point and the scenarios, `payroll.ts` the employees and their provisions, `integration.ts` the customers and sales sent by the platform that sells, `email.ts` the daily e-mail, `keys.ts` the keys typed in the app, `agent.ts` the CFO agent (the only file that talks to Anthropic, through the `@anthropic-ai/sdk` package), `demo.ts` the example data. `pages.ts` serves the pages, and `/` is also the sign-in. `public/assets/` has the screens: `app.js` is the menu and each `v-*.js` is a screen; `boleto.js` reads the barcode line.

`sync/` holds the update scripts. `deps/` and `redoma/` are the [Redoma](https://github.com/Moljud-Open-Source/Redoma) engine; `node sync/redoma.ts` replaces them with its newest version.

## License

The code is open source, under the [MIT license](LICENSE).

The brand in `sandbox/public/label/` (name, tag, colors, logos and icon) belongs to Moljud and is not under the MIT license: see [LICENSE-BRAND.md](LICENSE-BRAND.md). To redistribute Finance Manager as your own product, proprietary or white-label, replace everything in that folder with your own brand.
