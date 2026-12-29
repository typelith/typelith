const obj = { valueOf(): number { console.log("valueOf"); return 9; } };
console.log(+obj, -"0x10", ~"3", Object.is(-"", -0));
