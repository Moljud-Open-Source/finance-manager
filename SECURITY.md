# Security

## Reporting a problem

Please do not open a public issue for a vulnerability. Report it privately through GitHub (**Security** → **Report a vulnerability**) in [Finance Manager's repository](https://github.com/Moljud-Open-Source/finance-manager). If the problem is in *your organization's* installation (a leaked key, a wrong permission), talk to its administrators instead.

## How Finance Manager protects an installation

- **No accounts of its own.** Users, sign-in and sessions live in [Chancela](https://github.com/Moljud-Open-Source/Chancela). On every request Finance Manager asks Chancela who the person is and reads only whether they are an administrator there and its own two props, `readAll` and `writeAll`, so signing out, deactivating or demoting someone there takes effect at once.
- **Sign-in codes are tied to the browser that asked for them**: a code from Chancela is traded only when it comes back with the random state saved in a short-lived cookie, so nobody can hand someone a link that signs them in to another account.
- **The server decides.** Every API route checks the permission it needs; the screen only hides buttons.
- **Changes from other sites are refused**: requests that change data must come from the app's own origin. Pages carry a strict Content-Security-Policy (no inline or third-party scripts), cannot be framed and are not indexed.
- **Text from people is never put on a page as HTML**, neither on the screens nor in the e-mails.
- **Attachments** are served with `nosniff`; only PDFs and images open in the browser, and a file whose content does not match its type is only downloaded.
- **Secrets** (`CHANCELA_API_KEY`, `RESEND_API_KEY`) are read only by the code that needs them and never sent to the browser or written to the history.
- **Keys typed in the app** (CFO agent › Keys) are kept encrypted (AES-GCM) with a key derived from `CHANCELA_API_KEY`, which the database does not hold. No route returns them, and the history records that a key changed, never its value. Whoever controls the Cloudflare account has both the database and that secret, and so can still recover them.
- **The integration routes** (`/api/integration/…`) take the same sign-in as every other route: a personal Chancela token of a user with `writeAll`. Whoever holds that token can do everything `writeAll` does, so keep it as a secret of the platform that calls and revoke it in Chancela if it leaks.
- **The CFO agent sends data out only when asked**, or once a day when someone with `writeAll` turns on the briefing by e-mail: a briefing sends the balances, the income statement and the open bills (descriptions, names and amounts) to Anthropic, with the context written for the agent.
- **The history** records every change, with who and when.

## What is your responsibility

- **Whoever controls the Cloudflare account controls Finance Manager**: they can change its settings and read its database. Protect that account with two-factor authentication.
- **Whoever administers Chancela decides who gets in here.** Make people administrators of Chancela, and grant `writeAll`, sparingly.
- **Back up what matters.** Deleting a bill is final; prefer canceling. Finance Manager keeps no backup of its own.
