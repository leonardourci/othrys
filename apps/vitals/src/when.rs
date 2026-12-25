use crate::{
    client,
    line::{Alone, Asked, Job, State},
    run_command::{self, Wanted},
    table,
};
use std::{
    io, thread,
    time::{Duration, Instant},
};

/// What a shell calls a temporary failure: try again later.
const NOTHING_RAN: i32 = 75;
const ASK_EVERY: Duration = Duration::from_secs(5);
/// Long enough for a restart of the service.
const PATIENCE: Duration = Duration::from_secs(15);
/// Without the service those behind start one after the other, not all at once.
const BETWEEN_STARTS: Duration = Duration::from_secs(60);

pub fn run(asked: Asked, wanted: Wanted) -> io::Result<i32> {
    if wanted.command.is_empty() {
        return Err(io::Error::other("Say what to run: when -- <command>."));
    }
    let port = wanted.port;
    let is_kept = match wait(asked, port) {
        Turn::Given => true,
        Turn::NobodyAnswers => {
            eprintln!("othrys-vitals does not answer on port {port}, so this starts without its turn and is not kept.");
            false
        }
        Turn::Removed => {
            eprintln!("Taken out of the line, so nothing ran.");
            return Ok(NOTHING_RAN);
        }
    };
    run_command::run(Wanted { is_kept, ..wanted })
}

enum Turn {
    Given,
    Removed,
    NobodyAnswers,
}

fn wait(mut asked: Asked, port: u16) -> Turn {
    let mut heard = Instant::now();
    let mut said = false;
    loop {
        let give_up_after = match asked.position {
            _ if asked.now => Duration::ZERO,
            Some(position) => PATIENCE + BETWEEN_STARTS * (position.saturating_sub(1) as u32),
            None => PATIENCE,
        };
        let mut pause = ASK_EVERY;
        if let Some(job) = ask(port, &asked) {
            if !said {
                say(&job);
                said = true;
            }
            match job.state {
                State::Running => return Turn::Given,
                State::Removed => return Turn::Removed,
                State::Waiting => {}
            }
            heard = Instant::now();
            asked.position = job.position;
        } else {
            let left = give_up_after.saturating_sub(heard.elapsed());
            if left.is_zero() {
                return Turn::NobodyAnswers;
            }
            pause = pause.min(left);
        }
        thread::sleep(pause);
    }
}

fn ask(port: u16, asked: &Asked) -> Option<Job> {
    let body = serde_json::to_string(asked).expect("a call has only plain values");
    match client::ask(port, "POST", "/v1/line", &body) {
        Ok((200, answer)) => serde_json::from_str(&answer).ok(),
        _ => None,
    }
}

fn say(job: &Job) {
    if job.alone == Some(Alone::AllThereIs) {
        eprintln!("This asks for all this computer has or more, so nothing runs beside it.");
    }
    if let (Some(position), Some(reason)) = (job.position, table::waits_for(job)) {
        eprintln!("In line at place {position}, waits for {reason}.");
    }
}
