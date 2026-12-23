use serde::Serialize;

#[derive(Serialize)]
pub struct Rule {
    #[serde(skip)]
    pub harnesses: &'static [&'static str],
    pub event: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matcher: Option<&'static str>,
    #[serde(skip_serializing_if = "<[_]>::is_empty")]
    pub only: &'static [&'static str],
    #[serde(skip)]
    pub hosted: bool,
    #[serde(skip)]
    pub check: fn(&[u8]) -> bool,
    #[serde(skip)]
    pub message: Option<&'static str>,
}

const BOTH: &[&str] = &["claude", "codex"];
const CLAUDE: &[&str] = &["claude"];
const CODEX: &[&str] = &["codex"];

const fn report(harnesses: &'static [&'static str], event: &'static str) -> Rule {
    Rule {
        harnesses,
        event,
        matcher: None,
        only: &[],
        hosted: false,
        check: |_| true,
        message: None,
    }
}

const fn pull_request(harnesses: &'static [&'static str], only: &'static [&'static str]) -> Rule {
    Rule {
        matcher: Some("Bash"),
        only,
        hosted: true,
        check: creates_pull_request,
        ..report(harnesses, "PostToolUse")
    }
}

pub const RULES: &[Rule] = &[
    report(BOTH, "SessionStart"),
    report(BOTH, "UserPromptSubmit"),
    pull_request(
        CLAUDE,
        &["Bash(gh pr create *)", "Bash(gh-axi pr create *)"],
    ),
    pull_request(CODEX, &[]),
    report(CLAUDE, "PostToolUseFailure"),
    Rule {
        matcher: Some("permission_prompt|agent_needs_input|elicitation_dialog|elicitation_url_dialog|idle_prompt"),
        ..report(CLAUDE, "Notification")
    },
    report(BOTH, "PostCompact"),
    report(BOTH, "Stop"),
    report(CLAUDE, "StopFailure"),
    report(CODEX, "Interrupt"),
    report(BOTH, "SessionEnd"),
    report(CLAUDE, "PostModelSwitch"),
];

#[derive(Debug, PartialEq)]
pub enum Outcome {
    Nothing,
    Report,
    Block(&'static str),
}

/// The answer that stops a tool call in Claude Code and Codex. An exit code cannot do it, because
/// the installed command ignores those so that a broken program never stops the agent.
pub fn denial(message: &str) -> serde_json::Value {
    serde_json::json!({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": message,
        }
    })
}

impl Rule {
    pub fn covers(&self, harness: &str, event: &str) -> bool {
        self.event == event && self.harnesses.contains(&harness)
    }

    pub fn outcome(&self, payload: &[u8]) -> Outcome {
        if !(self.check)(payload) {
            return Outcome::Nothing;
        }
        self.message.map_or(Outcome::Report, Outcome::Block)
    }
}

fn creates_pull_request(payload: &[u8]) -> bool {
    payload
        .windows(2)
        .enumerate()
        .any(|(at, word)| word == b"pr" && next_word_is_create(&payload[at + 2..]))
}

fn next_word_is_create(text: &[u8]) -> bool {
    let mut rest = text;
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
    use super::*;

    fn rule(harness: &str, event: &str) -> &'static Rule {
        RULES
            .iter()
            .find(|rule| rule.covers(harness, event))
            .unwrap()
    }

    #[test]
    fn each_event_of_a_harness_has_one_rule() {
        for harness in BOTH {
            let mut events: Vec<_> = RULES
                .iter()
                .filter(|rule| rule.harnesses.contains(harness))
                .map(|rule| rule.event)
                .collect();
            let all = events.len();
            events.sort_unstable();
            events.dedup();
            assert_eq!(events.len(), all, "{harness} repeats an event");
        }
    }

    #[test]
    fn only_a_rule_before_a_tool_call_can_block() {
        for rule in RULES.iter().filter(|rule| rule.message.is_some()) {
            assert_eq!(rule.event, "PreToolUse");
        }
    }

    #[test]
    fn session_events_are_reported_only_outside_othrys() {
        for (harness, event) in [
            ("claude", "SessionStart"),
            ("codex", "SessionStart"),
            ("claude", "UserPromptSubmit"),
            ("codex", "UserPromptSubmit"),
            ("claude", "PostToolUseFailure"),
            ("claude", "Notification"),
            ("claude", "PostCompact"),
            ("codex", "PostCompact"),
            ("claude", "Stop"),
            ("codex", "Stop"),
            ("claude", "StopFailure"),
            ("codex", "Interrupt"),
            ("claude", "SessionEnd"),
            ("codex", "SessionEnd"),
            ("claude", "PostModelSwitch"),
        ] {
            let rule = rule(harness, event);
            assert_eq!(rule.outcome(b"{}"), Outcome::Report, "{harness} {event}");
            assert!(!rule.hosted, "{harness} {event}");
        }
    }

    #[test]
    fn a_pull_request_command_is_reported_everywhere_whatever_its_spacing() {
        for harness in ["claude", "codex"] {
            let rule = rule(harness, "PostToolUse");
            let opened = br#"{"command":"git push && gh pr   create --fill"}"#;
            assert!(rule.hosted);
            assert_eq!(rule.outcome(opened), Outcome::Report);
            assert_eq!(
                rule.outcome(br#"{"command":"gh pr list"}"#),
                Outcome::Nothing
            );
            let tabbed = br#"{"command":"gh pr\tcreate"}"#;
            assert_eq!(rule.outcome(tabbed), Outcome::Report);
            assert_eq!(rule.outcome(b"prcreate"), Outcome::Nothing);
            let words_apart = b"print the previous list, then create";
            assert_eq!(rule.outcome(words_apart), Outcome::Nothing);
            assert_eq!(rule.outcome(b"pr "), Outcome::Nothing);
        }
    }

    #[test]
    fn a_rule_with_a_message_blocks_only_when_its_check_holds() {
        let rule = Rule {
            check: |payload| payload == b"bad",
            message: Some("Use the other folder."),
            ..report(CLAUDE, "PreToolUse")
        };
        assert_eq!(
            rule.outcome(b"bad"),
            Outcome::Block("Use the other folder.")
        );
        assert_eq!(rule.outcome(b"good"), Outcome::Nothing);
        assert_eq!(
            denial("Use the \"other\" folder.").to_string(),
            r#"{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Use the \"other\" folder."}}"#
        );
    }
}
