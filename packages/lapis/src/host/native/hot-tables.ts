import type { NativeWindowSession } from "./native.js";

export interface StyleTable {
  lookup(s: string): number;
  calc(px: number, pct: number, vw: number, vh: number, rem: number): number;
}

interface Revision {
  words: string[];
  exact: string[];
  icons: string;
  names: string[];
  ids: number[];
}

/**
 * Publishes the tables of the running revision, read from a patchable closure: at startup, and when a hot patch was applied (a
 * module initializer that failed never gets here). An upload that throws leaves the session as it was.
 */
export function publishTables(owner: NativeWindowSession, styles: number[] = []): void {
  const read = owner.readTables;
  if (!read || owner.disposed) return;
  const text = read();
  if (text === owner.revision) return;
  const revision = JSON.parse(text) as Revision;
  // Atlas keys include the ID. Retain old slots across reorder, removal
  // and aliases, and translate the new program's dense IDs to live slots.
  const records = owner.iconData.split("t");
  records.pop();
  const slots = new Map<string, number>();
  for (let i = 0; i < records.length; i++) slots.set(records[i]!, i + 1);
  const incoming = revision.icons.split("t");
  if (incoming.pop() !== "" || revision.names.length !== revision.ids.length) throw new Error("lapis: invalid icon table");
  const ids: number[] = [];
  for (const record of incoming) {
    let id = slots.get(record);
    if (id === undefined) {
      id = records.push(record);
      slots.set(record, id);
    }
    ids.push(id);
  }
  const names = new Map<string, number>();
  for (let i = 0; i < revision.names.length; i++) {
    const id = ids[revision.ids[i]! - 1];
    if (id === undefined) throw new Error("lapis: invalid icon index");
    names.set(revision.names[i]!, id);
  }
  const data = records.length ? records.join("t") + "t" : "";
  if (styles.length || data !== owner.iconData) owner.compositor.publishTables(styles, data);
  owner.iconData = data;
  owner.iconIds = names;
  owner.words = new Set(revision.words);
  owner.exact = new Set(revision.exact);
  owner.classCache.clear();
  owner.revision = text;
}
