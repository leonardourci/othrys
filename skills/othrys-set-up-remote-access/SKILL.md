---
name: othrys-set-up-remote-access
description: Set up or repair private remote access to Othrys when the owner asks for their Othrys link, wants to connect a phone, or the app cannot reach Othrys.
user-invocable: true
metadata:
  internal: true
---

# Set up remote access

Follow [Remote access](https://github.com/leonardourci/othrys/blob/main/docs/remote-access.md) for the prerequisites, access boundary and app installation. Run on the computer serving the owner's Othrys home. Never print auth keys, tokens or page HTML containing the local token, and never use Tailscale Funnel.

1. Read `server.json` in the selected `OTHRYS_HOME` (default `~/.othrys`) for the listening port and confirm that its loopback URL answers with Othrys. If the server is stopped or the file is stale, use `othrys-set-up` before continuing. Do not assume the default port.
2. Run `othrys setup remote`: it reads Tailscale itself and returns the MagicDNS name, whether Serve reaches Othrys at the root, whether Funnel is on, whether the name is in `allowedHosts` and, once all of them hold, the verified `link`. Steps 2 and 3 below explain each state; when `link` is present, reply with it. Run `tailscale status`. If Tailscale is missing, ask the owner to install it on this computer. If signed out, ask the owner to sign in to the intended tailnet and link to [Tailscale sign-in](https://login.tailscale.com/). Read the full MagicDNS name from `tailscale status --json` (`Self.DNSName`, without its trailing dot). If no name is available, ask the owner to enable MagicDNS in the [DNS admin console](https://login.tailscale.com/admin/dns) before continuing.
3. Inspect `tailscale serve status --json`. If port 443 is enabled in `AllowFunnel` for this hostname, ask the owner to disable public access on that listener before proceeding. If the private HTTPS root already proxies to the confirmed loopback port, keep it. If the root is free, run `tailscale serve --bg <port>` with that port. If the root points elsewhere, describe the existing target and ask the owner before replacing it. Keep other routes. If Serve reports a missing prerequisite, ask the owner to enable the named setting in the [DNS admin console](https://login.tailscale.com/admin/dns), then recheck after confirmation.
4. Use `othrys-change-settings` to add the observed MagicDNS name to `allowedHosts` in this home's `settings.json`, preserving the existing names, and confirm Othrys applied it. Skip the edit when the name is already effective.
5. Recheck `tailscale serve status --json` before sharing the address. Confirm that Funnel is disabled for this listener and that the HTTPS root still targets the selected loopback port. If another route on the listener would intercept Othrys asset or WebSocket requests, report the conflicting route to the owner. Request the root at the observed hostname with certificate validation enabled, redirects disabled and a bounded timeout. Require a successful response and a nonempty set of Othrys build asset paths that matches the local page. Compare the paths without printing either body.
6. Reply with the verified HTTPS link. For a phone, say: “Install Tailscale and sign in to the same tailnet.” If verification failed, report the exact remaining step instead of claiming the link works.
