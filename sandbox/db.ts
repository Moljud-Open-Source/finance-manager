import type { Database, Databases } from "../deps/databases.ts";

// The schema. Each statement runs once, in order: to change the schema, append one.
// Never edit or remove a statement that already ran.
//
// Money is kept in cents, as whole numbers, so sums never drift. Dates are text in
// the form YYYY-MM-DD, which sorts and compares correctly as text.

/** The groups of the income statement, in the order they appear there. */
export const STATEMENT_GROUPS = [
  { key: "gross_revenue", kind: "receivable", label: "Gross revenue" },
  { key: "deductions", kind: "payable", label: "Deductions and sales taxes" },
  { key: "costs", kind: "payable", label: "Cost of goods and services" },
  { key: "personnel", kind: "payable", label: "Personnel expenses" },
  { key: "administrative", kind: "payable", label: "Administrative expenses" },
  { key: "selling", kind: "payable", label: "Selling expenses" },
  { key: "financial_income", kind: "receivable", label: "Financial income" },
  { key: "financial_expenses", kind: "payable", label: "Financial expenses" },
  { key: "other_income", kind: "receivable", label: "Other income" },
  { key: "other_expenses", kind: "payable", label: "Other expenses" },
  { key: "income_tax", kind: "payable", label: "Income taxes (IRPJ and CSLL)" },
  // Outside the income statement: they move cash but are not results.
  { key: "investments", kind: "payable", label: "Investments (outside the income statement)" },
  { key: "distributions", kind: "payable", label: "Profit distributions (outside the income statement)" },
  { key: "contributions", kind: "receivable", label: "Capital contributions and loans (outside the income statement)" },
  // Paying what payroll.ts already counted month by month: by accrual it is no longer a result.
  { key: "provision_payments", kind: "payable", label: "13th salary, vacation and termination paid (provisioned before)" },
] as const;

export type StatementGroup = (typeof STATEMENT_GROUPS)[number]["key"];

/** The groups that move cash but are not results. `provision_payments` is one only by accrual: by cash it is a personnel expense. */
export const OUTSIDE = ["investments", "distributions", "contributions", "provision_payments"] as const;

/** Fixed or variable: what an expense is taken to be when nobody said, from its line. */
export const defaultBehavior = (group: string): "fixed" | "variable" => (group === "deductions" || group === "costs" ? "variable" : "fixed");

const SEED_CATEGORIES: [id: string, kind: string, name: string, group: StatementGroup][] = [
  ["cat_products", "receivable", "Product sales", "gross_revenue"],
  ["cat_services", "receivable", "Services", "gross_revenue"],
  ["cat_yields", "receivable", "Investment income", "financial_income"],
  ["cat_other_income", "receivable", "Other income", "other_income"],
  ["cat_contributions", "receivable", "Partner contributions", "contributions"],
  ["cat_sales_taxes", "payable", "Sales taxes (Simples, ISS, ICMS)", "deductions"],
  ["cat_suppliers", "payable", "Suppliers and raw materials", "costs"],
  ["cat_outsourced", "payable", "Outsourced services", "costs"],
  ["cat_payroll", "payable", "Salaries and payroll taxes", "personnel"],
  ["cat_benefits", "payable", "Benefits (meal, transport, health plan)", "personnel"],
  ["cat_owner_pay", "payable", "Owners' pay (pró-labore)", "personnel"],
  ["cat_rent", "payable", "Rent and building fees", "administrative"],
  ["cat_utilities", "payable", "Power, water, phone and internet", "administrative"],
  ["cat_accounting", "payable", "Accounting and legal", "administrative"],
  ["cat_software", "payable", "Software and systems", "administrative"],
  ["cat_supplies", "payable", "Office and cleaning supplies", "administrative"],
  ["cat_marketing", "payable", "Marketing and advertising", "selling"],
  ["cat_commissions", "payable", "Sales commissions", "selling"],
  ["cat_bank_fees", "payable", "Bank fees", "financial_expenses"],
  ["cat_interest", "payable", "Interest and fines", "financial_expenses"],
  ["cat_income_tax", "payable", "IRPJ and CSLL", "income_tax"],
  ["cat_equipment", "payable", "Machinery, equipment and works", "investments"],
  ["cat_dividends", "payable", "Profit distribution", "distributions"],
  ["cat_other_expenses", "payable", "Other expenses", "other_expenses"],
];

/** Quotes a value for the seed statements below, which hold no input from anyone. */
const sql = (text: string) => `'${text.replaceAll("'", "''")}'`;

export function openDb(databases: Databases): Database {
  return databases.open("finance", [
    `CREATE TABLE companies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      cnpj TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      -- Month closing: nothing dated up to this day may change in this company.
      closed_until TEXT
    )`,
    `CREATE TABLE accounts (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies (id),
      name TEXT NOT NULL,
      bank TEXT NOT NULL DEFAULT '',
      opening_cents INTEGER NOT NULL DEFAULT 0,
      opening_date TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE categories (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('receivable', 'payable')),
      name TEXT NOT NULL,
      statement_group TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE cost_centers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE contacts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      document TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      pix TEXT NOT NULL DEFAULT '',
      is_customer INTEGER NOT NULL DEFAULT 0,
      is_supplier INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    )`,
    // A bill to pay ("payable") or to receive ("receivable"). Paid when paid_date is set.
    // The amount of a paid bill is what it settled; paid_cents is what moved in the bank:
    // amount_cents + interest_cents − discount_cents. A partial payment splits a bill:
    // what is left becomes a new bill whose split_from points back at it. barcode is the
    // boleto's barcode line, digits only.
    `CREATE TABLE titles (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('receivable', 'payable')),
      company_id TEXT NOT NULL REFERENCES companies (id),
      contact_id TEXT REFERENCES contacts (id),
      category_id TEXT NOT NULL REFERENCES categories (id),
      description TEXT NOT NULL,
      document TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      issue_date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      installment INTEGER NOT NULL DEFAULT 1,
      installments INTEGER NOT NULL DEFAULT 1,
      group_id TEXT,
      approved_by TEXT,
      approved_at INTEGER,
      paid_date TEXT,
      paid_cents INTEGER,
      account_id TEXT REFERENCES accounts (id),
      paid_by TEXT,
      canceled INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_by TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      interest_cents INTEGER NOT NULL DEFAULT 0,
      discount_cents INTEGER NOT NULL DEFAULT 0,
      split_from TEXT,
      barcode TEXT NOT NULL DEFAULT ''
    )`,
    "CREATE INDEX titles_by_due ON titles (due_date)",
    "CREATE INDEX titles_by_paid ON titles (paid_date)",
    "CREATE INDEX titles_by_issue ON titles (issue_date)",
    "CREATE INDEX titles_by_split ON titles (split_from)",
    // How a bill is split among cost centers, in hundredths of a percent (10000 = 100%).
    `CREATE TABLE allocations (
      title_id TEXT NOT NULL REFERENCES titles (id) ON DELETE CASCADE,
      cost_center_id TEXT NOT NULL REFERENCES cost_centers (id),
      share INTEGER NOT NULL CHECK (share > 0 AND share <= 10000),
      PRIMARY KEY (title_id, cost_center_id)
    )`,
    `CREATE TABLE transfers (
      id TEXT PRIMARY KEY,
      from_account_id TEXT NOT NULL REFERENCES accounts (id),
      to_account_id TEXT NOT NULL REFERENCES accounts (id),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      date TEXT NOT NULL,
      description TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    "CREATE INDEX transfers_by_date ON transfers (date)",
    // A line of an imported bank statement (OFX). Negative amounts left the account.
    `CREATE TABLE bank_lines (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts (id),
      fitid TEXT NOT NULL,
      date TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      memo TEXT NOT NULL,
      title_id TEXT REFERENCES titles (id) ON DELETE SET NULL,
      transfer_id TEXT REFERENCES transfers (id) ON DELETE SET NULL,
      ignored INTEGER NOT NULL DEFAULT 0,
      imported_by TEXT NOT NULL,
      imported_at INTEGER NOT NULL,
      UNIQUE (account_id, fitid)
    )`,
    "CREATE INDEX bank_lines_by_date ON bank_lines (account_id, date)",
    `CREATE TABLE audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      who TEXT NOT NULL,
      action TEXT NOT NULL,
      entity TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      detail TEXT NOT NULL
    )`,
    "CREATE INDEX audit_by_entity ON audit (entity_id, at)",
    // Files attached to a bill (the boleto, the invoice, the receipt), kept in pieces
    // of at most 1 MB because a database row holds at most 2 MB.
    `CREATE TABLE attachments (
      id TEXT PRIMARY KEY,
      title_id TEXT NOT NULL REFERENCES titles (id),
      name TEXT NOT NULL,
      content_type TEXT NOT NULL,
      size INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    "CREATE INDEX attachments_by_title ON attachments (title_id)",
    `CREATE TABLE attachment_parts (
      attachment_id TEXT NOT NULL REFERENCES attachments (id),
      part INTEGER NOT NULL,
      data BLOB NOT NULL,
      PRIMARY KEY (attachment_id, part)
    )`,
    // The budget: how much each category should earn or spend in a month, per company.
    `CREATE TABLE budgets (
      company_id TEXT NOT NULL REFERENCES companies (id),
      category_id TEXT NOT NULL REFERENCES categories (id),
      month TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
      PRIMARY KEY (company_id, category_id, month)
    )`,
    // Due-date alerts by e-mail, sent through Resend once a day. A single row.
    `CREATE TABLE email_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled INTEGER NOT NULL DEFAULT 0,
      sender TEXT NOT NULL DEFAULT '',
      recipients TEXT NOT NULL DEFAULT '',
      hour INTEGER NOT NULL DEFAULT 8,
      days_ahead INTEGER NOT NULL DEFAULT 3,
      weekdays_only INTEGER NOT NULL DEFAULT 1,
      app_url TEXT NOT NULL DEFAULT '',
      last_sent TEXT,
      last_result TEXT NOT NULL DEFAULT ''
    )`,
    "INSERT INTO email_settings (id) VALUES (1)",

    // Starting data: one company, its cash account and a chart of categories.
    "INSERT INTO companies (id, name, cnpj, created_at) VALUES ('co_main', 'Main company', '', 0)",
    "INSERT INTO accounts (id, company_id, name, bank, opening_cents, opening_date, created_at) VALUES ('ac_cash', 'co_main', 'Cash', '', 0, '2000-01-01', 0)",
    `INSERT INTO categories (id, kind, name, statement_group, created_at) VALUES ${SEED_CATEGORIES.map(([id, kind, name, group]) => `(${sql(id)}, ${sql(kind)}, ${sql(name)}, ${sql(group)}, 0)`).join(", ")}`,

    // Whether an expense follows sales ("variable": taxes on sales, goods, commissions)
    // or stays the same whatever is sold ("fixed": rent, salaries). The contribution
    // margin and the break-even point come from it. It means nothing for income.
    "ALTER TABLE categories ADD COLUMN behavior TEXT NOT NULL DEFAULT 'fixed'",
    "UPDATE categories SET behavior = 'variable' WHERE statement_group IN ('deductions', 'costs') OR id = 'cat_commissions'",

    // Keys of outside services typed in the app (keys.ts). The value is kept encrypted;
    // hint is its last characters, to tell one key from another on the screen.
    `CREATE TABLE stored_keys (
      name TEXT PRIMARY KEY,
      sealed TEXT NOT NULL,
      hint TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    // The CFO agent (agent.ts): what the owner told it about the company, and what it wrote.
    `CREATE TABLE agent_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      context TEXT NOT NULL DEFAULT ''
    )`,
    "INSERT INTO agent_settings (id) VALUES (1)",
    `CREATE TABLE agent_briefings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      who TEXT NOT NULL,
      model TEXT NOT NULL,
      text TEXT NOT NULL
    )`,

    // The assumptions of each scenario of the projection (scenarios.ts), as changes against
    // what the company has been doing. Percentages are kept in hundredths of a percent.
    `CREATE TABLE scenarios (
      key TEXT PRIMARY KEY CHECK (key IN ('pessimistic', 'realistic', 'optimistic')),
      revenue_bp INTEGER NOT NULL,
      growth_bp INTEGER NOT NULL,
      variable_bp INTEGER NOT NULL,
      fixed_bp INTEGER NOT NULL,
      default_bp INTEGER NOT NULL,
      delay_months INTEGER NOT NULL
    )`,
    `INSERT INTO scenarios (key, revenue_bp, growth_bp, variable_bp, fixed_bp, default_bp, delay_months) VALUES
      ('pessimistic', -1500, 0, 500, 500, 800, 1), ('realistic', 0, 0, 0, 0, 200, 0), ('optimistic', 1500, 100, 0, 0, 100, 0)`,

    // What the platform that sells sent (integration.ts): its own id for a customer and for a sale.
    "ALTER TABLE contacts ADD COLUMN external_id TEXT",
    "CREATE UNIQUE INDEX contacts_by_external ON contacts (external_id) WHERE external_id IS NOT NULL",
    "ALTER TABLE titles ADD COLUMN external_id TEXT",
    "CREATE UNIQUE INDEX titles_by_external ON titles (external_id) WHERE external_id IS NOT NULL",

    // Employees (payroll.ts): hired under the CLT, with 13th salary, vacation and termination
    // rights that build up month by month, or contractors (PJ), who cost only their fee.
    `CREATE TABLE employees (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies (id),
      cost_center_id TEXT REFERENCES cost_centers (id),
      name TEXT NOT NULL,
      document TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL CHECK (kind IN ('clt', 'pj')),
      role TEXT NOT NULL DEFAULT '',
      salary_cents INTEGER NOT NULL CHECK (salary_cents > 0),
      admission_date TEXT NOT NULL,
      termination_date TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    )`,
    // The rates the provisions use, in hundredths of a percent. A single row. They start as
    // a company in the Simples Nacional pays: FGTS of 8% and no employer INSS on the payroll.
    `CREATE TABLE payroll_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      regime TEXT NOT NULL DEFAULT 'simples' CHECK (regime IN ('simples', 'presumido', 'real')),
      fgts_bp INTEGER NOT NULL DEFAULT 800,
      employer_bp INTEGER NOT NULL DEFAULT 0,
      fine_bp INTEGER NOT NULL DEFAULT 4000,
      notice_bp INTEGER NOT NULL DEFAULT 0
    )`,
    "INSERT INTO payroll_settings (id) VALUES (1)",
    `INSERT INTO categories (id, kind, name, statement_group, behavior, created_at)
      VALUES ('cat_provisions_paid', 'payable', '13th salary, vacation and termination paid', 'provision_payments', 'fixed', 0)`,

    // The CFO agent's briefing by e-mail, once a day, to the people of the e-mail alerts.
    "ALTER TABLE agent_settings ADD COLUMN daily INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE agent_settings ADD COLUMN hour INTEGER NOT NULL DEFAULT 8",
    "ALTER TABLE agent_settings ADD COLUMN weekdays_only INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE agent_settings ADD COLUMN last_sent TEXT",
    "ALTER TABLE agent_settings ADD COLUMN last_result TEXT NOT NULL DEFAULT ''",
  ]);
}
