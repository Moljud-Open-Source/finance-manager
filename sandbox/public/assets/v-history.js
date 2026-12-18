// Everything that was done, by whom and when.

import { fill, fmtDateTime, h } from "/assets/ui.js";
import { call, empty } from "/assets/shared.js";

export async function render(root) {
  const data = await call("GET", "/api/audit");
  if (!data) return;
  fill(root, h("p", { class: "note" }, "The 300 most recent actions. The history of each bill also shows when you open it."),
    h("div", { class: "card flush" }, data.items.length === 0 ? empty("Nothing recorded yet.") : h("ul", { class: "history big" },
      data.items.map((item) => h("li", null, h("span", { class: "when" }, fmtDateTime(item.at)), h("b", { title: item.who }, item.who.split("@")[0]), ` ${item.action} `, h("span", { class: "muted" }, item.detail))))));
}
