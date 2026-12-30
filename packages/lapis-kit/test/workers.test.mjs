import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { transform } from '@lapisui/compiler';
import { join, resolve } from 'node:path';
import { project } from './consumer.mjs';
import { nativeLith } from "../../../tools/lib/native-lith.mjs";

test('renderTest on Node uses the same screens and assertions as lith test', async () => {
  const file = new URL('./native/workers/headless.tsx', import.meta.url);
  const hooks = registerHooks({
    load(url, context, next) {
      if (url !== file.href) return next(url, context);
      const { code } = transform({ file: file.pathname, text: readFileSync(file, 'utf8') });
      return { format: 'module', source: code, shortCircuit: true };
    },
  });
  try {
    const screens = await import(file.href);
    screens.tabs();
    screens.stackTabs();
    await screens.motion();
    await screens.image();
    await screens.imageLoader();
    await screens.resource();
    await screens.inlineSource();
  } finally { hooks.deregister(); }
});

// A dev build and a release one register the classes, icons and fonts in different ways.
describe('workers', { concurrency: availableParallelism() }, () => {
  for (const mode of [[], ['--release']]) test(['windows of several test files, each in its Worker, have their styles', ...mode].join(' '), async () => {
    const run = await new Promise(done => execFile(nativeLith(), ['test', ...mode, '--jobs', '2', '.'], { cwd: join(project, 'workers'), encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 26,
      env: { ...process.env, LITH_UI_WINDOW: '0', LITH_UI_RENDERER: 'reference' } }, (error, stdout, stderr) => done({ status: error ? error.code ?? error.signal : 0, stdout, stderr })));
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.doesNotMatch(run.stderr, /unknown class/);
    assert.doesNotMatch(run.stdout + run.stderr, /value does not match its declared type|nothing catches this error of an <Await>/);
  });
});
