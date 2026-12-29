// Reference: test/parallel/test-fs-promises.js, test-fs-error-messages.js (code / syscall / path / name on error objects)
type Fields = { name: string; code?: string; syscall?: string; path?: string; dest?: string; errno?: number };
function fields(f: () => void): string {
  try { f(); return "no error"; } catch (e) {
    const x = e as Fields;
    return [x.name, x.code, x.syscall, x.path?.split(dir).join("<d>"), x.dest?.split(dir).join("<d>"), x.errno].map(v => String(v)).join("|");
  }
}
check("open", () => fields(() => { fs.readFileSync(p("nope")); }));
check("rename", () => fields(() => { fs.renameSync(p("nope"), p("x")); }));
check("mkdir", () => fields(() => { fs.mkdirSync(p("no/x")); }));
