// finally runs on normal completion, on throw, and on return.
const log: string[] = [];
function a(): number {
  try {
    log.push("a-try");
    return 1;
  } finally {
    log.push("a-finally");
  }
}
function b(): number {
  try {
    log.push("b-try");
    throw new Error("b");
  } catch (e) {
    log.push("b-catch");
    return 2;
  } finally {
    log.push("b-finally");
  }
}
function c(): number {
  try {
    return 3;
  } finally {
    log.push("c-finally-overrides");
  }
}
function d(): string {
  let s = "start";
  try {
    s += "-try";
    return s;
  } finally {
    s += "-finally";
    log.push(s);
  }
}
console.log(a(), b(), c(), d());
console.log(log.join(" | "));
function e(): number {
  try {
    throw new Error("inner");
  } finally {
    log.length = 0;
    log.push("e-finally");
  }
}
try {
  e();
} catch (err) {
  console.log("caught after finally", log.join(","), err instanceof Error ? err.message : "");
}
