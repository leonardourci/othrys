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
2. Run `tailscale status` and `tailscale serve status`. If Tailscale is missing or signed out, ask the owner to install Tailscale on this computer and sign in to the intended tailnet; link [Tailscale sign-in](https://login.tailscale.com/) and report the observed blocker. Read this computer's full MagicDNS name from `tailscale status --json` (`Self.DNSName`, without its trailing dot); never invent a hostname.
3. If Othrys is not already served, run `tailscale serve --bg <port>` with the confirmed listening port. Preserve existing Serve routes; if another app owns the HTTPS root, ask the owner how to resolve that conflict before replacing it. If Serve reports missing MagicDNS or HTTPS certificates, ask the owner exactly which prerequisite to enable in the [DNS admin console](https://login.tailscale.com/admin/dns), following the remote-access guide, then wait for confirmation and retry. Do not guess whether an admin-console step or sign-in succeeded.
4. Use `othrys-change-settings` to add the observed MagicDNS name to `allowedHosts` in this home's `settings.json`, preserving the existing names, and confirm Othrys applied it. Skip the edit when the name is already effective.
5. Recheck `tailscale serve status` for the route to this machine's confirmed loopback port. Request `https://<computer>.<tailnet>.ts.net/` with certificate validation enabled and a bounded timeout. Confirm a successful Othrys page response and compare its build assets with the local page without printing either body. A redirect, certificate error, refused host or another app's page is a blocker to report, not a working link.
6. Reply with the verified HTTPS link. For a phone, say: “Install Tailscale and sign in to the same tailnet.” If verification failed, report the exact remaining step instead of claiming the link works.
