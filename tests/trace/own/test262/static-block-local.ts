try {
  let outer = "outer";
  let probe;
  class C {
    static { probe = outer; }
  }
  console.log(probe);
} catch (e) { console.log((e as Error).name); }
export {};
