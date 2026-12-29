import { acquireSingleInstance } from "@lapisui/app";
const lease = await acquireSingleInstance({ args: ["--example", "a b", "猫"] });
if (lease.isPrimary) {
  const event = await lease.activations[Symbol.asyncIterator]().next();
  console.log(JSON.stringify(event.value));
  await lease.close();
} else console.log("secondary");
