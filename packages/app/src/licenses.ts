import type * as Contract from "./contract.d.ts";
import * as host from "#host/licenses";

export type { License } from "./contract.d.ts";
export { PlatformError } from "@lapisui/capability-types";

/** The text that `lith build` and the Vite plugin write (packages/compiler/src/util/licenses.ts): lines `==== <name> <version>` of the
 * components a text is for, then the text. A component may have several. */
function parse(text: string): Contract.License[] {
  const texts = new Map<string, string[]>();
  let heads: string[] = [];
  let body: string[] = [];
  const end = (): void => {
    const text = body.join("\n").trim();
    for (const head of heads) {
      const have = texts.get(head);
      if (have === undefined) texts.set(head, [text]);
      else have.push(text);
    }
    heads = [];
    body = [];
  };
  for (const line of text.split("\n")) {
    if (!/^==== .+ \S+$/.test(line)) { body.push(line); continue; }
    if (body.some(l => l !== "")) end();
    heads.push(line.slice(5));
  }
  end();
  return [...texts].map(([head, parts]) => {
    const at = head.lastIndexOf(" ");
    return { name: head.slice(0, at), version: head.slice(at + 1), text: parts.join("\n\n") };
  }).sort((a, b) => a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0);
}

export const licenses: typeof Contract.licenses = async () => parse(await host.notices());
