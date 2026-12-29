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
  return l.bump();
}
function shadow(): number {
  const t = new Top();
  {
    class Top {
      y = 2;
    }
    console.log(new Top().y);
  }
  return t.test();
}
function make(): Top {
  class Sub extends Top {
    override test(): number {
      return 2;
    }
  }
  return new Sub();
}
console.log(local(), shadow(), make().test());
