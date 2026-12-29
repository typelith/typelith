//! Nanosecond clocks. Monotonic values have an unspecified epoch, are comparable
//! only inside this process, and are the sole clock accepted by wait deadlines.
//! Wall time is signed nanoseconds since the Unix epoch and may move backwards.
//!
//! Implementation: the monotonic clock is `std::time::Instant` with its epoch at the first read (`entry::run_entry` reads it at the start,
//! so monotonic values are about nanoseconds since program start); wall time is `SystemTime`.
use super::Result;

pub fn monotonic() -> Result<u64> {
    static ORIGIN: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    let origin = *ORIGIN.get_or_init(std::time::Instant::now);
    Ok(u64::try_from(origin.elapsed().as_nanos()).unwrap_or(u64::MAX))
}

/// `SystemTime` (CLOCK_REALTIME on Unix, GetSystemTimePreciseAsFileTime on Windows; negative before the epoch).
pub fn wall() -> Result<i128> {
    match std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH) {
        Ok(after) => Ok(after.as_nanos() as i128),
        Err(before) => Ok(-(before.duration().as_nanos() as i128)),
    }
}

#[no_mangle]
pub extern "C" fn lithrt_host_time_now() -> f64 {
    match wall() {
        Ok(ns) => (ns as f64) / 1_000_000.0,
        Err(_) => 0.0,
    }
}

#[no_mangle]
pub extern "C" fn lithrt_host_time_monotonic() -> f64 {
    match monotonic() {
        Ok(ns) => (ns as f64) / 1_000_000.0,
        Err(_) => 0.0,
    }
}

const _: lith_abi::LithrtHostTimeNowFn = lithrt_host_time_now;
const _: lith_abi::LithrtHostTimeMonotonicFn = lithrt_host_time_monotonic;
const _: lith_abi::LithrtHostTzOffsetFn = lithrt_host_tz_offset;
const _: lith_abi::LithrtHostTzDstFn = lithrt_host_tz_dst;
const _: lith_abi::LithrtHostTzNameFn = lithrt_host_tz_name;

/// The offset of local time from UTC at `t_ms` in milliseconds, and whether it is daylight time (no time: 0, false).
#[cfg(unix)]
fn local(t_ms: f64) -> (f64, bool) {
    if !t_ms.is_finite() { return (0.0, false); }
    lith_core::platform::time::local_time(libm::floor(t_ms / 1000.0) as i64)
        .map_or((0.0, false), |(seconds, dst)| (seconds as f64 * 1000.0, dst))
}
#[cfg(windows)]
fn local(t_ms: f64) -> (f64, bool) {
    // read once, as tzset is above; the same name `lithrt_host_tz_name` gives
    static ZONE: std::sync::OnceLock<super::zone::Zone> = std::sync::OnceLock::new();
    ZONE.get_or_init(|| super::zone::Zone::named(&tz_name())).local(t_ms)
}

#[no_mangle]
pub extern "C" fn lithrt_host_tz_offset(t_ms: f64) -> f64 {
    local(t_ms).0
}

#[no_mangle]
pub extern "C" fn lithrt_host_tz_dst(t_ms: f64) -> bool {
    local(t_ms).1
}

/// Honor explicit process overrides before asking the platform for its IANA zone.
fn zone_override(value: &str) -> Option<&str> {
    let name = value.strip_prefix(':').unwrap_or(value);
    // As libc, which Date asks: that file is the system's zone, and no name or another file is UTC.
    match name {
        "/etc/localtime" => None,
        "" => Some("UTC"),
        _ if name.starts_with('/') => Some(name.rsplit_once("zoneinfo/").map_or("UTC", |(_, zone)| zone)),
        _ => Some(name),
    }
}

fn tz_name() -> String {
    #[cfg(unix)]
    lith_core::platform::time::ensure_tzset();
    if let Ok(value) = std::env::var("TZ") {
        if let Some(zone) = zone_override(&value) { return zone.to_owned(); }
    }
    iana_time_zone::get_timezone().unwrap_or_else(|_| "UTC".into())
}

#[no_mangle]
pub unsafe extern "C" fn lithrt_host_tz_name(
    iso: *mut lith_abi::Isolate,
) -> lith_abi::ObjectPtr<lith_abi::StringHeader> {
    if iso.is_null() {
        return lith_abi::ObjectPtr::null();
    }
    let heap = &mut *crate::isolate::lithrt_isolate_heap(iso).cast::<crate::heap::Heap>();
    let text = crate::object::string::from_utf8(heap, tz_name().as_bytes(), crate::gc::count::Birth::Normal);
    lith_abi::ObjectPtr::from_header(text.cast())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zone_names_accept_tz_paths_and_labels() {
        assert_eq!(zone_override(":/usr/share/zoneinfo/Asia/Tokyo"), Some("Asia/Tokyo"));
        assert_eq!(zone_override(":UTC"), Some("UTC"));
        assert_eq!(zone_override(""), Some("UTC"));
        assert_eq!(zone_override("/private/localtime"), Some("UTC"));
        assert_eq!(zone_override(":/etc/localtime"), None);
    }

    /// Local time is the system's: this year's offsets as .NET reads them from Windows (run it in a zone other than UTC).
    #[cfg(windows)]
    #[test]
    fn offsets_are_those_of_the_system_zone() {
        let day = 86_400_000.0;
        let now = libm::floor(lithrt_host_time_now() / day) * day;
        for t in (0..12).map(|month| now - f64::from(month) * 30.0 * day) {
            let script = format!("[TimeZoneInfo]::Local.GetUtcOffset([DateTimeOffset]::FromUnixTimeMilliseconds({t})).TotalMilliseconds");
            let out = std::process::Command::new("powershell").args(["-NoProfile", "-Command", &script]).env_remove("TZ").output().unwrap();
            let system: f64 = String::from_utf8(out.stdout).unwrap().trim().parse().unwrap();
            assert_eq!(super::super::zone::Zone::named(&iana_time_zone::get_timezone().unwrap()).local(t).0, system, "at {t}");
            if std::env::var_os("TZ").is_none() {
                assert_eq!(lithrt_host_tz_offset(t), system, "at {t}");
            }
        }
    }

    #[test]
    fn c_time_entries_are_finite_and_monotonic() {
        let now = lithrt_host_time_now();
        assert!(now.is_finite() && now >= 0.0);
        let t0 = lithrt_host_time_monotonic();
        let t1 = lithrt_host_time_monotonic();
        assert!(t0.is_finite() && t0 >= 0.0);
        assert!(t1.is_finite() && t1 >= t0);
        assert_eq!(lithrt_host_tz_offset(f64::NAN), 0.0);
        assert_eq!(lithrt_host_tz_offset(f64::INFINITY), 0.0);
        assert!(!lithrt_host_tz_dst(f64::NAN));
        assert!(lithrt_host_tz_offset(0.0).is_finite());
        assert!(unsafe { lithrt_host_tz_name(core::ptr::null_mut()) }.0.is_null());
    }
}
