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

  out.push(
    ["INSERT INTO companies (id, name, cnpj, created_at) VALUES ('co_demo_servicos', 'Exemplo Serviços Ltda', '11222333000181', ?)", now],
    ["INSERT INTO companies (id, name, cnpj, created_at) VALUES ('co_demo_comercio', 'Exemplo Comércio Ltda', '44555666000172', ?)", now],
    ["INSERT INTO accounts (id, company_id, name, bank, opening_cents, opening_date, created_at) VALUES ('ac_demo_itau', 'co_demo_servicos', 'Itaú PJ (exemplo)', '341 · ag 0001 · cc 12345-6', 12000000, ?, ?)", addDays(start, -1), now],
    ["INSERT INTO accounts (id, company_id, name, bank, opening_cents, opening_date, created_at) VALUES ('ac_demo_caixa', 'co_demo_servicos', 'Caixa (exemplo)', '', 200000, ?, ?)", addDays(start, -1), now],
    ["INSERT INTO accounts (id, company_id, name, bank, opening_cents, opening_date, created_at) VALUES ('ac_demo_bb', 'co_demo_comercio', 'Banco do Brasil (exemplo)', '001 · ag 1234 · cc 98765-0', 4500000, ?, ?)", addDays(start, -1), now],
  );
  for (const [id, name] of [["cc_demo_comercial", "Comercial (exemplo)"], ["cc_demo_adm", "Administrativo (exemplo)"], ["cc_demo_operacoes", "Operações (exemplo)"]]) {
    out.push(["INSERT INTO cost_centers (id, name, created_at) VALUES (?, ?, ?)", id, name, now]);
  }
  const contacts: [string, string, string, number, number][] = [
    ["ct_demo_alfa", "Construtora Alfa S.A.", "12345678000190", 1, 0],
    ["ct_demo_hospital", "Hospital Bom Pastor", "23456789000101", 1, 0],
    ["ct_demo_mercado", "Supermercado Boa Compra", "34567890000112", 1, 0],
    ["ct_demo_imob", "Imobiliária Central", "45678901000123", 0, 1],
    ["ct_demo_vivo", "Vivo Empresas", "02558157000162", 0, 1],
    ["ct_demo_contab", "Contabilidade Exata", "56789012000134", 0, 1],
    ["ct_demo_norte", "Distribuidora Norte", "67890123000145", 0, 1],
    ["ct_demo_google", "Google Ads", "06990590000123", 0, 1],
  ];
  for (const [id, name, document, customer, supplier] of contacts) {
    out.push(["INSERT INTO contacts (id, name, document, is_customer, is_supplier, created_at) VALUES (?, ?, ?, ?, ?, ?)", id, name, document, customer, supplier, now]);
  }

  /** One bill. Paid on its due date when that has passed, unless `open`. */
  const bill = (o: {
    kind: "pagar" | "receber"; company: string; account: string; contact?: string; category: string; description: string; cents: number; due: string;
    issue?: string; split?: [string, number][]; open?: boolean; awaiting?: boolean; part?: [number, number, string]; paidLate?: number; document?: string;
  }) => {
    const id = randomId("t_demo_");
    const paid = !o.open && !o.awaiting && o.due < day ? addDays(o.due, o.paidLate ?? 0) : null;
    const approved = o.kind === "pagar" && !o.awaiting;
    out.push([
      `INSERT INTO titles (id, kind, company_id, contact_id, category_id, description, document, notes, amount_cents, issue_date, due_date,
         installment, installments, group_id, approved_by, approved_at, paid_date, paid_cents, account_id, paid_by, created_by, created_at, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Dado de exemplo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, o.kind, o.company, o.contact ?? null, o.category, o.description, o.document ?? "", o.cents, o.issue ?? o.due, o.due,
      o.part?.[0] ?? 1, o.part?.[1] ?? 1, o.part?.[2] ?? null, approved ? user.email : null, approved ? now : null,
      paid && paid <= day ? paid : null, paid && paid <= day ? o.cents : null, paid && paid <= day ? o.account : null, paid && paid <= day ? user.email : null,
      user.email, now, user.email, now,
    ]);
    for (const [center, share] of o.split ?? []) out.push(["INSERT INTO allocations (title_id, cost_center_id, share) VALUES (?, ?, ?)", id, center, share]);
    return id;
  };

  const S = "co_demo_servicos";
  const C = "co_demo_comercio";
  // Five months: three past, this one and the next.
  for (let m = 0; m < 5; m++) {
    const month = addMonths(start, m).slice(0, 7);
    const at = (d: number) => `${month}-${String(d).padStart(2, "0")}`;
    const last = m === 2; // the month before this one
    const wobble = [0, 3, -2, 4, 1][m];
    const revenue = 4_500_000 + 3_200_000 + wobble * 50_000;
    bill({ kind: "receber", company: S, account: "ac_demo_itau", contact: "ct_demo_alfa", category: "cat_servicos", description: "Contrato de manutenção", cents: 4_500_000, due: at(10), document: `NFS-e ${1040 + m}`, split: [["cc_demo_operacoes", 10000]] });
    bill({ kind: "receber", company: S, account: "ac_demo_itau", contact: "ct_demo_hospital", category: "cat_servicos", description: "Consultoria em processos", cents: 3_200_000 + wobble * 50_000, due: at(15), document: `NFS-e ${1060 + m}`, split: [["cc_demo_comercial", 10000]], open: last, paidLate: 2 });
    bill({ kind: "pagar", company: S, account: "ac_demo_itau", contact: "ct_demo_imob", category: "cat_aluguel", description: "Aluguel do escritório", cents: 850_000, due: at(5), split: [["cc_demo_adm", 7000], ["cc_demo_comercial", 3000]] });
    bill({ kind: "pagar", company: S, account: "ac_demo_itau", category: "cat_salarios", description: "Folha de pagamento", cents: 2_800_000, due: at(5), split: [["cc_demo_operacoes", 7000], ["cc_demo_adm", 3000]] });
    bill({ kind: "pagar", company: S, account: "ac_demo_itau", category: "cat_beneficios", description: "Vale-refeição e plano de saúde", cents: 640_000, due: at(8), split: [["cc_demo_operacoes", 7000], ["cc_demo_adm", 3000]] });
    bill({ kind: "pagar", company: S, account: "ac_demo_itau", category: "cat_prolabore", description: "Pró-labore dos sócios", cents: 1_000_000, due: at(5), split: [["cc_demo_adm", 10000]] });
    bill({ kind: "pagar", company: S, account: "ac_demo_itau", category: "cat_impostos_vendas", description: "Simples Nacional", cents: Math.round(revenue * 0.11), due: at(20), issue: at(1) });
    bill({ kind: "pagar", company: S, account: "ac_demo_itau", contact: "ct_demo_vivo", category: "cat_utilidades", description: "Internet e telefonia", cents: 89_900, due: at(12), split: [["cc_demo_adm", 10000]], open: m === 3 });
    bill({ kind: "pagar", company: S, account: "ac_demo_itau", contact: "ct_demo_contab", category: "cat_contabilidade", description: "Honorários contábeis", cents: 180_000, due: at(10), split: [["cc_demo_adm", 10000]] });
    bill({ kind: "pagar", company: S, account: "ac_demo_itau", contact: "ct_demo_google", category: "cat_marketing", description: "Anúncios Google", cents: 350_000 + wobble * 20_000, due: at(25), split: [["cc_demo_comercial", 10000]] });
    bill({ kind: "pagar", company: S, account: "ac_demo_caixa", category: "cat_material", description: "Material de escritório e limpeza", cents: 42_000 + wobble * 3_000, due: at(18), split: [["cc_demo_adm", 10000]] });
    bill({ kind: "pagar", company: S, account: "ac_demo_itau", category: "cat_tarifas", description: "Tarifa do pacote de serviços", cents: 4_990, due: at(2) });

    bill({ kind: "receber", company: C, account: "ac_demo_bb", contact: "ct_demo_mercado", category: "cat_vendas", description: "Venda de mercadorias", cents: 5_200_000 + wobble * 150_000, due: at(18), document: `NF-e ${8800 + m}` });
    bill({ kind: "pagar", company: C, account: "ac_demo_bb", contact: "ct_demo_norte", category: "cat_fornecedores", description: "Compra de mercadorias", cents: 3_100_000 + wobble * 90_000, due: at(22), document: `NF-e ${55100 + m}` });
    bill({ kind: "pagar", company: C, account: "ac_demo_bb", category: "cat_aluguel", description: "Aluguel da loja", cents: 600_000, due: at(5) });
    bill({ kind: "pagar", company: C, account: "ac_demo_bb", category: "cat_impostos_vendas", description: "Simples Nacional", cents: Math.round((5_200_000 + wobble * 150_000) * 0.08), due: at(20), issue: at(1) });

    // Money moved to the cash box every month.
    if (`${month}-03` <= day) {
      out.push(["INSERT INTO transfers (id, from_account_id, to_account_id, amount_cents, date, description, created_by, created_at) VALUES (?, 'ac_demo_itau', 'ac_demo_caixa', 50000, ?, 'Reforço do caixa', ?, ?)",
        randomId("tr_demo_"), at(3), user.email, now]);
    }
  }

  // One-off bills: equipment in 3 installments, profit sharing, and two bills waiting for approval.
  const group = randomId("g_demo_");
  for (let i = 0; i < 3; i++) {
    bill({ kind: "pagar", company: S, account: "ac_demo_itau", category: "cat_investimentos", description: "Notebooks para a equipe", cents: 600_000, due: addMonths(addDays(day, -20), i), issue: addDays(day, -25), part: [i + 1, 3, group] });
  }
  bill({ kind: "pagar", company: S, account: "ac_demo_itau", category: "cat_lucros", description: "Distribuição de lucros", cents: 2_000_000, due: addDays(day, -12) });
  bill({ kind: "pagar", company: S, account: "ac_demo_itau", category: "cat_terceiros", description: "Manutenção do ar-condicionado", cents: 280_000, due: addDays(day, 4), awaiting: true, split: [["cc_demo_adm", 10000]] });
  bill({ kind: "pagar", company: S, account: "ac_demo_itau", category: "cat_outras_despesas", description: "Treinamento da equipe comercial", cents: 650_000, due: addDays(day, 9), awaiting: true, split: [["cc_demo_comercial", 10000]] });

  // A bank statement with lines still to reconcile.
  const lines: [number, number, string][] = [
    [-3, -4_990, "TARIFA PACOTE SERVICOS PJ"],
    [-2, -89_900, "DEB AUTOMATICO VIVO EMPRESAS"],
    [-2, 3_100_000, "PIX RECEBIDO HOSPITAL BOM PASTOR"], // last month's consultancy, still open
    [-1, -50_000, "TED MESMA TITULARIDADE CAIXA"],
    [-1, 1_250, "RENDIMENTO APLIC AUTOMATICA"],
  ];
  lines.forEach(([offset, cents, memo], index) => {
    out.push(["INSERT INTO bank_lines (id, account_id, fitid, date, amount_cents, memo, imported_by, imported_at) VALUES (?, 'ac_demo_itau', ?, ?, ?, ?, ?, ?)",
      randomId("bl_demo_"), `DEMO${index}`, addDays(day, offset), cents, memo, user.email, now]);
  });
  out.push(audit(user, "carregou", "demo", "demo", "dados de exemplo (duas empresas fictícias)"));
  return out;
}

export function demoRoutes(server: Server, ctx: Ctx): void {
  server.route("POST", "/api/demo", signedIn(ctx, async (_request, user) => {
    if (await hasDemo(ctx)) return fail(409, "DEMO_EXISTS", "Os dados de exemplo já estão carregados.");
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
      return fail(409, "DEMO_IN_USE", `${mixed.n} conta(s) que não são de exemplo usam empresas, contas bancárias, contatos ou centros de custo de exemplo. Troque-os nessas contas antes de remover os exemplos.`);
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
      audit(user, "removeu", "demo", "demo", "dados de exemplo"),
    ]);
    return json({ ok: true });
  }, "admin"));
}
