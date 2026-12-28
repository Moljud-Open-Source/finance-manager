// The CFO agent: a briefing on the company written by Claude from the numbers here
// and from what the owner told it. Also where the keys of outside services are
// typed. Everyone sees it; whoever has writeAll changes it and asks for a briefing.

import { fill, h, icon, toast } from "/assets/ui.js";
import { call, can, card, empty, field, formDialog, submit, toolbar } from "/assets/shared.js";

const stamp = (time) => new Date(time).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });

export async function render(root) {
  const [agent, keys] = await Promise.all([call("GET", "/api/agent"), call("GET", "/api/keys")]);
  if (!agent || !keys) return fill(root, empty("The agent could not be loaded."));
  const editable = can("edit");

  const ask = h("button", { class: "btn primary", type: "button", disabled: !agent.keyConfigured, onclick: () => brief(ask, root) }, icon("chat"), "Write a briefing now");
  fill(root,
    toolbar(h("span", { class: "grow" }), editable ? ask : null),
    agent.keyConfigured ? null : h("section", { class: "card warn-card" },
      h("h3", null, "The Anthropic key is missing"),
      h("p", { class: "note" }, "The agent writes with Claude, from Anthropic. Create an API key at platform.claude.com (API keys) and save it in Keys, below.")),
    card(
      h("h3", null, "Latest briefing"),
      agent.briefing
        ? [h("pre", { class: "mail-preview briefing" }, agent.briefing.text), h("p", { class: "note muted" }, `Written on ${stamp(agent.briefing.at)}, asked by ${agent.briefing.by}.`)]
        : h("p", { class: "note" }, "No briefing yet."),
      h("p", { class: "note muted" }, "A briefing sends the balances, the income statement and the open bills (descriptions, names and amounts) of all companies to Anthropic, and each one is charged to the key's account.")),
    card(
      h("div", { class: "head-row" }, h("h3", null, "Context"),
        editable ? h("button", { class: "btn sm", type: "button", onclick: () => editContext(agent, root) }, icon("edit"), "Edit") : null),
      h("p", { class: "note" }, "What the agent should know about the company: what it sells, its goals, what worries you, how you want to be told. It answers in the language you write here."),
      agent.context ? h("pre", { class: "mail-preview" }, agent.context) : h("p", { class: "note muted" }, "Nothing written yet.")),
    card(
      h("h3", null, "Keys"),
      h("p", { class: "note" }, "Keys of the outside services the app uses. A key is kept encrypted and is never shown again: only its last characters, to tell which one it is."),
      h("div", { class: "scroll" }, h("table", null,
        h("thead", null, h("tr", null, h("th", null, "Service"), h("th", null, "Used by"), h("th", null, "Key"), editable ? h("th", { class: "act" }) : null)),
        h("tbody", null, keys.items.map((item) => h("tr", null,
          h("td", null, item.label),
          h("td", null, item.use),
          h("td", null, !item.configured ? "Not set" : !item.usable ? "Must be typed again" : `Ends in ${item.hint}`,
            item.configured ? h("div", { class: "muted small" }, `${item.updatedBy} · ${stamp(item.updatedAt)}`) : null),
          editable ? h("td", { class: "act" },
            h("button", { class: "btn sm", type: "button", onclick: () => editKey(item, root) }, item.configured ? "Replace" : "Set"),
            item.configured ? h("button", { class: "btn sm ghost", type: "button", onclick: () => removeKey(item, root) }, "Remove") : null) : null)))))));
}

async function brief(button, root) {
  button.disabled = true;
  toast("Writing the briefing. It may take a minute…");
  const result = await call("POST", "/api/agent/briefing");
  button.disabled = false;
  if (result) {
    toast("Briefing written.");
    render(root);
  }
}

function editContext(agent, root) {
  const context = h("textarea", { rows: 14, maxLength: 8000, placeholder: "We are a services company with 12 people. Revenue comes mostly from monthly contracts…" });
  context.value = agent.context;
  formDialog("Context of the CFO agent", [field("What the agent should know", context, "Up to 8,000 characters. Do not write passwords or keys here: it is sent to Anthropic with every briefing.")], async () => {
    const message = await submit("PUT", "/api/agent", { context: context.value });
    if (!message) {
      toast("Context saved.");
      render(root);
    }
    return message;
  }, { wide: true });
}

function editKey(item, root) {
  const value = h("input", { type: "password", autocomplete: "off", maxLength: 500, spellcheck: false });
  formDialog(`Key of ${item.label}`, [field("Key", value, `Created at ${item.where}. It is kept encrypted and cannot be read back; to change it, save another.`)], async () => {
    const message = await submit("PUT", `/api/keys/${item.name}`, { value: value.value });
    if (!message) {
      toast("Key saved.");
      render(root);
    }
    return message;
  });
}

async function removeKey(item, root) {
  if (!confirm(`Remove the key of ${item.label}? What uses it stops working.`)) return;
  if (await call("DELETE", `/api/keys/${item.name}`)) {
    toast("Key removed.");
    render(root);
  }
}
