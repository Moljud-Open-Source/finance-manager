// The shell: menu, company picker, theme, sign-out, and which screen is open.
// Each screen is a module in this folder with a `render(root)` function.

import { $, api, fill, h, icon } from "/assets/ui.js";
import { accessLabel, activeCompanies, loadBoot, remember, state } from "/assets/shared.js";

const VIEWS = {
  dashboard: ["Dashboard", () => import("/assets/v-dashboard.js")],
  payables: ["Bills to pay", () => import("/assets/v-bills.js")],
  receivables: ["Bills to receive", () => import("/assets/v-bills.js")],
  aging: ["Overdue receivables", () => import("/assets/v-aging.js")],
  cashflow: ["Cash flow", () => import("/assets/v-cashflow.js")],
  reconciliation: ["Bank reconciliation", () => import("/assets/v-reconciliation.js")],
  "income-statement": ["Income statement", () => import("/assets/v-income-statement.js")],
  budget: ["Budget", () => import("/assets/v-budget.js")],
  "break-even": ["Break-even point", () => import("/assets/v-break-even.js")],
  scenarios: ["Scenarios", () => import("/assets/v-scenarios.js")],
  "cost-centers": ["Cost centers", () => import("/assets/v-cost-centers.js")],
  payroll: ["Payroll", () => import("/assets/v-payroll.js")],
  transfers: ["Transfers", () => import("/assets/v-transfers.js")],
  registers: ["Registers", () => import("/assets/v-registers.js")],
  history: ["History", () => import("/assets/v-history.js")],
  alerts: ["E-mail alerts", () => import("/assets/v-alerts.js")],
  agent: ["CFO agent", () => import("/assets/v-agent.js")],
};

const current = () => {
  const name = location.hash.replace(/^#\/?/, "").split("?")[0];
  return VIEWS[name] ? name : "dashboard";
};

// The app's name comes from the brand (sandbox/public/label/label.json), through the page.
const APP_NAME = document.querySelector('meta[name="application-name"]')?.content || document.title;

let rendering = 0;
export async function show() {
  const name = current();
  const [title, load] = VIEWS[name];
  $("view-title").textContent = title;
  document.title = `${title} · ${APP_NAME}`;
  for (const link of $("nav").querySelectorAll("a")) {
    if (link.dataset.view === name) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  closeMenu();
  // A dialog belongs to the screen that opened it.
  if ($("dialog").open) $("dialog").close();
  const ticket = ++rendering;
  const root = h("div", { class: "view" }, h("p", { class: "empty" }, "Loading…"));
  fill($("view"), root);
  const module = await load();
  if (ticket !== rendering) return;
  await module.render(root, name);
}

function companyPicker() {
  const select = $("company");
  const list = activeCompanies();
  fill(select, h("option", { value: "" }, list.length > 1 ? "All companies" : list[0]?.name ?? "Company"),
    list.length > 1 ? list.map((item) => h("option", { value: item.id, selected: item.id === state.company }, item.name)) : null);
  select.hidden = list.length === 0;
}

$("company").addEventListener("change", (event) => {
  state.company = event.target.value;
  remember("company", state.company);
  show();
});

/** Reloads the registers (after one is edited) and the screen. */
export async function refreshAll() {
  if (await loadBoot()) {
    companyPicker();
    show();
  }
}
window.addEventListener("registers-changed", refreshAll);

// Menu on small screens.
function closeMenu() {
  document.body.classList.remove("menu-open");
  $("scrim-side").hidden = true;
  $("menu").setAttribute("aria-expanded", "false");
}
fill($("menu"), icon("menu", 20));
$("menu").addEventListener("click", () => {
  document.body.classList.add("menu-open");
  $("scrim-side").hidden = false;
  $("menu").setAttribute("aria-expanded", "true");
});
$("scrim-side").addEventListener("click", closeMenu);

// Theme.
const isDark = () => (state.theme ? state.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches);
function applyTheme() {
  if (state.theme) document.documentElement.dataset.theme = state.theme;
  else delete document.documentElement.dataset.theme;
  fill($("theme"), icon(isDark() ? "sun" : "moon", 18));
}
$("theme").addEventListener("click", () => {
  state.theme = isDark() ? "light" : "dark";
  remember("theme", state.theme);
  applyTheme();
});

$("logout").addEventListener("click", async () => {
  await api("POST", "/api/logout");
  location.assign("/signed-out");
});

window.addEventListener("hashchange", show);
applyTheme();

if (await loadBoot()) {
  const { me } = state.boot;
  fill($("me"), h("b", { title: me.email }, me.username), h("span", { class: me.can.edit ? "tag admin" : "tag" }, accessLabel(me)));
  companyPicker();
  show();
}
