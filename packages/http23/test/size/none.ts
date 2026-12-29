import * as process from "lith:process";
console.log("hello " + new Response("x").status + new URL("http://a/b").pathname + process.pid);
