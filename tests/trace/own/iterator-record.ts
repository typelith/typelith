// Iterator records cache next, distinguish argument presence, and consume completion values only for yield*.
class RecordResult {
  constructor(private complete: boolean) {}
  get done(): boolean { console.log('done', this.complete); return this.complete; }
  get value(): number { console.log('value', this.complete); return this.complete ? 42 : 7; }
}
class RecordSource implements Iterable<number, number> {
  count = 0;
  reads = 0;
  get next(): (...args: unknown[]) => IteratorResult<number, number> {
    this.reads++;
    console.log('next get', this.reads);
    return (...args: unknown[]): IteratorResult<number, number> => {
      console.log('next call', args.length, args[0]);
      return new RecordResult(this.count++ !== 0);
    };
  }
  [Symbol.iterator](): Iterator<number, number> { return this; }
}
for (const v of new RecordSource()) console.log('for', v);
console.log('from', (Array.from as <T, R>(source: Iterable<T, R>) => T[])(new RecordSource()).join(','));
const [a, b] = new RecordSource();
console.log('destructure', a, b);
function* delegated(source: Iterable<number, number>): Generator<number, number, unknown> {
  return yield* source;
}
const g = delegated(new RecordSource());
console.log('yield', JSON.stringify(g.next()));
console.log('complete', JSON.stringify(g.next(9)));
console.log('after', JSON.stringify(g.next()));

class AbruptSource implements Iterable<number, number> {
  constructor(private mode: number) {}
  next(...args: unknown[]): IteratorResult<number, number> {
    console.log('initial', args.length); return {done:false,value:1};
  }
  get throw(): unknown {
    console.log('get throw');
    if (this.mode === 1) return 1;
    if (this.mode === 2) throw new Error('getter');
    if (this.mode === 3) return undefined;
    return (...args: unknown[]): unknown => {
      console.log('call throw', args.length, args[0]);
      return this.mode === 4 ? 1 : new RecordResult(true);
    };
  }
  get return(): unknown {
    console.log('get return');
    if (this.mode === 1) return 1;
    if (this.mode === 2) throw new Error('getter');
    if (this.mode === 3) return undefined;
    return (...args: unknown[]): unknown => {
      console.log('call return', args.length, args[0]);
      return this.mode === 4 ? 1 : new RecordResult(true);
    };
  }
  [Symbol.iterator](): Iterator<number, number> { return this as unknown as Iterator<number, number>; }
}
for (let mode = 0; mode < 5; mode++) {
  const gt = delegated(new AbruptSource(mode)); gt.next();
  try { console.log('throw result', JSON.stringify(gt.throw(8))); }
  catch(e) { console.log('throw error', e instanceof TypeError ? 'TypeError' : (e as Error).message); }
  console.log('throw after', JSON.stringify(gt.next()));
  const gr = delegated(new AbruptSource(mode)); gr.next();
  try { console.log('return result', JSON.stringify(gr.return(9))); }
  catch(e) { console.log('return error', e instanceof TypeError ? 'TypeError' : (e as Error).message); }
  console.log('return after', JSON.stringify(gr.next()));
}
class EmptySource {
  get next(): unknown { console.log('empty next get'); return 1; }
  return(): IteratorResult<number> { console.log('empty close'); return {done:true,value:undefined}; }
  [Symbol.iterator](): Iterator<number> { return this as unknown as Iterator<number>; }
}
const [] = new EmptySource();

class ReceiverSource implements Iterable<number> {
  count = 0;
  next(): IteratorResult<number> {
    console.log('receiver', this.count);
    return this.count++ === 0 ? {done:false,value:13} : {done:true,value:undefined};
  }
  [Symbol.iterator](): Iterator<number> { return this; }
}
for (const v of new ReceiverSource()) console.log('bound', v);
