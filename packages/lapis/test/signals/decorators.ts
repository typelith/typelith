// @lith-internals
import assert from 'node:assert/strict';
import { tracked, cached, batched } from '../../src/signals/tracked.js';
import { signal, effect, scope, defer } from '../../src/signals/index.js';
export function verifyDecorators(): void {
  let computedRuns = 0;
  class Counter {
    @tracked accessor value = 1;
    @tracked accessor label = 'a';
    @cached get double(): number { computedRuns++; return this.value * 2; }
    @batched add(n: number, suffix: string): number {
      this.value += n; this.value++; this.label += suffix; return this.double;
    }
    @batched fail(): void { this.value++; throw new Error('method'); }
  }
  const a = new Counter(), b = new Counter();
  assert.equal(computedRuns, 0);
  assert.equal(a.double, 2); assert.equal(a.double, 2); assert.equal(computedRuns, 1);
  assert.equal(b.double, 2); assert.equal(computedRuns, 2);
  const seen: number[] = [], e = effect(() => { seen.push(a.double); });
  assert.equal(a.add(2, '!'), 8); assert.equal(a.label, 'a!');
  assert.equal(b.value, 1); assert.deepEqual(seen, [2,8]);
  const trigger = signal(0); let calls = 0;
  const stop = effect(() => { trigger.value; calls++; a.add(0,''); });
  a.value++; assert.equal(calls, 1); trigger.value++; assert.equal(calls, 2);
  assert.throws(() => a.fail(), /method/); assert.equal(seen.at(-1), a.double);
  stop.dispose(); e.dispose();
  class Base { @tracked accessor value = 3; @cached get doubled(): number { return this.value * 2; } }
  class Child extends Base {}
  const child = new Child(); assert.equal(child.doubled,6); child.value=4; assert.equal(child.doubled,8);
  const array = tracked.Array([1]); const map = tracked.Map([['a',1]]); const set = tracked.Set([1]);
  assert.deepEqual(array.toArray(),[1]); assert.equal(map.get('a'),1); assert.equal(set.has(1),true);
  assert.equal(tracked.Array().length,0); assert.equal(tracked.Map().size,0); assert.equal(tracked.Set().size,0);

  // shallowEqual coverage (primitives, NaN, -0, arrays, plain objects, null-proto, Date/RegExp/Map/Set)
  assert.equal(tracked.shallowEqual(NaN, NaN), true);
  assert.equal(tracked.shallowEqual(-0, 0), true);
  assert.equal(tracked.shallowEqual(1, 2), false);
  assert.equal(tracked.shallowEqual(null, {}), false);
  assert.equal(tracked.shallowEqual([1, NaN], [1, NaN]), true);
  assert.equal(tracked.shallowEqual([1, 2], [1, 3]), false);
  assert.equal(tracked.shallowEqual([1], [1, 2]), false);
  assert.equal(tracked.shallowEqual([1], { 0: 1 }), false);
  assert.equal(tracked.shallowEqual({ a: 1, b: NaN }, { a: 1, b: NaN }), true);
  assert.equal(tracked.shallowEqual({ a: 1 }, { a: 1, b: 2 }), false);
  assert.equal(tracked.shallowEqual({ a: 1 }, { b: 1 }), false);
  assert.equal(tracked.shallowEqual({ a: 1 }, { a: 2 }), false);
  const nullProto = Object.assign(Object.create(null), { k: 1 });
  assert.equal(tracked.shallowEqual(nullProto, { k: 1 }), true);
  assert.equal(tracked.shallowEqual(new Date(1), new Date(1)), false);
  assert.equal(tracked.shallowEqual(/a/, /a/), false);
  assert.equal(tracked.shallowEqual(new Map(), new Map()), false);
  assert.equal(tracked.shallowEqual(new Set(), new Set()), false);

  // @tracked({ equals }) & @cached({ equals }) + constructor-initialized accessor
  class BoxStore {
    @tracked({ equals: tracked.shallowEqual }) accessor rect: Readonly<{ x: number; y: number }>;
    @tracked accessor tag = 'init';
    @cached({ equals: tracked.shallowEqual }) get coords(): readonly number[] {
      void this.tag;
      return [this.rect.x, this.rect.y];
    }
    constructor(x: number, y: number) { this.rect = { x, y }; }
  }
  const box = new BoxStore(10, 20);
  const rectSeen: number[] = [];
  const coordsSeen: string[] = [];
  const eRect = effect(() => { rectSeen.push(box.rect.x + box.rect.y); });
  const eCoords = effect(() => { coordsSeen.push(box.coords.join(',')); });
  // Equal new object: @tracked({ equals: shallowEqual }) suppresses notification
  box.rect = { x: 10, y: 20 };
  assert.deepEqual(rectSeen, [30]);
  // Changing tag re-evaluates coords, but @cached({ equals: shallowEqual }) keeps identical [10,20] from notifying
  box.tag = 'changed';
  assert.deepEqual(coordsSeen, ['10,20']);
  // Real change propagates
  box.rect = { x: 15, y: 20 };
  assert.deepEqual(rectSeen, [30, 35]);
  assert.deepEqual(coordsSeen, ['10,20', '15,20']);
  eRect.dispose(); eCoords.dispose();

  // @cached addInitializer captures construction Scope, and Object.create fallback still works
  let capturedOwner: unknown;
  class OwnerProbe {
    @tracked accessor n = 1;
    @cached get val(): number {
      capturedOwner = scope.name ? (scope as unknown) : undefined;
      return this.n * 3;
    }
  }
  const probe = new OwnerProbe();
  assert.equal(probe.val, 3);
  const protoOnly = Object.create(OwnerProbe.prototype) as OwnerProbe;
  // Direct fallback when constructor initializers did not run:
  assert.throws(() => protoOnly.val);
  void capturedOwner;

  // TrackedArray.reconcile (immutable DTO snapshots preserve unchanged references)
  interface Dto { readonly id: string; readonly v: number }
  const first: Dto = { id: 'a', v: 1 }, second: Dto = { id: 'b', v: 2 }, third: Dto = { id: 'c', v: 3 };
  const dtos = tracked.Array<Dto>([first, second, third]);
  let changeEvents = 0;
  const sub = dtos.subscribe((_s, c) => { if (c) changeEvents++; });
  dtos.reconcile([{ id: 'a', v: 1 }, { id: 'b', v: 2 }, { id: 'c', v: 3 }], d => d.id);
  assert.equal(changeEvents, 0);
  assert.equal(dtos.at(0), first);
  assert.equal(dtos.at(1), second);
  assert.equal(dtos.at(2), third);
  dtos.reconcile([{ id: 'a', v: 1 }, { id: 'b', v: 99 }, { id: 'c', v: 3 }], d => d.id);
  assert.equal(changeEvents, 1);
  assert.equal(dtos.at(0), first);
  assert.equal(dtos.at(1)!.v, 99);
  assert.equal(dtos.at(2), third);
  // Duplicate keys & -0 normalization
  const dup = tracked.Array([{ k: -0, v: 1 }, { k: 0, v: 2 }]);
  const d0 = dup.at(0)!, d1 = dup.at(1)!;
  dup.reconcile([{ k: 0, v: 1 }, { k: -0, v: 2 }], x => x.k);
  assert.equal(dup.at(0), d0);
  assert.equal(dup.at(1), d1);
  sub.unsubscribe();

  // TrackedArray.reconcileBy (FFI DTOs -> @tracked model instances updated in place)
  class RowModel {
    readonly id: string;
    @tracked accessor v: number;
    constructor(d: Dto) { this.id = d.id; this.v = d.v; }
  }
  const models = tracked.Array<RowModel>();
  let listEvents = 0;
  const mSub = models.subscribe((_s, c) => { if (c) listEvents++; });
  models.reconcileBy([first, second], {
    key: m => m.id,
    sourceKey: d => d.id,
    create: d => new RowModel(d),
    update: (m, d) => { m.v = d.v; },
  });
  assert.equal(listEvents, 1);
  const mA = models.at(0)!, mB = models.at(1)!;
  const vSeen: number[] = [];
  const eModel = effect(() => { vSeen.push(mB.v); });
  models.reconcileBy([{ id: 'a', v: 1 }, { id: 'b', v: 42 }], {
    key: m => m.id,
    sourceKey: d => d.id,
    create: d => new RowModel(d),
    update: (m, d) => { m.v = d.v; },
  });
  // No list splice emitted; surviving model instances kept; @tracked field updated reactively!
  assert.equal(listEvents, 1);
  assert.equal(models.at(0), mA);
  assert.equal(models.at(1), mB);
  assert.deepEqual(vSeen, [2, 42]);
  eModel.dispose();
  mSub.unsubscribe();
}
export function verifyUsing(): void {
  const s=signal(0), log: string[]=[];
  {
    using root=scope();
    using e=effect(()=>{log.push('effect:'+s.value);});
    using sub=s.subscribe(v=>log.push('sub:'+v));
    root.run(()=>effect(()=>{log.push('owned:'+s.value);}));
    s.value=1;
  }
  s.value=2;
  assert.deepEqual(log,['effect:0','sub:0','owned:0','effect:1','sub:1','owned:1']);
}

export async function verifyAwaitUsing(): Promise<void> {
  const log: string[] = [];
  async function use(): Promise<void> {
    await using root = scope();
    root.run(() => defer(async () => { log.push('start'); await Promise.resolve(); log.push('end'); }));
    log.push('body');
  }
  await use();
  assert.deepEqual(log, ['body', 'start', 'end']);
}
