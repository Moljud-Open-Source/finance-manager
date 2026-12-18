# Security

## Reporting a problem

Please do not open a public issue for a vulnerability. Report it privately through GitHub (**Security** → **Report a vulnerability**) in [Finance Manager's repository](https://github.com/Moljud-Open-Source/finance-manager). If the problem is in *your organization's* installation (a leaked key, a wrong permission), talk to its administrators instead.

## How Finance Manager protects an installation

- **No accounts of its own.** Users, sign-in and sessions live in [Chancela](https://github.com/Moljud-Open-Source/Chancela). On every request Finance Manager asks Chancela who the person is and reads only `role` and its own `finance.*` flags, so signing out, deactivating or demoting someone there takes effect at once.
- **Sign-in codes are tied to the browser that asked for them**: a code from Chancela is traded only when it comes back with the random state saved in a short-lived cookie, so nobody can hand someone a link that signs them in to another account.
- **The server decides.** Every API route checks the permission it needs; the screen only hides buttons. Whoever registers a bill to pay does not approve it unless they also hold `finance.approve`.
- **Changes from other sites are refused**: requests that change data must come from the app's own origin. Pages carry a strict Content-Security-Policy (no inline or third-party scripts), cannot be framed and are not indexed.
- **Text from people is never put on a page as HTML**, neither on the screens nor in the e-mails.
- **Attachments** are served with `nosniff`; only PDFs and images open in the browser, and a file whose content does not match its type is only downloaded.
- **Secrets** (`CHANCELA_API_KEY`, `RESEND_API_KEY`) are read only by the code that needs them and never sent to the browser or written to the history.
- **The history** records every change, with who and when.

## What is your responsibility

- **Whoever controls the Cloudflare account controls Finance Manager**: they can change its settings and read its database. Protect that account with two-factor authentication.
- **Whoever administers Chancela decides who gets in here.** Grant `admin` and `finance.approve` sparingly.
- **Back up what matters.** Deleting a bill is final; prefer canceling. Finance Manager keeps no backup of its own.
