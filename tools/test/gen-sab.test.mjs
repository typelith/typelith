// Unified SAB Wire SSOT tests (`tools/wire/{code,version-hash,sab-schemas,sab-codegen}.ts` via `tools/gen.mjs --only sab`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { code, finishFile } from '../wire/code.ts';
import { foldSchemaVersion, formatHex32, schemaHash32 } from '../wire/version-hash.ts';
import {
  PresentedPages, SAB_DEFINITIONS, SAB_RUST_MODULES,
  SqlParametersChannel, SqlRowBatchChannel, UiCommitChannel, UiEventsChannel, WindowMetricsMirror,
} from '../wire/sab-schemas.ts';
import {
  channelVersion, mirrorVersion, pagesVersion, sabGeneratedFiles,
  validateChannel, validateEnum, validateRow,
} from '../wire/sab-codegen.ts';
import {
  WINDOW_METRICS_BYTES, WINDOW_METRICS_VERSION, WindowMetricsReader,
} from '../../packages/lapis/src/protocol/window-metrics.gen.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const asciiMagic = (s) => Buffer.from(s, 'ascii').readUInt32LE(0);

test('code tagged template aligns multi-line arrays and elides empty interpolation lines', () => {
  const fields = ['pub a: u32,', 'pub b: u32,'];
  const nested = [
    code`
      fn alpha() -> u32 {
          1
      }
    `,
    code`
      fn beta() -> u32 {
          2
      }
    `,
  ];
  const rendered = code`
    ${[]}
    pub struct Sample {
        ${fields}
        ${''}
        ${undefined}
        ${false}
    }

    impl Sample {
        ${nested}
    }
  `;
  assert.equal(
    rendered,
    [
      'pub struct Sample {',
      '    pub a: u32,',
      '    pub b: u32,',
      '}',
      '',
      'impl Sample {',
      '    fn alpha() -> u32 {',
      '        1',
      '    }',
      '    fn beta() -> u32 {',
      '        2',
      '    }',
      '}',
    ].join('\n'),
  );

  // Inline empty values keep the surrounding non-empty line intact.
  assert.equal(code`const label = "${''}";`, 'const label = "";');
  assert.equal(finishFile([rendered, '\n\n\n', 'const DONE: u32 = 1;']), `${rendered}\n\nconst DONE: u32 = 1;\n`);
});

test('SHA-256 schemaHash32 and foldSchemaVersion enforce major bits and structural sensitivity', () => {
  const d1 = schemaHash32('channel', ['Probe', 'TEST', 1]);
  assert.equal(d1 >>> 0, d1);
  assert.equal(schemaHash32('channel', ['Probe', 'TEST', 1]), d1);
  assert.notEqual(schemaHash32('mirror', ['Probe', 'TEST', 1]), d1, 'domain separation');
  assert.notEqual(schemaHash32('channel', ['Pro', 'beTEST', 1]), d1, 'length-delimited tokens');
  assert.notEqual(schemaHash32('channel', ['Probe', 'TEST', '1']), d1, 'number vs string token');

  const folded = foldSchemaVersion(0x002a, 'channel', ['Probe', 'TEST', 1]);
  assert.equal(folded >>> 16, 0x002a);
  assert.equal(folded & 0xffff, d1 & 0xffff);
  assert.equal(formatHex32(0x0002_00af), '0x000200af');
  assert.throws(() => foldSchemaVersion(-1, 'channel', []), RangeError);
  assert.throws(() => foldSchemaVersion(0x1_0000, 'channel', []), RangeError);
  assert.throws(() => foldSchemaVersion(1.5, 'channel', []), RangeError);

  // Upper 16 bits carry major version across channel, mirror, and pages schemas.
  assert.equal(channelVersion(UiEventsChannel) >>> 16, 1);
  assert.equal(channelVersion(UiCommitChannel) >>> 16, 2);
  assert.equal(mirrorVersion(WindowMetricsMirror) >>> 16, 1);
  assert.equal(pagesVersion(PresentedPages) >>> 16, 1);
  assert.equal(mirrorVersion({ ...WindowMetricsMirror, major: 9 }) >>> 16, 9);

  // Mirror structural sensitivity: field names, scalar types, and field order.
  const baseMirror = {
    kind: 'mirror', name: 'ProbeMirror', major: 3, ts: 'probe.gen.ts',
    fields: [{ name: 'alpha', scalar: 'u32' }, { name: 'beta', scalar: 'f64' }],
  };
  const mv0 = mirrorVersion(baseMirror);
  assert.equal(mv0 >>> 16, 3);
  assert.notEqual(mirrorVersion({ ...baseMirror, name: 'OtherMirror' }), mv0);
  assert.notEqual(mirrorVersion({ ...baseMirror, fields: [{ name: 'renamed', scalar: 'u32' }, { name: 'beta', scalar: 'f64' }] }), mv0);
  assert.notEqual(mirrorVersion({ ...baseMirror, fields: [{ name: 'alpha', scalar: 'f32' }, { name: 'beta', scalar: 'f64' }] }), mv0);
  assert.notEqual(mirrorVersion({ ...baseMirror, fields: [{ name: 'beta', scalar: 'f64' }, { name: 'alpha', scalar: 'u32' }] }), mv0);

  // Channel structural sensitivity: header words, section names/order/kinds, and row fields.
  const baseRow = { name: 'PairRow', fields: [{ name: 'left', scalar: 'u32' }, { name: 'right', scalar: 'u32' }] };
  const baseChannel = {
    kind: 'channel', name: 'ProbeChannel', magic: 'PRB1', major: 2,
    direction: 'RustToTypeScript', header: ['first', 'second'],
    sections: [
      { name: 'items', body: { kind: 'rows', row: baseRow } },
      { name: 'names', body: { kind: 'pool' } },
      { name: 'values', body: { kind: 'fixed', element: 'u32' } },
    ],
    ts: 'probe.gen.ts',
  };
  const cv0 = channelVersion(baseChannel);
  assert.equal(cv0 >>> 16, 2);
  assert.notEqual(channelVersion({ ...baseChannel, magic: 'PRB2' }), cv0);
  assert.notEqual(channelVersion({ ...baseChannel, header: ['second', 'first'] }), cv0);
  assert.notEqual(channelVersion({
    ...baseChannel,
    sections: [baseChannel.sections[1], baseChannel.sections[0], baseChannel.sections[2]],
  }), cv0);
  assert.notEqual(channelVersion({
    ...baseChannel,
    sections: [
      baseChannel.sections[0],
      baseChannel.sections[1],
      { name: 'values', body: { kind: 'fixed', element: 'f64' } },
    ],
  }), cv0);
  assert.notEqual(channelVersion({
    ...baseChannel,
    sections: [
      { name: 'items', body: { kind: 'rows', row: { name: 'PairRow', fields: [{ name: 'right', scalar: 'u32' }, { name: 'left', scalar: 'u32' }] } } },
      baseChannel.sections[1],
      baseChannel.sections[2],
    ],
  }), cv0);

  // Pages structural sensitivity: control fields, table names, row fields, and pageRows.
  const pv0 = pagesVersion(PresentedPages);
  assert.notEqual(pagesVersion({ ...PresentedPages, pageRows: 2048 }), pv0);
  assert.notEqual(pagesVersion({
    ...PresentedPages,
    control: [{ name: 'scene_sequence_high', scalar: 'u32' }, { name: 'scene_sequence_low', scalar: 'u32' }],
  }), pv0);
  assert.notEqual(pagesVersion({
    ...PresentedPages,
    tables: [{ ...PresentedPages.tables[0], name: 'elements' }, PresentedPages.tables[1]],
  }), pv0);
});

test('sabGeneratedFiles() emits shared sab-wire.gen.ts micro-kernels, formatted Safe-Rust, and matches disk', () => {
  const generated = sabGeneratedFiles();
  for (const def of SAB_DEFINITIONS) assert.ok(generated.has(def.ts), `missing TS output ${def.ts}`);
  for (const mod of SAB_RUST_MODULES) assert.ok(generated.has(mod.path), `missing Rust output ${mod.path}`);

  // Shared runtime micro-kernel emitted once per package (`lapis` and `db`), zero copy-pasted BytePool in protocol files.
  const wireKernels = [...generated.keys()].filter((p) => p.endsWith('/sab-wire.gen.ts'));
  assert.equal(wireKernels.length, 2, `expected sab-wire.gen.ts for lapis and db, got: ${wireKernels.join(', ')}`);
  assert.ok(wireKernels.some((p) => p.startsWith('packages/lapis/')));
  assert.ok(wireKernels.some((p) => p.startsWith('packages/db/')));
  for (const kernelPath of wireKernels) {
    assert.match(generated.get(kernelPath), /\bexport class BytePool\b/);
  }
  for (const [relPath, text] of generated) {
    if (relPath.endsWith('.gen.ts') && !relPath.endsWith('/sab-wire.gen.ts')) {
      assert.doesNotMatch(text, /\bclass BytePool\b/, `${relPath} must not duplicate class BytePool`);
    }
  }
  assert.match(generated.get('packages/db/src/wire/sql-row-batch.gen.ts'), /sab-wire\.gen/);
  assert.match(generated.get('packages/lapis/src/host/protocol/ui-commit.gen.ts'), /sab-wire\.gen/);

  // Multi-line formatted Safe-Rust with precomputed `version: 0x...` and zero >200-char single-line struct blobs.
  for (const mod of SAB_RUST_MODULES) {
    const rs = generated.get(mod.path);
    assert.doesNotMatch(rs, /\bunsafe\b|global_asm!/);
    assert.match(rs, /pub struct \w+ \{\n/, `${mod.path} structs must be multi-line formatted`);
    if (mod.definitions.length > 0) {
      assert.match(rs, /\bversion:\s*0x[0-9a-fA-F_]+\b/, `${mod.path} SCHEMA literal must embed precomputed hex version`);
    }
    for (const line of rs.split('\n')) {
      if (/\bstruct\b|SCHEMA\b|::schema::(?:Channel|Mirror|Pages|Section|Field)\b/.test(line)) {
        assert.ok(line.length <= 200, `${mod.path} contains >200-char single-line struct blob (${line.length} chars): ${line.slice(0, 120)}...`);
      }
    }
  }

  for (const [relPath, expected] of generated) {
    assert.equal(readFileSync(join(ROOT, relPath), 'utf8'), expected, `${relPath} is out of date (run: node tools/gen.mjs --only sab)`);
  }
});

test('window-metrics.bin and pinned binary wire fixtures match generated versions and round-trip', () => {
  assert.equal(WINDOW_METRICS_VERSION, mirrorVersion(WindowMetricsMirror));
  const windowMetrics = readFileSync(join(ROOT, 'packages/lapis/test/sab/window-metrics.bin'));
  assert.equal(windowMetrics.length, WINDOW_METRICS_BYTES);
  assert.equal(windowMetrics.readUInt32LE(4), WINDOW_METRICS_VERSION);

  const sab = new SharedArrayBuffer(WINDOW_METRICS_BYTES);
  new Uint8Array(sab).set(windowMetrics);
  const out = {};
  assert.equal(new WindowMetricsReader(sab).read(out), true);
  assert.equal(out.innerWidth, 1280);
  assert.equal(out.innerHeight, 720.5);
  assert.equal(out.dark, true);
  assert.equal(out.primaryPointer, 1);
  assert.equal(out.state, 1);

  const uiEvents = readFileSync(join(ROOT, 'packages/lapis/test/host/ui-events.bin'));
  assert.equal(uiEvents.readUInt32LE(64), asciiMagic(UiEventsChannel.magic));
  assert.equal(uiEvents.readUInt32LE(68), channelVersion(UiEventsChannel));
  const sqlBatch = readFileSync(join(ROOT, 'packages/db/test/fixtures/sql-row-batch.bin'));
  assert.equal(sqlBatch.readUInt32LE(0), asciiMagic(SqlRowBatchChannel.magic));
  assert.equal(sqlBatch.readUInt32LE(4), channelVersion(SqlRowBatchChannel));
  const sqlParams = readFileSync(join(ROOT, 'packages/db/test/fixtures/sql-parameters.bin'));
  assert.equal(sqlParams.readUInt32LE(64), asciiMagic(SqlParametersChannel.magic));
  assert.equal(sqlParams.readUInt32LE(68), channelVersion(SqlParametersChannel));
});

test('row alignment, banned abbreviations, header/section limits, reserved TS identifiers, and bad flags are rejected', () => {
  const makeSections = (n) => Array.from({ length: n }, (_, i) => ({ name: `part${i}`, body: { kind: 'fixed', element: 'u32' } }));
  const dupRow = { name: 'Item', fields: [{ name: 'count', scalar: 'u32' }, { name: 'x', scalar: 'u32' }] };
  for (const [fn, re] of [
    [() => validateRow({ name: 'OddF64', fields: [{ name: 'a', scalar: 'u32' }, { name: 'b', scalar: 'f64' }] }), /even word/],
    [() => validateRow({ name: 'OddHandle', fields: [{ name: 'a', scalar: 'u32' }, { name: 'h', scalar: 'handle' }] }), /even word/],
    [() => validateRow({ name: 'Short', fields: [{ name: 'a', scalar: 'u32' }] }), /8-byte units/],
    [() => validateRow({ name: 'BadField', fields: [{ name: 'cmd', scalar: 'u32' }, { name: 'b', scalar: 'u32' }] }), /abbreviation `cmd`/],
    [() => validateRow({ name: 'SegWireHeader', fields: [{ name: 'a', scalar: 'u32' }, { name: 'b', scalar: 'u32' }] }), /abbreviation `seg`/],
    [() => validateRow({ name: 'Long', fields: [{ name: 'length', scalar: 'u32' }, { name: 'b', scalar: 'u32' }] }), /length/],
    [() => validateChannel({ kind: 'channel', name: 'Probe', magic: 'AB', direction: 'RustToTypeScript', header: [], sections: [{ name: 'x', body: { kind: 'pool' } }], ts: 'a.ts' }), /four ASCII/],
    [() => validateChannel({ kind: 'channel', name: 'Probe', magic: 'ABCD', major: 65537, direction: 'RustToTypeScript', header: ['a'], sections: [], ts: 'a.ts' }), /65535/],
    [() => validateChannel({ kind: 'channel', name: 'Probe', magic: 'TEST', direction: 'RustToTypeScript', header: ['a', 'b', 'c', 'd', 'e'], sections: [], ts: 'a.ts' }), /four u32 header words/],
    [() => validateChannel({ kind: 'channel', name: 'Probe', magic: 'TEST', direction: 'TypeScriptToRustSlot', control: false, header: [], sections: [{ name: 'a', body: { kind: 'pool' } }], ts: 'a.ts' }), /always has the control line/],
    [() => validateChannel({ kind: 'channel', name: 'Probe', magic: 'TEST', direction: 'TypeScriptToRustSlot', header: [], sections: makeSections(17), ts: 'a.ts' }), /at most 16 sections/],
    [() => mirrorVersion({ kind: 'mirror', name: 'Sample', ts: 'a.ts', fields: [{ name: 'version', scalar: 'u32' }] }), /local called version/],
    [() => mirrorVersion({ kind: 'mirror', name: 'Sample', ts: 'a.ts', fields: [{ name: 'default', scalar: 'u32' }] }), /reserved word/],
    [() => pagesVersion({ kind: 'pages', name: 'Sample', pageRows: 8, ts: 'a.ts', control: [{ name: 'count', scalar: 'u32' }], tables: [{ name: 'items', row: dupRow }] }), /local called count/],
    [() => validateEnum({ name: 'Bits', kind: 'flags', ts: 'a.ts', tsSyntax: 'const-enum', rustRepr: 'u32', variants: [{ name: 'A', value: 1 }, { name: 'B', value: 3 }] }), /single bit/],
    [() => validateEnum({ name: 'ZeroFlag', kind: 'flags', ts: 'a.ts', tsSyntax: 'const-enum', rustRepr: 'u32', variants: [{ name: 'None', value: 0 }] }), /single bit/],
  ]) assert.throws(fn, re);

  assert.doesNotThrow(() => validateRow({ name: 'ValidStrings', fields: [{ name: 'strings', scalar: 'u32' }, { name: 'reserved', scalar: 'u32' }] }));
  assert.doesNotThrow(() => validateChannel({ kind: 'channel', name: 'Probe', magic: 'TEST', direction: 'TypeScriptToRustSlot', header: [], sections: makeSections(16), ts: 'a.ts' }));
});
