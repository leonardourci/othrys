---
name: othrys-set-up
description: Use when Othrys reports missing setup or the owner asks how to configure it.
user-invocable: true
metadata:
  internal: true
---

# Othrys setup

Start with `othrys agents` to see what this computer has and what each account needs. When the owner asks to connect an available ACP agent, run `othrys setup agent <id> connect` against the running server. It checks the protocol and registers the account without a model turn or a sign-in claim. Unknown sign-in does not prevent use and has no status label on the page. If the first message is refused for sign-in, its error names the catalog’s sign-in command. Repeating Connect is safe. Use the listed Install or Sign in action when needed; `--account <name>` selects an existing account for those two actions. ACP follow-ups wait until the turn ends; resume and usage depend on what the agent supports. Its protection of other Titans' files relies on following the instructions, and it cannot run the restricted routine helper. Keep the Titans' own account lists intact; see [Agent discovery and connection](../../docs/othrys.md).

`othrys setup check --titan <id>` lists missing setup and exits nonzero while anything is missing. Configure Titans, projects, dispatch and each Titan's folders and accounts in `settings.json` with `othrys-change-settings`. When the owner has more than one login, such as a work one and a personal one, ask which folders belong to each and give each its own Titan with those `folders` and `accounts`; a Titan without `accounts` may use every login. Ask the owner to sign in when a harness or account needs login. A `quota-axi` row is an offer to install or update it, not a fault: run `othrys setup quota-axi` when the owner agrees.

`othrys setup --preview` inspects the login service. `othrys setup hooks --preview` and `othrys setup skills --preview` inspect hook and skill installation. Setup writes user-wide configuration, even under a custom `OTHRYS_HOME`; keep the selected home and follow the owner's authority before applying it.

A foreground `othrys serve` runs the app without installing a service. Use Ctrl+C to stop it. For trials, select a temporary home and a unique portless name, or use `--port 0`.

For a Mac app installation, use the bundled `othrys` command. Keep the existing service when the app attaches to a dev installation; see [App shells](../../docs/shells.md) for installation, background lifetime and isolated trials. Tailscale is optional; use `othrys-set-up-remote-access` when remote access is wanted.
