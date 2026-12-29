function less<T extends string | number>(x: T, y: T): boolean { return x < y; }
function numeric<T extends bigint | number>(x: T, y: T): boolean { return x >= y; }
function left(): number { console.log("left"); return 1; }
function stop(): never { throw new Error("stop"); }
console.log(less("10", "2"), less(10, 2), numeric(9007199254740993n, 9007199254740992n));
try { console.log(left() < stop()); } catch { console.log("right threw"); }
try { console.log(stop() < left()); } catch { console.log("left threw"); }
