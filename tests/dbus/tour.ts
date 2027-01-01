// A tour of `dbus` of lith:ffi: a thermostat that is a service on the session bus, and a program that uses it. Both are in this file;
// the program starts itself a second time to be the thermostat.
import { dbus } from "lith:ffi";
import { argv, execPath, exit, sleep, spawn } from "lith:process";

const NAME = "org.example.Thermostat", PATH = "/org/example/Thermostat";

/** The service. Others find it under NAME once its object is there. */
async function thermostat(): Promise<void> {
  const bus = await dbus.session();
  const object = bus.export(PATH, NAME, {
    methods: {
      Average: { arguments: ["ad"], return: "d", call(values) { return values.reduce((a, b) => a + b, 0) / values.length; } },
      Heat: {
        arguments: ["d"], return: "",
        call(target) {
          if (target > 30) throw new dbus.DBusError("org.example.Error.TooHot", `${target} degrees are too hot`);
          object.set("Target", target);
          object.emit("Changed", "heating", target);
        },
      },
      Wait: { arguments: ["u"], return: "s", async call(ms) { await sleep(ms); return `waited ${ms} ms`; } },
      Report: { arguments: ["h"], return: "a{sv}", async call(file) {
        using log = file;
        await log.write(new TextEncoder().encode("18.5 19.0 21.5"));
        return new Map([["lines", dbus.variant("u", 1)], ["unit", dbus.variant("s", "celsius")]]);
      } },
      Break: { arguments: [], return: "", call() { exit(1); } },
    },
    properties: { Target: { type: "d", value: 20, write(target) { object.emit("Changed", "set by hand", target); } } },
    signals: { Changed: "sd" },
  });
  await bus.requestName(NAME);
}

/** What goes wrong in `action`. */
async function failure(action: () => Promise<unknown>): Promise<string> {
  try {
    await action();
    return "nothing";
  } catch (e) {
    return e instanceof dbus.DBusError ? `${e.name}: ${e.message}` : String(e);
  }
}

async function tour(): Promise<void> {
  using bus = await dbus.session();

  // A signal of the bus itself says when the thermostat is there.
  const names = bus.object("org.freedesktop.DBus", "/org/freedesktop/DBus").interface("org.freedesktop.DBus").signal("NameOwnerChanged", "sss");
  spawn(execPath, ["thermostat"]);
  for await (const [name] of names) if (name === NAME) break;

  const device = bus.object(NAME, PATH).interface(NAME);
  const average = device.method("Average", { arguments: ["ad"], return: "d" });
  const heat = device.method("Heat", { arguments: ["d"], return: "" });
  const wait = device.method("Wait", { arguments: ["u"], return: "s" });
  const report = device.method("Report", { arguments: ["h"], return: "a{sv}" });

  console.log("a call:", await average([18.5, 19, 21]));

  using changes = device.signal("Changed", "sd");
  console.log("a property:", await device.get("Target", "d"));
  await heat(22);
  await device.set("Target", "d", 23);
  console.log("after heat(22) and a set to 23:", await device.get("Target", "d"));
  for await (const [why, target] of changes) {
    console.log("a signal:", why, target);
    if (target === 23) break;
  }

  console.log("an error of the service:", await failure(() => heat(99)));
  console.log("an error of the bus:", await failure(() => device.method("Cool", { arguments: [], return: "" })()));
  console.log("a wrong type:", await failure(() => device.get("Target", "s")));

  const finished: string[] = [];
  await Promise.all([300, 10].map(async ms => { finished.push(await wait(ms)); }));
  console.log("two calls at once:", finished.join(", "));

  const [reader, writer] = dbus.FileDescriptor.pipe();
  using pipe = reader;
  const facts = await report(writer);
  writer.close();
  console.log("a file passed over:", new TextDecoder().decode(await pipe.read()), "| at its end:", (await pipe.read()).length, "bytes");
  console.log("a map of variants:", facts.get("lines")?.get("u"), facts.get("unit")?.get("s"));

  // It goes away while one call waits for it.
  const waiting = failure(() => wait(60_000));
  const broken = failure(device.method("Break", { arguments: [], return: "" }));
  console.log("the service is gone:", await waiting);
  console.log("and so is the call that broke it:", (await broken) === (await waiting));
  console.log("a call after that:", await failure(() => average([1])));

  const stop = new AbortController();
  setTimeout(() => { stop.abort(); }, 20);
  for await (const change of device.signal("Changed", "sd", { signal: stop.signal })) console.log("unexpected:", change);
  console.log("no more signals, and the loop ended with its AbortSignal");

  bus.close();
  console.log("after close:", await failure(() => average([1])));
}

await (argv[2] === "thermostat" ? thermostat() : tour());
