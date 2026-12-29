import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startHotProgram } from '../src/hot-program.mjs';

import { launchHot } from '../../compiler/test/dev-client.mjs';
import { InspectorGateway } from '../../compiler/src/driver/inspector/gateway.ts';
import { listenInspector } from '../src/inspector.mjs';
import { stopProgram } from '../../compiler/src/driver/watch/stop-program.ts';

test('startHotProgram round-trips over authenticated TCP and honours read timeout', { timeout: 15000 }, async t => {
  const { app, channel } = await launchHot(t, startHotProgram);
  const hello = { version: 1, type: 'dev.command', data: 'hello' };
  await channel.write(hello);
  assert.deepEqual(await channel.read(5000), hello);
  assert.equal(await app.exited, 0);

  const gateway = await InspectorGateway.open(listenInspector, 0, 'tcp://127.0.0.1:0', '', false, false);
  t.after(() => gateway.close());
  const slow = startHotProgram(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'],
    { ...process.env, LITH_DEV_ENDPOINT: gateway.endpoint, LITH_DEV_KEY: gateway.key, LITH_DEV_HOT: '1' });
  try {
    assert.equal(await gateway.channel.read(50), undefined);
  } finally {
    slow.kill();
    await slow.exited;
  }
});

test('stopProgram gives a program its grace period, then ends it', { timeout: 15000 }, async () => {
  const run = async (onTerm, graceMs) => {
    let ready;
    const started = new Promise(resolve => { ready = resolve; });
    const app = startHotProgram(process.execPath,
      ['-e', `process.on("SIGTERM", () => { ${onTerm} }); setInterval(() => {}, 1000); console.log("up")`], process.env, ready);
    await started;
    await stopProgram(app, 'SIGTERM', graceMs);
    return app.exited;
  };
  assert.equal(await run('setTimeout(() => process.exit(3), 50)', 10000), 3);
  assert.equal(await run('', 100), 137);
});

test('a helper that keeps the output of a program does not keep the program from ending', { timeout: 30000 }, async t => {
  let text = '';
  const app = startHotProgram(process.execPath, ['-e', `
    const helper = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'ignore'] });
    process.stdout.write('helper=' + helper.pid + ' ' + 'x'.repeat(300000) + 'end', () => process.exit(4));`], process.env, part => { text += part; });
  t.after(() => { const pid = /helper=(\d+)/.exec(text)?.[1]; if (pid) process.kill(Number(pid), 'SIGKILL'); });
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(resolve, 10000, 'still waiting'); });
  assert.equal(await Promise.race([app.exited, late]), 4);
  clearTimeout(timer);
  assert.match(text, /x{300000}end$/);
});
