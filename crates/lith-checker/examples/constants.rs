//! The values of the constants that the front end names, for tools/wire/checker-gen.mjs.
fn main() {
    for (name, value, _) in lith_checker::flags::ROWS {
        println!("{name} {value}");
    }
}
