// Nested nullable counting loops (upstream regress 0.12.0 #219 shape) on lone surrogates, surrogate halves without /u,
// and valid input. Lone-surrogate inputs take the regress UTF-16 backtracker (no rewrite glue);
// this shape terminates there. Ledger:
for (const s of ["\ud83d", "😀", "kk", "k\t"]) {
  for (const f of ["", "u", "v"]) {
    const re = new RegExp("((k?){1,2}?){0,2}\\t", f);
    console.log(f, JSON.stringify(re.exec(s)), JSON.stringify(s.split(re)));
  }
}
