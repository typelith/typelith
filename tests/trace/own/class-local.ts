// Class declarations inside functions and blocks (hoisted when they capture no locals).
class Top {
  test(): number {
    return 1;
  }
}
function local(): number {
  class Local {
    x = 7;
    static count = 0;
    bump(): number {
      Local.count++;
      return this.x + Local.count;
    }
  }
  const l = new Local();
  l.bump();
  console.log(l, Local.count);
  return l.bump();
}
console.log(local());
function shadow(): number {
  const t = new Top();
  {
    class Top {
      y = 2;
    }
    console.log(new Top());
  }
  return t.test();
}
console.log(shadow());
function sameName(): string {
  class Top {
    z = "inner";
  }
  return new Top().z;
}
console.log(sameName(), new Top().test());
