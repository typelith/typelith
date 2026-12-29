// The `lith db` command program as gen.test.mjs builds it once: the same `run` the driver's
// command_main.ts calls (driver/project/plugin-command.ts), with the project taken from the working directory.
import { argv, cwd, exit } from "lith:process";
import { run } from "../src/cli/command.js";

const root = cwd();
const code = run(argv.slice(2), {
  root,
  cwd: root,
  packageJson: root + "/package.json",
  log: { warn: (message: string): void => console.error(`lith: warning: ${message}`) },
});
exit(code);
