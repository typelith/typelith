// Imported from Wasmnizer-ts tests/samples/any_as_string.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function test(a?: string) {
    if (a) {
        let b: string = a as string;
        console.log(b)
    }
}

function any_as_string() {
    test('hello world');  // hello world
}

// ---- harness ----
any_as_string();
