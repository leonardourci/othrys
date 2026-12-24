use chrono::{DateTime, TimeDelta, Utc};
use othrys_vitals::{history, home::Home, log, name, serve, table};
use serde_json::json;
use std::process::ExitCode;

const HELP: &str = "\
Says how this computer is doing: cores in use, heat, memory, disk and battery.

Usage: othrys-vitals [command] [--json]

  now                               right now; also the answer without a command
  day                               the last 24 hours
  history --from <time> [--to <time>]
                                    any time it was watched, such as 2026-12-24T15:00:00Z
  name                              the name this computer goes by
  name <new name>                   give it another name
  name --reset                      go back to the computer's own name
  serve [--port 4748] [--keep-days 30]
                                    watch the computer, keep the history and answer over HTTP
  logs                              what the program itself did, one JSON line for each action

  --json      now, day, history and name as JSON
  --version   the version of this program
  --help      this text";

type Failure = Box<dyn std::error::Error>;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(args) {
        Ok(text) => {
            print!("{text}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("{error}");
            ExitCode::from(2)
        }
    }
}

fn run(mut args: Vec<String>) -> Result<String, Failure> {
    let home = Home::standard();
    let as_json = take_flag(&mut args, "--json");
    let command = if args.is_empty() {
        "now".to_owned()
    } else {
        args.remove(0)
    };
    match command.as_str() {
        "now" => {
            nothing_left(&args)?;
            let reading = othrys_vitals::now(&home);
            Ok(if as_json {
                format!("{}\n", json!(reading))
            } else {
                reading.to_string()
            })
        }
        "day" => {
            nothing_left(&args)?;
            let to = Utc::now();
            Ok(history(&home, to - TimeDelta::days(1), to, as_json))
        }
        "history" => {
            let from = take_value(&mut args, "--from")?.ok_or("Say from when: --from <time>.")?;
            let to = take_value(&mut args, "--to")?;
            nothing_left(&args)?;
            let to = to.map_or(Ok(Utc::now()), |to| serve::parse_time(&to))?;
            Ok(history(&home, serve::parse_time(&from)?, to, as_json))
        }
        "name" => {
            let reset = take_flag(&mut args, "--reset");
            match (args.is_empty(), reset) {
                (true, false) => {}
                (true, true) => name::save(&home, "")?,
                (false, false) => name::save(&home, &args.join(" "))?,
                (false, true) => return Err("Give a name or --reset, not both.".into()),
            }
            let names = name::names(&home);
            Ok(if as_json {
                format!("{}\n", json!(names))
            } else {
                format!("{}\n", names.name.unwrap_or_default())
            })
        }
        "serve" => {
            let port = take_number(&mut args, "--port")?.unwrap_or(serve::PORT);
            let keep_days = take_number(&mut args, "--keep-days")?.unwrap_or(serve::KEEP_DAYS);
            nothing_left(&args)?;
            serve::run(home, port, keep_days)
                .map_err(|error| format!("Could not start on port {port}: {error}"))?;
            Ok(String::new())
        }
        "logs" => {
            nothing_left(&args)?;
            Ok(log::saved(&home))
        }
        "--version" => Ok(format!("othrys-vitals {}\n", env!("CARGO_PKG_VERSION"))),
        "--help" | "-h" | "help" => Ok(format!("{HELP}\n")),
        _ => Err(format!("Unknown command: {command}\n\n{HELP}").into()),
    }
}

fn history(home: &Home, from: DateTime<Utc>, to: DateTime<Utc>, as_json: bool) -> String {
    if as_json {
        return format!("{}\n", serve::span(home, from, to));
    }
    let name = name::names(home).name.unwrap_or_default();
    table::of(&name, &history::between(home, from, to), from, to)
}

fn take_flag(args: &mut Vec<String>, flag: &str) -> bool {
    let before = args.len();
    args.retain(|arg| arg != flag);
    args.len() < before
}

fn take_value(args: &mut Vec<String>, option: &str) -> Result<Option<String>, Failure> {
    let Some(at) = args.iter().position(|arg| arg == option) else {
        return Ok(None);
    };
    if at + 1 == args.len() {
        return Err(format!("{option} needs a value.").into());
    }
    args.remove(at);
    Ok(Some(args.remove(at)))
}

fn take_number<T: std::str::FromStr>(
    args: &mut Vec<String>,
    option: &str,
) -> Result<Option<T>, Failure> {
    take_value(args, option)?
        .map(|text| {
            text.parse()
                .map_err(|_| format!("{option} cannot be {text}.").into())
        })
        .transpose()
}

fn nothing_left(args: &[String]) -> Result<(), Failure> {
    match args {
        [] => Ok(()),
        _ => Err(format!("Not understood: {}\n\n{HELP}", args.join(" ")).into()),
    }
}
