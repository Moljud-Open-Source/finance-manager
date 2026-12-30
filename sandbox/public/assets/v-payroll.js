// Payroll: the employees (CLT and contractors) and what each costs a month beyond the salary:
// 13th salary, vacation, FGTS and INSS on them, and termination, set aside month by month.

import { fill, h, icon, toast } from "/assets/ui.js";
import { brl, call, can, card, centsInput, companyQuery, downloadCsv, empty, field, fmtDate, fmtDoc, formDialog, MONTHS, nameOf, options, row, stat, state, submit, today, toCents, toolbar } from "/assets/shared.js";

const f = { year: Number(today().slice(0, 4)) };
const percent = (bp) => (bp / 100).toLocaleString("pt-BR");

export async function render(root) {
  const body = h("div");
  const years = [];
  for (let y = Number(today().slice(0, 4)) + 1; y >= 2015; y--) years.push({ id: String(y), name: String(y) });
  let data;
  fill(root, toolbar(
    h("select", { class: "sel", ariaLabel: "Year", onchange: (event) => { f.year = Number(event.target.value); load(); } }, options(years, String(f.year))),
    h("span", { class: "grow" }),
    h("button", { class: "btn sm", type: "button", onclick: () => exportCsv() }, icon("download"), "Export"),
    can("edit") ? h("button", { class: "btn sm", type: "button", onclick: () => editRates() }, icon("edit"), "Rates") : null,
    can("edit") ? h("button", { class: "btn primary", type: "button", onclick: () => editEmployee(null) }, icon("plus"), "New employee") : null), body);

  async function load() {
    data = await call("GET", `/api/payroll?year=${f.year}${companyQuery()}`);
    if (!data) return fill(body, empty("The payroll could not be loaded."));
    const s = data.settings;
    const regime = data.regimes.find((item) => item.key === s.regime)?.label ?? "";
    const working = data.employees.filter((item) => item.active && !item.terminationDate);
    const sum = (key) => working.reduce((total, item) => total + item.monthly[key], 0);
    const leaving = working.reduce((total, item) => total + (item.termination?.totalCents ?? 0), 0);
    fill(body,
      h("div", { class: "cards" },
        stat("People", String(working.length), "", `${working.filter((item) => item.kind === "clt").length} CLT · ${working.filter((item) => item.kind === "pj").length} PJ`),
        stat("Salaries and fees a month", brl(sum("salaryCents"))),
        stat("Provisions a month", brl(sum("provisionsCents")), "", "13th salary, vacation, charges and termination"),
        stat("Total cost a month", brl(sum("totalCents")), "", `With FGTS${s.employer ? " and employer INSS" : ""} on the salaries`),
        stat("Dismissing everyone today", brl(leaving), "", "Estimate, CLT only")),
      h("p", { class: "note" }, `${regime}: FGTS ${percent(s.fgts)}% · employer INSS and other charges ${percent(s.employer)}% · fine on the FGTS at dismissal ${percent(s.fine)}%`
        + `${s.notice ? ` · notice set aside ${percent(s.notice)}% of the salary` : ""}.`),
      h("div", { class: "card flush" }, data.employees.length === 0 ? empty("No employee registered yet.") : h("div", { class: "scroll" }, h("table", null,
        h("thead", null, h("tr", null, h("th", null, "Name"), h("th", null, "Contract"), h("th", null, "Admission"), h("th", { class: "num" }, "Salary or fee"),
          h("th", { class: "num" }, "Provisions a month"), h("th", { class: "num" }, "Cost a month"), h("th", { class: "num" }, "Dismissal today"), can("edit") ? h("th", { class: "act" }) : null)),
        h("tbody", null, data.employees.map((item) => h("tr", { class: item.active ? "" : "off" },
          h("td", null, item.name, item.active ? null : h("span", { class: "pill" }, "inactive"),
            h("small", { class: "sub" }, [item.role, state.company ? "" : nameOf("companies", item.companyId), item.costCenterId ? nameOf("costCenters", item.costCenterId) : ""].filter(Boolean).join(" · "))),
          h("td", null, item.kind === "clt" ? "CLT" : "PJ"),
          h("td", null, fmtDate(item.admissionDate), item.terminationDate ? h("small", { class: "sub" }, `left on ${fmtDate(item.terminationDate)}`) : null),
          h("td", { class: "num" }, brl(item.salaryCents)),
          h("td", { class: "num" }, item.kind === "clt" ? brl(item.monthly.provisionsCents) : "—"),
          h("td", { class: "num strong" }, brl(item.monthly.totalCents)),
          h("td", { class: "num", title: item.termination ? `Notice ${brl(item.termination.noticeCents)} · FGTS fine ${brl(item.termination.fineCents)} · 13th salary ${brl(item.termination.thirteenthCents)} · vacation ${brl(item.termination.vacationCents)}` : "" },
            item.termination ? brl(item.termination.totalCents) : "—"),
          can("edit") ? h("td", { class: "act" }, h("button", { class: "icon-btn", type: "button", ariaLabel: `Edit ${item.name}`, title: "Edit", onclick: () => editEmployee(item) }, icon("edit"))) : null)))))),
      h("div", { class: "card flush" },
        h("div", { class: "card-head" }, h("h3", null, `${data.year}, month by month`)),
        h("div", { class: "scroll" }, h("table", null,
          h("thead", null, h("tr", null, h("th", null, "Month"), h("th", { class: "num" }, "People"), h("th", { class: "num" }, "Salaries and fees"), h("th", { class: "num" }, "FGTS and INSS"),
            h("th", { class: "num" }, "13th salary"), h("th", { class: "num" }, "Vacation"), h("th", { class: "num" }, "Charges on both"), h("th", { class: "num" }, "Termination"), h("th", { class: "num" }, "Total cost"))),
          h("tbody", null, data.months.map((m, index) => h("tr", null, h("td", null, MONTHS[index]), h("td", { class: "num" }, String(m.people)), h("td", { class: "num" }, brl(m.salaryCents)),
            h("td", { class: "num" }, brl(m.fgtsCents + m.employerCents)), h("td", { class: "num" }, brl(m.thirteenthCents)), h("td", { class: "num" }, brl(m.vacationCents)),
            h("td", { class: "num" }, brl(m.chargesCents)), h("td", { class: "num" }, brl(m.terminationCents)), h("td", { class: "num strong" }, brl(m.totalCents)))))))),
      h("p", { class: "note" }, "The four provisions (13th salary, vacation, charges on both, termination) go into the income statement by accrual, under personnel expenses, in every month the person works; "
        + "a month counts when 15 days or more of it were worked. Salaries and their monthly FGTS and INSS go in as the bills you register. "
        + "When you pay a 13th salary, a vacation or a termination, register the bill in the category “13th salary, vacation and termination paid”, so the same cost is not counted twice. "
        + "Dismissal today is an estimate: it takes the current salary for the whole time and earlier vacations as taken."));
  }

  function editEmployee(item) {
    const companies = state.boot.companies.filter((c) => c.active || c.id === item?.companyId);
    const company = h("select", null, options(companies, item?.companyId ?? (state.company || companies[0]?.id)));
    const center = h("select", null, options(state.boot.costCenters.filter((c) => c.active || c.id === item?.costCenterId), item?.costCenterId ?? "", "No cost center"));
    const name = h("input", { value: item?.name ?? "", maxLength: 120 });
    const document = h("input", { value: item ? fmtDoc(item.document) : "", maxLength: 18, inputmode: "numeric" });
    const kind = h("select", null, h("option", { value: "clt", selected: item?.kind !== "pj" }, "CLT: salary, 13th salary, vacation, FGTS"), h("option", { value: "pj", selected: item?.kind === "pj" }, "PJ: contractor, a monthly fee"));
    const role = h("input", { value: item?.role ?? "", maxLength: 80, placeholder: "Developer, Sales…" });
    const salary = h("input", { value: item ? centsInput(item.salaryCents) : "", inputmode: "decimal", placeholder: "0,00" });
    const admission = h("input", { type: "date", value: item?.admissionDate ?? today() });
    const termination = h("input", { type: "date", value: item?.terminationDate ?? "" });
    const active = h("input", { type: "checkbox", checked: item ? item.active : true });
    formDialog(item ? "Edit employee" : "New employee", [
      row(field("Name", name), field("CPF, or CNPJ of a contractor", document)),
      row(field("Contract", kind), field("Role", role)),
      row(field("Gross salary or monthly fee (R$)", salary), field("Company", company)),
      row(field("Admission", admission), field("Left on", termination, "Empty while the person works here.")),
      field("Cost center", center, "The provisions follow it in the income statement by cost center."),
      item ? h("label", { class: "check" }, active, " Active (uncheck to take the person out of the calculations without deleting)") : null,
    ], async () => {
      const cents = toCents(salary.value);
      if (!cents) return "Enter the salary, such as 3.500,00.";
      const message = await submit(item ? "PUT" : "POST", item ? `/api/employees/${item.id}` : "/api/employees", {
        companyId: company.value, costCenterId: center.value || null, name: name.value, document: document.value, kind: kind.value, role: role.value,
        salaryCents: cents, admissionDate: admission.value, terminationDate: termination.value || null, active: active.checked,
      });
      if (!message) {
        toast("Saved.");
        load();
      }
      return message;
    }, { wide: true });
  }

  function editRates() {
    const s = data.settings;
    const number = (bp) => h("input", { type: "number", step: "0.01", min: "0", value: String(bp / 100) });
    const fgts = number(s.fgts), employer = number(s.employer), fine = number(s.fine), notice = number(s.notice);
    const regime = h("select", null, data.regimes.map((item) => h("option", { value: item.key, selected: item.key === s.regime }, item.label)));
    // Changing the regime suggests what it usually pays on the payroll; the number can still be changed.
    regime.addEventListener("change", () => { employer.value = String(data.regimes.find((item) => item.key === regime.value).employer / 100); });
    formDialog("Payroll rates", [
      field("Tax regime", regime, "In the Simples Nacional most companies pay no employer INSS on the payroll (those in Anexo IV pay 20%). In Lucro Presumido and Lucro Real it is about 27,8%: INSS 20%, RAT around 2% and third parties 5,8%."),
      row(field("FGTS (%)", fgts), field("Employer INSS and other charges (%)", employer)),
      row(field("Fine on the FGTS at dismissal (%)", fine, "40% in a dismissal without cause."), field("Notice set aside a month (% of the salary)", notice, "Zero sets nothing aside; 8,33 sets aside one salary a year.")),
    ], async () => {
      const body = { regime: regime.value, fgtsPercent: Number(fgts.value), employerPercent: Number(employer.value), finePercent: Number(fine.value), noticePercent: Number(notice.value) };
      if ([fgts, employer, fine, notice].some((input) => input.value.trim() === "")) return "Fill in every rate.";
      const message = await submit("PUT", "/api/payroll-settings", body);
      if (!message) {
        toast("Rates saved.");
        load();
      }
      return message;
    }, { wide: true });
  }

  function exportCsv() {
    if (!data) return;
    downloadCsv(`payroll-${data.year}.csv`, ["Month", "People", "Salaries and fees", "FGTS and INSS", "13th salary", "Vacation", "Charges on both", "Termination", "Total cost"],
      data.months.map((m) => [m.month, m.people, m.salaryCents / 100, (m.fgtsCents + m.employerCents) / 100, m.thirteenthCents / 100, m.vacationCents / 100, m.chargesCents / 100, m.terminationCents / 100, m.totalCents / 100]));
  }
  await load();
}
