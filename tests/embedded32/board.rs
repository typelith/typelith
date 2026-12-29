//! QEMU MPS2-AN505 secure boot and Arm semihosting.
use core::arch::{asm, global_asm};

global_asm!(".section .vectors,\"a\"", ".word 0x30008000", ".word reset");

pub fn exit(code: u32) -> ! {
    let args = [0x20026u32, code];
    unsafe { asm!("bkpt 0xab", in("r0") 0x20, in("r1") &args, options(noreturn)) }
}

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! { exit(1) }

#[no_mangle]
unsafe extern "C" fn reset() -> ! {
    // Enable CP10 and CP11 before entering any code with float arguments.
    core::ptr::write_volatile(0xe000_ed88 as *mut u32, 0xf << 20);
    asm!("dsb", "isb");
    crate::run()
}
