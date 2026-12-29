const captures = /(?<face>😀)(x)?/du.exec("a😀");
if (captures !== null) {
  console.log(captures.index, captures.input, JSON.stringify(captures.indices));
  console.log(JSON.stringify(captures.indices?.groups));
}
console.log(/x/.exec("x")?.indices);
