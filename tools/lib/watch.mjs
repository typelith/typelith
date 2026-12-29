export const WATCH_FUNCTION_COUNT = 200;
const WATCH_HELPERS = Array.from({ length: WATCH_FUNCTION_COUNT - 1 }, (_, i) => `function h${i}() { return ${i}; }`).join("\n");
const WATCH_CALLS = Array.from({ length: WATCH_FUNCTION_COUNT - 1 }, (_, i) => `h${i}()`).join("+");

export function watchFixtureSource(value) {
  return `${WATCH_HELPERS}
class Counter { x = 0; }
const c = new Counter();
function value() { return ${value}; }
let last = -1;
setInterval(() => { const n = value() + c.x;
  if (n !== last) { last = n; console.error("observed=" + n); }
}, 2);
if (${WATCH_CALLS} < 0) console.log(0);
`;
}
