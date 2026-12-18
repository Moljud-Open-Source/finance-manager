import type { SqlParam } from "../deps/databases.ts";
import type { Server } from "../deps/server.ts";
import type { User } from "./auth.ts";
import { signedIn } from "./auth.ts";
import type { Permission } from "./chancela.ts";
import { audit, Reader } from "./check.ts";
import { DRE_GROUPS } from "./db.ts";
import type { Ctx } from "./http.ts";
import { fail, json, readBody } from "./http.ts";
import { randomId } from "./ids.ts";

// The registers: companies (each CNPJ), bank accounts, categories (the chart of
// accounts, each tied to a line of the DRE), cost centers and contacts (customers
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
  table: "companies", path: "companies", prefix: "co_", label: "empresa", needs: "admin",
  // closedUntil is shown here but changed only through /api/companies/:id/closing (closing.ts).
  columns: { name: "name", cnpj: "cnpj", active: "active", closedUntil: "closed_until" },
  read(input) {
    const cnpj = input.text("cnpj", "CNPJ", 18).replace(/\D/g, "");
    if (cnpj !== "" && cnpj.length !== 14) input.fail("cnpj", "O CNPJ tem 14 números.");
    return { name: input.text("name", "Nome", 120, true), cnpj, active: input.bool("active", true) };
  },
};

const ACCOUNT: Register = {
  table: "accounts", path: "accounts", prefix: "ac_", label: "conta bancária", needs: "admin",
  columns: { companyId: "company_id", name: "name", bank: "bank", openingCents: "opening_cents", openingDate: "opening_date", active: "active" },
  read(input) {
    return {
      company_id: input.id("companyId", "Empresa"),
      name: input.text("name", "Nome", 80, true),
      bank: input.text("bank", "Banco, agência e conta", 120),
      opening_cents: input.signedCents("openingCents", "Saldo inicial"),
      opening_date: input.date("openingDate", "Data do saldo inicial"),
      active: input.bool("active", true),
    };
  },
  async verify(ctx, values) {
    const found = await ctx.db.query("SELECT 1 FROM companies WHERE id = ?", values.company_id);
    return found.length > 0 ? null : ["companyId", "Essa empresa não existe."];
  },
};

const CATEGORY: Register = {
  table: "categories", path: "categories", prefix: "cat_", label: "categoria", needs: "admin",
  columns: { kind: "kind", name: "name", dreGroup: "dre_group", active: "active" },
  read(input) {
    const kind = input.oneOf("kind", ["pagar", "receber"] as const, "Escolha despesa ou receita.");
    const group = input.oneOf("dreGroup", DRE_GROUPS.map((item) => item.key), "Escolha a linha do DRE.");
    if (input.ok && DRE_GROUPS.find((item) => item.key === group)?.kind !== kind) input.fail("dreGroup", "Essa linha do DRE não é do mesmo tipo da categoria.");
    return { kind, name: input.text("name", "Nome", 80, true), dre_group: group, active: input.bool("active", true) };
  },
};

const COST_CENTER: Register = {
  table: "cost_centers", path: "cost-centers", prefix: "cc_", label: "centro de custo", needs: "admin",
  columns: { name: "name", active: "active" },
  read(input) {
    return { name: input.text("name", "Nome", 80, true), active: input.bool("active", true) };
  },
};

const CONTACT: Register = {
  table: "contacts", path: "contacts", prefix: "ct_", label: "contato", needs: "edit",
  columns: { name: "name", document: "document", email: "email", phone: "phone", pix: "pix", isCustomer: "is_customer", isSupplier: "is_supplier", active: "active" },
  read(input) {
    const document = input.text("document", "CPF ou CNPJ", 18).replace(/\D/g, "");
    if (document !== "" && document.length !== 11 && document.length !== 14) input.fail("document", "O CPF tem 11 números e o CNPJ, 14.");
    return {
      name: input.text("name", "Nome", 120, true),
      document,
      email: input.text("email", "E-mail", 120),
      phone: input.text("phone", "Telefone", 40),
      pix: input.text("pix", "Chave Pix", 120),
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
    return json({ me: user, companies, accounts, categories, costCenters, contacts, dreGroups: DRE_GROUPS });
  }));

  for (const register of REGISTERS) {
    server.route("GET", `/api/${register.path}`, signedIn(ctx, async () => json({ items: await list(ctx, register) })));

    const save = (id: string | null) => async (request: Request, user: User) => {
      const body = await readBody(request);
      if (!body) return fail(400, "INVALID_BODY", "Envie os dados em JSON.");
      const input = new Reader(body);
      const values = register.read(input);
      if (!input.ok) return fail(422, "INVALID_FIELDS", "Confira os campos.", input.fields);
      const problem = register.verify ? await register.verify(ctx, values) : null;
      if (problem) return fail(422, "INVALID_FIELDS", "Confira os campos.", { [problem[0]]: problem[1] });
      const columns = Object.keys(values);
      const newId = id ?? randomId(register.prefix);
      const statement: [string, ...SqlParam[]] = id
        ? [`UPDATE ${register.table} SET ${columns.map((column) => `${column} = ?`).join(", ")} WHERE id = ? RETURNING *`, ...Object.values(values), id]
        : [`INSERT INTO ${register.table} (id, ${columns.join(", ")}, created_at) VALUES (?, ${columns.map(() => "?").join(", ")}, ?) RETURNING *`, newId, ...Object.values(values), Date.now()];
      const [rows] = await db.batch([statement, audit(user, id ? "editou" : "criou", register.table, newId, `${register.label}: ${values.name}`)]);
      if (rows.length === 0) return fail(404, "NOT_FOUND", `Não encontrei ${register.label === "empresa" || register.label.startsWith("conta") || register.label === "categoria" ? "essa" : "esse"} ${register.label}.`);
      return json({ item: shown(register, rows[0]) }, id ? 200 : 201);
    };

    server.route("POST", `/api/${register.path}`, signedIn(ctx, (request, user) => save(null)(request, user), register.needs));
    server.route("PUT", `/api/${register.path}/:id`, signedIn(ctx, (request, user, { id }) => save(id)(request, user), register.needs));
  }
}
