// Launch an installed dev image. Never put the session key in argv, app
// bundles, Android intent extras, or a file in shared device storage.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { isIP } from "node:net";
import { defaultEndpoint, parseEndpoint } from "../../packages/compiler/src/driver/inspector/endpoint.ts";

export function launchPlan(platform, device, target, env) {
  const { LITH_DEV_ENDPOINT: endpoint, LITH_DEV_KEY: key, LITH_DEV_HOT: hot } = env;
  const { host, port } = parseEndpoint(endpoint);
  if (!isIP(host) || !port || !endpoint.endsWith(":" + port) || typeof key !== "string" || !/^[0-9a-f]{64}$/i.test(key) ||
      (hot !== "0" && hot !== "1")) throw new Error("invalid dev launch environment");
  if (!device || !/^[\w.:][\w.:-]*$/.test(device)) throw new Error("invalid device");
  if (platform !== "ios-sim" && (host.startsWith("127.") || new URL(endpoint).hostname === "[::1]")) {
    throw new Error("physical device needs a reachable LITH_DEV_ENDPOINT");
  }
  if (platform === "android") {
    if (!target || !/^\/(?:[\w.-]+\/)*[\w.-]+$/.test(target) || target.split("/").includes("..")) {
      throw new Error("expected an absolute Android executable path");
    }
    // No PTY or echo. Read the private data on stdin before starting the image.
    const shell = "read -r LITH_DEV_ENDPOINT && read -r LITH_DEV_KEY && read -r LITH_DEV_HOT && " +
      "export LITH_DEV_ENDPOINT LITH_DEV_KEY LITH_DEV_HOT && exec " + target;
    return {
      command: ["adb", "-s", device, "shell", "-T", shell],
      input: [endpoint, key, hot, ""].join("\n"),
    };
  }
  if (platform !== "ios" && platform !== "ios-sim") throw new Error("expected ios, ios-sim or android");
  if (!target || !/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(target)) throw new Error("invalid app identifier");
  const simulator = platform === "ios-sim";
  const prefix = simulator ? "SIMCTL_CHILD_" : "DEVICECTL_CHILD_";
  return {
    command: simulator
      ? ["xcrun", "simctl", "launch", "--console", device, target]
      : ["xcrun", "devicectl", "device", "process", "launch", "--console", "--device", device, target],
    env: {
      [prefix + "LITH_DEV_ENDPOINT"]: endpoint,
      [prefix + "LITH_DEV_KEY"]: key,
      [prefix + "LITH_DEV_HOT"]: hot,
    },
  };
}

async function execute([bin, ...args], plan) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(SIMCTL_CHILD_|DEVICECTL_CHILD_)?LITH_DEV_/.test(key)));
  const child = spawn(bin, args, {
    env: { ...env, ...plan?.env },
    stdio: [plan?.input ? "pipe" : "ignore", "inherit", "inherit"],
  });
  const exit = once(child, "close");
  let inputError;
  if (plan?.input) {
    child.stdin.once("error", error => { inputError = error; });
    child.stdin.end(plan.input);
  }
  const [code] = await exit;
  if (inputError) throw inputError;
  if (code !== 0) throw new Error(bin + " launch failed (" + code + ")");
}

export async function launchMobile(platform, device, target, env) {
  const plan = launchPlan(platform, device, target, env);
  await execute(plan.command, plan);
}

async function main(platform, device, target) {
  if (process.argv.length !== 5) throw new Error("usage: inspect-launch.mjs ios|ios-sim|android DEVICE BUNDLE_OR_EXE");
  if (process.env.LITH_DEV_KEY !== undefined) return launchMobile(platform, device, target, process.env);
  // Standalone CDP attaches to an existing build. Hot patching requires a
  // compiler session supplying the gateway environment.
  const { InspectorGateway } = await import("../../packages/compiler/src/driver/inspector/gateway.ts");
  const { listenInspector } = await import("../../packages/host-node/src/inspector.mjs");
  const gateway = await InspectorGateway.open(listenInspector, 9229,
    process.env.LITH_DEV_ENDPOINT ?? defaultEndpoint(), "file:///main.ts", true, false);
  try {
    console.error("Debugger listening on ws://127.0.0.1:" + gateway.port + "/node");
    await launchMobile(platform, device, target, gateway.env(false));
  } finally {
    await gateway.close();
  }
}

if (import.meta.main) {
  main(...process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
