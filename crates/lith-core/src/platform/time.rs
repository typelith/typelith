// localtime_r does not read TZ, so call tzset once before first use (std has no time zone interface; the conversion itself still goes through libc)
extern "C" {
    fn tzset();
}
pub fn ensure_tzset() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| unsafe { tzset() });
}

pub fn local_time(seconds: i64) -> Option<(i64, bool)> {
    ensure_tzset();
    let time = seconds as libc::time_t;
    let mut out = core::mem::MaybeUninit::<libc::tm>::uninit();
    if unsafe { libc::localtime_r(&time, out.as_mut_ptr()) }.is_null() {
        None
    } else {
        let tm = unsafe { out.assume_init() };
        Some((tm.tm_gmtoff, tm.tm_isdst > 0))
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn epoch_has_a_local_offset_and_overflow_is_rejected() {
        let (offset, _) = super::local_time(0).expect("local epoch");
        assert!(offset.abs() <= 24 * 60 * 60);
        assert_eq!(super::local_time(i64::MAX), None);
    }
}
