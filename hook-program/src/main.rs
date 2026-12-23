//! The hook Othrys installs in Claude Code and Codex. It saves each event as one file in the
//! Titan's spool and never contacts the server. Whatever fails, it exits 0 so the agent goes on.

mod report;
mod summary;
mod terminal;

use report::Report;
use std::io::Read;

fn main() {
    let _ = run();
}

fn run() -> Option<()> {
    let args: Vec<String> = std::env::args().collect();
    let [program, harness, event] = args.get(..3)? else {
        return None;
    };
    // Even an event nobody needs is read, or the harness fails writing it.
    let mut payload = Vec::new();
    std::io::stdin().read_to_end(&mut payload).ok()?;
    let known_harness = matches!(harness.as_str(), "claude" | "codex");
    let named_event = !event.is_empty() && event.bytes().all(|byte| byte.is_ascii_alphabetic());
    if !known_harness || !named_event {
        return None;
    }
    // Othrys follows the sessions it runs through their own stream, all but the pull requests they open.
    if set("OTHRYS_HOSTED").is_some() && event != "PostToolUse" {
        return None;
    }

    if event == "PostToolUse" && !creates_pull_request(&payload) {
        return None;
    }

    let report = Report::new(program, harness, event)?;
    report.save(&payload).ok()?;
    if event == "SessionStart" && report.task.is_none() {
        summary::print(args.get(3)?, &report, &payload);
    }
    Some(())
}

/// An environment variable, with an empty one counting as absent.
fn set(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty())
}

/// A quick look for `pr create`; the server decides whether the command really opened one.
fn creates_pull_request(payload: &[u8]) -> bool {
    payload
        .windows(2)
        .enumerate()
        .any(|(at, word)| word == b"pr" && next_word_is_create(&payload[at + 2..]))
}

fn next_word_is_create(text: &[u8]) -> bool {
    let mut rest = text;
    // JSON writes a tab as a backslash and a `t`.
    while let Some(after) = rest
        .strip_prefix(b" ")
        .or_else(|| rest.strip_prefix(br"\t"))
    {
        rest = after;
    }
    rest.len() < text.len() && rest.starts_with(b"create")
}

#[cfg(test)]
mod tests {
    use super::creates_pull_request;

    #[test]
    fn finds_a_pull_request_command_whatever_its_spacing() {
        assert!(creates_pull_request(
            br#"{"command":"git push && gh pr   create --fill"}"#
        ));
        assert!(!creates_pull_request(br#"{"command":"gh pr list"}"#));
        assert!(creates_pull_request(br#"{"command":"gh pr\tcreate"}"#));
        assert!(!creates_pull_request(b"prcreate"));
        assert!(!creates_pull_request(b"pr "));
    }
}
