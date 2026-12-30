import { execFileSync, spawnSync } from 'node:child_process';
import { checkRecords } from './acceptance.mjs';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { emptyNotRun, skipKind } from './test-skips.mjs';
import { stripRustComments } from './lex-strip.mjs';

import { byHand, checkStrayTests } from './stray-tests.mjs';
import { tracked } from './tracked.mjs';
import { SUITES } from './catalogue.mjs';
import { CHECKER_CRATE } from '../build/liblith-cas.mjs';
export { tracked };

export function testFiles(root) {
  return Object.values(nodePlan(root)).flat().map(f => join(root, f)).sort();
}

export function toolTestFiles(root) {
  return tracked(root).filter(f => f.startsWith('tools/') && f.endsWith('.test.mjs')).map(f => join(root, f));
}

export function exactlyOnce(universe, groups) {
  const owners = new Map(universe.map(f => [f, []]));
  for (const [step, files] of Object.entries(groups)) for (const file of files) {
    if (!owners.has(file)) throw Error('Unknown test in ' + step + ': ' + file);
    owners.get(file).push(step);
  }
  const errors = [...owners].filter(([, steps]) => steps.length !== 1);
  if (errors.length) throw Error(errors.map(([f, steps]) => f + ': ' + (steps.join(' + ') || 'unassigned')).join('\n'));
}

// A test under formal/ must be reachable from a group check.sh actually invokes.
// Do not silently move an orphaned canary to the ordinary Node environment.
function formalTests(root) {
  const read = file => readFileSync(join(root, 'formal', file), 'utf8');
  const check = read('check.sh');
  const groups = /^groups=\(([^)]+)\)/m.exec(check)?.[1].split(/\s+/) ?? [];
  const files = [];
  if (!check.includes('for group in "${groups[@]}"; do') || !/^\s*"\$group"\s*$/m.test(check)) throw Error('missing formal group invocation');
  for (const [, fn, script] of check.matchAll(/^(\w+)\(\) \{ source (\S+); \}$/gm)) {
    if (!groups.includes(fn)) continue;
    for (const [, file] of read(script).matchAll(/^node --test ([\w./-]+\.test\.mjs)$/gm)) files.push(join('formal', file));
  }
  return files;
}

/** The test files named on a command line, each of them one the step node-tests runs. */
export function selectedTests(root, names, plan = nodePlan(root)) {
  const steps = new Map(Object.entries(plan).flatMap(([step, files]) => files.map(f => [f, step])));
  return new Set(names.map(name => {
    const file = relative(root, resolve(name)).replaceAll('\\', '/'), step = steps.get(file);
    if (step === undefined) throw Error(file + ' is not a tracked Node test');
    if (!['node-tests', 'node-watch', 'node-serial'].includes(step)) throw Error(file + ' belongs to another step: --step ' + step);
    return file;
  }));
}

/** The steps that are one test file of the compiler each. */
/** The steps that are one test file of the compiler each. */
export const canaries = {
  'std-reachability-canaries': 'e2e-std-reachability',
  'u8-hot-canary': 'e2e-typed-access',
  'int32-hot-canary': 'e2e-int32-hot',
};
const compilerTest = name => 'packages/compiler/test/' + name + '.test.mjs';
export const canaryFile = name => compilerTest(canaries[name]);
// They run with each other, one per core, after the other tests: 5 rounds and 5 beside a load, all green. Among
// the other tests, which keep every core and the disk busy, nobody has tried them.
export const watchTests = [
  'driver-macro-watch-e2e', 'driver-watch-e2e', 'driver-watch-hosts-e2e', 'driver-watch-hot-e2e', 'e2e-hot-call-member', 'e2e-lapis-hot', 'e2e-lapis-props-hot',
].map(compilerTest);

export function nodePlan(root, tree = tracked(root)) {
  const subprojects = tree.filter(f => /\/tests?\/.*\/package\.json$/.test(f)).map(f => f.slice(0, -'package.json'.length));
  const tsTests = tree.filter(f => /\.test\.[cm]?tsx?$/.test(f) && !/(^|\/)(fixtures|golden|trace)\//.test(f) &&
    !subprojects.some(dir => f.startsWith(dir)));
  if (tsTests.length) throw Error('Node gate tests must use .test.mjs (found TypeScript test files that node-tests would skip): ' + tsTests.join(', '));
  // pnpm-workspace.yaml has a single packages/* glob. Git paths always use '/'.
  const workspaces = new Set(readdirSync(join(root, 'packages'))
    .filter(pkg => existsSync(join(root, 'packages', pkg, 'package.json'))));
  const tests = tree.filter(f => f.endsWith('.test.mjs'));
  // A suite that is a step of its own has its files to itself; every other file is in one suite of node-tests
  const ofItsOwn = Object.fromEntries(SUITES.filter(s => s.files && s.step !== 'node-tests').map(s => [s.step, tests.filter(f => s.files.test(f))]));
  const suites = SUITES.filter(s => s.step === 'node-tests');
  const groups = { 'formal-lean': formalTests(root),
    'node-watch': watchTests,
    // One at a time: the first two measure how long an update and a wait in the queue take
    'node-serial': [compilerTest('e2e-watch-bench'), 'tools/test/joblock.test.mjs', ...(tree.includes('packages/os-tester/test/macos-e2e.test.mjs') ? ['packages/os-tester/test/macos-e2e.test.mjs'] : [])],
    ...ofItsOwn };
  const dedicated = new Set(Object.values(groups).flat());
  groups['node-tests'] = tests.filter(f => !dedicated.has(f) && suites.some(s => s.files.test(f)) &&
    (!f.startsWith('packages/') || workspaces.has(f.split('/')[1])));
  exactlyOnce(tests, groups);
  const shared = tests.filter(f => suites.filter(s => s.files.test(f)).length > 1);
  if (shared.length) throw Error('in two suites of catalogue.mjs: ' + shared.join(', '));
  checkRecords(tree, groups);
  return groups;
}

// Supported test profiles, not the power set of unrelated platform switches.
// Any feature outside default closure must have a reviewed profile.
const reviewedDefaults = {
  'lith-bytes-rt': 'encoding io',
  'lith-core': 'rt tokio', 'lith-dbus': '', 'lith-jni': '', 'lith-swift': '', 'lith-winrt': '',
  lith: 'rt io net fs process crypto intl vfs compress encoding ffi tokio',
  'lith-io': 'rt fs net process vfs compress', 'lith-prebuild': '',
  lapis: 'gpu vector', 'lapis-host': 'lapis-platform', 'lapis-path': 'tess', 'lapis-gpu': 'metal',
};
const extra = {
  'lith-core': 'embed ffi jni-fake napi process test-probes winrt-fake',
  'lith-dbus': 'native', lith: 'embed host-launcher runtime',
  'lith-runtime': 'api-tests host-launcher',
  'lith-prebuild': 'os-tester superset test-probes', 'lith-db': 'test-codecs',
  'lith-presentation': 'os-tester test-probes', lapis: 'os-tester rt runtime text-harfrust vulkan',
  'lapis-host': 'launcher os-tester test-probes', 'lapis-gpu': 'vulkan',
  'lith-jni': 'native', 'lith-swift': 'native', 'lith-winrt': 'native winrt-fake',
};

const CARGO_STEP_ORDER = ['default', 'members', 'api-tests', 'rt', 'loom', 'inspect', 'runtime-all', 'all'];
const MR_CARGO_STEPS = new Set(['default', 'members', 'api-tests', 'rt', 'loom']);
// The SAB models (lith-core src/sab/loom_tests.rs) exist only under this cfg. Its own target directory: other RUSTFLAGS
// change every fingerprint.
const LOOM_ARGS = ['test', '--locked', '-p', 'lith-core', '--release', '--target-dir', 'target/loom', '--lib', 'sab::loom'];
// The inspector build of the runtime (cfg(lith_inspect), set by LITH_INSPECT=1): the packages whose code reads the cfg, with the features it needs
// them to have. Every step under the cfg shares a target directory of its own.
const INSPECT_PACKAGES = { 'lith-core': [], 'lith-inspector': [], 'lith-io': [], 'lith-runtime': [], lith: [], lapis: ['runtime'] };
const INSPECT_ENV = { LITH_INSPECT: '1' };
const underInspect = step => step === 'inspect' || step === 'all' || step === 'runtime-all';

function cargoArgsFor(step, packages, { allDefault = false, manifest } = {}) {
  const args = ['test', '--locked', '--no-fail-fast'];
  if (!allDefault) args.push(...packages.flatMap(name => ['-p', name]));
  if (underInspect(step)) args.push('--target-dir', 'target/inspect');
  if (step === 'all' || step === 'runtime-all') args.push('--all-features');
  else if (step === 'inspect') {
    const features = packages.flatMap(name => (INSPECT_PACKAGES[name] ?? []).map(f => name + '/' + f));
    if (features.length) args.push('--features', features.join(','));
  } else if (!['default', 'members'].includes(step)) args.push('--features', step);
  if (manifest && manifest !== 'Cargo.toml') args.push('--manifest-path', manifest);
  return args;
}

export function cargoPlan(metadata, profiles = extra) {
  const groups = new Map();
  const universe = [];
  for (const id of metadata.workspace_members) {
    const { name, features, targets } = metadata.packages.find(p => p.id === id);
    if (features.default?.slice().sort().join(' ') !== reviewedDefaults[name]?.split(' ').sort().join(' '))
      throw Error(name + ': unknown feature combination default=' + features.default);
    function closure(keys) {
      const enabled = new Set(keys);
      for (const key of enabled) for (const implied of features[key] ?? [])
        if (Object.hasOwn(features, implied)) enabled.add(implied);
      return enabled;
    }
    const defaults = closure(features.default ? ['default'] : []);
    const optional = profiles[name]?.split(' ') ?? [];
    const diff = new Set(Object.keys(features)).symmetricDifference(new Set([...defaults, ...optional]));
    if (diff.size) throw Error(name + ': unknown feature combination ' + [...diff]);
    const base = metadata.workspace_default_members.includes(id) ? 'default' : 'members';
    const variants = [[base, defaults]];
    for (const feature of ['api-tests', 'rt']) {
      if (optional.includes(feature) && (feature !== 'rt' || name === 'lapis'))
        variants.push([feature, closure([...defaults, feature])]);
    }
    if (optional.length && !variants.some(([, enabled]) => enabled.size === Object.keys(features).length)) {
      // api-tests links lith as a dev dependency. Unifying it with lith/runtime
      // links two copies of the runtime into the same test executable.
      variants.push([name === 'lith-runtime' ? 'runtime-all' : 'all', new Set(Object.keys(features))]);
    }
    if (INSPECT_PACKAGES[name]) variants.push(['inspect', closure([...defaults, ...INSPECT_PACKAGES[name]])]);
    const assignments = new Map(variants.map(([step]) => [step, []]));
    for (const target of targets.filter(t => t.test || t.doctest)) {
      const required = target['required-features'] ?? [];
      const requested = closure([...defaults, ...required]);
      if (!variants.some(([, keys]) => keys.symmetricDifference(requested).size === 0))
        throw Error(name + ': unknown required features ' + required);
      for (const [step, enabled] of variants) {
        if (!required.every(f => enabled.has(f))) continue;
        const key = name + '/' + target.kind + '/' + target.name + '[' + [...enabled].sort() + ']' + (step === 'inspect' ? '+lith_inspect' : '');
        const tests = assignments.get(step);
        if (target.test) tests.push(key);
        if (target.doctest) tests.push(key + '/doc');
      }
    }
    for (const [step, keys] of assignments) {
      universe.push(...keys);
      const group = groups.get(step) ?? { packages: [], tests: [] };
      if (keys.length) {
        group.tests.push(...keys);
        group.packages.push(name);
        groups.set(step, group);
      }
    }
  }
  if (metadata.packages.some(p => p.name === 'lith-core')) {
    const tests = ['lith-core/lib/lith_core[lith_loom]'];
    universe.push(...tests);
    groups.set('loom', { packages: ['lith-core'], tests });
  }
  const orderedSteps = [
    ...CARGO_STEP_ORDER.filter(s => groups.has(s)),
    ...[...groups.keys()].filter(s => !CARGO_STEP_ORDER.includes(s)).sort(),
  ];
  const plan = {};
  for (const step of orderedSteps) {
    const { packages, tests } = groups.get(step);
    if (!tests.length) continue;
    const loom = step === 'loom';
    const args = loom ? [...LOOM_ARGS] : cargoArgsFor(step, packages, { allDefault: step === 'default' });
    const tier = MR_CARGO_STEPS.has(step) ? 'mr' : 'daily';
    plan['cargo-test-' + step] = {
      args, tests, packages, step, tier, ...loom && { rustflags: '--cfg lith_loom' },
      ...underInspect(step) && { env: INSPECT_ENV },
    };
  }
  exactlyOnce(universe, Object.fromEntries(Object.entries(plan).map(([k, v]) => [k, v.tests])));
  return plan;
}

// Narrow a discovered cargo group to the affected crates for `--changed` MR runs,
// keeping `tests` aligned with `-p` so cargoTests still checks launched === tests.length.
export function filterCargoGroup(group, affectedCrates, changedPaths = [], crateDirToName = new Map()) {
  if (group.manifest && group.manifest !== 'Cargo.toml') {
    const prefix = dirname(group.manifest) + '/';
    if (changedPaths.some(p => p.startsWith(prefix))) return group;
    const sortedDirs = [...crateDirToName.keys()].sort((a, b) => b.length - a.length);
    const enclosingDir = sortedDirs.find(d => group.manifest === d || group.manifest.startsWith(d + '/'));
    if (enclosingDir && affectedCrates.has(crateDirToName.get(enclosingDir))) return group;
    return null;
  }
  const selected = group.packages.filter(p => affectedCrates.has(p));
  if (selected.length === 0) return null;
  if (selected.length === group.packages.length) return group;
  const selectedSet = new Set(selected);
  return {
    ...group,
    packages: selected,
    args: cargoArgsFor(group.step, selected, { allDefault: false, manifest: group.manifest }),
    tests: group.tests.filter(t => selectedSet.has(t.split('/')[0])),
  };
}

// What ran and what did not. libtest prints an ignored test with its reason; a test that finds its environment missing after it
// started can only return, which libtest counts as passed: it writes "NOT-RUN environment <test>: <reason>" to stderr instead
// (crates/lapis-gpu/tests/common/not_run.rs), and is taken off the passed count here.
export function cargoOutcome(stdout, stderr) {
  const returned = [...stderr.matchAll(/^NOT-RUN environment (.+?): (NOT RUN: .*)$/gm)];
  const ignored = [...stdout.matchAll(/^test (.+) \.\.\. ignored(?:, (.*))?$/gm)];
  const summaries = [...stdout.matchAll(/^test result: \w+\. (\d+) passed/gm)];
  const notRun = emptyNotRun();
  const lines = [], problems = [];
  for (const [, test, reason] of [...returned, ...ignored]) {
    const kind = skipKind(reason);
    if (kind) { notRun[kind]++; lines.push(`NOT-RUN ${kind} ${test}: ${reason}`); }
    else problems.push(`PROBLEM ${test}: did not run and should have: ${reason ?? 'no reason'}`);
  }
  return { passed: summaries.reduce((n, m) => n + Number(m[1]), 0) - returned.length, notRun, lines, problems };
}

// Check Cargo's actual launches (including custom harnesses without a
// libtest summary). A dependency build cannot satisfy a target assignment.
export function cargoTests(root, name, group) {
  const { args, tests, rustflags, env } = group;
  if (!tests.length) return { name, ok: false, why: 'no Cargo test target' };
  // The count below reads Cargo's normal messages: quiet ones are not there, verbose ones call every compiler "Running" too
  const result = spawnSync('cargo', args, {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 256 << 20,
    env: { ...process.env, CARGO_TERM_COLOR: 'never', CARGO_TERM_QUIET: 'false', CARGO_TERM_VERBOSE: 'false', ...rustflags && { RUSTFLAGS: rustflags }, ...env },
  });
  const out = result.stdout ?? '', log = result.stderr ?? '';
  process.stdout.write(out);
  process.stderr.write(log);
  const launched = log.match(/^\s*(?:Running |Doc-tests )/gm)?.length ?? 0;
  const { passed, notRun, lines, problems } = cargoOutcome(out, log);
  // A filtered group must prove that its filter still selects something.
  const empty = (rustflags || env) && passed === 0;
  const ok = result.status === 0 && launched === tests.length && !empty && problems.length === 0;
  const why = result.error?.message ?? ('rc=' + result.status + ' launched=' + launched + '/' + tests.length + ' passed=' + passed
    + (empty ? ' and no test passed' : '') + (problems.length ? ' unaccounted=' + problems.length : ''));
  for (const line of [...lines, ...problems]) console.log(line);
  console.log('RESULT', name, why);
  return { name, ok, why, notRunTests: notRun };
}

/** The checker of the native compiler is in no Cargo step: Cargo cannot even read its manifest before tsrs/prepare.sh has fetched the
 * sources, and its library needs the allocator of a program, as lith-prebuild does. Programs made with the native compiler test it.
 * A Rust test there, or in the crate of the compiler's own module below it, would run nowhere, so it is an error. */
function checkerHasNoTests(root, tree) {
  const tests = tree.filter(f => f.startsWith(CHECKER_CRATE + '/') && f.endsWith('.rs') && (/\/(?:tests|benches)\//.test(f) ||
    /#\s*\[\s*(?:test|bench)\b/.test(stripRustComments(readFileSync(join(root, f), 'utf8'), { blankStrings: true }))));
  if (tests.length) throw Error('no Cargo step runs the tests in ' + tests.join(', '));
}

export function discoverCargo(root, tree = tracked(root)) {
  const entries = [];
  const manifests = tree.filter(f => f === 'Cargo.toml' || f.endsWith('/Cargo.toml'));
  const owners = {};
  const seen = new Set();
  let members = 0;
  // A fixture can be a standalone workspace with its own lock and targets.
  // Process parents first and let Cargo resolve globs and implicit members.
  for (const file of manifests.sort((a, b) => a.length - b.length || a.localeCompare(b))) {
    if (seen.has(file)) continue;
    if (file.startsWith(CHECKER_CRATE + '/')) {
      checkerHasNoTests(root, tree);
      owners[file] = [file];
      continue;
    }
    const args = ['metadata', '--locked', '--no-deps', '--format-version', '1', '--manifest-path', file];
    const metadata = JSON.parse(execFileSync('cargo', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 << 20 }));
    const paths = metadata.packages.filter(p => metadata.workspace_members.includes(p.id)).map(p => relative(root, p.manifest_path));
    members += paths.length;
    owners[file] = [...new Set([file, ...paths])];
    for (const path of owners[file]) seen.add(path);
    for (const [step, group] of Object.entries(cargoPlan(metadata))) {
      if (file !== 'Cargo.toml') group.args.push('--manifest-path', file);
      group.manifest = file;
      entries.push([file === 'Cargo.toml' ? step : step + ':' + file, group]);
    }
  }
  exactlyOnce(manifests, owners);
  const tierRank = g => (g.tier === 'mr' ? 0 : 1);
  entries.sort(([, a], [, b]) => tierRank(a) - tierRank(b));
  return { cargo: Object.fromEntries(entries), members };
}

// Heavy tiers validate Cargo features in discoverCargo when constructing the plan. Light discovery needs no Cargo.
export function testDiscovery(root, tree = tracked(root), node = nodePlan, hand = byHand) {
  const name = 'test-discovery';
  try {
    checkStrayTests(root, tree, hand);
    const files = Object.values(node(root, tree)).flat().length;
    return { name, ok: true, why: files + ' Node files' };
  } catch (error) {
    console.error(name + ': ' + error.message);
    return { name, ok: false, why: error.message.split('\n')[0] };
  }
}

export function discover(root) {
  const tree = tracked(root);
  const node = nodePlan(root, tree);
  const { cargo, members } = discoverCargo(root, tree);
  for (const [step, tests] of Object.entries(node)) for (const file of tests) console.log('ASSIGN', step, file);
  for (const [step, { args, tests }] of Object.entries(cargo)) {
    console.log('COMMAND', step, 'cargo', ...args);
    for (const test of tests) console.log('ASSIGN', step, test);
  }
  console.log('NOT TESTED BY CARGO', CHECKER_CRATE + ': no Rust tests, the steps with the native compiler test it');
  console.log('discovery:', Object.values(node).flat().length, 'Node files,', members, 'Cargo members');
  return { node, cargo };
}
