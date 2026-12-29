console.log("initialized");
for (const pattern of ["a+", "\\p{Script=Greek}+", "["]) {
  try {
    const re = new RegExp(pattern, "u");
    console.log(re.source, re.flags, re.test(pattern === "a+" ? "aaa" : "α"));
  } catch (e) {
    console.log(e instanceof SyntaxError);
  }
}
