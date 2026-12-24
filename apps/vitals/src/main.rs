use std::process::ExitCode;

const HELP: &str = "\
Says how this computer is doing: cores in use, heat, memory, disk and battery.

Usage: othrys-vitals [now] [--json]

  now        what the computer says right now; also the answer without a command
  --json     the same as JSON
  --version  the version of this program
  --help     this text";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args[..] {
        [] | ["now"] => print!("{}", othrys_vitals::now()),
        ["--json"] | ["now", "--json"] => println!("{}", othrys_vitals::now().json()),
        ["--version"] => println!("othrys-vitals {}", env!("CARGO_PKG_VERSION")),
        ["--help" | "-h" | "help"] => println!("{HELP}"),
        _ => {
            eprintln!("Unknown command: {}\n\n{HELP}", args.join(" "));
            return ExitCode::from(2);
        }
    }
    ExitCode::SUCCESS
}
