//! The cache of macro programs compares only the fields of a package.json that are read while compiling. A field that the checker
//! starts to read has to be in that list, or a program made with its old value is taken for the new one.

const CHECKER: &str = include_str!("../../../out/tsrs/crates/tsrs_module/src/packagejson/packagejson.rs");
const LIST: &str = include_str!("../../../packages/compiler/src/fe/spec/package-manifest.ts");

/// Read, but not compared: the version tells two copies of a package apart, whose files are then compared whole, and only the
/// language service reads the other.
const LEFT_OUT: [&str; 2] = ["version", "optionalDependencies"];

#[test]
fn the_fields_that_the_checker_reads_are_compared() {
    let parse = CHECKER.split_once("pub fn parse(").expect("the function that reads a package.json").1;
    let arms = parse.split_once("match name.as_str() {").expect("its fields").1.split_once("_ => {}").expect("their end").0;
    let read: Vec<&str> = arms.lines().filter_map(|line| line.trim().strip_prefix('"')?.split_once("\" =>")).map(|(field, _)| field).collect();
    assert_eq!(read.len(), arms.matches("=>").count(), "{arms}");
    for field in LEFT_OUT {
        assert!(read.contains(&field), "{field} is no longer read");
    }
    let compared: Vec<&str> = LIST.lines().filter(|line| line.starts_with("  \"") || line.contains("_TABLES = [")).flat_map(|line| line.split('"').skip(1).step_by(2)).collect();
    let missing: Vec<&&str> = read.iter().filter(|field| !LEFT_OUT.contains(field) && !compared.contains(field)).collect();
    assert!(missing.is_empty(), "MANIFEST_FIELDS of package-manifest.ts lacks {missing:?}");
}
