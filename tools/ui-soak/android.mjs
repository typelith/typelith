// Android, on an emulator only: input by `input`, the tree by uiautomator, frames from the app's LITH_UI_DEBUG=perf lines (stderr through a
// wrap.<package> property), the UI thread's waits from /proc, stacks from debuggerd and tombstones. Needs adb on PATH, ANDROID_SERIAL=
// emulator-… of a userdebug image (root). The "program" is the package name of an installed app:
//   node soak.mjs --platform android --seed 1 --out <dir> -- <package> [--scenario-seed 1] [--every 25]
// Besides the shared operations, every <every> steps a phone scenario runs (its own seed, listed in scenarios.jsonl): keyboard up and
// down, rotation, split screen, leave and return, killed while away, theme and font size, network off, back.
import { execFile, spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";

import { random } from "./ops.mjs";

const run = promisify(execFile);
/** input keyevent codes. Back stands for Escape and alt+Left, as a phone has it. */
const KEY = {
  Escape: 4, "alt+Left": 4, Return: 66, Tab: 61, space: 62, Up: 19, Down: 20, Left: 21, Right: 22, Home: 122, End: 123,
  Page_Down: 93, Page_Up: 92, BackSpace: 67, Delete: 112, F6: 136, Menu: 82,
};
const COMBO = { "ctrl+a": "113 29", "ctrl+z": "113 54", "ctrl+shift+z": "113 59 54", "ctrl+c": "113 31", "ctrl+v": "113 50", "ctrl+x": "113 52", "ctrl+f": "113 34", "ctrl+n": "113 42", "ctrl+k": "113 39", "shift+Tab": "59 61" };

async function until(what, ok, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await ok();
    if (value) return value;
    if (Date.now() > end) throw new Error("timed out: " + what);
    await sleep(200);
  }
}

export async function open(o) {
  const serial = process.env.ANDROID_SERIAL ?? "";
  if (!serial.startsWith("emulator-")) throw new Error("NOT RUN: ANDROID_SERIAL must name an emulator, not " + JSON.stringify(serial));
  const pkg = basename(o.program), activity = pkg + "/lith.lapis.LapisActivity";
  const { values: a } = parseArgs({ args: o.args, options: { "scenario-seed": { type: "string", default: "1" }, every: { type: "string", default: "25" } } });
  const rng = random(Number(a["scenario-seed"])), every = Number(a.every);
  const adb = (args, opts = {}) => run("adb", ["-s", serial, ...args], { timeout: 45000, maxBuffer: 1 << 26, ...opts }).then(r => r.stdout, e => String(e.stdout ?? ""));
  const sh = (cmd, opts) => adb(["shell", cmd], opts);
  // The wrapped app is zygote -> sh -> logwrapper -> app: the forked child carries the package's name for a moment before it
  // turns into that `sh`, so the app is the process of that name whose parent is logwrapper.
  const pidOf = async () => (await sh(`for p in $(pidof ${pkg}); do [ "$(cat /proc/$(cut -d' ' -f4 /proc/$p/stat)/comm)" = logwrapper ] && echo $p; done`)).trim().split("\n")[0];
  const note = (name, value) => appendFileSync(join(o.out, name), JSON.stringify(value) + "\n");
  const resetDevice = () => sh("wm size reset; settings put system font_scale 1.0; cmd uimode night no; cmd connectivity airplane-mode disable; " +
    "settings put system accelerometer_rotation 0; settings put system user_rotation 0; cmd statusbar collapse");

  let pid = "", exited = null, stuck = false, stepNo = 0, expected = false, starting = true, longest = 0, top = 0, born = 0, lastFrame = 0;
  // The program ended by itself (Back at its first page): the firmware then ends the process. Not so when it failed.
  const selfEnded = new Set(), failed = new Set();
  let size = { width: 1080, height: 2200 }, rss = null, logcat, watcher, sampler, targets = [];
  const busy = [], hangs = [], threads = new Map();
  const log = join(o.out, "app.log");
  writeFileSync(log, "");

  // ---- the log: the app's frames and lines, and what the system says of its death
  function followLog() {
    logcat = spawn("adb", ["-s", serial, "logcat", "-v", "brief", "-b", "main,system,crash"], { stdio: ["ignore", "pipe", "ignore"] });
    createInterface({ input: logcat.stdout }).on("line", raw => {
      const m = /^\w\/(.*?)\(\s*(\d+)\): (.*)$/.exec(raw);
      if (!m) return;
      const [, tag, from, text] = m;
      if (tag.trim() === "Process" && text.includes(`PID: ${from} SIG: 9`)) selfEnded.add(from);
      if (tag.trim() === "Lapis" && text.includes("lith_ts_main exited with")) failed.add(from);
      const own = from === pid || /^(env|logwrapper|app_process)/.test(tag.trim());
      if (own) {
        if (text.startsWith("perf frame ")) lastFrame = Date.now();
        if (!text.startsWith("perf ")) appendFileSync(log, tag + " " + text + "\n");
        o.line(text);
      } else if (text.includes(pkg) && /ANR in|has died|lowmemorykiller|Force finishing|>>> /.test(text)) {
        appendFileSync(log, "system " + tag + " " + text + "\n");
        if (text.includes("ANR in")) void hang("anr", 5000);
      }
    });
  }

  async function hang(thread, ms, wait = "", state = "") {
    const entry = { thread, ms: Math.round(ms), step: stepNo, wait, state, stack: "" };
    hangs.push(entry);
    entry.stack = (await sh("debuggerd -b " + pid, { timeout: 30000 })).slice(0, 20000);
    writeFileSync(join(o.out, `hang${hangs.length}.txt`), entry.stack);
    await screenshot(`hang${hangs.length}`);
    return entry;
  }

  const screenshot = async name => {
    const png = await adb(["exec-out", "screencap", "-p"], { encoding: "buffer" });
    writeFileSync(join(o.out, name + ".png"), png);
  };

  // ---- the UI thread (the process's first): how long until its Looper waits again. Other threads (Lapis's own carry Java's names,
  // Thread-N) count only while they run or sit in the disk, and only for far longer: a software renderer keeps them busy.
  function watch() {
    watcher?.kill();
    threads.clear();
    const script = `while [ -d /proc/${pid} ]; do read up rest < /proc/uptime; echo "@ $up"; for t in /proc/${pid}/task/*; do read name < $t/comm; ` +
      `case "$name" in Thread-*|lith*) ;; *) [ $t = /proc/${pid}/task/${pid} ] || continue ;; esac; read a b c < $t/syscall; read line < $t/stat; s=\${line##*) }; ` +
      `echo "\${t##*/} $name \${s%% *} $a $b"; done 2>/dev/null; sleep 0.1; done`;
    watcher = spawn("adb", ["-s", serial, "shell", script], { stdio: ["ignore", "pipe", "ignore"] });
    let now = 0;
    createInterface({ input: watcher.stdout }).on("line", text => {
      const f = text.split(" ");
      if (f[0] === "@") return void (now = Number(f[1]) * 1000);
      const [tid, name, state, call, arg] = f;
      const t = threads.get(tid) ?? { name: tid === pid ? "main" : name };
      threads.set(tid, t);
      const wait = call + " " + arg, main = t.name === "main";
      // x86_64 epoll_wait and epoll_pwait; aarch64 epoll_pwait
      const idle = main ? state === "S" && (call === "232" || call === "281" || call === "22") : state !== "R" && state !== "D";
      if (!state || "TtZ".includes(state) || idle) {
        if (t.since !== undefined && !starting) {
          const ms = now - t.since;
          if (t.name === "main") busy.push(ms);
          longest = Math.max(longest, ms);
          if (t.hang) t.hang.ms = Math.round(ms);
        }
        t.since = t.hang = undefined;
        return;
      }
      t.since ??= now;
      const ms = now - t.since;
      // A process just started waits for the system, which on a loaded machine takes seconds.
      // A thread that keeps drawing frames runs without a pause and is not stuck.
      if (ms > (main ? o.hangMs : 5 * o.hangMs) && !t.hang && !starting && Date.now() - born > 6000 && (main || Date.now() - lastFrame > 5 * o.hangMs)) {
        t.hang = { ms };
        void hang(t.name, ms, wait, state).then(e => { t.hang = e; });
      }
      if (t.hang) t.hang.ms = Math.round(ms);
      if (ms > 30000 && (main || Date.now() - lastFrame > 30000)) stuck = true;
    });
  }

  async function start(label) {
    const out = await sh(`am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n ${activity}`, { timeout: 60000 });
    const get = key => new RegExp(key + ": (\\S+)").exec(out)?.[1];
    note("starts.jsonl", { step: stepNo, label, state: get("LaunchState"), totalMs: Number(get("TotalTime")), waitMs: Number(get("WaitTime")) });
    const next = await until("the app's process", pidOf, 30000);
    if (next !== pid) {
      pid = next;
      born = Date.now();
      watch();
    }
  }

  async function geometry() {
    const [w, h] = [...(await sh("wm size")).matchAll(/(\d+)x(\d+)/g)].at(-1).slice(1).map(Number);
    const turned = /mRotation=(?:ROTATION_)?(1|3|90|270)\b/.test(await sh("dumpsys window displays"));
    const [width, height] = turned ? [h, w] : [w, h];
    // Without the status bar and the navigation bar: its Home button is a system key.
    top = 90;
    size = { width, height: height - top - 140 };
  }

  const died = async () => {
    const tombstone = await sh("f=$(ls -t /data/tombstones/tombstone_?? 2>/dev/null | head -1); [ -n \"$f\" ] && [ $(($(date +%s) - $(stat -c %Y $f))) -lt 60 ] && head -150 $f");
    const info = await sh("dumpsys activity exit-info " + pkg + " | head -40");
    const javaCrash = await adb(["logcat", "-d", "-b", "crash", "-t", "200"]);
    exited = { code: null, signal: /signal \d+ \((\w+)\)/.exec(tombstone)?.[1] ?? /reason=\d+ \(([^)]*)\)/.exec(info)?.[1] ?? "gone", stack: tombstone || javaCrash + "\n" + info };
    writeFileSync(join(o.out, "exit.txt"), [tombstone, info, javaCrash].join("\n---\n"));
    await screenshot("exit");
  };

  /** The app lives and is in front; its own leaving (Back at its first page) is followed by a return. */
  async function ensure() {
    const now = await pidOf();
    if (pid && now !== pid && !expected) {
      // The log comes late on a loaded machine: give the app's own "Sending signal" line time to arrive.
      for (let i = 0; i < 25 && !selfEnded.has(pid) && !failed.has(pid); i++) await sleep(200);
      // A random drag can swipe the app out of the recent tasks: that is the driver leaving it, not the app failing.
      const exit = await sh("dumpsys activity exit-info " + pkg + " | head -20");
      const removed = new RegExp(`pid=${pid} [^\\n]*\\n[^\\n]*\\(REMOVE TASK\\)`).test(exit);
      // The log line can be lost altogether: the system records a process that killed itself as reason 0, unlike a crash (4, 5),
      // an ANR (6) or a signal from outside (2).
      const own = new RegExp(`pid=${pid} [^\\n]*\\n[^\\n]*reason=0 \\(UNKNOWN\\)[^\\n]*status=0`).test(exit);
      if (!removed && (!(selfEnded.has(pid) || own) || failed.has(pid))) return died();
      note("scenarios.jsonl", { step: stepNo, kind: removed ? "task-removed" : "app-ended-itself" });
      pid = "";
      await start("reopen");
    }
    let front = /topResumedActivity=ActivityRecord\{\S+ \S+ (\S+)/.exec(await sh("dumpsys activity activities"))?.[1] ?? "";
    if (front.includes("permissioncontroller")) {
      const deny = (await dump()).find(n => n.id.includes("permission_deny"));
      if (deny) await sh(`input tap ${deny.x + deny.w / 2} ${deny.y + deny.h / 2}`);
      note("scenarios.jsonl", { step: stepNo, kind: "permission-denied" });
      await sleep(800);
      front = /topResumedActivity=ActivityRecord\{\S+ \S+ (\S+)/.exec(await sh("dumpsys activity activities"))?.[1] ?? "";
    }
    if (!front.startsWith(pkg + "/")) {
      await sh("cmd statusbar collapse");
      await start("return");
      await sleep(500);
    }
  }

  async function dump() {
    const from = Date.now();
    const xml = await sh("rm -f /sdcard/soak.xml; timeout 25 uiautomator dump /sdcard/soak.xml >/dev/null; cat /sdcard/soak.xml");
    const nodes = [...xml.matchAll(/<node [^>]*>/g)].map(([n]) => {
      const at = Object.fromEntries([...n.matchAll(/([\w-]+)="([^"]*)"/g)].map(m => [m[1], m[2]]));
      const [l, t, r, b] = at.bounds.match(/\d+/g).map(Number);
      return { x: l, y: t, w: r - l, h: b - t, role: at.class.split(".").at(-1), name: at.text || at["content-desc"] || "", id: at["resource-id"], clickable: at.clickable === "true", pkg: at.package };
    });
    if (Date.now() - from > 8000) note("scenarios.jsonl", { step: stepNo, kind: "slow-tree", ms: Date.now() - from });
    return nodes;
  }

  const tap = (x, y) => sh(`input tap ${Math.round(x)} ${Math.round(y + top)}`);
  const swipe = (x, y, x2, y2, ms) => sh(`input swipe ${Math.round(x)} ${Math.round(y + top)} ${Math.round(x2)} ${Math.round(y2 + top)} ${ms}`);

  async function away(ms) {
    await sh("input keyevent 3");
    await sleep(ms);
  }

  const SCENARIOS = {
    async keyboard() {
      const field = targets.find(t => t.role === "EditText");
      if (!field) return "no text field";
      let shown = 0;
      for (let i = rng.int(3, 8); i > 0; i--) {
        await tap(field.x + field.w / 2, field.y + field.h / 2);
        await sleep(rng.pick([100, 500, 1200]));
        if (rng() < 0.6) await sh("input text " + rng.pick(["hello", "abc123", "z".repeat(40), "a%sb%sc"]));
        if ((await sh("dumpsys input_method")).includes("mInputShown=true")) {
          shown++;
          await sh("input keyevent 4");
        }
        await sleep(rng.pick([100, 600]));
      }
      return "keyboard shown " + shown + " times";
    },
    async rotate() {
      for (let i = rng.int(1, 5); i > 0; i--) {
        await sh("settings put system user_rotation " + rng.pick([0, 1, 3]));
        await sleep(rng.pick([150, 900, 2000]));
      }
      await geometry();
    },
    async split() {
      const task = new RegExp(`taskId=(\\d+): ${pkg.replaceAll(".", "\\.")}/`).exec(await sh("am stack list"))?.[1];
      if (!task) return "no task";
      await sh(`dumpsys activity service SystemUIService WMShell splitscreen moveToSideStage ${task} ${rng.pick([0, 1])}`);
      await sleep(1500);
      await screenshot("split" + stepNo);
      for (let i = 0; i < 4; i++) await swipe(size.width / 2, size.height * 0.8, size.width / 2, size.height * 0.2, 80);
      await swipe(size.width / 2, size.height / 2, size.width / 2, size.height * rng.pick([0.2, 0.8]), 600);
      await sleep(1000);
      await sh("dumpsys activity service SystemUIService WMShell splitscreen removeFromSideStage " + task);
      await sleep(1000);
    },
    async leave() {
      for (let i = rng.int(1, 5); i > 0; i--) {
        await away(rng.pick([100, 500, 3000]));
        await start("resume");
      }
    },
    async kill() {
      await away(1500);
      expected = true;
      const old = pid;
      await sh(rng.pick(["am kill " + pkg, "kill -9 " + old]));
      await sleep(1000);
      const gone = (await pidOf()) !== old;
      await start("after-kill");
      await sleep(2000);
      expected = false;
      await screenshot("restored" + stepNo);
      return gone ? "killed" : "not killed";
    },
    async theme() {
      const night = rng.pick(["yes", "no"]), font = rng.pick(["0.85", "1.0", "1.3", "2.0"]);
      await sh(`cmd uimode night ${night}; settings put system font_scale ${font}`);
      await sleep(1500);
      await screenshot(`theme${stepNo}`);
      return `night ${night} font ${font}`;
    },
    async offline() {
      await sh("cmd connectivity airplane-mode enable");
      for (let i = rng.int(4, 12); i > 0; i--) await tap(rng.int(20, size.width - 20), rng.int(20, size.height - 20));
      await sleep(rng.pick([1000, 5000]));
      await sh("cmd connectivity airplane-mode disable");
      await sleep(1500);
    },
    async back() {
      for (let i = rng.int(3, 10); i > 0; i--) {
        await tap(rng.int(20, size.width - 20), rng.int(20, size.height - 20));
        await sh("input keyevent 4");
      }
    },
  };

  const driver = {
    can: { cover: true },
    treeSeen: { reads: 0, most: 0, failures: 0 },
    get exited() { return exited; },
    get stuck() { return stuck; },
    step: 0,
    size: () => size,
    async ready() {
      await adb(["root"]);
      await adb(["wait-for-device"]);
      await resetDevice();
      await sh("am force-stop " + pkg);
      // stderr goes nowhere in an app; wrapped, it goes to the log.
      await sh(`setprop wrap.${pkg} 'logwrapper env LITH_UI_DEBUG=perf ${o.env.join(" ")}'`);
      await adb(["logcat", "-c"]);
      followLog();
      await geometry();
      await start("cold");
      sampler = setInterval(async () => {
        const [status, stat] = (await sh(`cat /proc/${pid}/status; echo @; cat /proc/${pid}/stat`)).split("@\n");
        const kb = /VmRSS:\s+(\d+)/.exec(status)?.[1], f = stat?.slice(stat.lastIndexOf(")") + 2).split(" ");
        if (kb) rss = { rssKB: Number(kb), cpuMs: (Number(f[11]) + Number(f[12])) * 10 };
      }, 2000);
    },
    settled() {
      starting = false;
      busy.length = 0;
      longest = 0;
      hangs.length = 0;
      void screenshot("start");
    },
    async targets() {
      driver.treeSeen.reads++;
      const nodes = (await dump()).filter(n => n.pkg === pkg && n.w > 0 && n.h > 0 && (n.clickable || n.role === "EditText"));
      if (!nodes.length) driver.treeSeen.failures++;
      driver.treeSeen.most = Math.max(driver.treeSeen.most, nodes.length);
      targets = nodes.map(n => ({ x: n.x, y: n.y - top, w: n.w, h: n.h, role: n.role, name: n.name }));
      return targets;
    },
    async perform(op) {
      stepNo++;
      const x = Math.min(op.x ?? 0, size.width - 2), y = Math.min(op.y ?? 0, size.height - 2);
      switch (op.kind) {
        case "click": await tap(x, y); break;
        case "burst": await sh(Array.from({ length: op.count }, () => `input tap ${x} ${y + top}`).join("; ")); break;
        case "context": await swipe(x, y, x, y, 700); break;
        case "drag": await swipe(x, y, op.x2, Math.min(op.y2, size.height - 2), 300); break;
        case "scroll": {
          const to = size.height * (op.dy > 0 ? 0.15 : 0.85), from = size.height * (op.dy > 0 ? 0.85 : 0.15);
          for (let i = Math.min(8, Math.ceil(Math.abs(op.dy) / 4)); i > 0; i--) await swipe(x, from, x, to, Math.abs(op.dy) > 8 ? 60 : 200);
          break;
        }
        case "key": await sh(COMBO[op.key] ? `input keycombination ${COMBO[op.key]}` : `input keyevent ${Array(op.count).fill(KEY[op.key]).join(" ")}`); break;
        case "type": await sh(`input text '${op.text.replaceAll(" ", "%s")}'`); break;
        case "compose": await sh(`input text ${op.text}; input keyevent ${op.finish === "space" ? 62 : op.finish === "Return" ? 66 : 4}`); break;
        case "resize": {
          const landscape = op.width > op.height;
          const [w, h] = landscape ? [op.height, op.width] : [op.width, op.height];
          await sh(`wm size ${Math.min(1600, Math.max(720, w * 2))}x${Math.min(2400, Math.max(1280, h * 2))}; settings put system user_rotation ${landscape ? 1 : 0}`);
          await sleep(300);
          await geometry();
          break;
        }
        case "cover":
          await away(op.ms);
          await start("cover");
          break;
      }
      await ensure();
      if (stepNo % every === 0 && !exited) {
        const kind = rng.pick(Object.keys(SCENARIOS));
        const from = Date.now();
        const result = await SCENARIOS[kind]();
        note("scenarios.jsonl", { step: stepNo, kind, result, ms: Date.now() - from });
        await ensure();
      }
      if (stepNo % 40 === 0) {
        const mem = await sh("dumpsys meminfo " + pkg);
        const read = key => Number(new RegExp(key + ":?\\s+(\\d+)").exec(mem)?.[1]);
        note("mem.jsonl", { step: stepNo, pssKB: read("TOTAL PSS"), nativeKB: read("Native Heap"), graphicsKB: read("Graphics"), fds: Number(await sh(`ls /proc/${pid}/fd | wc -l`)) });
        await screenshot("step" + stepNo);
      }
    },
    async rest() {},
    sample: () => rss,
    stalls: () => ({ busy, longestMs: longest, hangs }),
    async stop() {
      clearInterval(sampler);
      if (!exited) await screenshot("end");
      watcher?.kill();
      logcat?.kill();
      await resetDevice();
      await sh(`setprop wrap.${pkg} ''; am force-stop ${pkg}`);
    },
  };
  return driver;
}
