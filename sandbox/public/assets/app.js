// The shell: menu, company picker, theme, sign-out, and which screen is open.
// Each screen is a module in this folder with a `render(root)` function.

import { $, api, fill, h, icon } from "/assets/ui.js";
import { accessLabel, activeCompanies, loadBoot, remember, state } from "/assets/shared.js";

const VIEWS = {
  painel: ["Painel", () => import("/assets/v-painel.js")],
  pagar: ["Contas a pagar", () => import("/assets/v-titulos.js")],
  receber: ["Contas a receber", () => import("/assets/v-titulos.js")],
  inadimplencia: ["Inadimplência", () => import("/assets/v-inadimplencia.js")],
  fluxo: ["Fluxo de caixa", () => import("/assets/v-fluxo.js")],
  conciliacao: ["Conciliação bancária", () => import("/assets/v-conciliacao.js")],
  dre: ["DRE", () => import("/assets/v-dre.js")],
  orcamento: ["Orçamento", () => import("/assets/v-orcamento.js")],
  centros: ["Centros de custo", () => import("/assets/v-centros.js")],
  transferencias: ["Transferências", () => import("/assets/v-transferencias.js")],
  cadastros: ["Cadastros", () => import("/assets/v-cadastros.js")],
  historico: ["Histórico", () => import("/assets/v-historico.js")],
  avisos: ["Avisos por e-mail", () => import("/assets/v-avisos.js")],
};

const current = () => {
  const name = location.hash.replace(/^#\/?/, "").split("?")[0];
  return VIEWS[name] ? name : "painel";
};

let rendering = 0;
export async function show() {
  const name = current();
  const [title, load] = VIEWS[name];
  $("view-title").textContent = title;
  document.title = `${title} · MOLJUD FINANCEIRO`;
  for (const link of $("nav").querySelectorAll("a")) {
    if (link.dataset.view === name) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  closeMenu();
  // A dialog belongs to the screen that opened it.
  if ($("dialog").open) $("dialog").close();
  const ticket = ++rendering;
  const root = h("div", { class: "view" }, h("p", { class: "empty" }, "Carregando…"));
  fill($("view"), root);
  const module = await load();
  if (ticket !== rendering) return;
  await module.render(root, name);
}

function companyPicker() {
  const select = $("company");
  const list = activeCompanies();
  fill(select, h("option", { value: "" }, list.length > 1 ? "Todas as empresas" : list[0]?.name ?? "Empresa"),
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
  location.assign("/saiu");
});

window.addEventListener("hashchange", show);
applyTheme();

if (await loadBoot()) {
  const { me } = state.boot;
  fill($("me"), h("b", { title: me.email }, me.username), h("span", { class: me.can.edit || me.can.approve || me.can.admin ? "tag admin" : "tag" }, accessLabel(me)));
  companyPicker();
  show();
}
