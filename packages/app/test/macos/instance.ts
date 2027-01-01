import { acquireSingleInstance, PlatformError } from "@lapisui/app";
import { argv, env } from "lith:process";

const scope = env["TEST_SCOPE"]!;
if (argv[2] === "refuse") {
  try { await acquireSingleInstance({ scope }); }
  catch (error) { if (error instanceof PlatformError) console.log(error.code); else throw error; }
} else {
  const lease = await acquireSingleInstance(argv[2] === "explicit" ? { scope, args: ["", "a b", "猫"] } : { scope });
  if (!lease.isPrimary) console.log("secondary");
  else {
    const other = await acquireSingleInstance({ scope: scope + "/other" });
    if (!other.isPrimary) throw new Error("scopes overlap");
    await other.close();
    await other.close();
    const reader = lease.activations[Symbol.asyncIterator]();
    console.log("ready");
    for (let i = 0; i < 2; i++) console.log(JSON.stringify((await reader.next()).value));
    try { await acquireSingleInstance({ scope, args: ["x".repeat(65536)] }); }
    catch (error) { if (error instanceof PlatformError) console.log(error.code); else throw error; }
    const pending = reader.next();
    await lease.close();
    await lease.close();
    const again = await acquireSingleInstance({ scope });
    console.log("closed", (await pending).done, again.isPrimary);
    if (again.isPrimary) await again.close();
  }
}
