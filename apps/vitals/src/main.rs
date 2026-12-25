use chrono::{DateTime, TimeDelta, Utc};
#[cfg(windows)]
use othrys_vitals::login;
use othrys_vitals::{
    history, home::Home, install, log, name, run_command, runs::Runs, serve, table,
};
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
  runs [--from <time>] [--to <time>] [--limit <number>] [--before <older>]
                                    what ran, how long and what it used; without times the last day;
                                    with --limit the newest ones, and older in the JSON leads on
  run [--name <name>] [--kind <kind>] [--ref <text>] -- <command>
                                    run a command and keep what it used; ends with its exit code
  name                              the name this computer goes by
  name <new name>                   give it another name
  name --reset                      go back to the computer's own name
  serve [--port 4748]               watch the computer, keep the history and answer over HTTP
  install                           copy this program to a fixed place, start it now and at every login
  uninstall                         stop it and take it away; the history stays
  logs                              what the program itself did, one JSON line for each action

  --json      now, day, history, runs and name as JSON
  --version   the version of this program
  --help      this text";

type Failure = Box<dyn std::error::Error>;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().is_some_and(|command| command == "run") {
        return match run_a_command(args) {
            Ok(code) => ExitCode::from(code as u8),
            Err(error) => {
                eprintln!("{error}");
                ExitCode::from(127)
            }
        };
    }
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
        "runs" => {
            let now = Utc::now();
            let from = take_value(&mut args, "--from")?;
            let to = take_value(&mut args, "--to")?;
            let limit = take_value(&mut args, "--limit")?;
            let page = serve::parse_page(limit, take_value(&mut args, "--before")?)?;
            nothing_left(&args)?;
            let a_day_ago = now - TimeDelta::days(1);
            let from = from.map_or(Ok(a_day_ago), |from| serve::parse_time(&from))?;
            let to = to.map_or(Ok(now), |to| serve::parse_time(&to))?;
            let runs = Runs::open(&home);
            Ok(if as_json {
                format!("{}\n", serve::runs_between(&runs, &home, from, to, &page))
            } else {
                table::of_runs(&runs.between(&home, from, to, &page).runs, now)
            })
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
            let port = port(&mut args)?;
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

fn run_a_command(mut args: Vec<String>) -> Result<i32, Failure> {
    let dashes = args.iter().position(|arg| arg == "--");
    let dashes = dashes.ok_or("Say what to run after two dashes: run -- <command>.")?;
    let command = args.split_off(dashes + 1);
    let mut options = args[1..dashes].to_vec();
    let wanted = run_command::Wanted {
        port: port(&mut options)?,
        name: take_value(&mut options, "--name")?,
        kind: take_value(&mut options, "--kind")?,
        reference: take_value(&mut options, "--ref")?,
        command,
    };
    nothing_left(&options)?;
    Ok(run_command::run(wanted)?)
}

fn port(args: &mut Vec<String>) -> Result<u16, Failure> {
    match take_value(args, "--port")? {
        Some(port) => port
            .parse()
            .map_err(|_| format!("--port cannot be {port}.").into()),
        None => Ok(serve::PORT),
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
