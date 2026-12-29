// Reference: test/parallel/test-fs-rm.js (failure midway: the tree holds a directory that cannot be removed). Run as an ordinary user.
fs.writeFileSync(p("probe"), "x");
fs.chmodSync(p("probe"), 0);
let privileged = true;
try { fs.readFileSync(p("probe")); } catch { privileged = false; }
if (privileged) throw new Error("permission checks are empty when run with DAC override (root, or uid 0 of a user namespace)");
fs.rmSync(p("probe"));
fs.mkdirSync(p("t/locked"), { recursive: true });
fs.writeFileSync(p("t/locked/f"), "x");
fs.chmodSync(p("t/locked"), 0o500);
const code = (f: () => void): string | undefined => { try { f(); return "no error"; } catch (e) { return (e as { code?: string }).code; } };
check("rm fails", () => code(() => fs.rmSync(p("t"), { recursive: true })));
check("force still fails", () => code(() => fs.rmSync(p("t"), { recursive: true, force: true })));
check("file left", () => fs.existsSync(p("t/locked/f")));
await checkAsync("p rm fails", async () => {
  try { await fs.rm(p("t"), { recursive: true }); return "no error"; } catch (e) { return (e as { code?: string }).code; }
});
fs.chmodSync(p("t/locked"), 0o700);
check("then works", () => fs.rmSync(p("t"), { recursive: true }));
