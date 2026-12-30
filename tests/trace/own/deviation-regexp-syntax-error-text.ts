// @deviation: #70 — the message for an invalid pattern lacks the pattern and the reason
for (const [pattern, flags] of [["(", ""], ["[b-a]", ""], ["a**", ""], ["a", "gg"], ["a", "k"]]) {
  try {
    new RegExp(pattern!, flags);
  } catch (e) {
    console.log(e instanceof SyntaxError, (e as Error).message);
  }
}
