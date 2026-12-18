// Due-date alerts by e-mail: once a day, at the chosen hour, an e-mail with what is
// late, due today, waiting for approval and due in the next days. Sent through
// Resend. Only administrators see and change it.

import { fill, h, icon, toast } from "/assets/ui.js";
import { call, can, card, empty, field, formDialog, row, submit, toolbar } from "/assets/shared.js";

export async function render(root) {
  if (!can("admin")) return fill(root, empty("Só administradores configuram os avisos por e-mail."));
  const settings = await call("GET", "/api/email-settings");
  if (!settings) return fill(root, empty("Não foi possível carregar os avisos."));
  const preview = await call("GET", "/api/email-settings/preview");

  const testing = h("button", { class: "btn sm", type: "button", disabled: !settings.sender || settings.recipients.length === 0, onclick: () => test(testing) },
    icon("mail"), "Enviar teste agora");
  const status = settings.enabled
    ? `Ligado: todo ${settings.weekdaysOnly ? "dia útil" : "dia"} às ${settings.hour}h (horário de Brasília), com o que vence até ${settings.daysAhead} dia(s) à frente.`
    : "Desligado: nenhum e-mail é enviado.";

  fill(root,
    toolbar(h("span", { class: "grow" }), testing,
      h("button", { class: "btn primary", type: "button", onclick: () => edit(settings, root) }, icon("edit"), "Configurar")),
    settings.keyConfigured ? null : h("section", { class: "card warn-card" },
      h("h3", null, "Falta a chave do Resend"),
      h("p", { class: "note" }, "Para enviar e-mails, crie uma chave de API em resend.com (API Keys) e salve-a no segredo RESEND_API_KEY: "
        + "no painel da Cloudflare, Workers & Pages → este Worker → Settings → Variables and Secrets → Add, tipo Secret.")),
    card(
      h("h3", null, "Situação"),
      h("p", { class: "note" }, status),
      h("p", { class: "note" }, h("b", null, "Remetente: "), settings.sender || "—"),
      h("p", { class: "note" }, h("b", null, "Destinatários: "), settings.recipients.length ? settings.recipients.join(", ") : "—"),
      h("p", { class: "note muted" }, settings.lastResult ? `Último envio automático: ${settings.lastResult}` : "Nenhum envio automático ainda.")),
    card(
      h("h3", null, "Como fica o e-mail de hoje"),
      preview ? h("pre", { class: "mail-preview" }, `Assunto: ${preview.subject}\n\n${preview.text}`) : empty("Não foi possível montar a prévia.")),
    h("p", { class: "note muted" },
      "O remetente precisa ser de um domínio verificado no Resend (Domains). Enquanto não houver um, use onboarding@resend.dev: "
      + "nesse caso o Resend só entrega para o e-mail da própria conta do Resend."));
}

async function test(button) {
  button.disabled = true;
  const result = await call("POST", "/api/email-settings/test");
  button.disabled = false;
  if (result) toast(result.message);
}

function edit(settings, root) {
  const enabled = h("input", { type: "checkbox", checked: settings.enabled });
  const sender = h("input", { value: settings.sender, maxLength: 200, placeholder: "Moljud Financeiro <financeiro@suaempresa.com.br>" });
  const recipients = h("textarea", { rows: 3, maxLength: 2000, placeholder: "um e-mail por linha" });
  recipients.value = settings.recipients.join("\n");
  const hour = h("select", null, Array.from({ length: 24 }, (_, value) => h("option", { value: String(value), selected: value === settings.hour }, `${String(value).padStart(2, "0")}:00`)));
  const days = h("select", null, [0, 1, 2, 3, 5, 7, 10, 15].map((value) =>
    h("option", { value: String(value), selected: value === settings.daysAhead }, value === 0 ? "Só vencidas e de hoje" : value === 1 ? "Até amanhã" : `Próximos ${value} dias`)));
  const weekdays = h("input", { type: "checkbox", checked: settings.weekdaysOnly });

  formDialog("Avisos por e-mail", [
    h("label", { class: "check" }, enabled, " Enviar o aviso de vencimentos todos os dias"),
    field("Remetente", sender, "Um endereço de um domínio verificado no Resend. Pode ter nome: Financeiro <financeiro@suaempresa.com.br>."),
    field("Destinatários", recipients, "Até 20 e-mails, separados por linha, vírgula ou espaço."),
    row(field("Horário (Brasília)", hour), field("Avisar o que vence", days)),
    h("label", { class: "check" }, weekdays, " Só em dias úteis (segunda a sexta)"),
  ], async () => {
    const message = await submit("PUT", "/api/email-settings", {
      enabled: enabled.checked, sender: sender.value, recipients: recipients.value,
      hour: Number(hour.value), daysAhead: Number(days.value), weekdaysOnly: weekdays.checked,
    });
    if (!message) {
      toast("Avisos salvos.");
      render(root);
    }
    return message;
  });
}
