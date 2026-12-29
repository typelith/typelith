// Built for Windows by test/windows.test.mjs and run in the VM's console session: one round trip through the
// Credential Manager, with the PowerShell side (cmdkey) checking the same credential between the steps.
import { deleteItem, getBytes, getPassword, setBytes, setPassword, PlatformError } from "@lapisui/keychain";
import { argv } from "lith:process";
import { readFileSync } from "lith:fs";

const [step, service, account, arg] = argv.slice(2);
// "@<file>": the value is the file's UTF-8 text (keeps the non-ASCII checks independent of console code pages and
// command-line quoting).
const value = arg?.startsWith("@") ? new TextDecoder().decode(readFileSync(arg.slice(1))) : arg;
const opts = { service: service! };
try {
  if (step === "set") {
    await setPassword(account!, value!, opts);
    console.log("set ok");
  } else if (step === "get") {
    console.log("get " + JSON.stringify(await getPassword(account!, opts)));
  } else if (step === "bytes") {
    await setBytes(account!, new Uint8Array([0, 1, 2, 250, 255]), opts);
    console.log("bytes " + JSON.stringify(Array.from((await getBytes(account!, opts)) ?? [])));
  } else if (step === "big") {
    await setBytes(account!, new Uint8Array(2561), opts);
    console.log("big stored");
  } else if (step === "delete") {
    await deleteItem(account!, opts);
    await deleteItem(account!, opts);
    console.log("delete ok " + JSON.stringify(await getPassword(account!, opts)));
  }
} catch (e) {
  console.log("error " + (e instanceof PlatformError ? e.code : String(e)));
}
