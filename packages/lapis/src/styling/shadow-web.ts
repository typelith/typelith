// shadow-* (style.ts SHADOW) as Tailwind v3's box-shadow; the browser draws every layer (native draws the first one only).
export const WEB_SHADOW = new Map<number, string>([
  [0, "0 0 #0000"], [1, "0 1px 2px #0000000d"], [2, "0 4px 6px -1px #0000001a, 0 2px 4px -2px #0000001a"],
  [4, "0 10px 15px -3px #0000001a, 0 4px 6px -4px #0000001a"], [5, "0 20px 25px -5px #0000001a, 0 8px 10px -6px #0000001a"],
  [7, "0 1px 1px #0000000d"], [6, "0 25px 50px -12px #00000040"],
]);
