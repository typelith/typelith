#!/usr/bin/env node
// Report of risky diff patterns (authorisation cannot be written by the audited party).
// Heuristics flag review candidates, not proofs of a detour. Hard blocks cannot be silenced with detour-ok and are lifted
// ONLY by a maintainer passing `--approve <path>` on the command line; nothing in a commit message,
// trailer or file in the diff can approve anything (the old `Coordinator-Approved:` trailer is gone).
// Usage: node tools/check-detour-diff.mjs [--approve <path>]... <base> <head>; 0 clean, 1 alarms, 2 invalid input.
//
// Hard blocks:
//   forbidden-passlist-deletion   a name deleted from tests/pass-dev.txt or tests/expect-reject.txt without a `# History:` record line naming it
//   forbidden-expected-change     an existing tests/lapis/traces/**/*.expected / *.expected / *.dev.expected / tests/**/expected.jsonl modified or deleted (a new one is fine)
//   forbidden-gate-change         tools/gates.mjs, tools/gates/**, tools/corpus/**, tools/corpus-run.mjs, this tool, the top-level gate scripts or the formal audit / canary files changed
//   forbidden-spec-change         formal/LithFormal/ValueSemantics.lean (read-only spec) or AbiSpec.lean (the ABI source) modified or deleted
//   forbidden-deviation-deletion  tests/trace/**/deviation-* removed
//   forbidden-isolate-current     isolate::current read under crates/lith-runtime/src/object/ (zero tolerance)
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const lossyHeader = /\bfrom_utf8_lossy\s*\(\s*&?(?:(?:v|val|value)\.as_bytes\(\)|\w*header\w*\b|(?:v|value)\b\s*\))/i;
function streamDetour(path, line) {
  if (/^packages\/std\/src\/(?:streams\/(?:readable|writable|pipe|transform)|async\/async-iter)\.ts$/.test(path) && /\.\s*shift\s*\(/.test(line))
    return 'G3: added .shift() in hot stream queue';
  if (/^crates\/lith-io\/src\/http_(?:server|client)\/(?!tests?\.rs$).*\.rs$/.test(path) && lossyHeader.test(line))
    return 'G9: lossy HTTP header conversion';
}
import { ISOLATE_ENTRIES, OBJECT_DIR, objectIsolateReport } from './gates/object-isolate.mjs';
import { recorded } from './corpus/passlist.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const loadIsolateBaseline = () => ({});
const isIsolateChecked = (path) => (path.startsWith(OBJECT_DIR) && path.endsWith('.rs')) || ISOLATE_ENTRIES.some(e => path === e);
const PASS_LISTS = /^tests\/(?:pass-dev|expect-reject|known-red)\.txt$/;
const EXPECTED = /^(?:.*\.(?:dev\.)?expected|(?:.*\/)?expected\.jsonl)$/;
// The value-semantics spec is read-only: any later edit or deletion needs --approve.
// AbiSpec.lean is the ABI source (lake exe lith-formal-gen generates the Rust / TS tables from it), so it is locked the same way.
const READ_ONLY_SPECS = /^formal\/LithFormal\/(?:ValueSemantics|AbiSpec)\.lean$/;
const LAPIS_TRACE_EXPECTED = /^tests\/lapis\/traces\/.*\.expected$/;
// Everything gates.mjs executes or a verifier trusts: gate scripts, formal audit / canary files.
const GATE_OWNED = new RegExp(
  '^(?:tools/' +
  '|formal/(?:Audit\\.lean$|audit\\.required$|check\\.sh$|stamp\\.mjs$|canaries/' +
  // The reviewed theorem manifest, the consumer bindings, the Lean/Node differential and the budget judge.
  '|(?:gc-)?consumers\\.mjs$|differential\\.mjs$|budget\\.mjs$))');

/** Names removed from a pass/reject list that no added `#` line mentions (the `# History:` record). */
function undocumentedRemovals(c) {
  // Sorting or adding a final newline shows up as a deletion plus an addition.
  // Match the entire row so a changed rejection code still requires review.
  const added = new Set(c.lines ?? []);
  const records = (c.lines ?? []).filter(l => l.trimStart().startsWith('#'));
  // pass-dev.txt lines are names; expect-reject.txt lines are `<name> <code> <decision>`: the record must name the program.
  return (c.removedLines ?? []).filter(l => !added.has(l)).map(l => l.trim().split(/\s+/)[0])
    .filter(n => n && !n.startsWith('#') && !recorded(records, n));
}

export function detourAlarms(changes, { approve = [], isolateBaseline } = {}) {
  const approved = new Set(approve);
  const alarms = [];
  const block = (path, text) => { if (!approved.has(path)) alarms.push(text); };
  const layers = [/\/compiler\/src\/fe\//, /\/compiler\/src\/mir\//, /^crates\/lith-runtime\//];
  if (layers.every(re => changes.some(c => re.test(c.path) && c.added > c.deleted))) alarms.push('full-stack: FE + MIR + runtime grew');
  const source = changes.filter(c => /\.(?:ts|mjs|rs)$/.test(c.path) && !/(?:(?:^|\/)tests?\/|\.test\.|(?:^|\/)tests?\.rs$)/.test(c.path));
  const added = source.reduce((n, c) => n + c.added, 0), deleted = source.reduce((n, c) => n + c.deleted, 0);
  if (added - deleted > 250 && deleted * 10 < added) alarms.push(`growth: +${added}/-${deleted}, net >250 with <10% deletion`);

  const objectFiles = new Map(changes.filter(c => isIsolateChecked(c.path) && !c.removed)
    .map(c => [c.path, c.content ?? (c.lines ?? []).join('\n')]));
  for (const problem of objectIsolateReport(objectFiles, isolateBaseline ?? loadIsolateBaseline()).over) {
    const path = problem.split(':')[0];
    block(path, `forbidden-isolate-current: ${problem}`);
  }
  for (const c of changes) {
    const status = c.status ?? (c.removed ? 'D' : 'M');
    if (PASS_LISTS.test(c.path)) {
      if (status === 'D') block(c.path, `forbidden-passlist-deletion: ${c.path} deleted`);
      else for (const name of undocumentedRemovals(c)) block(c.path, `forbidden-passlist-deletion: ${c.path} dropped "${name}" without a "# History:" record naming it`);
    }
    if (LAPIS_TRACE_EXPECTED.test(c.path) && status !== 'A') block(c.path, `forbidden-expected-change: ${c.path} (${status === 'D' ? 'deleted' : 'modified'}; existing Lapis trace transcripts are only changed with --approve)`);
    if (EXPECTED.test(c.path) && status !== 'A') block(c.path, `forbidden-expected-change: ${c.path} (${status === 'D' ? 'deleted' : 'modified'}; existing expectations are only changed with --approve)`);
    if (READ_ONLY_SPECS.test(c.path) && status !== 'A') block(c.path, `forbidden-spec-change: ${c.path} is a read-only spec (edits need --approve)`);
    if (GATE_OWNED.test(c.path)) block(c.path, `forbidden-gate-change: ${c.path} (gate / corpus / detour tooling needs --approve)`);
    if (/^tests\/trace\/(?:.*\/)?deviation-[^/]+(?:\/|$)/.test(c.path) && (c.removed || status === 'D')) {
      block(c.path, `forbidden-deviation-deletion: ${c.path} (needs --approve ${c.path})`);
    }
    if (/^tools\/gates\/(?:privileged-surface|std-(?:let|mutable)-baseline)\.json$/.test(c.path)) block(c.path, `baseline-changed: ${c.path}`);
    if (/\/hir\/(?:schema|tree\/segment)\.ts$|^crates\/lith-abi(?:\/|$)|\/emit\/ir\/m5-abi\.gen\.ts$|\/fe\/spec\/module-keys\.ts$|\/std\/src\/lith\/[^/]+\.d\.ts$/.test(c.path)) {
      // m5-abi owns ABI/root contracts: report the whole file rather than guess table boundaries.
      alarms.push(`central-table: ${c.path}`);
    }
    if (!source.includes(c) || GATE_OWNED.test(c.path)) continue;
    for (const [i, line] of c.lines.entries()) {
      if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) continue;
      const violation = streamDetour(c.path, line);
      if (violation) block(c.path, `${c.path}:${c.at?.[i] ?? i + 1}: ${violation}`);
    }
    const relevant = c.lines.map((line, i) => ({ line, at: c.at?.[i] })).filter(({ line }) =>
      !/^\s*(?:\/\/|\/\*|\*\s|\*\/)/.test(line) && !/\/\/\s*detour-ok:\s*\S/.test(line));
    const code = relevant.map(x => x.line).join('\n');
    const where = re => {
      const hit = relevant.find(x => re.test(x.line));
      return hit ? `${c.path}${hit.at === undefined ? '' : `:${hit.at}`} ${hit.line.trim().slice(0, 120)}` : c.path;
    };
    // A second pass is a second pass whatever the file is called.
    const lateName = /(?:^|\/)(?:[\w]+-)*(?:post|fixup|late|second|repair|patch|redo|again)(?:-[\w]+)*\.[^.]+$/;
    if ((c.added > 0 && lateName.test(c.path)) || /\bpost-[a-z][\w-]*/.test(code)) {
      alarms.push(`post-pass: ${where(/post-[a-z]|new\s+Map/)}`);
    }
    const ledger = /\bnew\s+(?:Weak)?(?:Map|Set)\b|\bRecord<[^>]*>\s*=\s*\{\s*\}|\bObject\s*\.\s*create\s*\(\s*null\s*\)|\bnew\s+Array\s*\(|:\s*(?:number|string)\[\]\s*=\s*\[\s*\]/;
    // Conservative: ledger allocation/type added in the compiler pipeline needs cross-pass ownership review.
    if (/\/compiler\/src\/(?:fe|mir|hir|emit)\//.test(c.path) && ledger.test(code)) alarms.push(`map-ledger candidate: ${where(ledger)}`);
    const receiver = '(?:name|declPath|defKey|moduleKey|specifier|\\w+\\.name|\\w*(?:[Nn]ame|[Kk]ey|[Pp]ath|[Ss]ym|[Ss]ymbol|[Ss]pecifier)\\w*|\\w+\\.Name\\(\\)\\.Text\\(\\))';
    if (new RegExp(`\\b${receiver}\\s*\\.\\s*(?:startsWith|endsWith|slice|substring|split|includes|indexOf|match|replace)\\s*\\(|\\bsym\\s*\\.\\s*(?:startsWith|endsWith|split)\\s*\\(|\\bstrings\\.(?:Contains|HasPrefix|HasSuffix|TrimPrefix|TrimSuffix|Split)\\s*\\([^\\n]{0,180}(?:\\bname\\b|Name\\(\\)\\.Text\\(\\))`).test(code)) {
      alarms.push(`name-parsing candidate: ${where(/\b(?:name|declPath|defKey|moduleKey|specifier|strings\.|sym|key|path)/i)}`);
    }
  }
  return alarms;
}

export function readChanges(base, head, cwd) {
  const git = args => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
  // Resolve commits first so user-supplied refs cannot become diff options or pathspecs.
  const refs = [base, head].map(ref => git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).trim());
  const mergeBase = git(['merge-base', ...refs]).trim();
  const status = new Map();
  const ns = git(['diff', '--no-ext-diff', '--no-renames', '--name-status', '-z', mergeBase, refs[1]]).split('\0').filter(Boolean);
  for (let i = 0; i + 1 < ns.length; i += 2) status.set(ns[i + 1], ns[i][0]);
  const stat = git(['diff', '--no-ext-diff', '--no-renames', '--numstat', '-z', mergeBase, refs[1]]);
  const changes = stat.split('\0').filter(Boolean).map(row => {
    const [, add, del, path] = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(row);
    const patch = execFileSync('git', ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=0', mergeBase, refs[1], '--', path], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_LITERAL_PATHSPECS: '1' } });
    const lines = [], at = [], removedLines = [];
    let lineNo = 0, body = false; // the file header ends at the first hunk: a later `+++` or `---` is content
    for (const line of patch.split('\n')) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
      if (hunk) { lineNo = Number(hunk[1]); body = true; }
      else if (!body) continue;
      else if (line.startsWith('+')) { lines.push(line.slice(1)); at.push(lineNo++); }
      else if (line.startsWith('-')) removedLines.push(line.slice(1));
      else if (line.startsWith(' ')) lineNo++;
    }
    const st = status.get(path) ?? 'M';
    const extra = { status: st };
    if (st === 'D') extra.removed = true;
    else if (isIsolateChecked(path)) extra.content = git(['show', `${refs[1]}:${path}`]);
    return { ...extra, path, added: add === '-' ? 0 : Number(add), deleted: del === '-' ? 0 : Number(del), lines, at, removedLines };
  });
  // Tree-wide hard block: every object/ source (existing and new), changed or not.
  const have = new Set(changes.map(c => c.path));
  const tree = new Set(git(['ls-tree', '-r', '--name-only', '-z', refs[1]]).split('\0').filter(Boolean));
  for (const p of tree) {
    if (!isIsolateChecked(p) || have.has(p)) continue;
    changes.push({ path: p, status: 'M', added: 0, deleted: 0, lines: [], at: [], removedLines: [], content: git(['show', `${refs[1]}:${p}`]), tree: true });
  }
  return changes;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2), approve = [], rest = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--approve') { if (!args[++i]) throw new Error('--approve needs a path'); approve.push(args[i]); } else rest.push(args[i]);
    }
    if (rest.length !== 2) throw new Error('Usage: node tools/check-detour-diff.mjs [--approve <path>]... <base> <head>');
    const changes = readChanges(rest[0], rest[1], resolve(here, '..'));
    const alarms = detourAlarms(changes, { approve });
    for (const alarm of alarms) console.log(`ALARM ${alarm}`);
    for (const p of approve) console.log(`approved on the command line: ${p}`);
    const real = changes.filter(c => !c.tree);
    const add = real.reduce((n, c) => n + c.added, 0), del = real.reduce((n, c) => n + c.deleted, 0);
    console.log(`detour-diff: ${alarms.length ? 'ALARM' : 'PASS'} ${alarms.length} alarms; ${real.length} files; +${add}/-${del}; net ${add - del}`);
    process.exitCode = alarms.length ? 1 : 0;
  } catch (e) { console.error(`detour-diff: ERROR ${e.message}`); process.exitCode = 2; }
}
