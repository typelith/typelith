// Built by ../linux-instance.test.mjs: what the first launch and a later one bring through launches().
import { launches, singleInstance, type Launch } from "@lapisui/app";

const lease = await singleInstance();
if (lease === null) console.log("secondary");
else {
  const text = async (launch: Launch): Promise<string> => {
    const out: string[] = [];
    for (const f of launch.files) {
      out.push(`${f.name}=${await new Response(await f.openStream()).text()}`);
      await f.close();
    }
    return `${launch.urls.join(",")} ${out.join()}`;
  };
  const first = launches();
  const cold = await first[Symbol.asyncIterator]().next();
  if (cold.done !== true) console.log("cold", await text(cold.value));
  await first.close();

  const next = launches();
  const iter = next[Symbol.asyncIterator]();
  console.log("ready");
  const later = await iter.next();
  if (later.done !== true) console.log("later", await text(later.value));
  await next.close();
  await lease.close();
}
