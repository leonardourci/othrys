use othrys_vitals::{
    busiest::{self, Program},
    processes::{Process, Processes},
};
use std::time::Duration;

const MINUTE: Duration = Duration::from_secs(60);

fn process(id: u32, parent: u32, name: &str, own: u64, children: u64) -> Process {
    Process {
        id,
        parent,
        started: id.into(),
        name: name.to_owned(),
        own: Duration::from_secs(own),
        ended_children: Duration::from_secs(children),
        memory_bytes: 0,
        occupied_bytes: 0,
    }
}

fn busiest(before: Vec<Process>, after: Vec<Process>) -> Vec<(String, f64)> {
    busiest::between(&Processes::of(before), &Processes::of(after), MINUTE)
        .into_iter()
        .map(|Program { name, cores }| (name, cores))
        .collect()
}

fn named(programs: &[(&str, f64)]) -> Vec<(String, f64)> {
    let owned = |(name, cores): &(&str, f64)| ((*name).to_owned(), *cores);
    programs.iter().map(owned).collect()
}

#[test]
fn the_five_busiest_come_first() {
    let before = ["a", "b", "c", "d", "e", "f"];
    let before = (1..)
        .zip(before)
        .map(|(id, name)| process(id, 0, name, 1_000, 0));
    let before: Vec<Process> = before.collect();
    let used = [60, 120, 30, 600, 90, 45];
    let mut after = before.clone();
    for (process, used) in after.iter_mut().zip(used) {
        process.own += Duration::from_secs(used);
    }
    let expected = [("d", 10.0), ("b", 2.0), ("e", 1.5), ("a", 1.0), ("f", 0.8)];
    assert_eq!(busiest(before, after), named(&expected));
}

#[test]
fn a_program_that_did_next_to_nothing_is_left_out() {
    let after = vec![process(1, 0, "quiet", 2, 0), process(2, 0, "busy", 6, 0)];
    assert_eq!(busiest(vec![], after), named(&[("busy", 0.1)]));
}

#[test]
fn processes_of_one_program_count_together() {
    let before = vec![process(1, 0, "node", 10, 0), process(2, 0, "node", 10, 0)];
    let after = vec![
        process(1, 0, "node", 40, 0),
        process(2, 0, "node", 70, 0),
        process(3, 0, "node", 30, 0),
    ];
    assert_eq!(busiest(before, after), named(&[("node", 2.0)]));
}

#[test]
fn children_nobody_saw_count_for_the_program_that_started_them() {
    let before = vec![process(1, 0, "cargo", 0, 100)];
    let after = vec![process(1, 0, "cargo", 6, 214)];
    assert_eq!(busiest(before, after), named(&[("cargo", 2.0)]));
}

#[test]
fn the_time_of_a_child_seen_before_is_not_counted_twice() {
    let before = vec![process(1, 0, "cargo", 0, 0), process(2, 1, "rustc", 90, 0)];
    let after = vec![process(1, 0, "cargo", 0, 120)];
    assert_eq!(busiest(before, after), named(&[("cargo", 0.5)]));
}

#[test]
fn the_time_of_a_whole_tree_seen_before_is_not_counted_twice() {
    let before = vec![
        process(1, 0, "tmux", 0, 0),
        process(2, 1, "zsh", 6, 0),
        process(3, 2, "node", 840, 0),
    ];
    let after = vec![process(1, 0, "tmux", 0, 876)];
    assert_eq!(busiest(before, after), named(&[("tmux", 0.5)]));
}

#[test]
fn a_later_process_with_the_same_id_starts_from_zero() {
    let before = vec![process(1, 0, "old", 500, 0)];
    let mut later = process(1, 0, "new", 60, 0);
    later.started = 99;
    assert_eq!(busiest(before, vec![later]), named(&[("new", 1.0)]));
}

#[test]
fn the_children_of_an_earlier_process_with_the_same_id_are_not_taken_off() {
    let before = vec![process(1, 0, "old", 0, 0), process(2, 1, "rustc", 90, 0)];
    let mut later = process(1, 0, "new", 0, 60);
    later.started = 99;
    assert_eq!(busiest(before, vec![later]), named(&[("new", 1.0)]));
}

#[test]
fn a_name_has_no_path_and_no_arguments() {
    let me = Processes::now();
    let me = me.iter().find(|process| process.id == std::process::id());
    let name = &me.unwrap().name;
    assert!(name.starts_with("busiest"), "{name}");
    assert!(!name.contains(['/', '\\', ' ']), "{name}");
}
