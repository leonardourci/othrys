#![deny(clippy::print_stdout, clippy::print_stderr)]

use chrono::{DateTime, TimeDelta, Utc};
#[cfg(windows)]
use othrys_vitals::login;
use othrys_vitals::{
    client, history,
    home::Home,
    install,
    line::{Action, Asked, Change, Needs, Shown},
    log, name, own_use, run_command,
    runs::Runs,
    serve, share, table, when,
};
use serde_json::{json, Value};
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
  when [--cpu <cores>] [--memory <size>] [--disk <size>] [--now] [--stdin]
       [--name <name>] [--kind <kind>] [--ref <text>] -- <command>
                                    wait in line until that much is free, such as --cpu 4 --memory 6G,
                                    then run the command; ends with its exit code
  line                              what runs from the line, what waits and what for
  line start <id>                   start a waiting job now
  line front <id>                   move it to the front
  line before <id> <other id>       move it before another one
  line remove <id>                  take it out; its command does not run
  name                              the name this computer goes by
  name <new name>                   give it another name
  name --reset                      go back to the computer's own name
  serve [--port 4748]               watch the computer, keep the history and answer over HTTP
  install [--share]                 copy this program to a fixed place, start it now and at every login
  uninstall                         stop it and take it away; the history stays
  share [--off]                     let your other computers on Tailscale ask this one, or stop that
  logs                              what the program itself did, one JSON line for each action

  --json      now, day, history, runs, line and name as JSON
  --version   the version of this program
  --help      this text";

type Failure = Box<dyn std::error::Error>;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let runs_a_command = |command: &String| command == "run" || command == "when";
    if args.first().is_some_and(runs_a_command) {
        return match run_a_command(args) {
            Ok(code) => std::process::exit(code),
            Err(error) => {
                client::say(error);
                ExitCode::from(127)
            }
        };
    }
    match run(args).and_then(|text| client::print(text).map_err(Into::into)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            client::say(error);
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
            let mut reading = othrys_vitals::now(&home);
            reading.own_use = own_use::of_the_serve_that_watches_all_day();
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
        "line" => {
            let port = port(&mut args)?;
            let change = line_change(&args)?;
            let (method, body) = match &change {
                Some(change) => ("PUT", serde_json::to_string(change)?),
                None => ("GET", String::new()),
            };
            let Ok((status, answer)) = client::ask(port, method, "/v1/line", &body) else {
                return Err(format!(
                    "othrys-vitals does not answer on port {port}, so there is no line."
                )
                .into());
            };
            if status != 200 {
                let refusal: Value = serde_json::from_str(&answer)?;
                return Err(refusal["error"].as_str().unwrap_or(&answer).into());
            }
            let line: Shown = serde_json::from_str(&answer)?;
            Ok(if as_json {
                format!("{}\n", json!(line))
            } else {
                table::of_line(&line, Utc::now())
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
            let is_shared = take_flag(&mut args, "--share");
            nothing_left(&args)?;
            let installed = install::install(&home)?;
            let shared = if is_shared {
                share::on(&home)?
            } else {
                String::new()
            };
            Ok(installed + &shared)
        }
        "uninstall" => {
            nothing_left(&args)?;
            share::choose(&home, false)?;
            Ok(install::uninstall(&home)?)
        }
        "share" => {
            let is_off = take_flag(&mut args, "--off");
            nothing_left(&args)?;
            Ok(if is_off {
                share::off(&home)?
            } else {
                share::on(&home)?
            })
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
    let waits = args[0] == "when";
    let dashes = dashes.ok_or_else(|| {
        format!(
            "Say what to run after two dashes: {} -- <command>.",
            args[0]
        )
    })?;
    let command = args.split_off(dashes + 1);
    let mut options = args[1..dashes].to_vec();
    let line_options = if waits {
        Some(take_line_options(&mut options)?)
    } else {
        None
    };
    let wanted = run_command::Wanted {
        port: port(&mut options)?,
        id: run_command::new_id(),
        is_kept: true,
        gets_input: line_options.as_ref().is_none_or(|line| line.gets_input),
        name: take_value(&mut options, "--name")?,
        kind: take_value(&mut options, "--kind")?,
        reference: take_value(&mut options, "--ref")?,
        command,
    };
    nothing_left(&options)?;
    let Some(LineOptions { needs, now, .. }) = line_options else {
        return Ok(run_command::run(wanted)?);
    };
    let own_name = || run_command::own_name(&wanted.command);
    let asked = Asked {
        id: wanted.id.clone(),
        name: wanted.name.clone().or_else(own_name).unwrap_or_default(),
        kind: wanted.kind.clone(),
        reference: wanted.reference.clone(),
        pid: std::process::id(),
        needs,
        now,
        position: None,
    };
    Ok(when::run(asked, wanted)?)
}

fn line_change(args: &[String]) -> Result<Option<Change>, Failure> {
    let words: Vec<&str> = args.iter().map(String::as_str).collect();
    let (id, action) = match words[..] {
        [] => return Ok(None),
        ["start", id] => (id, Action::StartNow),
        ["front", id] => (id, Action::ToFront),
        ["remove", id] => (id, Action::Remove),
        ["before", id, other] => {
            let before = other.to_owned();
            (id, Action::MoveBefore { before })
        }
        _ => return nothing_left(args).map(|()| None),
    };
    let id = id.to_owned();
    Ok(Some(Change { id, action }))
}

struct LineOptions {
    needs: Needs,
    now: bool,
    gets_input: bool,
}

fn take_line_options(options: &mut Vec<String>) -> Result<LineOptions, Failure> {
    let cores = take_value(options, "--cpu")?;
    let cores = cores.map(|text| parse_cores(&text)).transpose()?;
    let memory = take_value(options, "--memory")?;
    let disk = take_value(options, "--disk")?;
    Ok(LineOptions {
        needs: Needs {
            cores,
            memory_bytes: memory.map(|text| parse_size(&text)).transpose()?,
            disk_bytes: disk.map(|text| parse_size(&text)).transpose()?,
        },
        now: take_flag(options, "--now"),
        gets_input: take_flag(options, "--stdin"),
    })
}

fn parse_cores(text: &str) -> Result<f64, Failure> {
    text.parse()
        .ok()
        .filter(|cores: &f64| cores.is_finite() && *cores >= 0.0)
        .ok_or_else(|| format!("{text} is not a number of cores. Write it like 4 or 0.5.").into())
}

fn parse_size(text: &str) -> Result<u64, Failure> {
    let bytes = |number: &str, unit: i32| {
        let size = number.parse::<f64>().ok()? * 1024_f64.powi(unit);
        (size.is_finite() && size >= 0.0).then_some(size as u64)
    };
    let size = match text.char_indices().last() {
        Some((at, 'M')) => bytes(&text[..at], 2),
        Some((at, 'G')) => bytes(&text[..at], 3),
        Some((at, 'T')) => bytes(&text[..at], 4),
        _ => None,
    };
    size.ok_or_else(|| format!("{text} is not a size. Write it like 500M or 6G.").into())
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
    table::of(&name, history::saved(home, from, to), from, to)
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
