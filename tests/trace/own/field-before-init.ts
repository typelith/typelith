class Fields {
  ready = 1;
  first = this.observe();
  later = 2;

  constructor(assign: boolean) {
    if (assign) this.branch = 3;
  }

  branch?: number;

  observe(): number {
    console.log(this.ready, this.later, typeof this.later);
    return 4;
  }
}

const fields = new Fields(false);
console.log(fields.first, fields.later, fields.branch);
console.log(new Fields(true).branch);
