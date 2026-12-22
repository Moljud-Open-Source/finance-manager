# Finance Manager

This project is built with Redoma. Its rules for agents are in `redoma/AGENTS.md`: read and follow them before doing anything. The rules below are Finance Manager's and come on top of them.

## The project

- Everything is in English: code, comments, interface, messages, e-mails and documentation. Brazilian formats stay (money in reais, dates as dd/mm/yyyy, Brasília time), and so do Brazilian terms that have no English equivalent (CNPJ, CPF, boleto, Pix, DRE in parentheses).
- The documentation is the root `README.md`. The props this app keeps in Chancela (`readAll`, `writeAll`) are defined by `SCHEMA` in `sandbox/chancela.ts`, which the app sends to Chancela itself; there is no separate schema file.
- Permissions follow the [Moljud Auth Standard](https://github.com/Moljud-Open-Source/Moljud-Auth-Specs): an administrator or the root of Chancela and `writeAll` do everything, `readAll` only reads, nothing else exists. Do not add a role, a prefixed prop or an operation only for administrators.
- Users, sign-in and permissions come from [Chancela](https://github.com/Moljud-Open-Source/Chancela). `sandbox/chancela.ts` is the only file that talks to it.

## The brand lives in `sandbox/public/label/`

- `label.json`, `theme.css`, `logo.svg`, `logo-dark.svg` and `favicon.svg` are the brand. Code reads them through `sandbox/label.ts`; never write a brand name, color or logo anywhere else.
- In this repository the folder holds Moljud's brand, which is not under the MIT license (`LICENSE-BRAND.md`): never copy it into code, docs or anything outside that folder.
- Tests must pass with any brand: read the name from `LABEL` instead of writing it.

## Updates

Organizations copy Finance Manager, put their brand in the label folder and publish it. The scripts in `sync/` bring new versions to those copies; each one lists everything its update writes, and `sync/sources.ts` says where it downloads from.

- `node sync/finance-manager.ts` updates Finance Manager. It never overwrites the label folder or `sync/`, and it overwrites everything else that comes from Finance Manager, this file included, unless the path is in the script's `never` list.
- `node sync/redoma.ts` updates only the Redoma engine (`redoma/` and `deps/`).
- `sync/` belongs to each copy: an update never overwrites it.
- Never run either script. They are the user's call.

## Never commit secrets or personal data

No passwords, keys, tokens, CPFs or real CNPJs, in code, tests or example data. Example data (`sandbox/demo.ts`) and tests use made-up companies, people and numbers.
