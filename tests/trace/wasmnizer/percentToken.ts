// Imported from Wasmnizer-ts tests/samples/percentToken.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Xiaomi Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function percentToken() {
    console.log(10 % 3);  // 1
    console.log(-10 % 3); // -1
    console.log(-3 % 10); // -3
    return -3 % 10;       // -3:f64
}

// ---- harness ----
console.log("percentToken:", percentToken());
