function pick(a: number, s: string, o: { x: number } | null): string {
  const t = o !== null ? o.x : a || 3;
  const u = s && s.length > 1 ? s : 'short';
  const v = (a > 2 && t > 1) || s === 'z';
  return t + ':' + u + ':' + v;
}
console.log(pick(0, 'hello', null), pick(5, 'z', { x: 9 }), pick(1, '', { x: 0 }));
export {};
