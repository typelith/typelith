// win32.basename works on the path as it is written: where a suffix leaves nothing of the name, the separators stay.
import { posix, win32 } from "lith:path";

for (const [path, suffix] of [["\\", "a"], ["\\\\", "a"], ["C:\\", "x"], ["a\\b.txt", ".txt"], ["C:a/b\\", "b"], ["/", "a"], ["C:", "a"], ["C:\\\\", "\\"], ["a\\\\", "a\\\\"],
  ["//", "x"], ["b\\", "\\"], ["aaa\\bbb", "\\bbb"], ["aaa\\bbb", "a\\bbb"], ["aaa/bbb", "a\\bbb"], ["aaa\\bbb", "b"], ["bbb", "bbb"], ["bbb", "bb"], ["C:\\bbb", "C:\\bbb"]] as const) {
  console.log(JSON.stringify([path, suffix, win32.basename(path, suffix), win32.basename(path), posix.basename(path, suffix)]));
}
