use std::time::Duration;

pub fn idle_expired(idle: Duration, limit: Option<Duration>, recording: bool) -> bool {
    !recording && limit.is_some_and(|limit| idle >= limit)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_model_expires_after_idle_but_recording_and_never_keep_it_loaded() {
        let elapsed = Duration::from_secs(301);
        let limit = Some(Duration::from_secs(300));
        assert!(idle_expired(elapsed, limit, false));
        assert!(!idle_expired(elapsed, limit, true));
        assert!(!idle_expired(elapsed, None, false));
        assert!(!idle_expired(Duration::from_secs(299), limit, false));
        assert!(idle_expired(Duration::ZERO, Some(Duration::ZERO), false));
    }
}

#[cfg(feature = "engine")]
pub mod audio;
pub mod cache;
#[cfg(feature = "engine")]
pub mod commands;
#[cfg(feature = "engine")]
pub mod engine;
#[cfg(feature = "engine")]
pub mod log_files;
#[cfg(feature = "engine")]
pub mod service;

#[cfg(feature = "engine")]
pub mod telemetry;
