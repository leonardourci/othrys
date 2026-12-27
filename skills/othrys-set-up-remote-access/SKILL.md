---
name: othrys-set-up-remote-access
description: Set up or repair private remote access to Othrys when the owner asks for their Othrys link, wants to connect a phone, or the app cannot reach Othrys.
user-invocable: true
metadata:
  internal: true
---

# Set up remote access

Follow [Remote access](https://github.com/leonardourci/othrys/blob/main/docs/remote-access.md) for the prerequisites, access boundary and app installation. Run on the computer serving the owner's Othrys home. Never print auth keys, tokens or page HTML containing the local token, and never use Tailscale Funnel.

1. Run `othrys setup remote --fix --json` on the computer that serves the owner's Othrys home. It serves Othrys on the computer's Tailscale name when port 443 is free, adds that name to the allowed host names and answers with the current state. It changes nothing that already works, no other route and never Funnel. If it says that Othrys is not running, use `othrys-set-up` first.
2. If the answer has a `problem`, tell the owner its `missing` text and what `fix` says, with the `page` link when there is one: these steps need the owner, such as a sign-in, a setting in the Tailscale admin console or a route another program uses. Ask before you replace another program's route. Run the command again once the owner is done.
3. Open `remote.link` before you share it, with certificate checks on, redirects off and a short time limit, and make sure Othrys answers. Never print the page: it holds the local token.
4. Reply with that link. For a phone, say: “Install Tailscale and sign in to the same tailnet.” If the link did not open, report the exact remaining step instead of claiming that it works.

`othrys setup remote` without `--fix` only reads. A setup made by hand with `tailscale serve` and `allowedHosts` keeps working and reports the same link.
