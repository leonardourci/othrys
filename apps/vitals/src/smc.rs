//! The SMC is the Mac's sensor chip. Apple does not document how to ask it, so a
//! new macOS can break this; the computer's own word for "hot" does not need it.

use objc2_io_kit::{
    io_connect_t, IOConnectCallStructMethod, IOObjectRelease, IOServiceClose,
    IOServiceGetMatchingService, IOServiceMatching, IOServiceOpen,
};
use std::ptr;

const CALL: u32 = 2;
const READ_VALUE: u8 = 5;
const READ_NAME: u8 = 8;
const READ_KIND: u8 = 9;
const KEY_COUNT: u32 = u32::from_be_bytes(*b"#KEY");

/// Outside this range a sensor is off or broken.
const BELIEVABLE: std::ops::RangeInclusive<f64> = 10.0..=150.0;

unsafe extern "C" {
    static mach_task_self_: libc::mach_port_t;
}

/// One question to the chip, and its answer.
#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Message {
    name: u32,
    firmware: Firmware,
    power_limit: PowerLimit,
    kind: Kind,
    result: u8,
    status: u8,
    question: u8,
    index: u32,
    bytes: [u8; 32],
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Firmware {
    version: [u8; 4],
    release: u16,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct PowerLimit {
    version: u16,
    length: u16,
    limits: [u32; 3],
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Kind {
    size: u32,
    name: u32,
    attributes: u8,
}

struct Key {
    name: u32,
    kind: Kind,
}

pub struct Smc {
    connection: io_connect_t,
    processor: Vec<Key>,
}

impl Smc {
    pub fn open() -> Option<Self> {
        let mut smc = Self {
            connection: connect()?,
            processor: Vec::new(),
        };
        smc.processor = smc.processor_keys();
        Some(smc)
    }

    pub fn hottest_processor_sensor(&self) -> Option<f64> {
        self.processor
            .iter()
            .filter_map(|key| {
                let answer = self.ask(Message {
                    name: key.name,
                    kind: key.kind,
                    question: READ_VALUE,
                    ..Message::default()
                })?;
                degrees(key.kind.name.to_be_bytes(), &answer.bytes)
            })
            .max_by(f64::total_cmp)
    }

    fn processor_keys(&self) -> Vec<Key> {
        (0..self.key_count().unwrap_or(0))
            .filter_map(|index| {
                let name = self.ask(Message {
                    question: READ_NAME,
                    index,
                    ..Message::default()
                })?;
                is_processor_sensor(name.name.to_be_bytes()).then_some(name.name)
            })
            .filter_map(|name| {
                Some(Key {
                    name,
                    kind: self.kind(name)?,
                })
            })
            .collect()
    }

    fn key_count(&self) -> Option<u32> {
        let answer = self.ask(Message {
            name: KEY_COUNT,
            kind: self.kind(KEY_COUNT)?,
            question: READ_VALUE,
            ..Message::default()
        })?;
        answer.bytes.first_chunk().copied().map(u32::from_be_bytes)
    }

    fn kind(&self, name: u32) -> Option<Kind> {
        let answer = self.ask(Message {
            name,
            question: READ_KIND,
            ..Message::default()
        })?;
        Some(answer.kind)
    }

    fn ask(&self, question: Message) -> Option<Message> {
        let mut answer = Message::default();
        let mut size = size_of::<Message>();
        let result = unsafe {
            IOConnectCallStructMethod(
                self.connection,
                CALL,
                ptr::from_ref(&question).cast(),
                size,
                ptr::from_mut(&mut answer).cast(),
                &mut size,
            )
        };
        (result == 0 && answer.result == 0).then_some(answer)
    }
}

impl Drop for Smc {
    fn drop(&mut self) {
        IOServiceClose(self.connection);
    }
}

fn connect() -> Option<io_connect_t> {
    let mut connection = 0;
    let result = unsafe {
        let matching = IOServiceMatching(c"AppleSMC".as_ptr())?;
        let service = IOServiceGetMatchingService(0, Some((&**matching).into()));
        if service == 0 {
            return None;
        }
        let result = IOServiceOpen(service, mach_task_self_, 0, &mut connection);
        IOObjectRelease(service);
        result
    };
    (result == 0).then_some(connection)
}

/// Apple chips name their processor sensors Tp, Te and Ts, except Ts?P, which is the
/// case under the palms. Intel Macs use TC0P, TC0D and one TC?C for each core.
fn is_processor_sensor(name: [u8; 4]) -> bool {
    match name {
        [b'T', b's', _, b'P'] => false,
        [b'T', b'p' | b'e' | b's', ..] => true,
        [b'T', b'C', b'0', b'P' | b'D'] | [b'T', b'C', _, b'C'] => true,
        _ => false,
    }
}

fn degrees(kind: [u8; 4], bytes: &[u8]) -> Option<f64> {
    let value = match &kind {
        b"flt " => f64::from(f32::from_le_bytes(*bytes.first_chunk()?)),
        b"sp78" => f64::from(i16::from_be_bytes(*bytes.first_chunk()?)) / 256.0,
        _ => return None,
    };
    BELIEVABLE.contains(&value).then_some(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every temperature key of a MacBook Pro with an M5 Pro, as the chip answered.
    const RECORDED: &str = include_str!("../tests/recorded/mac-m5-pro.txt");

    fn recorded() -> impl Iterator<Item = (&'static str, f64)> {
        RECORDED.lines().filter_map(|line| {
            let [name, kind, bytes] = line.split(' ').collect::<Vec<_>>()[..] else {
                panic!("not a recorded key: {line}");
            };
            let bytes: Vec<u8> = (0..bytes.len())
                .step_by(2)
                .map(|start| u8::from_str_radix(&bytes[start..start + 2], 16).unwrap())
                .collect();
            let key = name.as_bytes().try_into().unwrap();
            let kind = format!("{kind:<4}").as_bytes().try_into().unwrap();
            let celsius = degrees(kind, &bytes)?;
            is_processor_sensor(key).then_some((name, celsius))
        })
    }

    #[test]
    fn an_apple_chip_shows_its_hottest_core_and_not_the_hotter_power_parts() {
        assert_eq!(recorded().count(), 34);
        let (name, celsius) = recorded()
            .max_by(|one, other| one.1.total_cmp(&other.1))
            .unwrap();
        assert_eq!((name, celsius.round()), ("Tp0C", 96.0));
    }

    #[test]
    fn the_case_under_the_palms_is_not_the_processor() {
        assert!(!is_processor_sensor(*b"Ts0P"));
        assert!(is_processor_sensor(*b"Ts0C"));
    }

    #[test]
    fn an_intel_mac_counts_in_256ths() {
        assert!(is_processor_sensor(*b"TC0P"));
        assert!(is_processor_sensor(*b"TC3C"));
        assert_eq!(degrees(*b"sp78", &[0x3d, 0x80]), Some(61.5));
    }

    #[test]
    fn a_sensor_that_is_off_is_left_out() {
        assert_eq!(degrees(*b"flt ", &0_f32.to_le_bytes()), None);
        assert_eq!(degrees(*b"flt ", &(-9202_f32).to_le_bytes()), None);
    }
}
