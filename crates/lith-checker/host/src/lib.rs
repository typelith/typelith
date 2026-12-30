//! `lith:native:compiler`: the Intl data generator, the start of another version of `lith`, and how `lith` ends.
#![forbid(unsafe_code)]

mod stop;

use std::process::Command;

lith::native_module!(name = "compiler", owner = "@typelith/host-native");

/// The Intl data package of a program with these locales and feature groups (crates/lith-intl-datagen).
#[lith::export]
pub fn intl_data(locales: Vec<String>, groups: Vec<String>) -> Result<Vec<u8>, String> {
    lith_intl_datagen::export(&locales, &groups).map_err(|e| format!("intl data: {e}"))
}

/// Runs `exe` in place of this process, with `LITH_HOME` naming its toolchain and `LITH_TOOLCHAIN` the version that was chosen; without
/// a version the caller named the directory. Where a process cannot be replaced it runs as a child, and the answer is its exit code.
#[lith::export]
pub fn run_instead(exe: &str, args: Vec<String>, home: &str, version: &str) -> Result<f64, String> {
    let mut command = Command::new(exe);
    command.args(args).env("LITH_HOME", home);
    match version {
        "" => command.env_remove("LITH_TOOLCHAIN"),
        version => command.env("LITH_TOOLCHAIN", version),
    };
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        Err(format!("{exe}: {}", command.exec()))
    }
    // Not known: whether the child lives on when only this process is ended. It is in no list of `stop.rs`, and nobody has tried it on Windows
    #[cfg(not(unix))]
    command.status().map(|status| f64::from(status.code().unwrap_or(1))).map_err(|e| format!("{exe}: {e}"))
}
