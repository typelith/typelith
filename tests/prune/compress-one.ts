import { gzipSync, gunzipSync } from "lith:compress";
console.log(new TextDecoder().decode(gunzipSync(gzipSync("abc"))));
