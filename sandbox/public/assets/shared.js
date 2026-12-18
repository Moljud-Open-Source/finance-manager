// State and helpers shared by every screen. Everything that comes from the server
// is put on the page as text, never as HTML. What a person may do is decided by
// the server: hiding a button here is only a courtesy.

import { $, api, fill, h, problem, toast } from "/assets/ui.js";

export const state = { boot: null, company: "", theme: "" };

try {
  state.company = localStorage.getItem("company") || "";
  state.theme = localStorage.getItem("theme") || "";
} catch {
  // No storage (private window): defaults.
}

export function remember(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not saved: it lasts until the page is closed.
  }
}

// Money and dates.

const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
export const brl = (cents) => money.format((cents || 0) / 100);
const short = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
export const brlShort = (cents) => `R$ ${short.format((cents || 0) / 100)}`;

/** "1.234,56", "1234.56" or "R$ 12" as cents; null when it is not an amount. */
export function toCents(text) {
  let clean = String(text).replace(/[R$\s]/g, "");
  const negative = clean.startsWith("-");
  if (negative) clean = clean.slice(1);
  if (clean.includes(",")) clean = clean.replaceAll(".", "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const cents = Math.round(Number(clean) * 100);
  return negative ? -cents : cents;
}
export const centsInput = (cents) => (cents / 100).toFixed(2).replace(".", ",");

const pad = (number) => String(number).padStart(2, "0");
export function today() {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
export function addDays(date, days) {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function monthBounds(month) {
  const [year, number] = month.split("-").map(Number);
  const last = new Date(year, number, 0).getDate();
  return [`${month}-01`, `${month}-${pad(last)}`];
}
export function shiftMonth(month, by) {
  const [year, number] = month.split("-").map(Number);
  const d = new Date(year, number - 1 + by, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}
export const monthName = (month) => {
  const [year, number] = month.split("-").map(Number);
  return new Date(year, number - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
};
export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const fmtDate = (date) => (date ? `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}` : "");
export const fmtDay = (date) => (date ? `${date.slice(8, 10)}/${date.slice(5, 7)}` : "");
export const fmtDoc = (digits) =>
  digits.length === 14 ? digits.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5")
    : digits.length === 11 ? digits.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4") : digits;

// Who may do what.

// The server decides; the screens only hide what the person may not do.
// `permission` is "read", "edit" (finance.editAll), "approve" (finance.approve) or "admin".
export const can = (permission) => state.boot !== null && state.boot.me.can[permission] === true;
/** The tag next to the name: the role, or what the flags give. */
export const accessLabel = (me) => me.can.admin ? "Administrator"
  : me.can.edit && me.can.approve ? "Registers and approves" : me.can.edit ? "Registers" : me.can.approve ? "Approves" : "Read only";

/** Sends a signed-out person back to the front page, which is also the sign-in. */
export function lostAccess(result) {
  if (result.status === 401 || (result.status === 403 && result.error && (result.error.code === "NO_ROLE" || result.error.code === "NO_ACCESS"))) {
    location.assign("/");
    return true;
  }
  return false;
}

/** Calls the API and shows a toast when it fails. Returns the data, or null. */
export async function call(method, path, body) {
  const result = await api(method, path, body);
  if (lostAccess(result)) return null;
  if (!result.ok) {
    toast(problem(result));
    return null;
  }
  return result.data ?? {};
}

export async function loadBoot() {
  const result = await api("GET", "/api/bootstrap");
  if (lostAccess(result)) return false;
  if (!result.ok) {
    $("banner").textContent = problem(result);
    $("banner").hidden = false;
    return false;
  }
  state.boot = result.data;
  if (state.company && !state.boot.companies.some((item) => item.id === state.company)) state.company = "";
  return true;
}

// Lookups in the registers.

export const byId = (list, id) => (state.boot ? state.boot[list].find((item) => item.id === id) : undefined);
export const nameOf = (list, id) => byId(list, id)?.name ?? "";
export const activeCompanies = () => state.boot.companies.filter((item) => item.active);
export const accountsFor = (company) => state.boot.accounts.filter((item) => item.active && (!company || item.companyId === company));
export const categoriesFor = (kind) => state.boot.categories.filter((item) => item.active && item.kind === kind);
export const companyQuery = () => (state.company ? `&company=${encodeURIComponent(state.company)}` : "");

export function options(list, selected, empty) {
  return [
    empty === undefined ? null : h("option", { value: "" }, empty),
    ...list.map((item) => h("option", { value: item.id, selected: item.id === selected }, item.label ?? item.name)),
  ];
}

/** A <select> of categories grouped by their income statement line. */
export function categorySelect(kind, selected, attrs = {}) {
  const groups = state.boot.statementGroups.filter((group) => group.kind === kind);
  return h("select", attrs,
    h("option", { value: "" }, "Choose the category"),
    groups.map((group) => {
      const items = categoriesFor(kind).filter((item) => item.statementGroup === group.key || item.id === selected);
      return items.length ? h("optgroup", { label: group.label }, items.filter((item) => item.statementGroup === group.key).map((item) => h("option", { value: item.id, selected: item.id === selected }, item.name))) : null;
    }));
}

// Dialogs.

const dialog = $("dialog");
export function openDialog(title, content, wide = false) {
  dialog.className = wide ? "wide" : "";
  fill($("dialog-body"), h("h2", null, title), content);
  if (!dialog.open) dialog.showModal();
  return () => dialog.close();
}
export const closeDialog = () => dialog.close();

/** A form inside the dialog. `onSubmit(form)` returns an error message to show, or nothing to close. */
export function formDialog(title, fields, onSubmit, { wide = false, submit = "Save", extra = null } = {}) {
  const error = h("p", { class: "form-error", role: "alert", hidden: true });
  const save = h("button", { class: "btn primary", type: "submit" }, submit);
  const form = h("form", { novalidate: true, class: "dform" },
    fields,
    error,
    h("div", { class: "actions" }, extra, h("span", { class: "grow" }),
      h("button", { class: "btn", type: "button", onclick: closeDialog }, "Cancel"), save));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    save.disabled = true;
    const message = await onSubmit(form);
    save.disabled = false;
    if (message) {
      error.textContent = message;
      error.hidden = false;
    } else closeDialog();
  });
  openDialog(title, form, wide);
  const first = form.querySelector("input:not([type=hidden]):not([type=checkbox]):not([type=radio]),select,textarea");
  if (first) first.focus();
  return form;
}

/** The message of a failed form call, or null when it worked. */
export async function submit(method, path, body) {
  const result = await api(method, path, body);
  if (lostAccess(result)) return "Your session has ended.";
  return result.ok ? null : problem(result);
}

let fieldCount = 0;
/** A labelled field. */
export function field(label, input, hint) {
  if (!input.id) input.id = `fld${++fieldCount}`;
  return h("div", { class: "fld" }, h("label", { htmlFor: input.id }, label), input, hint ? h("small", { class: "hint" }, hint) : null);
}
export const row = (...children) => h("div", { class: "row" }, children);

/**
 * Sends a file as the body of a POST (attachments). A big photo is made smaller
 * first, so it fits the 5 MB limit and loads fast. Returns true when it was saved.
 */
export async function uploadFile(path, file) {
  let blob = file;
  let name = file.name || "file";
  if (/^image\/(jpeg|png|webp)$/.test(file.type) && file.size > 1_500_000) {
    try {
      const smaller = await shrinkImage(file);
      if (smaller && smaller.size < file.size) {
        blob = smaller;
        name = `${name.replace(/\.[^.]+$/, "")}.jpg`;
      }
    } catch {
      // Not shrunk: sent as it is.
    }
  }
  if (blob.size > 5 * 1024 * 1024) {
    toast(`"${name}" is over 5 MB. Send a PDF or a smaller photo.`);
    return false;
  }
  try {
    const response = await fetch(`${path}?name=${encodeURIComponent(name)}`, {
      method: "POST", body: blob, credentials: "same-origin", cache: "no-store",
      headers: { "Content-Type": blob.type || "application/octet-stream" },
    });
    const data = response.ok ? null : await response.json().catch(() => null);
    if (lostAccess({ status: response.status, error: data?.error })) return false;
    if (!response.ok) {
      toast(data?.error?.message ?? "The file could not be attached.");
      return false;
    }
    return true;
  } catch {
    toast("No connection to the server.");
    return false;
  }
}

async function shrinkImage(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
  const canvas = h("canvas", { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
}

export const fileSize = (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`);

// Pieces of screens.

export function stat(label, value, tone = "", note = null, onclick = null) {
  return h(onclick ? "button" : "div", { class: `stat${onclick ? " click" : ""}`, type: onclick ? "button" : undefined, onclick },
    h("div", { class: "stat-label" }, label),
    h("div", { class: `stat-value ${tone}` }, value),
    note ? h("div", { class: "stat-note" }, note) : null);
}

export const STATUS = {
  open: ["Open", "st-open"],
  overdue: ["Overdue", "st-late"],
  awaiting: ["Awaiting approval", "st-wait"],
  paid: ["Paid", "st-paid"],
  canceled: ["Canceled", "st-cancel"],
};
export function statusTag(title) {
  const [label, cls] = STATUS[title.status];
  return h("span", { class: `badge ${cls}` }, title.kind === "receivable" && title.status === "paid" ? "Received" : label);
}

export const empty = (text) => h("p", { class: "empty" }, text);
export const card = (...children) => h("section", { class: "card" }, children);
export const toolbar = (...children) => h("div", { class: "tools" }, children);

/** Saves rows as a CSV file the spreadsheet opens (semicolons, comma decimals). */
export function downloadCsv(name, header, rows) {
  const cell = (value) => {
    const text = typeof value === "number" ? String(value).replace(".", ",") : String(value ?? "");
    return /[";\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const text = "﻿" + [header, ...rows].map((line) => line.map(cell).join(";")).join("\r\n");
  const link = h("a", { href: URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" })), download: name });
  document.body.append(link);
  link.click();
  link.remove();
}
