import type { Database, Databases } from "../deps/databases.ts";

// The schema. Each statement runs once, in order: to change the schema, append one.
// Never edit or remove a statement that already ran.
//
// Money is kept in cents, as whole numbers, so sums never drift. Dates are text in
// the form YYYY-MM-DD, which sorts and compares correctly as text.
//
// The first two statements are the old ledger ("entries"). The statements after them
// build the company finance system and copy every old entry into it as a bill
// ("título") of the first company, paid from the "Caixa" account when it was paid.

const NEW_ID = (prefix: string) => `'${prefix}' || lower(hex(randomblob(8)))`;

/** The groups of the income statement (DRE), in the order they appear there. */
export const DRE_GROUPS = [
  { key: "receita_bruta", kind: "receber", label: "Receita bruta" },
  { key: "deducoes", kind: "pagar", label: "Deduções e impostos sobre vendas" },
  { key: "custos", kind: "pagar", label: "Custos dos produtos e serviços" },
  { key: "despesas_pessoal", kind: "pagar", label: "Despesas com pessoal" },
  { key: "despesas_administrativas", kind: "pagar", label: "Despesas administrativas" },
  { key: "despesas_comerciais", kind: "pagar", label: "Despesas comerciais" },
  { key: "receita_financeira", kind: "receber", label: "Receitas financeiras" },
  { key: "despesa_financeira", kind: "pagar", label: "Despesas financeiras" },
  { key: "outras_receitas", kind: "receber", label: "Outras receitas" },
  { key: "outras_despesas", kind: "pagar", label: "Outras despesas" },
  { key: "impostos_lucro", kind: "pagar", label: "IRPJ e CSLL" },
  // Outside the income statement: they move cash but are not results.
  { key: "investimentos", kind: "pagar", label: "Investimentos (fora do DRE)" },
  { key: "retiradas", kind: "pagar", label: "Distribuição de lucros (fora do DRE)" },
  { key: "aportes", kind: "receber", label: "Aportes e empréstimos (fora do DRE)" },
] as const;

export type DreGroup = (typeof DRE_GROUPS)[number]["key"];

const SEED_CATEGORIES: [id: string, kind: string, name: string, group: DreGroup][] = [
  ["cat_vendas", "receber", "Venda de produtos", "receita_bruta"],
  ["cat_servicos", "receber", "Prestação de serviços", "receita_bruta"],
  ["cat_rendimentos", "receber", "Rendimentos de aplicações", "receita_financeira"],
  ["cat_outras_receitas", "receber", "Outras receitas", "outras_receitas"],
  ["cat_aportes", "receber", "Aporte de sócios", "aportes"],
  ["cat_impostos_vendas", "pagar", "Impostos sobre vendas (Simples, ISS, ICMS)", "deducoes"],
  ["cat_fornecedores", "pagar", "Fornecedores e matéria-prima", "custos"],
  ["cat_terceiros", "pagar", "Serviços de terceiros", "custos"],
  ["cat_salarios", "pagar", "Salários e encargos", "despesas_pessoal"],
  ["cat_beneficios", "pagar", "Benefícios (VR, VT, plano de saúde)", "despesas_pessoal"],
  ["cat_prolabore", "pagar", "Pró-labore", "despesas_pessoal"],
  ["cat_aluguel", "pagar", "Aluguel e condomínio", "despesas_administrativas"],
  ["cat_utilidades", "pagar", "Energia, água, telefone e internet", "despesas_administrativas"],
  ["cat_contabilidade", "pagar", "Contabilidade e jurídico", "despesas_administrativas"],
  ["cat_software", "pagar", "Softwares e sistemas", "despesas_administrativas"],
  ["cat_material", "pagar", "Material de escritório e limpeza", "despesas_administrativas"],
  ["cat_marketing", "pagar", "Marketing e publicidade", "despesas_comerciais"],
  ["cat_comissoes", "pagar", "Comissões de vendas", "despesas_comerciais"],
  ["cat_tarifas", "pagar", "Tarifas bancárias", "despesa_financeira"],
  ["cat_juros", "pagar", "Juros e multas", "despesa_financeira"],
  ["cat_irpj", "pagar", "IRPJ e CSLL", "impostos_lucro"],
  ["cat_investimentos", "pagar", "Máquinas, equipamentos e obras", "investimentos"],
  ["cat_lucros", "pagar", "Distribuição de lucros", "retiradas"],
  ["cat_outras_despesas", "pagar", "Outras despesas", "outras_despesas"],
];

export function openDb(databases: Databases): Database {
  return databases.open("app", [
    // The old ledger, kept as it was.
    `CREATE TABLE entries (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('receita', 'despesa')),
      description TEXT NOT NULL,
      category TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      date TEXT NOT NULL,
      paid INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_by TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    "CREATE INDEX entries_by_date ON entries (date)",

    // Company finance.
    `CREATE TABLE companies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      cnpj TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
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
      kind TEXT NOT NULL CHECK (kind IN ('receber', 'pagar')),
      name TEXT NOT NULL,
      dre_group TEXT NOT NULL,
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
    // A bill to pay ("pagar") or to receive ("receber"). Paid when paid_date is set.
    `CREATE TABLE titles (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('receber', 'pagar')),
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
      updated_at INTEGER NOT NULL
    )`,
    "CREATE INDEX titles_by_due ON titles (due_date)",
    "CREATE INDEX titles_by_paid ON titles (paid_date)",
    "CREATE INDEX titles_by_issue ON titles (issue_date)",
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

    // Starting data: one company, its cash account and a chart of categories.
    "INSERT INTO companies (id, name, cnpj, created_at) VALUES ('co_principal', 'Empresa principal', '', 0)",
    "INSERT INTO accounts (id, company_id, name, bank, opening_cents, opening_date, created_at) VALUES ('ac_caixa', 'co_principal', 'Caixa', '', 0, '2000-01-01', 0)",
    `INSERT INTO categories (id, kind, name, dre_group, created_at) VALUES ${SEED_CATEGORIES.map(([id, kind, name, group]) => `('${id}', '${kind}', '${name}', '${group}', 0)`).join(", ")}`,

    // The old entries become bills. Their free-text categories become categories.
    `INSERT INTO categories (id, kind, name, dre_group, created_at)
      SELECT ${NEW_ID("cat_")}, k, category, CASE k WHEN 'receber' THEN 'receita_bruta' ELSE 'despesas_administrativas' END, 0
      FROM (SELECT CASE kind WHEN 'receita' THEN 'receber' ELSE 'pagar' END AS k, MIN(category) AS category FROM entries GROUP BY k, lower(category)) AS old
      WHERE NOT EXISTS (SELECT 1 FROM categories c WHERE c.kind = old.k AND c.name = old.category COLLATE NOCASE)`,
    `INSERT INTO titles (id, kind, company_id, category_id, description, amount_cents, issue_date, due_date,
        approved_by, approved_at, paid_date, paid_cents, account_id, paid_by, created_by, created_at, updated_by, updated_at)
      SELECT e.id, k, 'co_principal',
        (SELECT c.id FROM categories c WHERE c.kind = k AND c.name = e.category COLLATE NOCASE LIMIT 1),
        e.description, e.amount_cents, e.date, e.date,
        e.created_by, e.created_at,
        CASE e.paid WHEN 1 THEN e.date END, CASE e.paid WHEN 1 THEN e.amount_cents END,
        CASE e.paid WHEN 1 THEN 'ac_caixa' END, CASE e.paid WHEN 1 THEN e.updated_by END,
        e.created_by, e.created_at, e.updated_by, e.updated_at
      FROM (SELECT *, CASE kind WHEN 'receita' THEN 'receber' ELSE 'pagar' END AS k FROM entries) AS e`,

    // Payments with interest and fines ("juros e multa") or a discount. The amount of a
    // paid bill is what it settled; paid_cents is what moved in the bank:
    // amount_cents + interest_cents − discount_cents.
    "ALTER TABLE titles ADD COLUMN interest_cents INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE titles ADD COLUMN discount_cents INTEGER NOT NULL DEFAULT 0",
    // A partial payment splits a bill: what is left becomes a new bill pointing back at it.
    "ALTER TABLE titles ADD COLUMN split_from TEXT",
    "CREATE INDEX titles_by_split ON titles (split_from)",
    // The barcode of a "boleto" (the "linha digitável"), digits only.
    "ALTER TABLE titles ADD COLUMN barcode TEXT NOT NULL DEFAULT ''",
    // Month closing: nothing dated up to this day may change in this company.
    "ALTER TABLE companies ADD COLUMN closed_until TEXT",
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
  ]);
}
