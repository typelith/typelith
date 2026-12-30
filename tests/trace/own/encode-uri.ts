// encodeURI and decodeURI leave the separators of a URI and their escapes alone.
let ascii = "";
for (let i = 0; i < 128; i++) ascii += String.fromCharCode(i);
console.log(encodeURI(ascii));
console.log(encodeURI("http://a/é?b=😀&c=%20#x"), encodeURI(""));
let escapes = "";
for (let i = 0; i < 128; i++) escapes += "%" + i.toString(16).padStart(2, "0");
console.log(JSON.stringify(decodeURI(escapes)));
console.log(decodeURI("%C3%A9%2f%E2%82%AC%3F%f0%9f%98%80%23"), decodeURI("a\ud800%61"), decodeURI("%2F%2f"));
for (const s of ["%", "%a", "%g0", "%C3", "%C3%2F", "%C3%2f%A9", "%80", "%ED%A0%80", "%F8%80%80%80"]) {
  try {
    console.log(decodeURI(s));
  } catch (e) {
    console.log(s, e instanceof URIError, (e as Error).message);
  }
}
try {
  encodeURI("\ud800");
} catch (e) {
  console.log(e instanceof URIError, (e as Error).message);
}
