# typelith

The runtime of [Typelith](https://github.com/typelith/typelith), an ahead-of-time compiler for TypeScript, to build with your own Rust code and crates in it.

`lith init --rust` sets up what follows, in a new project or in yours.

```toml
[package]
name = "greeter"
version = "0.1.0"
edition = "2021"

[lib]
crate-type = ["staticlib"]

[dependencies]
typelith = "0.1.0-main"
```

The feature `lapis` adds Lapis UI; without it the runtime is for command line programs.

Until 0.1.0 is released every version is one of `main`, which Cargo takes only when the requirement names it as above. The library is called `lith`:

```rust
lith::native_module!(name = "greeter", owner = "my-app");

#[lith::export]
pub fn greet(name: String) -> String {
    format!("hello {name}")
}

#[lith::export]
pub async fn double(n: f64) -> lith::Result<f64> {
    Ok(n * 2.0)
}
```

`cargo build --release` makes the archive that takes the place of the runtime of the toolchain. Copy `liblith.toml` of this crate to `.cargo/config.toml` and `rust-toolchain.toml` beside your `Cargo.toml` first, which `lith init --rust` does for you. The project names the archive in its `package.json`, and imports the module; the compiler writes the declarations.

```json
{ "name": "my-app", "type": "module", "lith": { "lib": "../greeter/target/release/libgreeter.a" } }
```

```ts
import { double, greet } from "lith:native:greeter";

console.log(greet("world"), await double(21));
```

`owner` is the name of the package that may import the module. The version of this crate has to have the ABI of the toolchain that links the program; the compiler says so when it does not.

More is in the document on [native modules](https://github.com/typelith/typelith/blob/main/docs/toolchain/ffi-and-bindgen.md#native-modules-in-rust).
