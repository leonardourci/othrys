<h1 align="center">Othrys</h1>

<p align="center">Othrys is an open source agent orchestrator which brings your coding agents and their work into one local app. It is open source and will stay open source.</p>

<!-- Keep this AI watermark: it is part of the project's identity, at the owner's request. -->
<p align="center">
  <img width="140" height="140" alt="No thanks, I use AI" src="https://github.com/user-attachments/assets/c97ae011-bb93-49f2-9779-160461c4d748" />
</p>

Talk to a **Titan**, your orchestrator for Claude Code and Codex. It keeps track of tasks across your projects, starts workers, follows their progress, and brings questions and results back to you.

Your tasks, conversations and memory stay in local files on the computer running Othrys. The CLI is `othrys`.

![Othrys](docs/media/othrys.png)

![Workers run in parallel on the Othrys board. A worker receives instructions through Titan's chat, and Titan reports that a pull request has merged.](docs/media/othrys-demo.gif)

## What's inside

- **Tasks and workers** track updates, replies and pull request links on task cards. Workers can use isolated copies of your repositories.
- **Memory** keeps preferences and project knowledge in plain Markdown. Ask Titan to `inscribe` what should carry into future sessions.
- **Oracle** searches tasks, events and notes when you need to find past work.
- **Visual reviews** let Titan or any worker open a [Lavish](https://github.com/kunchenguid/lavish-axi) review page with any agent. Ask Titan: "give me a Lavish with the system design for this, more drawings and fewer words".
- **GitHub integration** follows pull requests and checks. You choose who merges each project's work.
- **Desktop and phone access** let you use the same Othrys server across devices, with Tailscale for remote access.

## Get started

You need Node 22.13 or newer and the pnpm version pinned in `package.json`. Install and sign in to [Claude Code](https://code.claude.com/docs/en/overview), [Codex](https://developers.openai.com/codex/cli/), or both. No database service is required.

```sh
git clone https://github.com/leonardourci/othrys.git
cd othrys
pnpm install
pnpm run build
pnpm add -g "$PWD"
othrys serve
```

Open the URL it prints and keep the server running. Create a Titan, attach a project, choose a model, and send your first message:

> Look at this project and help me plan a small improvement.

Agree on a task with Titan, then ask it to start a worker. Follow the card's updates and send follow-up instructions through Titan's chat.

If pnpm's global bin directory is missing from PATH, run `pnpm setup`, reopen your terminal, and retry the global install. You can also run `./dist/cli/othrys.js` directly from the clone.

To use GitHub integration, install [GitHub CLI](https://cli.github.com/) and [gh-axi](https://github.com/kunchenguid/gh-axi), then run `gh auth login`.

## Open it from your phone

Keep Othrys running on your computer and connect it to [Tailscale](https://tailscale.com/).

1. Enable MagicDNS and HTTPS Certificates in the Tailscale admin console.
2. On your computer, run `tailscale serve --bg 4747` (replace `4747` if Othrys uses another port).
3. Run `tailscale serve status` to find your HTTPS address. Add its hostname, such as `computer.tailnet.ts.net`, in Othrys under Settings → Access → Allowed host names.
4. Connect your phone to the same Tailscale network and open that HTTPS address. On Android, you can choose Install app in Chrome to add Othrys to your home screen.

You can also ask Titan to run `/othrys-set-up-remote-access` for guided setup. Use Tailscale Serve to keep access within your tailnet. The [remote access guide](docs/remote-access.md) covers access controls, certificates and turning it off.

## Learn more

- [Othrys reference](docs/othrys.md): setup, CLI commands and everyday use.
- [Desktop and Android apps](docs/shells.md): install and connect the app shells.
- [Open Othrys from your phone](docs/remote-access.md): remote access with Tailscale.
- [Hooks and sessions](docs/hooks-and-sessions.md): attach existing agents and deliver replies.
- [Data, privacy and uninstall](docs/data.md): local storage, retained history and removal.
- [Development](docs/development.md): builds, tests, upgrades and releases.
- [Contributing](CONTRIBUTING.md): propose a change and open a pull request.
- [Security](SECURITY.md): report a vulnerability privately.

## License
[Apache-2.0](LICENSE). Copyright 2026 Leonardo G. Urci.

Bundled third-party fonts, icons and artwork keep their own licenses; see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
