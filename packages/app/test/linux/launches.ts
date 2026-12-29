// Built by ../linux-instance.test.mjs: what the first launch and a later one bring through deepLinks() and openItems().
import { acquireSingleInstance, deepLinks, openItems, type OpenItems } from "@lapisui/app";

const lease = await acquireSingleInstance();
if (!lease.isPrimary) console.log("secondary");
else {
  const text = async (r: IteratorResult<OpenItems, void>): Promise<string> => {
    if (r.done === true) return "done";
    const out: string[] = [];
    for (const f of r.value.selection.files) out.push(`${f.name}=${await new Response(await f.openStream()).text()}`);
    await r.value.ack();
    return out.join();
  };
  const cold = deepLinks({ consumer: "t" });
  const link = await cold[Symbol.asyncIterator]().next();
  console.log("cold", link.value?.url);
  await link.value?.ack();
  await cold.close();
  const items = openItems({ consumer: "t" });
  const files = items[Symbol.asyncIterator]();
  console.log("cold", await text(await files.next()));

  const links = deepLinks({ consumer: "t" }); // the acknowledged link does not come again
  const live = deepLinks({ consumer: "t", start: "live" });
  console.log("ready");
  console.log("later", (await links[Symbol.asyncIterator]().next()).value?.url, (await live[Symbol.asyncIterator]().next()).value?.url);
  console.log("later", await text(await files.next()));
  await links.close();
  await live.close();
  await items.close();
  await lease.close();
}
