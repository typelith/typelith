// Imported from Wasmnizer-ts tests/samples/exception_custom_error.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Intel Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

class AError extends Error {
    constructor(message: string) {
        super(message);
    }
}

function throwCustomError() {
    let a = 1;
    try {
        a += 1;
        throw new AError('throw custom error A');
    } catch (error) {
        a += 2;
    }
    return a;
}

// ---- harness ----
console.log("throwCustomError:", throwCustomError());
