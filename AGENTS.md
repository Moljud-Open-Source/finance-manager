# Finance Manager

This project is built with Redoma. Its rules for agents are in `redoma/AGENTS.md`: read and follow them before doing anything. The rules below are Finance Manager's and come on top of them.

## The project

- Everything is in English: code, comments, interface, messages, e-mails and documentation. Brazilian formats stay (money in reais, dates as dd/mm/yyyy, Brasília time), and so do Brazilian terms that have no English equivalent (CNPJ, CPF, boleto, Pix, DRE in parentheses).
- The documentation is the root `README.md`. `docs/chancela-schema.json` is the definition of the props this app reads from Chancela; keep it in step with `sandbox/chancela.ts`.
- Users, sign-in and permissions come from [Chancela](https://github.com/Moljud-Open-Source/Chancela). `sandbox/chancela.ts` is the only file that talks to it.

## The brand lives in `sandbox/public/label/`

- `label.json`, `theme.css`, `logo.svg`, `logo-dark.svg` and `favicon.svg` are the brand. Code reads them through `sandbox/label.ts`; never write a brand name, color or logo anywhere else.
- In this repository the folder holds Moljud's brand, which is not under the MIT license (`LICENSE-BRAND.md`): never copy it into code, docs or anything outside that folder.
- Tests must pass with any brand: read the name from `LABEL` instead of writing it.

## Never commit secrets or personal data

No passwords, keys, tokens, CPFs or real CNPJs, in code, tests or example data. Example data (`sandbox/demo.ts`) and tests use made-up companies, people and numbers.
