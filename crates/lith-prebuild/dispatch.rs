//! Offline ~/.lith/bin/lith launcher. No Cargo, registry or shell at dispatch time.
#![forbid(unsafe_code)]

use serde_json::Value;
use std::env;
use std::ffi::OsString;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::process::Command;

fn read(path: &Path) -> io::Result<Value> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| {
            io::Error::new(ErrorKind::InvalidData, format!("{}: {e}", path.display()))
        }),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Value::Null),
        Err(e) => Err(e),
    }
}

/// The toolchain directory, and its version unless the caller named the directory.
fn prefix(data: &Path, cwd: &Path, home: Option<OsString>, explicit_lib: bool) -> io::Result<(PathBuf, Option<String>)> {
    if let Some(path) = home.filter(|v| !v.is_empty()) {
        return Ok((PathBuf::from(path), None));
    }
    let mut pin = Value::Null;
    if !explicit_lib {
        for dir in cwd.ancestors() {
            let project = read(&dir.join("package.json"))?;
            if let Some(v) = project.pointer("/lith/toolchain") {
                pin = v.clone();
                break;
            }
        }
    }
    if pin.is_null() {
        pin = read(&data.join("config.json"))?["defaultToolchain"].take();
    }
    let version = pin.as_str().unwrap_or_default();
    if !version.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        || !version.bytes().all(|b| b.is_ascii_alphanumeric() || b".-+_".contains(&b))
    {
        return Err(io::Error::new(ErrorKind::InvalidInput, "missing or invalid toolchain version"));
    }
    Ok((data.join("toolchains").join(version), Some(version.to_owned())))
}

fn launch() -> io::Result<()> {
    let data = env::var_os("LITH_DATA_DIR").map(PathBuf::from)
        .or_else(|| env::home_dir().map(|p| p.join(".lith")))
        .ok_or_else(|| io::Error::new(ErrorKind::NotFound, "LITH_DATA_DIR"))?;
    let args: Vec<_> = env::args_os().skip(1).collect();
    let explicit = args.iter().take_while(|v| *v != "--")
        .any(|v| v == "--lib" || v.to_string_lossy().starts_with("--lib="));
    let (root, version) = prefix(&data, &env::current_dir()?, env::var_os("LITH_HOME"), explicit)?;
    let exe = root.join("bin").join(format!("lith{}", env::consts::EXE_SUFFIX));
    if !exe.is_file() || exe.canonicalize()? == env::current_exe()?.canonicalize()? {
        return Err(io::Error::new(ErrorKind::NotFound, exe.display().to_string()));
    }
    let mut command = Command::new(exe);
    command.env("LITH_HOME", root).args(args);
    // The driver holds a chosen version against the project's pin, and a directory that the caller named against nothing
    match version {
        Some(version) => command.env("LITH_TOOLCHAIN", version),
        None => command.env_remove("LITH_TOOLCHAIN"),
    };
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        Err(command.exec())
    }
    #[cfg(not(unix))]
    std::process::exit(command.status()?.code().unwrap_or(1))
}

fn main() {
    if let Err(error) = launch() {
        eprintln!("lith: {error}. Run lith toolchain prepare");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn precedence_and_missing_versions() {
        let data = env::temp_dir().join(format!("lith-dispatch-{}", std::process::id()));
        fs::create_dir(&data).unwrap();
        let select = |lib| prefix(&data, &data, None, lib);
        fs::write(data.join("config.json"), r#"{"defaultToolchain":"stable"}"#).unwrap();
        fs::write(data.join("package.json"), r#"{"lith":{"toolchain":"1.2.0"}}"#).unwrap();
        assert_eq!(select(false).unwrap(), (data.join("toolchains/1.2.0"), Some("1.2.0".into())));
        assert_eq!(select(true).unwrap(), (data.join("toolchains/stable"), Some("stable".into())));
        fs::write(data.join("package.json"), "{").unwrap();
        assert!(select(false).unwrap_err().to_string().contains("package.json: "));
        fs::write(data.join("package.json"), r#"{"lith":{"toolchain":"../bad"}}"#).unwrap();
        assert!(select(false).is_err());
        assert_eq!(prefix(&data, &data, Some("local".into()), false).unwrap(), (PathBuf::from("local"), None));
        fs::remove_dir_all(data).unwrap();
    }
}
