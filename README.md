<h1 align="center">Othrys</h1>

<p align="center">Othrys is an open source agent orchestrator which brings your coding agents and their work into one local app. It is open source and will stay open source.</p>

<!-- Keep this AI watermark: it is part of the project's identity, at the owner's request. -->
<p align="center">
  <img width="140" height="140" alt="No thanks, I use AI" src="https://github.com/user-attachments/assets/c97ae011-bb93-49f2-9779-160461c4d748" />
</p>

Talk to a **Titan**, your orchestrator for Claude Code, Codex and Pi. It keeps track of tasks across your projects, starts workers, follows their progress, and brings questions and results back to you.

Your tasks, conversations and memory stay in local files on the computer running Othrys. The CLI is `othrys`.

## The idea

**You decide, agents build.** Settle the idea and the design with Titan: talk it through, look at a Lavish page, agree on the trade-offs. Once a decision is settled, Titan starts the workers and the implementation runs on its own. Meanwhile you're already designing the next thing. You review outcomes, not keystrokes.

![Workers run in parallel on the Othrys board. A worker receives instructions through Titan's chat, and Titan reports that a pull request has merged.](docs/media/othrys-demo.gif)

## Key features

- **Pick up on any device, mid-sentence.** Start a message on your laptop and it's already on your phone. Othrys runs one server on your computer, and the desktop app, the browser and your phone all show the same live chat and board. Reach it privately from anywhere over [Tailscale](docs/remote-access.md) (ask Titan to run `/othrys-set-up-remote-access`). Your agents keep working while you're on the bus.
- **Just talk.** Hold the mic and speak. It's fast and accurate, and it works really well in both English and Portuguese. It shines on a phone, where typing a long brief with your thumbs is nobody's idea of fun.
- **Use all your subscriptions.** Titan runs Claude Code and Codex workers side by side, across several logins of each. Dispatch rules pick the model and account for each kind of work, and [quota-axi](https://github.com/kunchenguid/quota-axi) sends new work to whichever plan still has room.
- **No more "any updates?".** Titan follows every task to the finish: pull requests, checks and merges. A helper agent checks on quiet workers and nudges stuck ones. Updates come to you; you don't go chasing them.
- **Comment, don't copy-paste.** Highlight any part of an agent's reply, leave a comment right there, and send a whole batch at once. No more pasting paragraphs back into the chat just to say "this part".
- **See it instead of reading it.** Titan and any worker can open a [Lavish](https://github.com/kunchenguid/lavish-axi) review page with any agent. Try *"give me a Lavish with the system design for this, more drawings and fewer words"*, then comment right on the page.
- **Less slop in your PRs.** Workers run [deslop](https://github.com/leonardourci/deslop) before asking you to merge. It's the quality check that trims filler, catches what tests missed, and asks before it decides anything big.
- **It remembers how you like things.** Preferences and project know-how live in plain Markdown that you can read and edit. Ask Titan to `inscribe` what should last, so you only explain yourself once.
- **Parallel work, tidy history.** Each worker gets its own copy of the repository, so five agents never fight over one checkout. Every task keeps its own decisions and context, so nothing important lives only in a working copy, and finished copies get cleaned up.

## Works with

- **Agents:** Claude Code, Codex and Pi, several logins of each, plus [settings-defined command agents](docs/provider-sessions.md#command-agents)
- **GitHub:** pull requests, checks and merges, through `gh`
- **Access:** desktop app (macOS, Linux), Android, any browser, and [Tailscale](https://tailscale.com/) from anywhere
- **Tools:** [Lavish](https://github.com/kunchenguid/lavish-axi) review pages, [deslop](https://github.com/leonardourci/deslop) quality checks, [quota-axi](https://github.com/kunchenguid/quota-axi) for subscription quotas

## Built with Othrys

From October 21 to December 16, 2026, Othrys Titans merged 388 pull requests into this repository. Each was planned in Titan's chat and written by its workers.

## Get started

You need Node 22.13 or newer and pnpm (`npm install -g pnpm`; it fetches the version this repository pins by itself). Install [Claude Code](https://code.claude.com/docs/en/overview), [Codex](https://developers.openai.com/codex/cli/) or both, and sign in with `claude auth login` or `codex login`. No database service is required.

```sh
git clone --single-branch https://github.com/leonardourci/othrys.git
cd othrys
pnpm install
pnpm run build
pnpm add -g "$PWD"
othrys serve
```

Open the URL it prints and keep the server running. Your first Titan is already there. Right-click its name (on a phone, press it), choose **Add project**, then send your first message:

> Look at this project and help me plan a small improvement.

Agree on a task with Titan, then ask it to start a worker. Follow the card's updates and send follow-up instructions through Titan's chat.

`othrys setup check` names whatever is still missing, each with the command that fixes it.

If pnpm's global bin directory is missing from PATH, run `pnpm setup`, reopen your terminal, and retry the global install. You can also run `./dist/cli/othrys.js` directly from the clone. When pnpm says that Othrys has `skills` awaiting approval, you can leave that: Othrys installs its own with `othrys setup skills`.

[Rust](https://rustup.rs) is optional. With it, the build also makes the small hook program that shows sessions you start outside Othrys.

To use GitHub integration, install [GitHub CLI](https://cli.github.com/), then run `gh auth login`. Workers read failed checks and reviews with [gh-axi](https://github.com/kunchenguid/gh-axi), so install it too when they should fix those.

## Learn more

- [Othrys reference](docs/othrys.md): setup, CLI commands and everyday use.
- [Desktop and Android apps](docs/shells.md): install and connect the app shells.
- [Open Othrys from your phone](docs/remote-access.md): remote access with Tailscale.
- [Hooks and sessions](docs/hooks-and-sessions.md): attach existing agents and deliver replies.
- [Data, privacy and uninstall](docs/data.md): local storage, retained history and removal.
- [Logging](docs/logging.md): what Othrys logs, where the files are and how to read them.
- [Development](docs/development.md): builds, tests, upgrades and releases.
- [Contributing](CONTRIBUTING.md): propose a change and open a pull request.
- [Security](SECURITY.md): report a vulnerability privately.

## License
[Apache-2.0](LICENSE). Copyright 2026 Leonardo G. Urci.

Bundled third-party fonts, icons and artwork keep their own licenses; see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
