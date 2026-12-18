# Finance Manager

The finances of a Brazilian company, or of a group of companies (one per CNPJ): bills to pay and to receive with approval, batch payments, bank reconciliation from OFX statements, actual and forecast cash flow, income statement (DRE), cost centers with splits, overdue receivables, budget, month closing, daily e-mail alerts and a history of everything that was done.

Finance Manager **keeps no users, passwords or sessions**. All of that comes from [Chancela](https://github.com/Moljud-Open-Source/Chancela), the organization's user directory: someone who signs in to Chancela is signed in here too. On every request Finance Manager asks Chancela who the person is, so signing out there, being deactivated or changing role takes effect at once.

It is built on [Redoma](https://github.com/Moljud-Open-Source/Redoma) and runs on Cloudflare Workers (the free plan is enough) or on a Linux server. The interface is in English; money is in Brazilian reais, dates are shown as dd/mm/yyyy and "today" is Brasília time.

## Documentation

| You want to | Read |
|---|---|
| Install Finance Manager | [Setup](#setup), below |
| Know who may do what | [Who may do what](#who-may-do-what-the-role-prop-and-the-finance-flags) |
| See what each screen does | [How it works](#how-it-works) |
| Send the daily e-mail | [E-mail alerts (Resend)](#e-mail-alerts-resend) |
| Call the API from a script | [API](#api) |
| Know what is protected and what is your responsibility | [SECURITY.md](SECURITY.md) |
| Run, test or publish from a terminal | [On your computer](#on-your-computer) and [redoma/README.md](redoma/README.md) |

## Who may do what: the `role` prop and the `finance.*` flags

From Chancela, Finance Manager reads only the prop `role` and its own three flags. [docs/chancela-schema.json](docs/chancela-schema.json) defines them; import it in Chancela (**Schema → Import**), or add the same keys to the schema you already have.

| In Chancela | What the person does here |
|---|---|
| `role` = `admin` | Everything, with no flag needed (the flags are ignored). Only admins: the registers (companies, bank accounts, categories, cost centers), deleting bills, closing a period, e-mail alerts and example data |
| `finance.readAll` | Signs in and sees everything |
| `finance.editAll` | Registers bills to pay and to receive (also from a spreadsheet), adds customers and suppliers, pays approved bills, attaches files (and removes the ones they attached), records transfers and reconciles statements. Includes `finance.readAll` |
| `finance.approve` | Approves bills to pay, cancels and reactivates bills, undoes payments, deletes transfers and sets the budget. Includes `finance.readAll` |
| `role` = `employee` or `guest` with none of these flags | Does not get in. The front page explains why |
| `role` missing or any other value | Does not get in. The front page explains why |

- `employee` and `guest` only do what the flags give; here the two are the same.
- A flag counts only with the boolean value `true`. Missing, false, the text `"true"` or the number 1 give nothing. Flags of other systems do not count here.
- `finance.editAll` and `finance.approve` are separate on purpose: whoever registers a bill does not approve it. Neither includes the other. A bill to pay registered by someone without `finance.approve` stays "Awaiting approval".
- Both (`finance.editAll` and `finance.approve`) are needed to change a bill that is already paid, to register or import a bill to pay that is already paid, and to remove someone else's attachment.
- The server decides; the screen only hides the buttons the person cannot use.
- The Portuguese role names of older schemas (`administrador`, `funcionario`, `visitante`) are still accepted, as `admin`, `employee` and `guest`.

The e-mail identifies the person, and every bill records who created it and who changed it last.

## Setup

1. **Create your repository.** On [Finance Manager's page on GitHub](https://github.com/Moljud-Open-Source/finance-manager), press **Fork** (public) or **Use this template** → **Create a new repository** (private).

2. **Put your brand in `sandbox/public/label/`.** It comes with Moljud's brand, which is not open source: to redistribute Finance Manager as your own product, replace all of it (see [License](#license)).
   - `label.json`: the name (page titles, e-mails) and the short tag shown next to the logo;
   - `theme.css`: the colors and the fonts, for the light and the dark theme;
   - `logo.svg` (for light backgrounds), `logo-dark.svg` (for dark backgrounds) and `favicon.svg`.

3. **In Chancela** (you need a running [Chancela](https://github.com/Moljud-Open-Source/Chancela)):
   - in **Schema**, import [docs/chancela-schema.json](docs/chancela-schema.json) (it brings `role` and the flags);
   - in **Apps → Create app**, name it (for example "Finance") and copy the credential (`chk_…`), which is shown only once. Then, in the app:
     - in *Permissions per prop*, tick **Read** on `role`, `finance.readAll`, `finance.editAll` and `finance.approve`, and on no other prop (do not tick Write);
     - in *Sites of this app*, write the address of Finance Manager, such as `https://finance.yourcompany.com`;
     - tick **Allow personal API tokens** if someone will use the [API](#api);
   - in **Users**, give each person a `role` and the flags they need.

4. **Create the Worker.** In the [Cloudflare dashboard](https://dash.cloudflare.com): **Workers & Pages** → **Create application** → **GitHub** → pick your repository. For the project name, use the `name` written in `wrangler.jsonc`. Leave the build command empty, keep the deploy command it suggests, and press **Save and Deploy**.

5. **Set the settings.** In the Worker: **Settings** → **Variables and Secrets** → **Add**, each with type **Secret**:

   | Name | Value |
   |---|---|
   | `CHANCELA_URL` | the address of Chancela |
   | `CHANCELA_API_KEY` | the credential from step 3 |
   | `PUBLIC_ORIGIN` (optional) | the address people open in the browser, only when it just forwards to the Worker (see [Behind another domain](#behind-another-domain)) |
   | `RESEND_API_KEY` (optional) | the [Resend](https://resend.com) key, only for the e-mail alerts (see [E-mail alerts](#e-mail-alerts-resend)) |

   Press **Deploy** to apply them. While something is missing, the front page shows these steps and says what is missing.

From then on, every push to the main branch publishes the new version. The settings stay.

## How it works

- **Companies**: one per CNPJ. At the top of the screen you pick one company or "All companies" (consolidated view).
- **Bank accounts**: of each company, with an opening balance on a date. Today's balance is the opening balance plus what was paid and received through it, plus and minus the transfers.
- **Categories**: the chart of accounts. A ready-made one comes with the app; each category belongs to a line of the income statement.
- **Bills to pay and to receive**: with supplier or customer, category, accrual date (the month it counts in the income statement), due date, document, notes and a split across cost centers (it must add up to 100%). They may be split into installments (the amount is divided) or repeated every month (recurring).
- **Approval**: a bill to pay registered by someone without `finance.approve` stays "Awaiting approval" and cannot be paid before that. If someone without `finance.approve` changes an approved bill, it goes back to approval. Bills registered by someone with `finance.approve`, and by admins, are born approved.
- **Paying**: pay or receive a bill (or several at once, of the same company) giving the date and the bank account. A single bill may be paid with **interest and fines** or with a **discount**: in the income statement they show up in financial expenses and income ("Interest and fines paid", "Discounts obtained", "Interest and fines received", "Discounts given"), and the bill's category keeps only its own amount.
- **Partial payment**: pay only part of a bill. The paid part stays in the bill and the rest becomes a new open bill, with the same due date, supplier, category, approval and split. Undoing the payment joins the two again (if the rest was already paid, undo that first).
- **Boleto barcode line**: pasting the *linha digitável* in the form fills in the amount and the due date, and the check digits are verified (it catches typos). It works for bank boletos (47 digits) and utility and tax bills (48 digits; for those, the amount only). The code stays in the bill, with a button to copy it when paying at the bank.
- **Attachments**: boleto, invoice, receipt, XML, photo, up to 5 MB each and 20 per bill, kept in the app's own database (nothing to set up in Cloudflare). Large photos are shrunk before sending. PDFs and images open in the browser; other files are downloaded. Whoever attached the file, whoever has both `finance.editAll` and `finance.approve`, and admins may remove it.
- **Spreadsheet import**: in Bills to pay or to receive, "Import spreadsheet" reads a CSV file (in Excel: File › Save as › CSV). The app guesses which column is which from the titles (in English or Portuguese), shows a preview and points out rows with problems. It imports everything or nothing. New suppliers and customers are created; categories must exist (names are compared ignoring accents and case), or you pick a default category. A template spreadsheet can be downloaded.
- **Bank reconciliation**: imports the OFX statement of a bank account. Lines already imported are skipped. For each line the app suggests the bills with the same amount and a close date; you can reconcile it with a bill (which is paid with the statement's date and amount), create an expense or income from the line, mark it as a transfer, or ignore it.
- **Cash flow**: by day or by month. Actual = what was paid and received; forecast = what is open, on its due date (overdue bills count today).
- **Income statement (DRE)**: per year, month by month, on an accrual or a cash basis, with the detail per category and a cost center filter. Investments, profit distribution and capital contributions stay outside the result.
- **Overdue receivables**: who owes, how much and for how long, per customer, in brackets (1 to 30, 31 to 60, 61 to 90 and over 90 days), and how much of the open total is overdue. The other tab shows the late bills to pay. Clicking a customer opens their overdue bills.
- **Budget**: how much each category should earn or spend per month, per company, next to what it did (by accrual date, as in the income statement). You can repeat January's value for the whole year or start from last year's actuals. To edit, pick a company at the top.
- **Month closing**: in Registers › Companies, an admin sets "Closed until". From then on nothing dated up to that day may be created, changed, paid, undone, canceled or deleted in that company (the due date, description and notes of an old bill may still change, and it may be paid on a date after the closing). Clearing the date reopens it. Closing and reopening are kept in the history.
- **E-mail alerts**: once a day, at the chosen hour (Brasília time), the app sends one e-mail with the bills to pay that are overdue or due today, those awaiting approval, what is due in the next days and what is late to receive, for all companies. Up to 10 bills per group, with each group's total and a button to open the app. A day with nothing to report sends nothing. An admin turns it on, chooses the sender, the recipients (up to 20), the hour, how many days ahead and whether to send only on weekdays, sees a preview of today's e-mail and can send a test.
- **History**: every creation, edit, approval, payment, reversal, cancellation and reconciliation is recorded with who did it and when.
- Amounts are kept in cents, as whole numbers, so sums never drift.

**Example data**: on the Dashboard, an admin can load example data (two made-up companies with bank accounts, customers, suppliers, cost centers, five months of bills, transfers and a statement to reconcile) and remove it later with one button. Everything that is an example has "demo" in its internal id, so removing it does not touch real data.

## E-mail alerts (Resend)

1. Create an account at [resend.com](https://resend.com). In **Domains**, add your company's domain and create the DNS records Resend shows. Once Resend marks the domain as verified, any address of that domain may be the sender, such as `Finance <finance@yourcompany.com>`.
2. In **API Keys**, create a key with "Sending access". It is shown only once.
3. In the Cloudflare dashboard (Workers & Pages → the Worker → Settings → Variables and Secrets → Add, type **Secret**), create `RESEND_API_KEY` with the key. If you publish with `npm run deploy`, you can use `npm run secret set RESEND_API_KEY` instead.
4. In the app, in **E-mail alerts**, click Configure, turn the alerts on, fill in sender and recipients and use "Send a test now".

Before a domain is verified, Resend only accepts the sender `onboarding@resend.dev`, and only delivers to the e-mail of the Resend account itself: good for testing, not for the team. If sending fails, the reason shows on the screen (for the test) and in the history (for the daily e-mail).

## API

With a personal API token created in Chancela (`cht_…`), sent as `Authorization: Bearer <token>`. The main routes:

- `GET /api/bootstrap`: the registers;
- `GET /api/titles?kind=payable&status=open&from=YYYY-MM-DD&to=YYYY-MM-DD`: the bills (`kind`: `payable` or `receivable`; `status`: `open`, `overdue`, `awaiting`, `approved`, `paid`, `canceled`, `all`);
- `POST /api/titles`, `PUT /api/titles/:id`, `POST /api/titles/approve`, `POST /api/titles/pay` (with `principalCents`, `interestCents` and `discountCents` for a single bill), `POST /api/titles/unpay`, `POST /api/titles/cancel`, `DELETE /api/titles/:id`, `POST /api/titles/import`;
- `GET` and `POST /api/titles/:id/attachments` (the body is the file itself, with `?name=`), `GET` and `DELETE /api/attachments/:id`;
- `GET /api/dashboard`, `GET /api/cashflow`, `GET /api/income-statement` (`basis`: `accrual` or `cash`), `GET /api/cost-center-report`, `GET /api/aging`, `GET` and `PUT /api/budget`, `PUT /api/companies/:id/closing`, `GET` and `PUT /api/email-settings`, `GET /api/email-settings/preview`, `POST /api/email-settings/test`, `GET /api/audit`.

The body of a bill: `{ "kind": "payable", "companyId": "co_main", "categoryId": "cat_rent", "description": "Rent", "amountCents": 250000, "issueDate": "2026-03-01", "dueDate": "2026-03-05" }`.

## Limits

- If Chancela is down, nobody gets in.
- There is no direct integration with banks, DDA or Pix: statements come in as OFX files and payments are made at the bank (the boleto code is read and copied from here).
- It does not issue boletos or invoices.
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

## Where things are

`sandbox/` is the app. `main.ts` registers the routes. `chancela.ts` is the only file that talks to Chancela. `auth.ts` finds out who makes each request and what they may do. `db.ts` is the database schema and the starting chart of categories. `label.ts` reads the brand from `public/label/`. `registry.ts` holds the registers, `titles.ts` the bills to pay and to receive (partial payment, interest and discount), `attachments.ts` the attachments, `import.ts` the spreadsheet import, `closing.ts` the month closing, `reconcile.ts` the reconciliation, `reports.ts` the dashboard, cash flow, income statement, cost centers and transfers, `planning.ts` the overdue report and the budget, `email.ts` the daily e-mail, `demo.ts` the example data. `pages.ts` serves the pages, and `/` is also the sign-in. `public/assets/` has the screens: `app.js` is the menu and each `v-*.js` is a screen; `boleto.js` reads the barcode line.

`deps/` and `redoma/` are the [Redoma](https://github.com/Moljud-Open-Source/Redoma) engine; `npm run update` replaces them with its newest version.

## License

The code is open source, under the [MIT license](LICENSE).

The brand in `sandbox/public/label/` (name, tag, colors, logos and icon) belongs to Moljud and is not under the MIT license: see [LICENSE-BRAND.md](LICENSE-BRAND.md). To redistribute Finance Manager as your own product, proprietary or white-label, replace everything in that folder with your own brand.
