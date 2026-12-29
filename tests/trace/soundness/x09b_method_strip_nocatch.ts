// Soundness probe x09b_method_strip_nocatch. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class Animal { nm: string; constructor(nm: string) { this.nm = nm; } }
class Loud extends Animal {
  snd: string;
  constructor(nm: string, snd: string) { super(nm); this.snd = snd; }
  speak(): string { return this.nm + " says " + this.snd; }
}
const m = new Loud("Chris", "yo").speak;
console.log(m.call(new Animal("Snake")));
