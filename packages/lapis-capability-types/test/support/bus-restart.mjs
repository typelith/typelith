import assert from "node:assert/strict";
import { test } from "node:test";

// Keep the real republish loop. A daemon may have answered a call before its socket closes,
// yet the export's closed event reaches the host while that answer is still in flight.
export function testBusRestart(what, start, member) {
  function setup(t) {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    return {
      requests: 0, owner: null, releases: 0, exports: [], current: null,
      openBus() {
        if (this.current && !this.current.closed) return this.current;
        const self = this;
        const conn = {
          closed: false,
          export() {
            const closed = Promise.withResolvers();
            self.exports.push(closed.resolve);
            return { closed: closed.promise, set() {}, emit() {}, close() { closed.resolve(); }, [Symbol.dispose]() { this.close(); } };
          },
          async requestName(name) {
            self.requests++;
            self.owner = name;
            await self.answer("requestName", 1);
            return {
              name,
              async release() {
                if (conn.closed) return;
                self.releases++;
                if (self.owner === name) self.owner = null;
              },
            };
          },
        };
        this.current = conn;
        return conn;
      },
      async end() {
        this.owner = null;
        if (this.current) this.current.closed = true;
        for (const resolve of this.exports.splice(0)) resolve();
        await Promise.resolve();
        await Promise.resolve();
      },
      nameHasOwner() { return this.answer("nameHasOwner", true); },
      interrupt() {
        this.pending = Promise.withResolvers();
        return this.pending;
      },
      async answer(call, value) {
        if (call === member && this.pending) {
          const reply = this.pending;
          this.pending = null;
          await Promise.resolve(); // the host is now awaiting this call
          await this.end();
          await reply.promise;
        }
        return value;
      },
      async tick(ms, requests) {
        await Promise.resolve();
        await Promise.resolve();
        t.mock.timers.tick(ms);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(this.requests, requests, "RequestName count");
      },
    };
  }

  for (const first of [true, false]) {
    test(`${what} loses the bus before the ${first ? "first" : "retry"} ${member} reply`, async t => {
      const bus = setup(t);
      if (first) bus.interrupt().resolve();
      const handle = await start(bus);
      assert.equal(bus.requests, 1);
      if (!first) {
        await bus.end();
        const reply = bus.interrupt();
        await bus.tick(1000, 2);
        await bus.tick(1000, 2); // no second loop while the reply is pending
        reply.resolve();
        await bus.tick(0, 2);
      }
      const lost = first ? 1 : 2;
      assert.equal(bus.owner, null);
      await bus.tick(999, lost);
      await bus.tick(1, lost + 1);
      const name = bus.owner;
      assert.ok(name);
      await bus.tick(1000, lost + 1);
      await bus.end(); // ordinary restart after a successful publication
      await bus.tick(1000, lost + 2);
      assert.equal(bus.owner, name);
      if (bus.registrations) assert.deepEqual(bus.registrations, Array(lost + 1).fill(name));
      await handle.close();
      assert.equal(bus.releases, 1);
      assert.equal(bus.owner, null);
      await bus.tick(1000, lost + 2);
    });
  }

  test(`${what} closes between ended and the retry's ${member} reply`, async t => {
    const bus = setup(t);
    const handle = await start(bus);
    await bus.end();
    const reply = bus.interrupt();
    await bus.tick(1000, 2);
    assert.equal(bus.owner, null);
    const closing = handle.close();
    reply.resolve();
    await closing;
    await bus.tick(0, 2);
    await bus.tick(2000, 2);
    assert.equal(bus.owner, null);
    assert.equal(bus.releases, 0, "do not reconnect to release a name the bus already dropped");
  });
}
