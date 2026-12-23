//! The hook Othrys installs in Claude Code and Codex. It saves each event as one file in the
//! Titan's spool and never contacts the server. Whatever fails, it exits 0 so the agent goes on.

mod report;
mod rules;
mod summary;
mod terminal;

use report::Report;
use rules::{Outcome, Rule, RULES};
use std::io::Read;

/// Claude Code and Codex stop the action and show the agent what the hook wrote to stderr.
const BLOCKED: i32 = 2;

fn main() {
    if let Some(message) = run() {
        eprintln!("{message}");
        std::process::exit(BLOCKED);
    }
}

/// Returns why the agent must stop, when a rule says so.
fn run() -> Option<&'static str> {
    let args: Vec<String> = std::env::args().collect();
    let [program, harness, event] = args.get(..3)? else {
        return None;
    };
    if harness == "rules" {
        list(event);
        return None;
    }

    // Even an event nobody needs is read, or the harness fails writing it.
    let mut payload = Vec::new();
    std::io::stdin().read_to_end(&mut payload).ok()?;
    let rule = RULES.iter().find(|rule| rule.covers(harness, event))?;
    if set("OTHRYS_HOSTED").is_some() && !rule.hosted {
        return None;
    }
    match rule.outcome(&payload) {
        Outcome::Nothing => return None,
        Outcome::Block(message) => return Some(message),
        Outcome::Report => {}
    }

    let report = Report::new(program, harness, event)?;
    report.save(&payload).ok()?;
    if event == "SessionStart" && report.task.is_none() {
        summary::print(args.get(3)?, &report, &payload);
    }
    None
}

/// `othrys-hook rules <harness>` prints what setup registers in that harness.
fn list(harness: &str) {
    let rules: Vec<&Rule> = RULES
        .iter()
        .filter(|rule| rule.harnesses.contains(&harness))
        .collect();
    if let Ok(text) = serde_json::to_string(&rules) {
        println!("{text}");
    }
}

/// An environment variable, with an empty one counting as absent.
fn set(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty())
}
