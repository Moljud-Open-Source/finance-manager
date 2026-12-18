import type { SqlParam } from "../deps/databases.ts";
import type { Server } from "../deps/server.ts";
import type { User } from "./auth.ts";
import { signedIn } from "./auth.ts";
import { deleteAttachmentsOf } from "./attachments.ts";
import { addDays, addMonths, audit, today } from "./check.ts";
import type { Ctx } from "./http.ts";
import { fail, json } from "./http.ts";
import { randomId } from "./ids.ts";

// Example data, to see every screen working: two made-up companies with bank
// accounts, customers, suppliers, cost centers, five months of bills (paid,
// overdue, open and waiting for approval), transfers and a bank statement to
// reconcile. Everything it creates has "demo" in its id, so it can be removed at
// once without touching real data.

type Statement = [string, ...SqlParam[]];

const DEMO = "\\_demo\\_"; // for LIKE … ESCAPE '\'

export async function hasDemo(ctx: Ctx): Promise<boolean> {
  const rows = await ctx.db.query("SELECT 1 FROM companies WHERE id LIKE ? ESCAPE '\\' LIMIT 1", `co${DEMO}%`);
  return rows.length > 0;
}

function build(user: User): Statement[] {
  const now = Date.now();
  const day = today();
  const out: Statement[] = [];
  const start = addMonths(`${day.slice(0, 7)}-01`, -3);

  // Made-up names. The CNPJs end in 00, wrong check digits on purpose, so they cannot
  // belong to a real company. The bank codes (999, 998) are not real banks either.
  out.push(
    ["INSERT INTO companies (id, name, cnpj, created_at) VALUES ('co_demo_services', 'Example Services Ltd', '10000001000100', ?)", now],
    ["INSERT INTO companies (id, name, cnpj, created_at) VALUES ('co_demo_trade', 'Example Trading Ltd', '10000002000100', ?)", now],
    ["INSERT INTO accounts (id, company_id, name, bank, opening_cents, opening_date, created_at) VALUES ('ac_demo_bank_a', 'co_demo_services', 'Bank A (example)', '999 · branch 0001 · acc 12345-6', 12000000, ?, ?)", addDays(start, -1), now],
    ["INSERT INTO accounts (id, company_id, name, bank, opening_cents, opening_date, created_at) VALUES ('ac_demo_cash', 'co_demo_services', 'Cash (example)', '', 200000, ?, ?)", addDays(start, -1), now],
    ["INSERT INTO accounts (id, company_id, name, bank, opening_cents, opening_date, created_at) VALUES ('ac_demo_bank_b', 'co_demo_trade', 'Bank B (example)', '998 · branch 1234 · acc 98765-0', 4500000, ?, ?)", addDays(start, -1), now],
  );
  for (const [id, name] of [["cc_demo_sales", "Sales (example)"], ["cc_demo_admin", "Administration (example)"], ["cc_demo_operations", "Operations (example)"]]) {
    out.push(["INSERT INTO cost_centers (id, name, created_at) VALUES (?, ?, ?)", id, name, now]);
  }
  // Made-up names; the CNPJs, like the companies' above, have wrong check digits.
  const contacts: [string, string, string, number, number][] = [
    ["ct_demo_alpha", "Alpha Builders (example)", "10000003000100", 1, 0],
    ["ct_demo_clinic", "Good Shepherd Clinic (example)", "10000004000100", 1, 0],
    ["ct_demo_market", "Fair Price Market (example)", "10000005000100", 1, 0],
    ["ct_demo_realty", "Central Realty (example)", "10000006000100", 0, 1],
    ["ct_demo_telecom", "Example Telecom", "10000007000100", 0, 1],
    ["ct_demo_accounting", "Exact Accounting (example)", "10000009000100", 0, 1],
    ["ct_demo_north", "North Distributors (example)", "10000010000100", 0, 1],
    ["ct_demo_ads", "Example Ads Network", "10000011000100", 0, 1],
  ];
  for (const [id, name, document, customer, supplier] of contacts) {
    out.push(["INSERT INTO contacts (id, name, document, is_customer, is_supplier, created_at) VALUES (?, ?, ?, ?, ?, ?)", id, name, document, customer, supplier, now]);
  }

  /** One bill. Paid on its due date when that has passed, unless `open`. */
  const bill = (o: {
    kind: "payable" | "receivable"; company: string; account: string; contact?: string; category: string; description: string; cents: number; due: string;
    issue?: string; split?: [string, number][]; open?: boolean; awaiting?: boolean; part?: [number, number, string]; paidLate?: number; document?: string;
  }) => {
    const id = randomId("t_demo_");
    const paid = !o.open && !o.awaiting && o.due < day ? addDays(o.due, o.paidLate ?? 0) : null;
    const approved = o.kind === "payable" && !o.awaiting;
    out.push([
      `INSERT INTO titles (id, kind, company_id, contact_id, category_id, description, document, notes, amount_cents, issue_date, due_date,
         installment, installments, group_id, approved_by, approved_at, paid_date, paid_cents, account_id, paid_by, created_by, created_at, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Example data', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, o.kind, o.company, o.contact ?? null, o.category, o.description, o.document ?? "", o.cents, o.issue ?? o.due, o.due,
      o.part?.[0] ?? 1, o.part?.[1] ?? 1, o.part?.[2] ?? null, approved ? user.email : null, approved ? now : null,
      paid && paid <= day ? paid : null, paid && paid <= day ? o.cents : null, paid && paid <= day ? o.account : null, paid && paid <= day ? user.email : null,
      user.email, now, user.email, now,
    ]);
    for (const [center, share] of o.split ?? []) out.push(["INSERT INTO allocations (title_id, cost_center_id, share) VALUES (?, ?, ?)", id, center, share]);
    return id;
  };

  const S = "co_demo_services";
  const C = "co_demo_trade";
  // Five months: three past, this one and the next.
  for (let m = 0; m < 5; m++) {
    const month = addMonths(start, m).slice(0, 7);
    const at = (d: number) => `${month}-${String(d).padStart(2, "0")}`;
    const last = m === 2; // the month before this one
    const wobble = [0, 3, -2, 4, 1][m];
    const revenue = 4_500_000 + 3_200_000 + wobble * 50_000;
    bill({ kind: "receivable", company: S, account: "ac_demo_bank_a", contact: "ct_demo_alpha", category: "cat_services", description: "Maintenance contract", cents: 4_500_000, due: at(10), document: `NFS-e ${1040 + m}`, split: [["cc_demo_operations", 10000]] });
    bill({ kind: "receivable", company: S, account: "ac_demo_bank_a", contact: "ct_demo_clinic", category: "cat_services", description: "Process consulting", cents: 3_200_000 + wobble * 50_000, due: at(15), document: `NFS-e ${1060 + m}`, split: [["cc_demo_sales", 10000]], open: last, paidLate: 2 });
    bill({ kind: "payable", company: S, account: "ac_demo_bank_a", contact: "ct_demo_realty", category: "cat_rent", description: "Office rent", cents: 850_000, due: at(5), split: [["cc_demo_admin", 7000], ["cc_demo_sales", 3000]] });
    bill({ kind: "payable", company: S, account: "ac_demo_bank_a", category: "cat_payroll", description: "Payroll", cents: 2_800_000, due: at(5), split: [["cc_demo_operations", 7000], ["cc_demo_admin", 3000]] });
    bill({ kind: "payable", company: S, account: "ac_demo_bank_a", category: "cat_benefits", description: "Meal vouchers and health plan", cents: 640_000, due: at(8), split: [["cc_demo_operations", 7000], ["cc_demo_admin", 3000]] });
    bill({ kind: "payable", company: S, account: "ac_demo_bank_a", category: "cat_owner_pay", description: "Partners' pay (pró-labore)", cents: 1_000_000, due: at(5), split: [["cc_demo_admin", 10000]] });
    bill({ kind: "payable", company: S, account: "ac_demo_bank_a", category: "cat_sales_taxes", description: "Simples Nacional", cents: Math.round(revenue * 0.11), due: at(20), issue: at(1) });
    bill({ kind: "payable", company: S, account: "ac_demo_bank_a", contact: "ct_demo_telecom", category: "cat_utilities", description: "Internet and phone", cents: 89_900, due: at(12), split: [["cc_demo_admin", 10000]], open: m === 3 });
    bill({ kind: "payable", company: S, account: "ac_demo_bank_a", contact: "ct_demo_accounting", category: "cat_accounting", description: "Accounting fees", cents: 180_000, due: at(10), split: [["cc_demo_admin", 10000]] });
    bill({ kind: "payable", company: S, account: "ac_demo_bank_a", contact: "ct_demo_ads", category: "cat_marketing", description: "Online ads", cents: 350_000 + wobble * 20_000, due: at(25), split: [["cc_demo_sales", 10000]] });
    bill({ kind: "payable", company: S, account: "ac_demo_cash", category: "cat_supplies", description: "Office and cleaning supplies", cents: 42_000 + wobble * 3_000, due: at(18), split: [["cc_demo_admin", 10000]] });
    bill({ kind: "payable", company: S, account: "ac_demo_bank_a", category: "cat_bank_fees", description: "Service package fee", cents: 4_990, due: at(2) });

    bill({ kind: "receivable", company: C, account: "ac_demo_bank_b", contact: "ct_demo_market", category: "cat_products", description: "Sale of goods", cents: 5_200_000 + wobble * 150_000, due: at(18), document: `NF-e ${8800 + m}` });
    bill({ kind: "payable", company: C, account: "ac_demo_bank_b", contact: "ct_demo_north", category: "cat_suppliers", description: "Purchase of goods", cents: 3_100_000 + wobble * 90_000, due: at(22), document: `NF-e ${55100 + m}` });
    bill({ kind: "payable", company: C, account: "ac_demo_bank_b", category: "cat_rent", description: "Store rent", cents: 600_000, due: at(5) });
    bill({ kind: "payable", company: C, account: "ac_demo_bank_b", category: "cat_sales_taxes", description: "Simples Nacional", cents: Math.round((5_200_000 + wobble * 150_000) * 0.08), due: at(20), issue: at(1) });

    // Money moved to the cash box every month.
    if (`${month}-03` <= day) {
      out.push(["INSERT INTO transfers (id, from_account_id, to_account_id, amount_cents, date, description, created_by, created_at) VALUES (?, 'ac_demo_bank_a', 'ac_demo_cash', 50000, ?, 'Cash top-up', ?, ?)",
        randomId("tr_demo_"), at(3), user.email, now]);
    }
  }

  // One-off bills: equipment in 3 installments, profit sharing, and two bills waiting for approval.
  const group = randomId("g_demo_");
  for (let i = 0; i < 3; i++) {
    bill({ kind: "payable", company: S, account: "ac_demo_bank_a", category: "cat_equipment", description: "Laptops for the team", cents: 600_000, due: addMonths(addDays(day, -20), i), issue: addDays(day, -25), part: [i + 1, 3, group] });
  }
  bill({ kind: "payable", company: S, account: "ac_demo_bank_a", category: "cat_dividends", description: "Profit distribution", cents: 2_000_000, due: addDays(day, -12) });
  bill({ kind: "payable", company: S, account: "ac_demo_bank_a", category: "cat_outsourced", description: "Air conditioning maintenance", cents: 280_000, due: addDays(day, 4), awaiting: true, split: [["cc_demo_admin", 10000]] });
  bill({ kind: "payable", company: S, account: "ac_demo_bank_a", category: "cat_other_expenses", description: "Sales team training", cents: 650_000, due: addDays(day, 9), awaiting: true, split: [["cc_demo_sales", 10000]] });

  // A bank statement with lines still to reconcile.
  const lines: [number, number, string][] = [
    [-3, -4_990, "SERVICE PACKAGE FEE"],
    [-2, -89_900, "AUTO DEBIT EXAMPLE TELECOM"],
    [-2, 3_100_000, "PIX RECEIVED GOOD SHEPHERD CLINIC"], // last month's consulting, still open
    [-1, -50_000, "TRANSFER SAME OWNER CASH"],
    [-1, 1_250, "AUTOMATIC INVESTMENT YIELD"],
  ];
  lines.forEach(([offset, cents, memo], index) => {
    out.push(["INSERT INTO bank_lines (id, account_id, fitid, date, amount_cents, memo, imported_by, imported_at) VALUES (?, 'ac_demo_bank_a', ?, ?, ?, ?, ?, ?)",
      randomId("bl_demo_"), `DEMO${index}`, addDays(day, offset), cents, memo, user.email, now]);
  });
  out.push(audit(user, "loaded", "demo", "demo", "example data (two made-up companies)"));
  return out;
}

export function demoRoutes(server: Server, ctx: Ctx): void {
  server.route("POST", "/api/demo", signedIn(ctx, async (_request, user) => {
    if (await hasDemo(ctx)) return fail(409, "DEMO_EXISTS", "The example data is already loaded.");
    await ctx.db.batch(build(user));
    return json({ ok: true }, 201);
  }, "admin"));

  server.route("DELETE", "/api/demo", signedIn(ctx, async (_request, user) => {
    const like = (prefix: string) => `${prefix}${DEMO}%`;
    // Real bills that point at an example register would lose it: say so instead.
    const [mixed] = await ctx.db.query(
      `SELECT COUNT(*) AS n FROM titles t WHERE t.id NOT LIKE ? ESCAPE '\\' AND (t.company_id LIKE ? ESCAPE '\\' OR t.contact_id LIKE ? ESCAPE '\\' OR t.account_id LIKE ? ESCAPE '\\'
         OR EXISTS (SELECT 1 FROM allocations al WHERE al.title_id = t.id AND al.cost_center_id LIKE ? ESCAPE '\\'))`,
      like("t"), like("co"), like("ct"), like("ac"), like("cc"));
    if ((mixed.n as number) > 0) {
      return fail(409, "DEMO_IN_USE", `${mixed.n} bill(s) that are not examples use example companies, bank accounts, contacts or cost centers. Change them in those bills before removing the examples.`);
    }
    await ctx.db.batch([
      ["DELETE FROM bank_lines WHERE id LIKE ? ESCAPE '\\' OR account_id LIKE ? ESCAPE '\\'", like("bl"), like("ac")],
      ["DELETE FROM allocations WHERE title_id LIKE ? ESCAPE '\\'", like("t")],
      ...deleteAttachmentsOf("t.id LIKE ? ESCAPE '\\'", like("t")),
      ["DELETE FROM budgets WHERE company_id LIKE ? ESCAPE '\\'", like("co")],
      ["DELETE FROM titles WHERE id LIKE ? ESCAPE '\\'", like("t")],
      ["DELETE FROM transfers WHERE id LIKE ? ESCAPE '\\' OR from_account_id LIKE ? ESCAPE '\\' OR to_account_id LIKE ? ESCAPE '\\'", like("tr"), like("ac"), like("ac")],
      ["DELETE FROM accounts WHERE id LIKE ? ESCAPE '\\'", like("ac")],
      ["DELETE FROM contacts WHERE id LIKE ? ESCAPE '\\'", like("ct")],
      ["DELETE FROM cost_centers WHERE id LIKE ? ESCAPE '\\'", like("cc")],
      ["DELETE FROM companies WHERE id LIKE ? ESCAPE '\\'", like("co")],
      audit(user, "removed", "demo", "demo", "example data"),
    ]);
    return json({ ok: true });
  }, "admin"));
}
