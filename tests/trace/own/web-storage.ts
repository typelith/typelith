// the synchronous interface of localStorage / sessionStorage: add / delete / change / lookup, the order of key(i) (as in Node: byte order of UTF-16LE), quota, the two objects are independent.
// The baseline is Node's own implementation (trace gives it a fresh --localstorage-file); file persistence (lith:storage) is tested in tools/test/lith-storage.test.mjs.
function keys(s: Storage): string {
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) out.push(s.key(i)!);
  return JSON.stringify(out);
}
console.log(localStorage.length, localStorage.getItem("missing"), localStorage.key(0));
localStorage.setItem("b", "1");
localStorage.setItem("a", "2");
localStorage.setItem("c", "3");
localStorage.setItem("b", "9");
localStorage.setItem("", "empty key");
localStorage.setItem("Z", "upper");
localStorage.setItem("é", "e acute");
localStorage.setItem("😀", "emoji");
console.log(keys(localStorage), localStorage.length);
console.log(localStorage.getItem("b"), localStorage.getItem(""), localStorage.getItem("😀"), localStorage.key(99), localStorage.key(-1), localStorage.key(1.9));
localStorage.removeItem("a");
localStorage.removeItem("nope");
console.log(keys(localStorage));
localStorage.setItem("json", JSON.stringify({ x: [1, 2], y: "z" }));
console.log((JSON.parse(localStorage.getItem("json")!) as { x: number[] }).x.length);
localStorage.setItem("quote", "a\"b\\c\n\u0001\ud800");
console.log(JSON.stringify(localStorage.getItem("quote")));

sessionStorage.setItem("s", "session");
console.log(sessionStorage.length, localStorage.getItem("s"), sessionStorage.getItem("b"));

localStorage.clear();
console.log(localStorage.length, keys(localStorage), sessionStorage.length);

const big = "x".repeat(5 * 1024 * 1024 - 1);
localStorage.setItem("k", big);
console.log("at the quota", localStorage.getItem("k")!.length);
try {
  localStorage.setItem("k2", "y");
} catch (e) {
  console.log((e as DOMException).name, (e as DOMException).code);
}
localStorage.setItem("k", "small");
localStorage.setItem("k2", "now fits");
console.log(keys(localStorage));
try {
  sessionStorage.setItem("big", big + "zz");
} catch (e) {
  console.log("session:", (e as DOMException).name);
}
console.log(sessionStorage.getItem("big"));
