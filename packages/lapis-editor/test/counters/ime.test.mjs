// Exercise the public platform API without adding a workspace member.
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

test("IME queries on 100k characters without T1", t => {
  const dir = mkdtempSync(join(tmpdir(), "editor-ime-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = relative => JSON.stringify(fileURLToPath(new URL(relative, import.meta.url)))
  const manifest = join(dir, "Cargo.toml")
  copyFileSync(new URL("../../../../Cargo.lock", import.meta.url), join(dir, "Cargo.lock"))
  writeFileSync(
    manifest,
    `[workspace]
[package]
name = "editor-ime"
version = "0.0.0"
edition = "2024"
[dependencies]
lapis-edit = {path = ${path("../../../../crates/lapis-edit")}}
[[test]]
name = "ime"
path = ${path("./ime.rs")}
`,
  )
  execFileSync("cargo", ["test", "--offline", "--manifest-path", manifest, "--test", "ime"], {
    stdio: "inherit",
  })
})
