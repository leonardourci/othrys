use crate::{
    client,
    line::{Alone, Asked, Job, State},
    run_command::{self, Wanted},
    table,
};
use serde_json::Value;
use std::{
    io, thread,
    time::{Duration, Instant},
};

/// What a shell calls a temporary failure: try again later.
const NOTHING_RAN: i32 = 75;
const ASK_EVERY: Duration = Duration::from_secs(5);
/// Long enough for a restart of the service.
const PATIENCE: Duration = Duration::from_secs(15);
const BETWEEN_STARTS: Duration = Duration::from_secs(60);

pub fn run(asked: Asked, wanted: Wanted) -> io::Result<i32> {
    if wanted.command.is_empty() {
        return Err(io::Error::other("Say what to run: when -- <command>."));
    }
    let is_kept = match wait(asked, wanted.port) {
        Turn::Given => true,
        Turn::NotKnown(why) => {
            client::say(format!(
                "{why} So this starts without its turn and is not kept."
            ));
            false
        }
        Turn::Removed => {
            client::say("Taken out of the line, so nothing ran.");
            return Ok(NOTHING_RAN);
        }
        Turn::Refused(why) => return Err(io::Error::other(why)),
    };
    run_command::run(Wanted { is_kept, ..wanted })
}

enum Turn {
    Given,
    Removed,
    NotKnown(String),
    Refused(String),
}

enum Answer {
    Job(Job),
    None(String),
    Refused(String),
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
        match ask(port, &asked) {
            Answer::Job(job) => {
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
            }
            Answer::None(why) => {
                let left = give_up_after.saturating_sub(heard.elapsed());
                if left.is_zero() {
                    return Turn::NotKnown(why);
                }
                pause = pause.min(left);
            }
            Answer::Refused(why) => return Turn::Refused(why),
        }
        thread::sleep(pause);
    }
}

fn ask(port: u16, asked: &Asked) -> Answer {
    let nobody = || Answer::None(format!("othrys-vitals does not answer on port {port}."));
    let body = serde_json::to_string(asked).expect("a call has only plain values");
    let Ok((status, answer)) = client::ask(port, "POST", "/v1/line", &body) else {
        return nobody();
    };
    if status == 200 {
        return serde_json::from_str(&answer).map_or_else(|_| nobody(), Answer::Job);
    }
    let answer: Value = serde_json::from_str(&answer).unwrap_or_default();
    let Some(why) = answer["error"].as_str().map(str::to_owned) else {
        return nobody();
    };
    match status {
        400 => Answer::Refused(why),
        _ => Answer::None(why),
    }
}

fn say(job: &Job) {
    if job.alone == Some(Alone::AllThereIs) {
        client::say("This asks for all this computer has or more, so nothing runs beside it.");
    }
    if let (Some(position), Some(reason)) = (job.position, table::waits_for(job)) {
        client::say(format!("In line at place {position}, waits for {reason}."));
    }
}
