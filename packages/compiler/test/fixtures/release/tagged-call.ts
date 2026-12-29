let sequence = 0;
function next(): number {
  sequence = sequence + 1;
  return sequence;
}
class Formatter {
  prefix = "tag";
  format(strings: readonly string[], first: number, second: number): string {
    return this.prefix + strings[0] + first + strings[1] + second;
  }
}
function rest(strings: readonly string[], ...values: unknown[]): string {
  return strings.join("/") + values.join(",");
}
const formatter = new Formatter();
console.log(formatter.format`a${next()}b${next()}`, rest`c${next()}d${next()}`, sequence);

class NumericFormatter {
  prefix = "numeric";
  format(strings: TemplateStringsArray, ...values: number[]): string {
    return this.prefix + strings[0] + values[0] + strings[1] + values[1];
  }
}
const numeric = new NumericFormatter();
console.log(numeric.format`:${next()}/${next()}`, sequence);
