// pathToFileURL escapes the characters that Node escapes.
import { fileURLToPath, pathToFileURL } from "lith:path";

let printable = "";
for (let i = 32; i < 127; i++) if (i !== 47) printable += String.fromCharCode(i);
const path = "/x/" + printable + "\t\n\r\x01\x7fé😀";
const url = pathToFileURL(path);
console.log(url.href);
console.log(fileURLToPath(url) === path);
console.log(pathToFileURL("C:\\x\\" + printable.replace("\\", "") + "\t", { windows: true }).href);
