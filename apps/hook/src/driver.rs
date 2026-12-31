use crate::rules::Outcome;
use serde::Deserialize;

const PROGRAM: &str = "cua-driver";
const APP: &str = "CuaDriver.app";
const WRAPPERS: [&str; 7] = ["sudo", "env", "exec", "nohup", "time", "command", "timeout"];
const REFUSAL: &str = "Othrys runs the driver that controls this computer, with the owner's rules in between, so its own command stays closed to agents. Use the tools of the MCP server `computer`. Without them, computer use is off for this Titan: tell the owner what you need it for.";

#[derive(Deserialize)]
struct Call {
    tool_input: Input,
}

#[derive(Deserialize)]
struct Input {
    command: Option<String>,
}

/// Stops the driver's command and app, not text that only names them.
pub fn check(payload: &[u8]) -> Outcome {
    let command = serde_json::from_slice::<Call>(payload)
        .ok()
        .and_then(|call| call.tool_input.command);
    match command {
        Some(command) if starts_driver(&command) => Outcome::Block(REFUSAL.into()),
        _ => Outcome::Nothing,
    }
}

fn starts_driver(command: &str) -> bool {
    command
        .split(['\n', ';', '|', '&', '(', '`'])
        .any(|part| part_starts_driver(part))
}

fn part_starts_driver(part: &str) -> bool {
    let mut words = part
        .split_whitespace()
        .map(|word| word.trim_matches(['"', '\'', ')']))
        .skip_while(|word| {
            word.contains('=')
                || word.starts_with('-')
                || WRAPPERS.contains(word)
                || word.chars().all(|letter| letter.is_ascii_digit())
        });
    let Some(program) = words.next() else {
        return false;
    };
    match program.rsplit('/').next() {
        Some(PROGRAM) => true,
        Some("open") => words.any(|word| word.trim_end_matches('/').ends_with(APP)),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn outcome(command: &str) -> Outcome {
        check(
            serde_json::json!({ "tool_input": { "command": command } })
                .to_string()
                .as_bytes(),
        )
    }

    #[test]
    fn the_drivers_own_command_is_refused_however_it_is_started() {
        for command in [
            "cua-driver call list_apps",
            "cd /tmp && ~/.othrys/computer/0.90.0/CuaDriver.app/Contents/MacOS/cua-driver mcp",
            "echo '{}' | cua-driver call click",
            "FOO=1 nohup \"/Applications/CuaDriver.app/Contents/MacOS/cua-driver\" serve &",
            "x=$(cua-driver status)",
            "open -n -g /Applications/CuaDriver.app --args serve",
            "timeout 5 cua-driver stop",
        ] {
            assert!(
                matches!(outcome(command), Outcome::Block(_)),
                "{command} went through"
            );
        }
    }

    #[test]
    fn text_that_only_names_the_driver_goes_on() {
        for command in [
            "grep -rn cua-driver docs",
            "git clone https://github.com/trycua/cua-driver",
            "git commit -m \"docs: explain cua-driver\"",
            "ls /Applications/CuaDriver.app",
            "open notes.md",
        ] {
            assert_eq!(outcome(command), Outcome::Nothing, "{command}");
        }
    }

    #[test]
    fn an_event_it_cannot_read_goes_on() {
        assert_eq!(check(b"cua-driver"), Outcome::Nothing);
        assert_eq!(check(br#"{"tool_input":{}}"#), Outcome::Nothing);
    }
}
