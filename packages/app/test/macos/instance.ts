import { launches, singleInstance, PlatformError } from "@lapisui/app";
import { argv, env } from "lith:process";

const scope = env["TEST_SCOPE"]!;
if (argv[2] === "refuse") {
  try { await singleInstance({ scope }); }
  catch (error) { if (error instanceof PlatformError) console.log(error.code); else throw error; }
} else {
  const lease = await singleInstance(argv[2] === "explicit" ? { scope, args: ["", "a b", "猫"] } : { scope });
  if (lease === null) console.log("secondary");
  else {
    const other = await singleInstance({ scope: scope + "/other" });
    if (other === null) throw new Error("scopes overlap");
    await other.close();
    await other.close();
    const feed = launches();
    const reader = feed[Symbol.asyncIterator]();
    console.log("ready");
    for (let i = 0; i < 2; i++) console.log(JSON.stringify({ args: (await reader.next()).value?.args }));
    try { await singleInstance({ scope, args: ["x".repeat(65536)] }); }
    catch (error) { if (error instanceof PlatformError) console.log(error.code); else throw error; }
    const pending = reader.next();
    await feed.close();
    await lease.close();
    await lease.close();
    const again = await singleInstance({ scope });
    console.log("closed", (await pending).done, again !== null);
    if (again !== null) await again.close();
  }
}
