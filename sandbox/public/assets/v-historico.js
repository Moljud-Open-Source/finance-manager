// Everything that was done, by whom and when.

import { fill, fmtDateTime, h } from "/assets/ui.js";
import { call, empty } from "/assets/shared.js";

export async function render(root) {
  const data = await call("GET", "/api/audit");
  if (!data) return;
  fill(root, h("p", { class: "note" }, "As 300 ações mais recentes. O histórico de cada conta aparece também ao abri-la."),
    h("div", { class: "card flush" }, data.items.length === 0 ? empty("Nada registrado ainda.") : h("ul", { class: "history big" },
      data.items.map((item) => h("li", null, h("span", { class: "when" }, fmtDateTime(item.at)), h("b", { title: item.who }, item.who.split("@")[0]), ` ${item.action} `, h("span", { class: "muted" }, item.detail))))));
}
