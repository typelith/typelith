// The seeded operation sequence. Platform independent: a seed, the targets on screen and the window size decide each step.

/** mulberry32: the same seed gives the same numbers on every platform. */
export function random(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  next.pick = list => list[Math.floor(next() * list.length)];
  return next;
}

/** Names that are never clicked: they would end the run. Dangerous buttons of the app itself are fine on demo data. */
export const AVOID = /^(quit|exit|close window|退出|关闭窗口)/i;

const WEIGHTS = [
  ["click", 34], ["point", 8], ["burst", 6], ["scroll", 14], ["key", 10], ["type", 10], ["compose", 4],
  ["back", 5], ["resize", 4], ["cover", 2], ["context", 2], ["drag", 2],
];
// Never ctrl+q / ctrl+w / alt+F4: they close the app.
const KEYS = ["Escape", "Return", "Tab", "shift+Tab", "space", "Up", "Down", "Left", "Right", "Home", "End", "Page_Down", "Page_Up",
  "BackSpace", "Delete", "ctrl+a", "ctrl+z", "ctrl+shift+z", "ctrl+c", "ctrl+v", "ctrl+x", "ctrl+f", "ctrl+n", "ctrl+k", "F6", "Menu"];
const TEXTS = ["a", "hello world ", "Lith 1234 ", "- item", "# title", "https://example.com ", "x".repeat(120), "  ", "@#$%^&*()"];
const PINYIN = ["nihao", "zhongguo", "shijie", "biaoti", "ceshi", "kadun"];
const SIZES = [[1280, 820], [1000, 700], [760, 640], [420, 760], [360, 640], [1600, 1000], [640, 480]];

/**
 * The next step. `view` is { width, height, targets: [{ x, y, w, h, role, name }] } in window coordinates.
 * `can` removes what a platform cannot do ({ cover: false }); a removed kind still draws the same random numbers.
 */
export function step(rng, view, { avoid = AVOID, can = {} } = {}) {
  let n = rng() * WEIGHTS.reduce((sum, w) => sum + w[1], 0), kind = WEIGHTS[0][0];
  for (const [name, weight] of WEIGHTS) {
    if ((n -= weight) < 0) { kind = name; break; }
  }
  if (can[kind] === false) kind = "click";
  const targets = view.targets.filter(t => !avoid.test(t.name));
  const danger = view.targets.filter(t => avoid.test(t.name));
  const inside = t => danger.some(d => t.x >= d.x && t.x < d.x + d.w && t.y >= d.y && t.y < d.y + d.h);
  const point = () => {
    let p;
    for (let i = 0; i < 8; i++) {
      p = { x: rng.int(2, view.width - 3), y: rng.int(2, view.height - 3) };
      if (!inside(p)) return p;
    }
    return { x: 2, y: 2 };
  };
  const target = () => {
    if (!targets.length) return point();
    const t = rng.pick(targets);
    const clamp = (v, hi) => Math.max(1, Math.min(hi - 2, Math.round(v)));
    return { x: clamp(t.x + t.w / 2, view.width), y: clamp(t.y + t.h / 2, view.height), name: t.name, role: t.role };
  };
  switch (kind) {
    case "click": return { kind, ...target() };
    case "point": return { kind: "click", ...point() };
    case "burst": return { kind, ...target(), count: rng.int(2, 8) };
    case "scroll": return { kind, ...point(), dy: rng.pick([-1, 1]) * rng.pick([1, 3, 8, 25, 60]) };
    case "key": return { kind, key: rng.pick(KEYS), count: rng() < 0.2 ? rng.int(2, 10) : 1 };
    case "type": return { kind, text: rng.pick(TEXTS) };
    case "compose": return { kind, text: rng.pick(PINYIN), finish: rng.pick(["space", "space", "Return", "Escape"]) };
    case "back": return { kind: "key", key: rng.pick(["Escape", "alt+Left"]), count: 1 };
    case "resize": {
      const [width, height] = rng.pick(SIZES);
      return { kind, width, height };
    }
    case "cover": return { kind, ms: rng.pick([100, 500, 2000]) };
    case "context": return { kind, ...target() };
    default: {
      const from = point(), to = point();
      return { kind: "drag", ...from, x2: to.x, y2: to.y };
    }
  }
}
