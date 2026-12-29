// @deviation: #1 — Checks casts to literal option types.
import { digest } from "lith:crypto";

function attempt(label: string, f: () => void): void {
  try {
    f();
    console.log(label, "ok");
  } catch (e) {
    console.log(label, e instanceof TypeError ? "TypeError" : e instanceof Error ? "Error" : "?", (e as Error).message);
  }
}

attempt("digest md5", (): void => { digest("md5" as "sha1", "abc"); });
