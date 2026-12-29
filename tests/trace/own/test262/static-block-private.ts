try {
  let probe;
  class C {
    static #value = "private";
    static { probe = C.#value; }
  }
  console.log(probe);
} catch (e) { console.log((e as Error).name); }
export {};
