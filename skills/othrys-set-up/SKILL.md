---
name: othrys-set-up
description: Use when Othrys reports missing setup or the owner asks how to configure it.
user-invocable: true
metadata:
  internal: true
---

# Othrys setup

`othrys setup check --titan <id>` lists missing setup and exits nonzero while anything is missing. Configure Titans, columns and dispatch in `settings.json` with `othrys-change-settings`. Ask the owner to sign in when a harness or account needs login.

`othrys setup --preview` inspects the login service. `othrys setup hooks --preview` and `othrys setup skills --preview` inspect hook and skill installation. Setup writes user-wide configuration, even under a custom `OTHRYS_HOME`; keep the selected home and follow the owner's authority before applying it.

A foreground `othrys serve` runs the app without installing a service. Use Ctrl+C to stop it. For trials, select a temporary home and a unique portless name, or use `--port 0`.

For a Mac app installation, use the bundled `othrys` command and the setup screen (Othrys → Set up Othrys). Keep the existing service when the app attaches to a dev installation; see [App shells](../../docs/shells.md) for installation, background lifetime and isolated trials. Tailscale is optional; use `othrys-set-up-remote-access` when remote access is wanted.
