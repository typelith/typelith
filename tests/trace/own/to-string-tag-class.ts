// Symbol.toStringTag on classes: instance getter, instance field (readonly & mutable),
// static field & getter on constructors, subclass inheritance and override (string & non-string),
// builtin subclasses (Map, Error, Uint8Array), and interaction with class toString().

class GetterTag {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
  get [Symbol.toStringTag](): unknown {
    return this.name;
  }
}

class SubGetterTag extends GetterTag {
  override get [Symbol.toStringTag](): unknown {
    return "Sub:" + String(super[Symbol.toStringTag]);
  }
}

class SubNonStringTag extends GetterTag {
  override get [Symbol.toStringTag](): unknown {
    return 123;
  }
}

class InheritedGetterTag extends GetterTag {}

const g = new GetterTag("MyTag");
const sg = new SubGetterTag("Base");
const sns = new SubNonStringTag("Base");
const ig = new InheritedGetterTag("Inh");
console.log("getter class:", String(g), `${g}`, "" + g, Object.prototype.toString.call(g));
console.log("sub override:", String(sg), `${sg}`, Object.prototype.toString.call(sg));
console.log("sub non-string:", String(sns), `${sns}`, Object.prototype.toString.call(sns));
console.log("sub inherit:", String(ig), Object.prototype.toString.call(ig));

class FieldTag {
  readonly [Symbol.toStringTag]: string = "ReadonlyField";
  x = 1;
}

class MutableFieldTag {
  [Symbol.toStringTag]: unknown = "First";
}

class SubFieldTag extends FieldTag {
  override readonly [Symbol.toStringTag] = "SubField";
}

const f = new FieldTag();
const sf = new SubFieldTag();
const mf = new MutableFieldTag();
console.log("field:", String(f), `${f}`, Object.prototype.toString.call(f), "keys:", Object.keys(f).join(","));
console.log("sub field:", String(sf), Object.prototype.toString.call(sf));
console.log("mut before:", String(mf));
mf[Symbol.toStringTag] = "Second";
console.log("mut after:", String(mf));
mf[Symbol.toStringTag] = null;
console.log("mut null:", String(mf), Object.prototype.toString.call(mf));

class StaticFieldCtor {
  static readonly [Symbol.toStringTag] = "StaticField";
}

class StaticGetterCtor {
  static get [Symbol.toStringTag](): string {
    return "StaticGetter";
  }
}

class StaticNonStringCtor {
  static readonly [Symbol.toStringTag] = 42;
}

console.log(
  "static ctors:",
  Object.prototype.toString.call(StaticFieldCtor),
  Object.prototype.toString.call(StaticGetterCtor),
  Object.prototype.toString.call(StaticNonStringCtor),
);

class CustomAndTag {
  get [Symbol.toStringTag](): string {
    return "OnlyInCall";
  }
  toString(): string {
    return "own-method";
  }
}
const ct = new CustomAndTag();
console.log("method vs tag:", String(ct), `${ct}`, Object.prototype.toString.call(ct));

class SubMapTag extends Map<string, number> {
  get [Symbol.toStringTag](): string {
    return "MyMap";
  }
}
class SubMapBad extends Map<string, number> {
  get [Symbol.toStringTag](): unknown {
    return 7;
  }
}
class SubMapPlain extends Map<string, number> {}

class SubErrTag extends Error {
  get [Symbol.toStringTag](): string {
    return "MyErr";
  }
}
class SubErrBad extends Error {
  get [Symbol.toStringTag](): unknown {
    return false;
  }
}

class SubU8Tag extends Uint8Array {
  get [Symbol.toStringTag](): string {
    return "MyU8";
  }
}
class SubU8Bad extends Uint8Array {
  get [Symbol.toStringTag](): unknown {
    return undefined;
  }
}

console.log(
  "Map subs:",
  String(new SubMapTag()),
  Object.prototype.toString.call(new SubMapTag()),
  String(new SubMapBad()),
  Object.prototype.toString.call(new SubMapBad()),
  String(new SubMapPlain()),
  Object.prototype.toString.call(new SubMapPlain()),
);
console.log(
  "Error subs:",
  String(new SubErrTag("boom")),
  Object.prototype.toString.call(new SubErrTag("boom")),
  Object.prototype.toString.call(new SubErrBad("boom")),
);
console.log(
  "U8 subs:",
  Object.prototype.toString.call(new Uint8Array(1)),
  Object.prototype.toString.call(new SubU8Tag(1)),
  Object.prototype.toString.call(new SubU8Bad(1)),
);
