import assert from "node:assert/strict";
import { test } from "node:test";

// Keep the real republish loop. A daemon may have answered a call before its socket closes,
// yet the export's ended event reaches the host while that answer is still in flight.
export function testBusRestart(what, start, member) {
  function setup(t) {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    return {
      requests: 0, owner: null, releases: 0,
      exportObjects(_bus, handler) {
        this.handler = handler;
        return { register() {}, unregister() {}, setProperty() {}, close() {} };
      },
      end() {
        this.owner = null;
        this.handler.ended();
      },
      requestName(name) {
        this.requests++;
        this.owner = name;
        return this.answer("requestName", 1);
      },
      nameHasOwner() { return this.answer("nameHasOwner", true); },
      async releaseName(name) {
        this.releases++;
        if (this.owner === name) this.owner = null;
      },
      interrupt() {
        this.pending = Promise.withResolvers();
        return this.pending;
      },
      async answer(call, value) {
        if (call === member && this.pending) {
          const reply = this.pending;
          this.pending = null;
          await Promise.resolve(); // the host is now awaiting this call
          this.end();
          await reply.promise;
        }
        return value;
      },
      async tick(ms, requests) {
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
        bus.end();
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
      bus.end(); // ordinary restart after a successful publication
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
    bus.end();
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
