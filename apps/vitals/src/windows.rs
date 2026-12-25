use crate::sample::{Battery, CoreTimes, HeatSample, Sample};
use chrono::Utc;
use windows::{
    Wdk::System::SystemInformation::{
        NtQuerySystemInformation, SystemProcessorPerformanceInformation,
    },
    Win32::System::{
        Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS},
        WindowsProgramming::SYSTEM_PROCESSOR_PERFORMANCE_INFORMATION as Processor,
    },
};

const ROOM_FOR_PROCESSORS: usize = 1024;
const NO_BATTERY: u8 = 128;
const UNKNOWN: u8 = 255;

pub struct Sensors;

impl Sensors {
    pub fn open() -> Self {
        Self
    }

    pub fn sample(&self) -> Sample {
        Sample {
            at: Utc::now(),
            cores: cores(),
            heat: HeatSample::default(),
            battery: battery(),
        }
    }
}

fn cores() -> Vec<CoreTimes> {
    let mut processors = vec![Processor::default(); ROOM_FOR_PROCESSORS];
    let mut written = 0;
    let answer = unsafe {
        NtQuerySystemInformation(
            SystemProcessorPerformanceInformation,
            processors.as_mut_ptr().cast(),
            size_of_val(processors.as_slice()) as u32,
            &mut written,
        )
    };
    if answer.is_err() {
        return Vec::new();
    }
    let count = written as usize / size_of::<Processor>();
    processors.iter().take(count).map(core_times).collect()
}

fn core_times(processor: &Processor) -> CoreTimes {
    let time = |time: i64| time.unsigned_abs();
    let total = time(processor.KernelTime) + time(processor.UserTime);
    CoreTimes {
        busy: total.saturating_sub(time(processor.IdleTime)),
        total,
    }
}

fn battery() -> Option<Battery> {
    let mut status = SYSTEM_POWER_STATUS::default();
    unsafe { GetSystemPowerStatus(&mut status) }.ok()?;
    battery_of(&status)
}

fn battery_of(status: &SYSTEM_POWER_STATUS) -> Option<Battery> {
    if status.BatteryFlag == UNKNOWN || status.BatteryFlag & NO_BATTERY != 0 {
        return None;
    }
    let plugged_in = match status.ACLineStatus {
        0 => false,
        1 => true,
        _ => return None,
    };
    let percent = Some(status.BatteryLifePercent).filter(|percent| *percent <= 100)?;
    Some(Battery {
        percent,
        plugged_in,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idle_time_is_part_of_kernel_time() {
        let processor = Processor {
            IdleTime: 60,
            KernelTime: 70,
            UserTime: 30,
            ..Processor::default()
        };
        let times = CoreTimes {
            busy: 40,
            total: 100,
        };
        assert_eq!(core_times(&processor), times);
    }

    #[test]
    fn a_computer_without_a_battery_or_with_an_unknown_one_shows_none() {
        let status = |line, flag, percent| SYSTEM_POWER_STATUS {
            ACLineStatus: line,
            BatteryFlag: flag,
            BatteryLifePercent: percent,
            ..SYSTEM_POWER_STATUS::default()
        };
        let on_battery = Battery {
            percent: 64,
            plugged_in: false,
        };
        assert_eq!(battery_of(&status(0, 1, 64)), Some(on_battery));
        for unknown in [
            status(1, NO_BATTERY, UNKNOWN),
            status(1, UNKNOWN, 64),
            status(UNKNOWN, 1, 64),
            status(1, 1, UNKNOWN),
        ] {
            assert_eq!(battery_of(&unknown), None);
        }
    }
}
