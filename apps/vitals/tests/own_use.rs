use othrys_vitals::own_use::OwnUse;

#[test]
fn the_command_says_what_the_program_itself_uses() {
    let mut own_use = OwnUse {
        since: "2026-12-24T19:03:00Z".parse().unwrap(),
        cores: 0.0019,
        memory_bytes: 12 * 1024 * 1024,
        written_bytes_per_day: Some(6 * 1024 * 1024),
    };
    let use_now = "0.2% of a core, 12 MB of memory";
    assert_eq!(own_use.to_string(), format!("{use_now}, writes 6 MB a day"));
    own_use.written_bytes_per_day = None;
    assert_eq!(own_use.to_string(), use_now);
}
