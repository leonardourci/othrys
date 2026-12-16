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
2. Run `othrys setup remote --json`. If `remote.tailscale` is `missing`, ask the owner to make the Tailscale CLI available on PATH. For `unknown`, stop and report that Othrys could not read Tailscale status. For `not-running`, ask the owner to start Tailscale and [sign in](https://login.tailscale.com/) to the intended tailnet. For `no-name`, ask the owner to enable MagicDNS in the [DNS admin console](https://login.tailscale.com/admin/dns). Continue only when `remote.tailscale` is `ready`. Use `remote.name` as the MagicDNS name. If `remote.link` is present, go to step 5.
3. If `remote.funnel` is true, ask the owner to disable public access on port 443, then repeat step 2 to read the current route before making changes. If `remote.route` is `unknown`, stop and report the failed Serve read. Keep an `othrys` route. For `free`, run `tailscale serve --bg <port>` with the confirmed port. For `elsewhere`, inspect `tailscale serve status --json` to describe the existing target and ask the owner before replacing it. Preserve other routes. If Serve reports a missing prerequisite, ask the owner to enable the named setting in the [DNS admin console](https://login.tailscale.com/admin/dns), then recheck after confirmation.
4. Use `othrys-change-settings` to add the observed MagicDNS name to `allowedHosts` in this home's `settings.json`, preserving the existing names, and confirm Othrys applied it. Skip the edit when the name is already effective.
5. Run `othrys setup remote --json` again before sharing the link. Use only the latest `remote.link`. If absent, report the `remote-access` issue from `othrys setup check` or, if there is no such row, the latest `remote.tailscale` and `remote.route` values, then stop. Inspect `tailscale serve status --json` for other routes that intercept asset or WebSocket requests. If the read fails or a route conflicts, report it and stop. Request `remote.link` with certificate validation enabled, redirects disabled and a bounded timeout. Require a successful response and a nonempty set of Othrys build asset paths that matches the local page. Compare the paths without printing either body.
6. Reply with the verified HTTPS link. For a phone, say: “Install Tailscale and sign in to the same tailnet.” If verification failed, report the exact remaining step instead of claiming the link works.
