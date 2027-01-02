import { launches, singleInstance } from "@lapisui/app";
const lease = await singleInstance({ args: ["--example", "a b", "猫"] });
if (lease !== null) {
  const feed = launches();
  const event = await feed[Symbol.asyncIterator]().next();
  console.log(JSON.stringify({ args: event.value?.args }));
  await feed.close();
  await lease.close();
} else console.log("secondary");
