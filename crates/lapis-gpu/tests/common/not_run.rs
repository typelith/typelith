/// A libtest test cannot report "skipped" once it has started: it returns and counts as passed. This line says that it did not
/// run. It goes straight to stderr because libtest hides the `eprintln!` of a passing test. The gate counts these lines
/// (the reason matches tools/gates/test-skips.mjs).
pub fn not_run(reason: std::fmt::Arguments) {
    use std::io::Write;
    let thread = std::thread::current();
    let line = format!("NOT-RUN environment {}: NOT RUN: {reason}\n", thread.name().unwrap_or("?"));
    std::io::stderr().write_all(line.as_bytes()).unwrap();
}
