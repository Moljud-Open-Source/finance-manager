# Moljud Financeiro

Gestão financeira de empresa (ou de um grupo de empresas, uma por CNPJ): contas a pagar e a receber com aprovação, pagamento em lote, conciliação bancária por extrato OFX, fluxo de caixa realizado e previsto, DRE, centros de custo com rateio e histórico de tudo o que foi feito.

Este sistema **não guarda usuários, senhas nem sessões**. Tudo isso vem do [Chancela](https://github.com/NEWMOLJUD/Chancela), o cadastro de usuários da organização: a pessoa entra no Chancela e já está dentro do Moljud Financeiro. A cada requisição o sistema pergunta ao Chancela quem é a pessoa, então sair de lá, ser desativado ou mudar de papel vale na hora.

## Quem pode o quê: a prop `role` e as flags `finance.*`

Segue o [schema dos usuários internos da Moljud](https://github.com/NEWMOLJUD/Especificacacao-de-schema-do-usuario-interno-moljud). Do Chancela, este sistema lê só a prop `role` e as três flags dele:

| No Chancela | O que a pessoa faz aqui |
|---|---|
| `role` = `administrador` | Tudo, sem precisar de flag (as flags são ignoradas). Só ele: cadastros (empresas, contas bancárias, categorias, centros de custo), excluir contas, fechar o período, avisos por e-mail e dados de exemplo |
| `finance.readAll` | Entra e vê tudo |
| `finance.editAll` | Lança contas a pagar e a receber (também por planilha), cadastra clientes e fornecedores, dá baixa em contas aprovadas, anexa arquivos (e remove os que anexou), registra transferências e concilia extratos. Inclui `finance.readAll` |
| `finance.approve` | Aprova contas a pagar, cancela e reativa contas, estorna pagamentos, exclui transferências e define o orçamento. Inclui `finance.readAll` |
| `role` = `funcionario` ou `visitante` sem nenhuma dessas flags | Não entra. A página inicial explica o motivo |
| `role` ausente ou outro valor (inclusive o antigo `aprovador`) | Não entra. A página inicial explica o motivo |

- `funcionario` e `visitante` só fazem o que as flags dão; aqui os dois são iguais.
- Uma flag só vale com o valor verdadeiro (booleano `true`). Ausente, falsa, o texto `"true"` ou o número 1 não dão nada. Flags de outros sistemas (`plataform.*`, `tasks.*`...) não valem aqui.
- `finance.editAll` e `finance.approve` são separadas de propósito: quem lança não aprova o próprio lançamento. Nenhuma inclui a outra. Uma conta a pagar lançada por quem não tem `finance.approve` fica "Aguardando aprovação".
- Precisam das duas (`finance.editAll` e `finance.approve`): alterar uma conta já paga, lançar ou importar uma conta a pagar já paga e remover um anexo de outra pessoa.
- Quem decide é o servidor; a tela só esconde os botões que a pessoa não pode usar.

O e-mail identifica a pessoa, e fica registrado em cada lançamento quem criou e quem alterou por último.

**Migração dos perfis antigos** (no Chancela): `aprovador` vira `funcionario` com `finance.editAll` e `finance.approve`; `funcionario` continua `funcionario`, com `finance.editAll`; `visitante` continua `visitante`, com `finance.readAll`; `administrador` não precisa de flag. Enquanto isso não for feito, quem não for administrador fica de fora.

## Como configurar

As variáveis são as mesmas do Moljud Control, mas **a credencial é outra**: cada sistema é um app próprio no Chancela.

1. **No Chancela, em Esquema**, importe o `chancela-schema.json` do schema dos usuários internos da Moljud (ele traz `role` e as flags). Depois, **em Apps → Criar app**, dê o nome "Moljud Financeiro" e copie a credencial (`chk_…`), que aparece uma única vez. Depois, no app:
   - em *Permissões por prop*, marque **Ler** em `role`, `finance.readAll`, `finance.editAll` e `finance.approve`, e em nenhuma outra prop (não marque Escrever);
   - em *Sites deste app*, escreva o endereço deste sistema, como `https://financeiro.suaempresa.com`;
   - marque **Permitir tokens de API pessoais**, se alguém for usar o modo API.
2. **No painel da Cloudflare** (Workers & Pages → o Worker → Settings → Variables and Secrets → Add, tipo **Secret**), crie:
   - `CHANCELA_URL`: o endereço do Chancela;
   - `CHANCELA_API_KEY`: a credencial do passo 1;
   - `PUBLIC_ORIGIN` (opcional): o endereço que as pessoas abrem no navegador, só quando ele apenas encaminha para o Worker;
   - `RESEND_API_KEY` (opcional): a chave do [Resend](https://resend.com), só para os avisos de vencimento por e-mail (veja abaixo).

Enquanto algo estiver faltando, a página inicial mostra estes passos e diz o que falta.

## Como funciona

- **Empresas**: cada CNPJ. No topo da tela escolhe-se uma empresa ou "Todas as empresas" (visão consolidada).
- **Contas bancárias**: de cada empresa, com saldo inicial numa data. O saldo de hoje é o saldo inicial mais o que foi pago e recebido por ela, mais e menos as transferências.
- **Categorias**: o plano de contas. Já vem com um plano pronto; cada categoria pertence a uma linha do DRE.
- **Contas a pagar e a receber**: com fornecedor ou cliente, categoria, competência (o mês em que entra no DRE), vencimento, documento, observações e rateio por centros de custo (precisa somar 100%). Podem ser parceladas (o valor é dividido) ou repetidas todo mês (recorrentes).
- **Aprovação**: uma conta a pagar lançada por quem não tem `finance.approve` fica "Aguardando aprovação" e não pode ser paga antes. Se alguém sem `finance.approve` altera uma conta aprovada, ela volta para aprovação. Contas lançadas por quem tem `finance.approve` e por administradores já nascem aprovadas.
- **Baixa**: pagar ou receber uma conta (ou várias de uma vez, da mesma empresa) informando a data e a conta bancária. Uma conta sozinha pode ser paga com **juros e multa** ou com **desconto**: no DRE eles aparecem em despesas e receitas financeiras ("Juros e multas pagos", "Descontos obtidos", "Juros e multas recebidos", "Descontos concedidos"), e a categoria da conta fica só com o valor dela.
- **Pagamento parcial**: pagar só uma parte de uma conta. A parte paga fica na conta e o saldo vira uma nova conta em aberto, com o mesmo vencimento, fornecedor, categoria, aprovação e rateio. Estornar o pagamento junta as duas de novo (se o saldo já tiver sido pago, estorne-o primeiro).
- **Código do boleto**: colando a linha digitável no formulário, o valor e o vencimento são preenchidos sozinhos, e os dígitos de verificação são conferidos (pega erro de digitação). Vale para boletos bancários (47 números) e contas de consumo e impostos (48 números; nesses só o valor). O código fica na conta, com um botão para copiar na hora de pagar no banco.
- **Anexos**: boleto, nota fiscal, comprovante, XML, foto, até 5 MB cada e 20 por conta, guardados no próprio banco de dados do sistema (não precisa configurar nada na Cloudflare). Fotos grandes são reduzidas antes de enviar. PDFs e imagens abrem no navegador; os outros arquivos são baixados. Quem anexou, quem tem `finance.editAll` e `finance.approve` e os administradores podem remover.
- **Importar planilha**: em Contas a pagar ou a receber, "Importar planilha" lê um arquivo CSV (no Excel: Arquivo › Salvar como › CSV). O sistema adivinha qual coluna é qual pelo título, mostra uma prévia e aponta linhas com problema. Importa tudo ou nada. Fornecedores e clientes novos são cadastrados; categorias precisam existir (o nome é comparado sem acentos e maiúsculas), ou escolhe-se uma categoria padrão. Há uma planilha modelo para baixar.
- **Conciliação bancária**: importa o extrato OFX de uma conta bancária. Movimentações já importadas são ignoradas. Para cada linha o sistema sugere as contas de mesmo valor e data próxima; dá para conciliar com uma conta (que é baixada com a data e o valor do extrato), lançar uma despesa ou receita a partir da linha, marcar como transferência ou ignorar.
- **Fluxo de caixa**: por dia ou por mês. Realizado = o que foi pago e recebido; previsto = o que está em aberto, no vencimento (as vencidas contam hoje).
- **DRE**: por ano, mês a mês, em regime de competência ou de caixa, com o detalhe por categoria e filtro por centro de custo. Investimentos, distribuição de lucros e aportes ficam fora do resultado.
- **Inadimplência**: quem deve, quanto e há quanto tempo, por cliente, em faixas (1 a 30, 31 a 60, 61 a 90 e mais de 90 dias), e quanto do total em aberto está vencido. A outra aba mostra as contas a pagar atrasadas. Clicar num cliente abre as contas vencidas dele.
- **Orçamento**: quanto cada categoria deve faturar ou gastar por mês, por empresa, comparado com o realizado (pela competência, como no DRE). Dá para repetir o valor de janeiro no ano todo ou partir do realizado do ano anterior. Para editar, escolha uma empresa no topo.
- **Fechamento do mês**: em Cadastros › Empresas, um administrador informa "Período fechado até". A partir daí nada com data até esse dia pode ser criado, alterado, pago, estornado, cancelado ou excluído naquela empresa (vencimento, descrição e observações de uma conta antiga ainda podem mudar, e ela pode ser paga numa data depois do fechamento). Apagar a data reabre. Fechar e reabrir ficam no histórico.
- **Avisos por e-mail**: uma vez por dia, no horário escolhido (de Brasília), o sistema manda um e-mail com as contas a pagar vencidas e que vencem hoje, as que aguardam aprovação, o que vence nos próximos dias e o que está a receber em atraso, de todas as empresas. Até 10 contas por grupo, com o total de cada um e um botão para abrir o sistema. Um dia sem nada a avisar não manda e-mail. Um administrador liga, escolhe o remetente, os destinatários (até 20), o horário, quantos dias à frente e se manda só em dias úteis, vê uma prévia do e-mail de hoje e pode enviar um teste. O envio é pelo Resend; veja "Configurar o e-mail".
- **Histórico**: cada criação, edição, aprovação, pagamento, estorno, cancelamento e conciliação fica registrada com quem fez e quando.
- Valores são guardados em centavos, como números inteiros, para as somas nunca saírem erradas.

**Dados de exemplo**: no Painel, um administrador pode carregar dados de exemplo (duas empresas fictícias com contas bancárias, clientes, fornecedores, centros de custo, cinco meses de contas, transferências e um extrato para conciliar) e depois removê-los com um botão. Tudo o que é de exemplo tem "demo" no código interno, então a remoção não toca nos dados reais.

Os lançamentos do sistema antigo (receitas e despesas) foram trazidos como contas da "Empresa principal", pagas pela conta "Caixa" quando estavam pagas. Renomeie a empresa e a conta em Cadastros.

## Configurar o e-mail (Resend)

1. Crie uma conta em [resend.com](https://resend.com). Em **Domains**, adicione o domínio da empresa (por exemplo `moljud.com.br`) e crie no DNS os registros que o Resend mostrar. Quando ele marcar o domínio como verificado, qualquer endereço desse domínio pode ser o remetente, como `Moljud Financeiro <financeiro@moljud.com.br>`.
2. Em **API Keys**, crie uma chave com permissão "Sending access". Ela aparece uma vez só.
3. No painel da Cloudflare (Workers & Pages → o Worker → Settings → Variables and Secrets → Add, tipo **Secret**), crie `RESEND_API_KEY` com a chave. Quem publica por `npm run deploy` pode usar `npm run secret set RESEND_API_KEY`.
4. No sistema, em **Avisos por e-mail**, clique em Configurar, ligue os avisos, preencha remetente e destinatários e use "Enviar teste agora".

Antes de verificar um domínio, o Resend só aceita o remetente `onboarding@resend.dev`, e só entrega para o e-mail da própria conta do Resend: serve para testar, não para a equipe. Se o envio falhar, o motivo aparece na tela (no teste) e no histórico (no envio automático).

## Modo API

Com um token de API pessoal criado no Chancela (`cht_…`), enviado em `Authorization: Bearer <token>`. As principais rotas:

- `GET /api/bootstrap`: os cadastros;
- `GET /api/titles?kind=pagar&status=abertos&from=AAAA-MM-DD&to=AAAA-MM-DD`: as contas (`status`: `abertos`, `vencidos`, `aguardando`, `aprovados`, `pagos`, `cancelados`, `todos`);
- `POST /api/titles`, `PUT /api/titles/:id`, `POST /api/titles/approve`, `POST /api/titles/pay` (com `principalCents`, `interestCents` e `discountCents` para uma conta só), `POST /api/titles/unpay`, `POST /api/titles/cancel`, `DELETE /api/titles/:id`, `POST /api/titles/import`;
- `GET` e `POST /api/titles/:id/attachments` (o corpo é o próprio arquivo, com `?name=`), `GET` e `DELETE /api/attachments/:id`;
- `GET /api/dashboard`, `GET /api/cashflow`, `GET /api/dre`, `GET /api/cost-center-report`, `GET /api/aging`, `GET` e `PUT /api/budget`, `PUT /api/companies/:id/closing`, `GET` e `PUT /api/email-settings`, `GET /api/email-settings/preview`, `POST /api/email-settings/test`, `GET /api/audit`.

O corpo de uma conta: `{ "kind": "pagar", "companyId": "co_principal", "categoryId": "cat_aluguel", "description": "Aluguel", "amountCents": 250000, "issueDate": "2026-03-01", "dueDate": "2026-03-05" }`.

## Limites

- Se o Chancela estiver fora do ar, ninguém entra aqui.
- Não há integração direta com bancos, DDA ou Pix: o extrato entra por arquivo OFX e os pagamentos são feitos no banco (o código do boleto é lido e copiado daqui).
- Não emite boletos nem notas fiscais.
- O aviso por e-mail é um só por dia, para a mesma lista de pessoas, com todas as empresas juntas. O plano gratuito do Resend envia até 100 e-mails por dia e 3.000 por mês (cada destinatário conta como um).
- A importação lê CSV, não o arquivo .xlsx do Excel direto (salve como CSV antes).
- Anexos: até 5 MB cada. Eles ocupam o espaço do banco de dados do sistema; no plano gratuito da Cloudflare são 5 GB no total, o que dá para muitos milhares de PDFs.
- Excluir uma conta é definitivo (fica só a linha no histórico). Prefira cancelar.

## Onde está cada coisa

`main.ts` registra as rotas. `chancela.ts` é o único arquivo que fala com o Chancela. `auth.ts` descobre quem faz cada requisição e o que pode fazer. `db.ts` é o esquema do banco e o plano de categorias inicial. `registry.ts` são os cadastros, `titles.ts` as contas a pagar e a receber (pagamento parcial, juros e desconto), `attachments.ts` os anexos, `import.ts` a importação de planilha, `closing.ts` o fechamento do mês, `reconcile.ts` a conciliação, `reports.ts` o painel, o fluxo de caixa, o DRE, os centros de custo e as transferências, `planning.ts` a inadimplência e o orçamento, `email.ts` o aviso diário por e-mail. `pages.ts` serve as páginas, e `/` é também a entrada. `public/assets/` tem as telas: `app.js` é o menu e cada `v-*.js` é uma tela; `boleto.js` lê a linha digitável.
