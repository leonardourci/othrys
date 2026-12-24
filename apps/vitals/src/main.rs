use chrono::{DateTime, TimeDelta, Utc};
#[cfg(windows)]
use othrys_vitals::login;
use othrys_vitals::{history, home::Home, install, log, name, serve, table};
use serde_json::json;
use std::process::ExitCode;

const HELP: &str = "\
Says how this computer is doing: cores in use, heat, memory, disk and battery.

Usage: othrys-vitals [command] [--json]

  now                               right now; also the answer without a command
  day                               the last 24 hours
  history --from <time> [--to <time>] [--points <number>]
                                    any time it was watched, such as 2026-12-24T15:00:00Z;
                                    with --points and --json as at most so many points
  name                              the name this computer goes by
  name <new name>                   give it another name
  name --reset                      go back to the computer's own name
  serve [--port 4748]               watch the computer, keep the history and answer over HTTP
  install                           copy this program to a fixed place, start it now and at every login
  uninstall                         stop it and take it away; the history stays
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
            let points = take_value(&mut args, "--points")?;
            nothing_left(&args)?;
            let from = serve::parse_time(&from)?;
            let to = to.map_or(Ok(Utc::now()), |to| serve::parse_time(&to))?;
            match points {
                Some(_) if !as_json => Err("--points shapes the JSON. Add --json.".into()),
                Some(most) => {
                    let most = serve::parse_points(&most)?;
                    Ok(format!("{}\n", serve::thinned(&home, from, to, most)))
                }
                None => Ok(history(&home, from, to, as_json)),
            }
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
            let port = match take_value(&mut args, "--port")? {
                Some(port) => port
                    .parse()
                    .map_err(|_| format!("--port cannot be {port}."))?,
                None => serve::PORT,
            };
            #[cfg(windows)]
            if take_flag(&mut args, "--background") {
                nothing_left(&args)?;
                login::start_without_a_window(&std::env::current_exe()?)?;
                return Ok(String::new());
            }
            nothing_left(&args)?;
            serve::run(home, port)
                .map_err(|error| format!("Could not start on port {port}: {error}"))?;
            Ok(String::new())
        }
        "install" => {
            nothing_left(&args)?;
            Ok(install::install(&home)?)
        }
        "uninstall" => {
            nothing_left(&args)?;
            Ok(install::uninstall(&home)?)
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
    table::of(
        &name,
        &history::between(home, from, to).collect::<Vec<_>>(),
        from,
        to,
    )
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

fn nothing_left(args: &[String]) -> Result<(), Failure> {
    match args {
        [] => Ok(()),
        _ => Err(format!("Not understood: {}\n\n{HELP}", args.join(" ")).into()),
    }
}
