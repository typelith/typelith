// SerializeJSONArray snapshots length, but reads each element after earlier replacer calls.
const shrink: (number | undefined)[] = [1, 2, 3];
const shrinkKeys: string[] = [];
console.log(JSON.stringify(shrink, function(key, value) {
  shrinkKeys.push(key);
  if (key === '0') { shrink.pop(); shrink.pop(); }
  return value;
}));
console.log(shrinkKeys.join(','));

const replace: (number | undefined)[] = [1, 2, 3];
console.log(JSON.stringify(replace, function(key, value) {
  if (key === '0') { replace.pop(); replace.pop(); }
  return key === '1' ? 42 : value;
}, 2));

const grow = [1];
const growKeys: string[] = [];
console.log(JSON.stringify(grow, function(key, value) {
  growKeys.push(key);
  if (key === '0') grow.push(2);
  return value;
}));
console.log(growKeys.join(','));
