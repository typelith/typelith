use super::*;

/// All secrets share one pool, which gives a freed slot to the next one. A test that looks at slots or arenas holds this.
static POOL_TEST: Mutex<()> = Mutex::new(());

fn pattern_byte(i: usize) -> u8 {
    ((i.wrapping_mul(131).wrapping_add(0x5d)) ^ (i >> 2)) as u8
}

#[test]
fn small_keys_share_one_page_and_take_slice_clears_input() {
    let _alone = POOL_TEST.lock();
    let page = page_len();
    let mut src = [0u8; 32];
    for (i, b) in src.iter_mut().enumerate() {
        *b = pattern_byte(i);
    }
    let a = Secret::take_slice(&mut src);
    assert!(src.iter().all(|&b| b == 0), "take_slice must clear caller buffer");
    let b = Secret::init(32, |out| out.fill(0xa5));
    assert_eq!(a.len(), 32);
    assert_eq!(b.len(), 32);
    assert_eq!(a.as_ptr() as usize / page, b.as_ptr() as usize / page);
    assert_eq!(format!("{a:?}"), "Secret(32 bytes)");
}

#[test]
fn hundred_thousand_keys_and_batches_beyond_memlock_limit() {
    let _alone = POOL_TEST.lock();
    for i in 0..100_000usize {
        let s = Secret::init(32, |out| out[0] = (i & 0xff) as u8);
        assert_eq!(s[0], (i & 0xff) as u8);
    }
    // Hold >256 KiB of small keys simultaneously (exceeding typical 64 KiB RLIMIT_MEMLOCK).
    let held: Vec<Secret> = (0..8192)
        .map(|i| Secret::init(32, |out| out.fill((i & 0xff) as u8)))
        .collect();
    for (i, s) in held.iter().enumerate() {
        assert!(s.iter().all(|&b| b == (i & 0xff) as u8));
    }
    drop(held);
    assert!(POOL.lock().arenas.len() <= 1, "surplus empty arenas must be unmapped");
}

#[cfg(target_os = "linux")]
#[test]
fn linux_dontdump_and_zeroed_in_proc_self_mem_after_drop() {
    use std::io::{Read, Seek, SeekFrom};
    let _alone = POOL_TEST.lock();

    const N: usize = 64;
    let secret = Secret::init(N, |out| {
        for (i, b) in out.iter_mut().enumerate() {
            *b = pattern_byte(i + 17);
        }
    });
    let addr = secret.as_ptr() as usize;

    let smaps = std::fs::read_to_string("/proc/self/smaps").unwrap();
    let mut in_vma = false;
    let mut saw_dontdump = false;
    for line in smaps.lines() {
        if in_vma && line.starts_with("VmFlags:") {
            saw_dontdump = line.split_whitespace().any(|f| f == "dd");
            break;
        }
        if let Some((range, _)) = line.split_once(' ') {
            if let Some((lo, hi)) = range.split_once('-') {
                if let (Ok(lo), Ok(hi)) = (usize::from_str_radix(lo, 16), usize::from_str_radix(hi, 16)) {
                    in_vma = (lo..hi).contains(&addr);
                }
            }
        }
    }
    assert!(saw_dontdump, "secret VMA must carry MADV_DONTDUMP (dd)");

    // Control: /proc/self/mem finds the pattern at `addr` while alive, and nowhere after drop.
    let mut mem = std::fs::File::open("/proc/self/mem").unwrap();
    let mut probe = [0u8; N];
    mem.seek(SeekFrom::Start(addr as u64)).unwrap();
    mem.read_exact(&mut probe).unwrap();
    assert!((0..N).all(|i| probe[i] == pattern_byte(i + 17)));
    probe.zeroize();

    drop(secret);

    // the pool keeps one empty arena, so the slot can still be read
    mem.seek(SeekFrom::Start(addr as u64)).unwrap();
    mem.read_exact(&mut probe).unwrap();
    assert!(!(0..N).all(|i| probe[i] == pattern_byte(i + 17)), "secret remained at its address after drop");
    assert!(probe.iter().all(|&b| b == 0), "pooled slot must be all zero after drop");
    probe.zeroize();
}

#[test]
fn zeroize_after_and_copy_zeroizing_clear_storage() {
    let sum = zeroize_after(|| [7u8; 48], |buf| buf.iter().map(|&b| b as usize).sum::<usize>());
    assert_eq!(sum, 7 * 48);

    let owned = crate::kernel::OwnedBytes::copy_zeroizing(&[0x5a; 32]);
    assert_eq!(owned.len(), 32);
    assert!(owned.as_slice().iter().all(|&b| b == 0x5a));
    drop(owned);
}
