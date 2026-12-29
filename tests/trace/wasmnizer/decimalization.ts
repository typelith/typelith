// Imported from Wasmnizer-ts tests/samples/decimalization.ts @ 228cb803eb71
// (Apache-2.0 WITH LLVM-exception, see ./LICENSE and tests/trace/third_party/NOTICE.md).
// Generated: `export` removed, harness appended. Do not edit; re-run the import script.
/*
 * Copyright (C) 2023 Xiaomi Corporation.  All rights reserved.
 * SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception
 */

function initNumberWithBinary() {
    let value = 0b00101;    // 5
    console.log(value);

    value = 0B001010;        // 10
    console.log(value);
}

function initNumberWithOctal() {
    let value = 0O000171;   // 64 + 56 + 1 = 121
    console.log(value);

    value = 0o0001710;       // 968
    console.log(value);
}

function initNumberWithHex() {
    let value = 0x00AF1;    // 10 * 16^2 + 15 * 16 + 1 = 2801
    console.log(value);

    value = 0X00AF0;        // 2800
    console.log(value);

    value = 0X00af0;        // 2800
    console.log(value);     
}

// ---- harness ----
initNumberWithBinary();
initNumberWithOctal();
initNumberWithHex();
