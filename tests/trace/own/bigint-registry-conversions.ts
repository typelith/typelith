const large = BigInt("18446744073709551617");
console.log(large.toString(), BigInt.asUintN(64, large).toString());
console.log(BigInt.asIntN(8, BigInt(255)).toString());
try { BigInt("3.5"); } catch (error) { console.log(error instanceof SyntaxError); }
try { BigInt(3.5); } catch (error) { console.log(error instanceof RangeError); }
