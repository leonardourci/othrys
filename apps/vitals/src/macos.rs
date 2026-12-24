use crate::{
    sample::{Battery, CoreTimes, HeatSample, HeatSignal, HeatState, Sample},
    smc::Smc,
};
use objc2_core_foundation::{CFDictionary, CFNumber, CFRetained, CFString, CFType};
use objc2_foundation::{NSProcessInfo, NSProcessInfoThermalState};
use objc2_io_kit::{
    IOPSCopyPowerSourcesInfo, IOPSCopyPowerSourcesList, IOPSGetPowerSourceDescription,
};
use std::{
    ffi::{c_int, c_uint},
    ptr, slice,
    time::Instant,
};

const STATES: usize = libc::CPU_STATE_MAX as usize;

unsafe extern "C" {
    static mach_task_self_: libc::mach_port_t;
    fn mach_host_self() -> libc::mach_port_t;
}

pub struct Sensors {
    host: libc::mach_port_t,
    smc: Option<Smc>,
}

impl Sensors {
    pub fn open() -> Self {
        Self {
            host: unsafe { mach_host_self() },
            smc: Smc::open(),
        }
    }

    pub fn sample(&self) -> Sample {
        Sample {
            taken: Instant::now(),
            cores: self.cores(),
            heat: HeatSample {
                celsius: self.smc.as_ref().and_then(Smc::hottest_processor_sensor),
                limit_celsius: None,
                signal: heat_state().map(HeatSignal::State),
            },
            battery: battery(),
        }
    }

    fn cores(&self) -> Vec<CoreTimes> {
        let mut cores: c_uint = 0;
        let mut numbers = ptr::null_mut();
        let mut length = 0;
        let answer = unsafe {
            libc::host_processor_info(
                self.host,
                libc::PROCESSOR_CPU_LOAD_INFO,
                &mut cores,
                &mut numbers,
                &mut length,
            )
        };
        if answer != 0 || numbers.is_null() {
            return Vec::new();
        }
        let times = unsafe { slice::from_raw_parts(numbers, length as usize) }
            .as_chunks::<STATES>()
            .0
            .iter()
            .map(core_times)
            .collect();
        unsafe {
            libc::vm_deallocate(
                mach_task_self_,
                numbers as libc::vm_address_t,
                length as usize * size_of::<libc::integer_t>(),
            );
        }
        times
    }
}

fn heat_state() -> Option<HeatState> {
    state_of(NSProcessInfo::processInfo().thermalState())
}

// Apple: fair may mean audible fans; from serious on, the Mac may be slower.
fn state_of(thermal: NSProcessInfoThermalState) -> Option<HeatState> {
    match thermal {
        NSProcessInfoThermalState::Nominal => Some(HeatState::Normal),
        NSProcessInfoThermalState::Fair => Some(HeatState::Warm),
        NSProcessInfoThermalState::Serious | NSProcessInfoThermalState::Critical => {
            Some(HeatState::Hot)
        }
        _ => None,
    }
}

fn core_times(ticks: &[libc::integer_t; STATES]) -> CoreTimes {
    let tick = |state: c_int| u64::from(ticks[state as usize] as u32);
    let busy =
        tick(libc::CPU_STATE_USER) + tick(libc::CPU_STATE_SYSTEM) + tick(libc::CPU_STATE_NICE);
    CoreTimes {
        busy,
        total: busy + tick(libc::CPU_STATE_IDLE),
    }
}

fn battery() -> Option<Battery> {
    let info = IOPSCopyPowerSourcesInfo()?;
    let sources = unsafe { IOPSCopyPowerSourcesList(Some(&info)) }?;
    let sources = unsafe { sources.cast_unchecked::<CFType>() };
    sources.iter().find_map(|source| {
        let source = unsafe { IOPSGetPowerSourceDescription(Some(&info), Some(&source)) }?;
        let source = unsafe { source.cast_unchecked::<CFString, CFType>() };
        if string(source, "Type")? != "InternalBattery" {
            return None;
        }
        let charge = number(source, "Current Capacity")?;
        let full = number(source, "Max Capacity").filter(|full| *full > 0)?;
        let plugged_in = power_state(&string(source, "Power Source State")?)?;
        Some(Battery {
            percent: (charge * 100 / full).clamp(0, 100) as u8,
            plugged_in,
        })
    })
}

fn power_state(state: &str) -> Option<bool> {
    match state {
        "AC Power" => Some(true),
        "Battery Power" => Some(false),
        _ => None,
    }
}

fn value(source: &CFDictionary<CFString, CFType>, key: &str) -> Option<CFRetained<CFType>> {
    source.get(&CFString::from_str(key))
}

fn string(source: &CFDictionary<CFString, CFType>, key: &str) -> Option<String> {
    Some(value(source, key)?.downcast_ref::<CFString>()?.to_string())
}

fn number(source: &CFDictionary<CFString, CFType>, key: &str) -> Option<i64> {
    value(source, key)?.downcast_ref::<CFNumber>()?.as_i64()
}

#[cfg(test)]
mod tests {
    use super::{power_state, state_of, HeatState};
    use objc2_foundation::NSProcessInfoThermalState;

    #[test]
    fn a_mac_is_hot_only_from_serious_on() {
        let states = [
            NSProcessInfoThermalState::Nominal,
            NSProcessInfoThermalState::Fair,
            NSProcessInfoThermalState::Serious,
            NSProcessInfoThermalState::Critical,
        ];
        assert_eq!(
            states.map(state_of),
            [
                Some(HeatState::Normal),
                Some(HeatState::Warm),
                Some(HeatState::Hot),
                Some(HeatState::Hot),
            ]
        );
    }

    #[test]
    fn unknown_power_source_is_not_reported_as_battery_power() {
        assert_eq!(power_state("AC Power"), Some(true));
        assert_eq!(power_state("Battery Power"), Some(false));
        assert_eq!(power_state("Unknown"), None);
    }
}
