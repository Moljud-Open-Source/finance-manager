import type { SqlParam } from "../deps/databases.ts";
import type { Server } from "../deps/server.ts";
import type { User } from "./auth.ts";
import { signedIn } from "./auth.ts";
import type { Permission } from "./chancela.ts";
import { audit, Reader } from "./check.ts";
import { defaultBehavior, STATEMENT_GROUPS } from "./db.ts";
import type { Ctx } from "./http.ts";
import { fail, json, readBody } from "./http.ts";
import { randomId } from "./ids.ts";

// The registers: companies (each CNPJ), bank accounts, categories (the chart of
// accounts, each tied to a line of the income statement), cost centers and contacts (customers
// and suppliers). Nothing here is ever deleted, only deactivated, so old bills
// keep pointing at what they were registered with.

type Values = Record<string, SqlParam>;

type Register = {
  table: string;
  path: string;
  prefix: string;
  label: string;
  /** Who may create and edit. */
  needs: Permission;
  /** The columns as the API names them and as the table does. */
  columns: Record<string, string>;
  read(input: Reader): Values;
  /** Extra checks against the database, such as "the company exists". Returns a field message or null. */
  verify?(ctx: Ctx, values: Values): Promise<[field: string, message: string] | null>;
};

const COMPANY: Register = {
  table: "companies", path: "companies", prefix: "co_", label: "company", needs: "edit",
  // closedUntil is shown here but changed only through /api/companies/:id/closing (closing.ts).
  columns: { name: "name", cnpj: "cnpj", active: "active", closedUntil: "closed_until" },
  read(input) {
    const cnpj = input.text("cnpj", "CNPJ", 18).replace(/\D/g, "");
    if (cnpj !== "" && cnpj.length !== 14) input.fail("cnpj", "A CNPJ has 14 digits.");
    return { name: input.text("name", "Name", 120, true), cnpj, active: input.bool("active", true) };
  },
};

const ACCOUNT: Register = {
  table: "accounts", path: "accounts", prefix: "ac_", label: "bank account", needs: "edit",
  columns: { companyId: "company_id", name: "name", bank: "bank", openingCents: "opening_cents", openingDate: "opening_date", active: "active" },
  read(input) {
    return {
      company_id: input.id("companyId", "Company"),
      name: input.text("name", "Name", 80, true),
      bank: input.text("bank", "Bank, branch and account", 120),
      opening_cents: input.signedCents("openingCents", "Opening balance"),
      opening_date: input.date("openingDate", "Opening balance date"),
      active: input.bool("active", true),
    };
  },
  async verify(ctx, values) {
    const found = await ctx.db.query("SELECT 1 FROM companies WHERE id = ?", values.company_id);
    return found.length > 0 ? null : ["companyId", "That company does not exist."];
  },
};

const CATEGORY: Register = {
  table: "categories", path: "categories", prefix: "cat_", label: "category", needs: "edit",
  columns: { kind: "kind", name: "name", statementGroup: "statement_group", behavior: "behavior", active: "active" },
  read(input) {
    const kind = input.oneOf("kind", ["payable", "receivable"] as const, "Choose expense or income.");
    const group = input.oneOf("statementGroup", STATEMENT_GROUPS.map((item) => item.key), "Choose the income statement line.");
    if (input.ok && STATEMENT_GROUPS.find((item) => item.key === group)?.kind !== kind) input.fail("statementGroup", "That income statement line is not of the same kind as the category.");
    // Fixed or variable only means something for an expense; left out, it follows the line.
    const behavior = kind === "receivable" ? "fixed"
      : input.raw("behavior") === undefined ? defaultBehavior(group)
      : input.oneOf("behavior", ["fixed", "variable"] as const, "Choose fixed or variable.");
    return { kind, name: input.text("name", "Name", 80, true), statement_group: group, behavior, active: input.bool("active", true) };
  },
};

const COST_CENTER: Register = {
  table: "cost_centers", path: "cost-centers", prefix: "cc_", label: "cost center", needs: "edit",
  columns: { name: "name", active: "active" },
  read(input) {
    return { name: input.text("name", "Name", 80, true), active: input.bool("active", true) };
  },
};

const CONTACT: Register = {
  table: "contacts", path: "contacts", prefix: "ct_", label: "contact", needs: "edit",
  columns: { name: "name", document: "document", email: "email", phone: "phone", pix: "pix", isCustomer: "is_customer", isSupplier: "is_supplier", active: "active" },
  read(input) {
    const document = input.text("document", "CPF or CNPJ", 18).replace(/\D/g, "");
    if (document !== "" && document.length !== 11 && document.length !== 14) input.fail("document", "A CPF has 11 digits and a CNPJ, 14.");
    return {
      name: input.text("name", "Name", 120, true),
      document,
      email: input.text("email", "E-mail", 120),
      phone: input.text("phone", "Phone", 40),
      pix: input.text("pix", "Pix key", 120),
      is_customer: input.bool("isCustomer", false),
      is_supplier: input.bool("isSupplier", false),
      active: input.bool("active", true),
    };
  },
};

const REGISTERS = [COMPANY, ACCOUNT, CATEGORY, COST_CENTER, CONTACT];

/** A row as the API shows it: the API's names, booleans as booleans. */
function shown(register: Register, row: Record<string, unknown>) {
  const out: Record<string, unknown> = { id: row.id };
  for (const [name, column] of Object.entries(register.columns)) {
    const value = row[column];
    out[name] = name === "active" || name.startsWith("is") ? value === 1 : value;
  }
  return out;
}

async function list(ctx: Ctx, register: Register) {
  const rows = await ctx.db.query(`SELECT * FROM ${register.table} ORDER BY active DESC, name COLLATE NOCASE LIMIT 5000`);
  return rows.map((row) => shown(register, row));
}

export function registryRoutes(server: Server, ctx: Ctx): void {
  const { db } = ctx;

  // Everything the screens need to fill their menus, in one call.
  server.route("GET", "/api/bootstrap", signedIn(ctx, async (_request, user) => {
    const [companies, accounts, categories, costCenters, contacts] = await Promise.all(REGISTERS.map((register) => list(ctx, register)));
    return json({ me: user, companies, accounts, categories, costCenters, contacts, statementGroups: STATEMENT_GROUPS });
  }));

  for (const register of REGISTERS) {
    server.route("GET", `/api/${register.path}`, signedIn(ctx, async () => json({ items: await list(ctx, register) })));

    const save = (id: string | null) => async (request: Request, user: User) => {
      const body = await readBody(request);
      if (!body) return fail(400, "INVALID_BODY", "Send the data as JSON.");
      const input = new Reader(body);
      const values = register.read(input);
      if (!input.ok) return fail(422, "INVALID_FIELDS", "Check the fields.", input.fields);
      const problem = register.verify ? await register.verify(ctx, values) : null;
      if (problem) return fail(422, "INVALID_FIELDS", "Check the fields.", { [problem[0]]: problem[1] });
      const columns = Object.keys(values);
      const newId = id ?? randomId(register.prefix);
      const statement: [string, ...SqlParam[]] = id
        ? [`UPDATE ${register.table} SET ${columns.map((column) => `${column} = ?`).join(", ")} WHERE id = ? RETURNING *`, ...Object.values(values), id]
        : [`INSERT INTO ${register.table} (id, ${columns.join(", ")}, created_at) VALUES (?, ${columns.map(() => "?").join(", ")}, ?) RETURNING *`, newId, ...Object.values(values), Date.now()];
      const [rows] = await db.batch([statement, audit(user, id ? "edited" : "created", register.table, newId, `${register.label}: ${values.name}`)]);
      if (rows.length === 0) return fail(404, "NOT_FOUND", `That ${register.label} was not found.`);
      return json({ item: shown(register, rows[0]) }, id ? 200 : 201);
    };

    server.route("POST", `/api/${register.path}`, signedIn(ctx, (request, user) => save(null)(request, user), register.needs));
    server.route("PUT", `/api/${register.path}/:id`, signedIn(ctx, (request, user, { id }) => save(id)(request, user), register.needs));
  }
}
