// @lith-internals
import { tracked, cached, batched } from '../../src/signals/tracked.js';
import type { ReadonlyTrackedArray, ReadonlyTrackedMap, ReadonlyTrackedSet } from '../../src/signals/tracked.js';
import { computed, signal } from '../../src/signals/index.js';
const array=tracked.Array<number>();
// @ts-expect-error Array does not have an index signature
array[0]=1;
// @ts-expect-error no object-literal form
tracked({x:1});
const readonlyArray: ReadonlyTrackedArray<number> = array;
// @ts-expect-error readonly views omit mutations
readonlyArray.push(1);
readonlyArray.subscribe(self=>{
  // @ts-expect-error subscription preserves readonly view
  self.clear();
});
const map: Map<string,number> = tracked.Map<string,number>();
const set: Set<number> = tracked.Set<number>();
const rm: ReadonlyTrackedMap<string,number> = tracked.Map<string,number>();
const rs: ReadonlyTrackedSet<number> = tracked.Set<number>();
// @ts-expect-error readonly map
rm.set('a',1);
// @ts-expect-error readonly set
rs.add(1);
const c=computed(()=>1);
// @ts-expect-error computed is readonly
c.value=2;
// @ts-expect-error removed API
signal(0).set(1);
const mixed=tracked.Array<number|string>();
const numbers: number[]=mixed.filter((x):x is number=>typeof x==='number');
const n: number|undefined=mixed.find((x):x is number=>typeof x==='number');
void map; void set; void numbers; void n;
readonlyArray.forEach((_v,_i,self)=>{
  // @ts-expect-error readonly callbacks also preserve readonly view
  self.set(0,2);
});
tracked.Map<string,number>().subscribe(self=>{
  const map: Map<string,number> = self;
  map.set('x',1);
});
tracked.Set<number>().subscribe(self=>{
  const set: Set<number> = self;
  set.add(1);
});

const parentScope = new (await import('../../src/signals/index.js')).Scope();
const publicParent: import('../../src/signals/index.js').Scope | undefined = parentScope.parent;
// @ts-expect-error parent is readonly
parentScope.parent = undefined;
void publicParent;

const asyncValue = computed.async(async abort => { abort.throwIfAborted(); return 1; });
const asyncType: import('../../src/signals/index.js').AsyncComputed<number> = asyncValue;
const request: Promise<number> = asyncValue.refresh();
// @ts-expect-error async value is readonly
asyncValue.value = 2;
// @ts-expect-error async computed has no set
asyncValue.set(1);
const { action, effect, defer, scope } = await import('../../src/signals/index.js');
const save: import('../../src/signals/index.js').Action<string, number> = action(async (input: string, abort) => {
  abort.throwIfAborted(); return input.length;
}, { concurrency: 'queue' });
// @ts-expect-error concurrency is closed
const wrong = action(async () => 1, { concurrency: 'restart' });
// @ts-expect-error input preserves its type
save.run(1);
// @ts-expect-error action value is readonly
save.value = 1;
// @ts-expect-error effects have no async disposal
void effect(() => {})[Symbol.asyncDispose];
const cleanupOwner = scope();
cleanupOwner.run(() => {
  defer(() => Promise.resolve());
  defer({ [Symbol.asyncDispose]: () => Promise.resolve() });
  defer({ [Symbol.dispose]: () => {} });
});
const cleanup: Promise<void> = cleanupOwner[Symbol.asyncDispose]();
void asyncType; void request; void cleanup; void wrong;
