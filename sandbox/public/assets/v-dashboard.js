// Dashboard: balances, what is due, what waits for approval, and the balance of the next 30 days.

import { fill, h, toast } from "/assets/ui.js";
import { brl, brlShort, call, can, card, companyQuery, empty, fmtDay, state, stat, statusTag } from "/assets/shared.js";
import { lineChart } from "/assets/chart.js";

export async function render(root) {
  const data = await call("GET", `/api/dashboard?${companyQuery().slice(1)}`);
  if (!data) return fill(root, empty("The dashboard could not be loaded."));
  const go = (hash) => () => (location.hash = hash);
  const { payable, receivable } = data;

  const quick = h("div", { class: "cards" },
    stat("Balance in accounts", brl(data.totalCents), data.totalCents < 0 ? "neg" : "", `${data.accounts.length} account${data.accounts.length === 1 ? "" : "s"}`),
    stat("Overdue to pay", brl(payable.overdueCents), payable.overdueCents ? "neg" : "", `${payable.overdueCount} bill${payable.overdueCount === 1 ? "" : "s"}`, go("#/payables?status=overdue")),
    stat("To pay today", brl(payable.todayCents), "", `Next 7 days: ${brl(payable.weekCents)}`, go("#/payables")),
    stat("Overdue to receive", brl(receivable.overdueCents), receivable.overdueCents ? "neg" : "", `${receivable.overdueCount} bill${receivable.overdueCount === 1 ? "" : "s"}`, go("#/receivables?status=overdue")),
    stat("To receive today", brl(receivable.todayCents), "", `Next 7 days: ${brl(receivable.weekCents)}`, go("#/receivables")),
    stat("Awaiting approval", brl(payable.awaitingCents), payable.awaitingCount ? "warn" : "", `${payable.awaitingCount} bill${payable.awaitingCount === 1 ? "" : "s"}${can("approve") && payable.awaitingCount ? " · click to approve" : ""}`, go("#/payables?status=awaiting")),
  );

  const month = card(
    h("h3", null, "Actual this month"),
    h("div", { class: "mini" },
      h("div", null, h("span", null, "Money in"), h("b", { class: "pos" }, brl(data.month.incomeCents))),
      h("div", null, h("span", null, "Money out"), h("b", { class: "neg" }, brl(data.month.expenseCents))),
      h("div", null, h("span", null, "Cash result"), h("b", { class: data.month.incomeCents - data.month.expenseCents < 0 ? "neg" : "pos" }, brl(data.month.incomeCents - data.month.expenseCents)))),
    data.unreconciled > 0
      ? h("p", { class: "note" }, h("a", { href: "#/reconciliation" }, `${data.unreconciled} statement line${data.unreconciled === 1 ? "" : "s"} waiting for reconciliation`))
      : null,
  );

  const accounts = card(
    h("h3", null, "Balance by account"),
    data.accounts.length === 0 ? empty("No bank account registered.") :
      h("table", null, h("tbody", null, data.accounts.map((item) => h("tr", null,
        h("td", null, item.name, state.company ? null : h("small", { class: "sub" }, state.boot.companies.find((c) => c.id === item.companyId)?.name ?? "")),
        h("td", { class: `num ${item.balanceCents < 0 ? "neg" : ""}` }, brl(item.balanceCents)))))),
  );

  const lowest = data.projection.reduce((min, point) => (point.balanceCents < min.balanceCents ? point : min), data.projection[0]);
  const projection = card(
    h("h3", null, "Projected balance: next 30 days"),
    h("p", { class: "note" }, "Today's balance plus what falls due each day (open and overdue bills count from today).",
      lowest && lowest.balanceCents < 0 ? h("b", { class: "neg" }, ` The balance goes negative on ${fmtDay(lowest.date)}: ${brl(lowest.balanceCents)}.`) : null),
    lineChart(data.projection.map((point) => ({ x: fmtDay(point.date), y: point.balanceCents })), { format: brl, axis: brlShort, label: "Projected balance" }),
  );

  const upcoming = card(
    h("h3", null, "Overdue and due in the next 7 days"),
    data.upcoming.length === 0 ? empty("Nothing overdue or due this week.") :
      h("table", null, h("tbody", null, data.upcoming.map((title) => h("tr", { class: "click", onclick: go(`#/${title.kind}s?open=${title.id}`) },
        h("td", { class: "date" }, fmtDay(title.dueDate)),
        h("td", { class: "desc" }, title.description, h("small", { class: "sub" }, title.contactName || title.categoryName)),
        h("td", { class: "hide-sm" }, statusTag(title)),
        h("td", { class: `num ${title.kind === "receivable" ? "pos" : "neg"}` }, `${title.kind === "receivable" ? "+" : "−"} ${brl(title.amountCents)}`))))),
  );

  const demo = can("admin") ? h("div", { class: "demo-bar" },
    h("span", null, data.demo
      ? "The example data is loaded: companies, accounts and bills marked “(example)” or “Example”."
      : "Want to see the system working with numbers? Load example data for two made-up companies. Remove it whenever you like."),
    h("button", { class: data.demo ? "btn sm" : "btn primary sm", type: "button", onclick: async (event) => {
      if (data.demo && !confirm("Remove all the example data? Your real data is not affected.")) return;
      event.target.disabled = true;
      if (await call(data.demo ? "DELETE" : "POST", "/api/demo")) {
        toast(data.demo ? "Example data removed." : "Example data loaded. Choose “All companies” at the top to see everything.");
        window.dispatchEvent(new Event("registers-changed"));
      } else event.target.disabled = false;
    } }, data.demo ? "Remove example data" : "Load example data")) : null;

  fill(root, demo, quick, h("div", { class: "grid2" }, projection, accounts), h("div", { class: "grid2" }, upcoming, month));
}
