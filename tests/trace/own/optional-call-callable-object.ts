// An optional call of a callable object (call signature plus properties) has the callee's own return type, so a
// `() => void` callback that returns a value is accepted (as with a plain function type).
interface Listener { (): void; once?: boolean }
const log: string[] = [];
function fire(l?: Listener): void { l?.(); }
fire(() => log.push("fired"));
fire(undefined);
console.log(log.join(","));
