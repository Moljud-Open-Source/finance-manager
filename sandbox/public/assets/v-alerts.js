// Due-date alerts by e-mail: once a day, at the chosen hour, an e-mail with what is
// late, due today, waiting for approval and due in the next days. Sent through
// Resend. Only administrators see and change it.

import { fill, h, icon, toast } from "/assets/ui.js";
import { call, can, card, empty, field, formDialog, row, submit, toolbar } from "/assets/shared.js";

export async function render(root) {
  if (!can("admin")) return fill(root, empty("Only administrators set up the e-mail alerts."));
  const settings = await call("GET", "/api/email-settings");
  if (!settings) return fill(root, empty("The alerts could not be loaded."));
  const preview = await call("GET", "/api/email-settings/preview");

  const testing = h("button", { class: "btn sm", type: "button", disabled: !settings.sender || settings.recipients.length === 0, onclick: () => test(testing) },
    icon("mail"), "Send a test now");
  const status = settings.enabled
    ? `On: every ${settings.weekdaysOnly ? "weekday" : "day"} at ${String(settings.hour).padStart(2, "0")}:00 (Brasília time), with what is due up to ${settings.daysAhead} day(s) ahead.`
    : "Off: no e-mail is sent.";

  fill(root,
    toolbar(h("span", { class: "grow" }), testing,
      h("button", { class: "btn primary", type: "button", onclick: () => edit(settings, root) }, icon("edit"), "Set up")),
    settings.keyConfigured ? null : h("section", { class: "card warn-card" },
      h("h3", null, "The Resend key is missing"),
      h("p", { class: "note" }, "To send e-mails, create an API key at resend.com (API Keys) and save it in the secret RESEND_API_KEY: "
        + "in the Cloudflare dashboard, Workers & Pages → this Worker → Settings → Variables and Secrets → Add, type Secret.")),
    card(
      h("h3", null, "Status"),
      h("p", { class: "note" }, status),
      h("p", { class: "note" }, h("b", null, "Sender: "), settings.sender || "—"),
      h("p", { class: "note" }, h("b", null, "Recipients: "), settings.recipients.length ? settings.recipients.join(", ") : "—"),
      h("p", { class: "note muted" }, settings.lastResult ? `Last automatic sending: ${settings.lastResult}` : "No automatic sending yet.")),
    card(
      h("h3", null, "What today's e-mail looks like"),
      preview ? h("pre", { class: "mail-preview" }, `Subject: ${preview.subject}\n\n${preview.text}`) : empty("The preview could not be built.")),
    h("p", { class: "note muted" },
      "The sender must belong to a domain verified in Resend (Domains). Until there is one, use onboarding@resend.dev: "
      + "Resend then delivers only to the e-mail of the Resend account itself."));
}

async function test(button) {
  button.disabled = true;
  const result = await call("POST", "/api/email-settings/test");
  button.disabled = false;
  if (result) toast(result.message);
}

function edit(settings, root) {
  const enabled = h("input", { type: "checkbox", checked: settings.enabled });
  const sender = h("input", { value: settings.sender, maxLength: 200, placeholder: "Finance <finance@yourcompany.com>" });
  const recipients = h("textarea", { rows: 3, maxLength: 2000, placeholder: "one e-mail per line" });
  recipients.value = settings.recipients.join("\n");
  const hour = h("select", null, Array.from({ length: 24 }, (_, value) => h("option", { value: String(value), selected: value === settings.hour }, `${String(value).padStart(2, "0")}:00`)));
  const days = h("select", null, [0, 1, 2, 3, 5, 7, 10, 15].map((value) =>
    h("option", { value: String(value), selected: value === settings.daysAhead }, value === 0 ? "Only overdue and due today" : value === 1 ? "Up to tomorrow" : `Next ${value} days`)));
  const weekdays = h("input", { type: "checkbox", checked: settings.weekdaysOnly });

  formDialog("E-mail alerts", [
    h("label", { class: "check" }, enabled, " Send the due-date alert every day"),
    field("Sender", sender, "An address of a domain verified in Resend. It may have a name: Finance <finance@yourcompany.com>."),
    field("Recipients", recipients, "Up to 20 e-mails, separated by line breaks, commas or spaces."),
    row(field("Hour (Brasília time)", hour), field("Alert about what is due", days)),
    h("label", { class: "check" }, weekdays, " Only on weekdays (Monday to Friday)"),
  ], async () => {
    const message = await submit("PUT", "/api/email-settings", {
      enabled: enabled.checked, sender: sender.value, recipients: recipients.value,
      hour: Number(hour.value), daysAhead: Number(days.value), weekdaysOnly: weekdays.checked,
    });
    if (!message) {
      toast("Alerts saved.");
      render(root);
    }
    return message;
  });
}
