// Imported from Wasmnizer-ts tests/samples/class_field_is_array.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Xiaomi Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

class ParamsObject {
    key = '123';
    val = '';
}

class RouteInfo {
    params: Array<ParamsObject> = [];
}

function test() {
    let route: RouteInfo = new RouteInfo();
    route.params.push(new ParamsObject());
    const a = route.params[0];
}

// ---- harness ----
test();
const __route = new RouteInfo();
__route.params.push(new ParamsObject());
console.log(__route.params.length, __route.params[0]!.key);
