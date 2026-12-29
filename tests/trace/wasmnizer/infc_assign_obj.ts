// Imported from Wasmnizer-ts tests/samples/infc_assign_obj.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

interface I {
    x: number;
    y: boolean;
}

/** interface will a substitution field */
interface I1 {
    x: {};
}

function objLiteralAndInfc() {
    const i: I = { x: 1, y: false };
    let o = { x: 10, y: true };
    o = i;
    return o.x;
}

interface RouteInfo {
    package: string;
    path: string;
    value: number;
}

const route: RouteInfo = {
    path: '',
    package: '',
    value: 12,
};

function infcInitGlobal() {
    return route.value;
}

// ---- harness ----
console.log("objLiteralAndInfc:", objLiteralAndInfc());
console.log("infcInitGlobal:", infcInitGlobal());
