// Preserve the exact SyntaxError text while keeping one output line per input group.
function outcome(text: string): string {
  try {
    return "value " + JSON.stringify(JSON.parse(text));
  } catch (error) {
    return (error as Error).name + ": " + (error as Error).message;
  }
}

for (let c = 0; c < 128; c++) {
  const ch = String.fromCharCode(c);
  const inputs = [ch, " \t\r\n" + ch, "[" + ch + "]", '{"k"' + ch + "0}", "[0" + ch + "1]", "0" + ch];
  console.log(JSON.stringify(inputs.map(outcome)));
}
for (const ch of ["\u00a0", "\u1680", "\u2000", "\u2028", "\u2029", "\ufeff", "\ud800", "\uffff"]) {
  console.log(JSON.stringify(outcome(" \r\n" + ch + "0")));
}
