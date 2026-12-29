//! What `CreateProcessW` takes, built from a program, its arguments and its environment. Plain logic, tested on every host.

/// The command line from which `CommandLineToArgvW` (and the C runtime) reads back exactly `program` and `args`.
pub fn command_line(program: &str, args: &[String]) -> Vec<u16> {
    let mut line = String::new();
    // The program name has no escapes: it ends at the next quote, which a file name cannot contain.
    line.push('"');
    line.push_str(program);
    line.push('"');
    for arg in args {
        line.push(' ');
        if !arg.is_empty() && !arg.contains([' ', '\t', '\n', '\u{b}', '"']) {
            line.push_str(arg);
            continue;
        }
        line.push('"');
        let mut backslashes = 0;
        for c in arg.chars() {
            match c {
                '\\' => backslashes += 1,
                '"' => {
                    // Backslashes before a quote are escapes: double them, and escape the quote itself.
                    line.extend(std::iter::repeat_n('\\', backslashes + 1));
                    backslashes = 0;
                }
                _ => backslashes = 0,
            }
            line.push(c);
        }
        line.extend(std::iter::repeat_n('\\', backslashes));
        line.push('"');
    }
    wide(&line)
}

/// `K=V` entries as the UTF-16 block `CREATE_UNICODE_ENVIRONMENT` expects: sorted by name without case, the last of equal
/// names kept, ended by an empty string.
pub fn environment_block(env: &[String]) -> Vec<u16> {
    let mut entries: Vec<(String, &str)> = Vec::new();
    for entry in env {
        // a leading '=' belongs to the name ("=C:=C:\dir")
        let Some(end) = entry.char_indices().skip(1).find(|&(_, c)| c == '=').map(|(i, _)| i) else { continue };
        let name = entry[..end].to_uppercase();
        entries.retain(|(n, _)| *n != name);
        entries.push((name, entry));
    }
    entries.sort();
    let mut block: Vec<u16> = entries.iter().flat_map(|(_, e)| wide(e)).collect();
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    block
}

/// `text` as UTF-16 with its terminating zero.
pub fn wide(text: &str) -> Vec<u16> { text.encode_utf16().chain([0]).collect() }

#[cfg(test)]
mod tests {
    use super::*;

    fn text(units: &[u16]) -> String { String::from_utf16(units).unwrap() }

    #[test]
    fn arguments_are_quoted_as_the_c_runtime_reads_them() {
        let line = |args: &[&str]| text(&command_line(r"C:\Program Files\a.exe", &args.iter().map(|s| s.to_string()).collect::<Vec<_>>()));
        assert_eq!(line(&[]), "\"C:\\Program Files\\a.exe\"\0");
        assert_eq!(line(&["plain", "", "a b", "中文"]), "\"C:\\Program Files\\a.exe\" plain \"\" \"a b\" 中文\0");
        assert_eq!(line(&[r"dir\", r"a b\", r#"say "hi""#, r#"x\\"y"#]), "\"C:\\Program Files\\a.exe\" dir\\ \"a b\\\\\" \"say \\\"hi\\\"\" \"x\\\\\\\\\\\"y\"\0");
    }

    #[test]
    fn environment_is_sorted_and_ended_twice() {
        let block = |env: &[&str]| text(&environment_block(&env.iter().map(|s| s.to_string()).collect::<Vec<_>>()));
        assert_eq!(block(&["b=2", "Path=x", "=C:=C:\\d", "PATH=y", "junk", "A=1=1"]), "=C:=C:\\d\0A=1=1\0b=2\0PATH=y\0\0");
        assert_eq!(block(&[]), "\0\0");
    }
}
