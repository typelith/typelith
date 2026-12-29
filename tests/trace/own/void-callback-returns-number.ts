// A callback returning a number is assignable to `() => void`; the caller drops the result.
const log: string[] = [];
interface Props { onSelect?: (event: { n: number }) => void }

function viaOptional(p: Props): void {
  p.onSelect?.({ n: 1 });
}
function viaPlain(f: (event: { n: number }) => void): void {
  f({ n: 2 });
}
function main(): void {
  viaPlain(() => log.push("plain"));
  console.log(log.length);
  viaOptional({ onSelect: () => log.push("optional") });
  console.log(log.length);
}
main();
