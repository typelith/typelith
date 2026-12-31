import { launchHot } from './dev-client.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNodeCliHost } from '../../host-node/src/cli-host.mjs';

test('a tool exceeding the combined 64 MiB output limit fails even if it would exit successfully', async () => {
  const result = await createNodeCliHost().runTool(process.execPath, ['-e', `
    const chunk = Buffer.alloc(1 << 20, 120);
    for (let i = 0; i < 33; i++) {
      process.stdout.write(chunk);
      process.stderr.write(chunk);
    }
  `]);
  assert.equal(result.status, -1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /ENOBUFS/);
});

test('running program exposes exit status and can be terminated', async () => {
  const host = createNodeCliHost();
  assert.equal(await host.start(process.execPath, ['-e', 'process.exit(23)']).exited, 23);
  const child = host.start(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  child.kill();
  assert.equal(await child.exited, 143);
  child.kill(); // Already reaped: no second completion or exception.
});


test('watchSupport.start injects a bidirectional dev channel without replacing stdio', { timeout: 10000 }, async t => {
  const host = createNodeCliHost();
  const { app, channel } = await launchHot(t, (...args) => host.watchSupport.start(...args));
  await channel.write({ version: 1, type: "dev.command", upper: true, data: "patch" });
  assert.equal((await channel.read(5000)).data, "PATCH");
  assert.equal(await app.exited, 0);
});

test('watchSupport.start owns the hot connection through a clean exit', { timeout: 10000 }, async t => {
  const host = createNodeCliHost();
  const { app, channel } = await launchHot(t, (...args) => host.watchSupport.start(...args));
  const packet = { version: 1, type: "dev.stream", event: "chunk", kind: "codeArena", id: 1,
    owner: null, offset: 0, data: new TextEncoder().encode("ping-tcp") };
  await channel.write(packet);
  assert.deepEqual(await channel.read(5000), packet);
  assert.equal(await app.exited, 0);
});

test('dev session owns an exclusive worktree lock across executor replacements', () => {
  const host = createNodeCliHost();
  const dir = host.makeTempDir('lith-dev-lock-');
  try {
    const ws = host.watchSupport;
    const library = ws.library();
    const lock = host.join(dir, 'dev.lock');
    const release = ws.acquireDevSession(library, lock);
    try {
      assert.throws(() => ws.acquireDevSession(library, lock), /dev session lock/);
      const other = ws.acquireDevSession(library, host.join(dir, 'other.lock'));
      other();
    } finally { release(); }
    const next = ws.acquireDevSession(library, lock);
    release(); // the handle it had may be that of the next one now
    assert.throws(() => ws.acquireDevSession(library, lock), /dev session lock/);
    next();
    ws.acquireDevSession(library, lock)();
  } finally { host.removeDir(dir); }
});
