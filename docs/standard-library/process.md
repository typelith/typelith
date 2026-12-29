# Processes and terminals

What `lith:process` offers beyond Node's `child_process`: process trees that end as a whole, passwords, pseudo terminals, and exact rules for standard output. It is for authors of command-line tools and servers.

## Passwords

```ts
import { readPassword } from "lith:process";
const password = await readPassword("Password: ");
```

- On a terminal the prompt goes to the terminal and the input is not echoed. The terminal's line editing handles backspace and UTF-8.
- The terminal settings are restored after success, an error, Ctrl+C or `exit()`. They cannot be restored after `SIGKILL`.
- With a pipe or a file as input there is no prompt. One line is read, without its LF or CRLF; spaces stay. At the end of the input the result is an empty string. Do not read from `stdin()` at the same time.
- When a program runs on Node, only redirected input works. Reading from a terminal, and `killOnParentExit` below, need the native runtime and fail with an error on Node.

## Ending a whole process tree

```ts
import { kill, spawn } from "lith:process";

const child = spawn("npm", ["run", "dev"], { group: true });
child.kill("SIGTERM", { tree: true });     // the child and everything it started
save(child.identity);                      // { pid, started }, can be stored

// after a restart of this program
kill(saved, "SIGKILL", { tree: true });    // false if that process is gone; never hits a later process with the same number
```

- `group: true` gives the child a group of its own. It cannot be combined with `detached`. `await using` ends the group when it leaves its scope.
- `killOnParentExit: true`, together with `group: true`, ends the group when this program ends, also by a crash or `SIGKILL`. Without `group: true` it throws a `TypeError`. On Linux and macOS one watcher process per group does this. A descendant that leaves the process group is not covered.
- `identity` is the process number and the start time that the system recorded, or `null` where the system gives none.

| | Linux and macOS | Windows |
| --- | --- | --- |
| Group | process group | Job Object |
| The leader has ended | `kill(…, { tree: true })` still ends the others | same |
| This program crashes | The group goes on; end it later with the stored `identity`, or use `killOnParentExit` | The group ends |
| Ending a tree by a stored `identity` | yes | no (`ENOSYS`); the group ended with the previous run |

Two cases cannot be found on Linux and macOS. A grandchild that changed its group and session, and whose parent has ended, is not known to belong to the tree. After a restart of the program, a group whose leader is gone but which has other members makes `kill` return `false`.

## Pseudo terminals

```ts
await using terminal = openPty("bash", [], { columns: 120, rows: 40, cwd });
for await (const bytes of terminal.readable) show(bytes);   // Uint8Array, never cut inside a character
terminal.resize(100, 30);
const { status, signal } = await terminal.exited;
```

- `readable` and `writable` are ordinary streams. When they are read slowly, the program in the terminal has to wait; nothing piles up in memory.
- `kill()` sends `SIGHUP` by default, like closing a terminal window. Leaving `await using` ends the whole tree.
- Windows uses ConPTY (Windows 10 1809 and later). A `.bat` or `.cmd` file cannot be run directly (`EINVAL`); run `cmd.exe /c`.

## Standard output and error

```ts
const writer = stdout().getWriter();
await writer.write(bytes);
```

- When `write` completes, the system has the bytes. No newline and no `close()` is needed. A failed write rejects.
- `console.log` and `write` go to the same place in the order of the calls. There is one exception, which comes from the streams standard: a stream has to start first, so the very first `write` of a new writer, if it is not awaited, comes after a `console.log` that follows it.
- When the reader of a pipe does not read and the pipe is full, `write` and `console.log` block the thread, timers included. Node does not block there.
- `close()` closes the writer, not the standard output. You can get another writer.
