// Tagged templates: a function tag, a member tag (a member call, not a method value), raw strings and an
// empty template.
function tag(strings: TemplateStringsArray, ...vals: number[]): string {
  return strings.join("|") + ":" + vals.join(",") + ":" + strings.raw.join("|");
}
class Html {
  prefix = "<";
  render(strings: TemplateStringsArray, ...vals: string[]): string {
    return this.prefix + strings.join("_") + vals.join("") + ">";
  }
}
const h = new Html();
console.log(tag`a${1}b${2}c`, tag`x\ny`, tag``, h.render`div ${"x"} end`);
