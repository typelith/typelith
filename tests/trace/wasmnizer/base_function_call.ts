// Imported from Wasmnizer-ts tests/samples/base_function_call.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
// Type-only rewrites for the subset's strict options: added 5 `override` modifier(s).
/*
 * Copyright (C) 2023 Xiaomi Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */
class Base {
  static serialNumber = 0;

  constructor() {
    console.log("constructor from Base");
  }

  static say() {
    console.log(Base.serialNumber);
    console.log("Base");
  }
}

class A extends Base {
  static override serialNumber = 1;
  x: number;

  constructor(x: number) {
    super();
    this.x = x;
    console.log("constructor from A");
  }
  
  log() {
    console.log('x: ', this.x);
  }

  static override say() {
    console.log(A.serialNumber);
    super.say();
  }
}

class B extends A {
  static override serialNumber = 2;
  y: string;

  constructor(x: number, y: string) {
    super(x);
    this.y = y;
    console.log("constructor from B");
  }
  
  override log() {
    console.log('y: ', this.y);
    super.log();
  }

  static override say() {
    console.log(B.serialNumber);
    super.say();
  }
}

function test() {
  let b: B = new B(1, "hello");
  b.log();
  B.say();
}

// ---- harness ----
test();
