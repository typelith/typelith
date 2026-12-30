// The worktree client is stateless. Keep its object handles, scope traversal
// and short UI references on the same target as the CDP connection.
import type { CdpRequest } from "../../host/cdp.ts";
import type { Interaction } from "./record-trace.ts";
import { RPC_ERROR } from "./rpc.ts";
type Params = NonNullable<CdpRequest["params"]> & { x?: number; y?: number; limit?: number };
export type Query = (method: string, params: object) => Promise<unknown>;
export interface Pause {
  callFrames: {
    callFrameId: string;
    location: { lineNumber: number; columnNumber: number };
    scopeChain: { type: string; object: { objectId: string } }[];
  }[];
  hitBreakpoints?: string[];
  reason?: string;
}

interface Property {
  name: string;
  value?: { objectId?: string };
  children?: Property[];
}

export function invalid(message: string): never { throw { code: RPC_ERROR.INVALID_PARAMS, message }; }

export async function locals(query: Query, pause: Pause, p: Params): Promise<object> {
  const frame = p.frame ?? 0;
  const depth = p.depth ?? 1;
  if (!Number.isSafeInteger(depth) || depth < 0 || depth > 32) invalid("Expected depth 0..32");
  const call = pause.callFrames[frame];
  if (!Number.isSafeInteger(frame) || !call) invalid("No such frame");
  const scope = call.scopeChain.find(s => s.type === "local");
  if (!scope) invalid("No local scope");
  const visited = new Set<string>();
  async function read(objectId: string, remaining: number): Promise<Property[]> {
    visited.add(objectId);
    const { result } = await query("Runtime.getProperties", { objectId, ownProperties: true }) as { result: Property[] };
    if (remaining > 1) for (const prop of result) {
      const child = prop.value?.objectId;
      if (!child || visited.has(child)) continue;
      if (visited.size >= 256) invalid("Too many objects, reduce depth");
      prop.children = await read(child, remaining - 1);
    }
    return result;
  }
  return { frame, callFrameId: call.callFrameId, result: await read(scope.object.objectId, depth) };
}

interface DomNode {
  backendNodeId: number;
  nodeType: number;
  localName: string;
  nodeValue: string;
  children?: DomNode[];
  role?: string;
  name?: string;
  sourceLocation?: { url: string; lineNumber: number; columnNumber: number };
}
type Box = [number, number, number, number];
interface Row {
  ref: string;
  role: string;
  name: string;
  source?: string;
  box?: Box;
  fieldText?: boolean;
  parent?: string | undefined;
  depth: number;
}

// DOM and presented geometry are published independently. A fresh backend
// handle can lack geometry for one pump while a frame is being published.
// Repeat only this read, with its generation intact. Never replay input.
async function boxOf(query: Query, backendNodeId: number): Promise<Box> {
  const read = () => query("DOM.getBoxModel", { backendNodeId });
  let reply: unknown;
  try { reply = await read(); }
  catch (error) {
    if ((error as { code?: number } | null)?.code !== RPC_ERROR.INVALID_PARAMS) throw error;
    reply = await read();
  }
  const { model } = reply as { model: { content: [number, number, ...number[]]; width: number; height: number } };
  return [model.content[0], model.content[1], model.width, model.height];
}

async function hitAt(query: Query, x: number, y: number): Promise<{ key: string; id: number } | undefined> {
  try {
    const { backendNodeId } = await query("DOM.getNodeForLocation", { x, y }) as { backendNodeId: number };
    return { key: "#" + backendNodeId, id: backendNodeId };
  } catch { return undefined; }
}

/** How long a command waits for the frame that brings the roles. */
const ROLES_MS = 2000;

// A target owns its namespace until it exits. Reordering siblings must not
// cause a selector from an earlier command to operate on a different node.
export class Elements {
  private refs = new Map<number, string>();
  private next = 0;
  private flatten(root: DomNode, layout: boolean): Row[] {
    const rows: Row[] = [];
    const live = new Map<number, string>();
    const visit = (n: DomNode, depth: number, parent?: string, field = false): string => {
      const ref = this.refs.get(n.backendNodeId) ?? "@e" + ++this.next;
      live.set(n.backendNodeId, ref);
      const role = n.role || n.localName || "text";
      const row: Row = { ref, parent, depth, role, name: n.name || n.nodeValue };
      const src = n.sourceLocation;
      if (src) row.source = src.url + ":" + (src.lineNumber + 1) + ":" + (src.columnNumber + 1);
      rows.push(row);
      // The native single-line field pans its private, full-width text
      // wrapper to reveal the caret. Accessibility roles alone cannot
      // identify this viewport (a custom control can have the same role).
      if (field && n.localName === "view" && n.children?.length === 1 && n.children[0]!.nodeType === 3) row.fieldText = true;
      const labels = n.children?.map(c => visit(c, depth + 1, ref, layout && n.localName === "input"));
      if (!row.name && labels) row.name = labels.filter(Boolean).join(" ").slice(0, 256);
      return row.name;
    };
    for (const child of root.children ?? []) visit(child, 0);
    this.refs = live;
    return rows;
  }

  /** One look at the whole tree. Roles and names come from the accessibility tree, which the program starts to keep for the first
   *  caller that asks for them: they are there after its next frame. A program that draws none is shown without. */
  private async document(query: Query, roles: boolean): Promise<DomNode> {
    const look = (roles: boolean) => query("DOM.getDocument", { depth: -1, once: true, roles }) as Promise<{ root?: DomNode }>;
    for (const limit = performance.now() + ROLES_MS; roles && performance.now() < limit; await new Promise<void>(resolve => setTimeout(resolve, 10))) {
      const { root } = await look(true);
      if (root) return root;
    }
    return (await look(false)).root!;
  }

  private async resolve(query: Query, rows: Row[], id: number, p: Params): Promise<Interaction> {
    const ref = this.refs.get(id)!;
    const row = rows.find(r => r.ref === ref)!;
    const action = p.action as string;
    const base = { action, ref, role: row.role, name: row.name };
    if (action === "fill" || action === "press" || action === "scroll") {
      const alike = rows.filter(r => r.role === row.role && r.name === row.name);
      return { ...base, params: { action, role: row.role, name: row.name, ...(alike.length > 1 ? { nth: alike.indexOf(row) } : {}), value: p.value },
        events: action === "press" ? [{ kind: 20 }, { kind: 21 }] : [] };
    }
    const [left, top, width, height] = await boxOf(query, id);
    const x = left + width / 2, y = top + height / 2;
    const hit = await hitAt(query, x, y);
    // The deepest node at the point must be the target or inside it; anything else swallows the click.
    let occluded = false;
    if (hit && hit.id !== id) {
      occluded = true;
      const owner = new Map(rows.map(r => [r.ref, r]));
      for (let r = owner.get(this.refs.get(hit.id) ?? ""); r; r = r.parent ? owner.get(r.parent) : undefined) {
        if (r.ref === ref) { occluded = false; break; }
      }
    }
    const kinds = action === "click" ? [16, 17, 18] : [16];
    return { ...base, x, y, hit: hit?.key, occluded, params: { action: action === "click" ? "click" : "move", x, y },
      events: kinds.map(kind => ({ kind, x, y })) };
  }

  /** The tree without references, boxes and source positions: what a replay must reproduce. */
  async signature(query: Query): Promise<string> {
    const { nodes } = await this.handle(query, "Lith.getTree", {}) as { nodes: Row[] };
    return nodes.map(r => "  ".repeat(r.depth) + r.role + (r.name ? " " + r.name.replaceAll("\n", " ") : "")).join("\n");
  }

  /** `Lith.interact` leaves in `step` what it resolved to. `Lith.lintLayout` checks that a click's target stayed under it. */
  async handle(query: Query, method: string, p: Params, step: { done?: Interaction } = {}): Promise<object> {
    if (method === "Page.captureScreenshot" && !p.node) return await query(method, p) as object;
    // Pointer moves and clicks by coordinates need no element table.
    const at = p.x !== undefined && p.y !== undefined;
    if (method === "Lith.interact" && p.action === "key") {
      const k = p as { kind?: number; id?: number; flags?: number };
      step.done = { action: "key", params: { action: "realkey", kind: k.kind, id: k.id, flags: k.flags ?? 0 }, events: [{ kind: k.kind!, id: k.id!, flags: k.flags ?? 0 }] };
      return await query(method, p) as object;
    }
    if (method === "Lith.interact" && (p.action === "move" || p.action === "hoverOut" || (p.action === "click" && at))) {
      const out = p.action === "hoverOut";
      const [x, y] = out ? [-1, -1] : [p.x!, p.y!];
      const hit = out ? undefined : await hitAt(query, x, y);
      const kinds = p.action === "click" ? [16, 17, 18] : [16];
      step.done = { action: p.action as string, x, y, hit: hit?.key, params: out ? { action: "hoverOut" } : { action: p.action as string, x, y },
        events: kinds.map(kind => ({ kind, x, y })) };
      return await query(method, p) as object;
    }
    // The lint tells nodes by reference. The recorder asks for one after each step, and must not keep the program's roles alive.
    const lint = method === "Lith.lintLayout";
    const rows = this.flatten(await this.document(query, !lint), lint);
    const ids = new Map<string, number>();
    for (const [id, ref] of this.refs) ids.set(ref, id);
    const find = (s: { node?: string; role?: string; name?: string; nth?: number }): number => {
      let matches = rows.filter(r => s.node ? r.ref === s.node : r.role === s.role && r.name === s.name);
      // A tape names one of several alike by its place among them
      if (s.nth !== undefined) matches = matches.slice(s.nth, s.nth + 1);
      if (matches.length !== 1) invalid(matches.length ? "Ambiguous selector" : "Node not found");
      return ids.get(matches[0]!.ref)!;
    };
    if (method === "Lith.interact" && p.action === "drag") {
      // Both ends become window points (box centres) here; the target plays press, moves and release.
      const point = async (end: { node?: string; role?: string; name?: string; x?: number; y?: number }): Promise<[number, number]> => {
        if (end.x !== undefined && end.y !== undefined) return [end.x, end.y];
        const [x, y, width, height] = await boxOf(query, find(end));
        return [x + width / 2, y + height / 2];
      };
      const drag = p as { from?: object; to?: object; ms?: number };
      const [x1, y1] = await point(drag.from ?? invalid("Expected from"));
      const [x2, y2] = await point(drag.to ?? invalid("Expected to"));
      const hit = await hitAt(query, x1, y1);
      step.done = { action: "drag", x: x2, y: y2, hit: hit?.key, params: { action: "drag", from: { x: x1, y: y1 }, to: { x: x2, y: y2 }, ms: drag.ms },
        events: [{ kind: 16, x: x1, y: y1 }, { kind: 17, x: x1, y: y1 }, { kind: 16, x: x2, y: y2 }, { kind: 18, x: x2, y: y2 }] };
      return await query(method, { action: "drag", x1, y1, x2, y2, ms: drag.ms }) as object;
    }
    if (method === "Lith.interact") {
      const id = find(p);
      step.done = await this.resolve(query, rows, id, p);
      return await query(method, { ...p, backendNodeId: id }) as object;
    }
    if (method === "Page.captureScreenshot") return await query(method, { ...p, backendNodeId: find(p) }) as object;
    // The overflow lint asks the target for every box. A huge tree is not worth that on each recorded step.
    if (lint && p.limit !== undefined && rows.length > p.limit) return { issues: [], skipped: rows.length };
    if (p.box || lint) {
      for (const row of rows) {
        if (row.role === "text") continue;
        row.box = await boxOf(query, ids.get(row.ref)!);
      }
    }
    if (lint) {
      const bounds = new Map<string, Box>();
      const issues: object[] = [];
      // Only query parents with outlying children, once per lint. The computed
      // style stores the scroll mode in overflowY and locked axes in overflowX.
      const scrollAxes = new Map<string, number>();
      async function scrollable(ref: string): Promise<number> {
        const cached = scrollAxes.get(ref);
        if (cached !== undefined) return cached;
        const { computedStyle } = await query("CSS.getComputedStyleForNode", { backendNodeId: ids.get(ref) }) as {
          computedStyle: { name: string; value: string }[];
        };
        const mode = computedStyle.find(p => p.name === "overflowY")?.value;
        const locks = Number(computedStyle.find(p => p.name === "overflowX")?.value);
        const axes = mode === "1" && Number.isInteger(locks) ? 3 & ~locks : 0;
        scrollAxes.set(ref, axes);
        return axes;
      }
      for (const row of rows) {
        if (!row.box) continue;
        const [x, y, w, h] = row.box;
        bounds.set(row.ref, row.box);
        if (!row.parent) continue;
        const parent = bounds.get(row.parent);
        if (!parent) continue;
        const left = x < parent[0] && !(row.fieldText && w <= parent[2]);
        const outside = (left || x+w > parent[0]+parent[2] ? 1 : 0)
          | (y < parent[1] || y+h > parent[1]+parent[3] ? 2 : 0);
        if (outside && (outside & ~await scrollable(row.parent)) !== 0)
          issues.push({ code: "overflow", ref: row.ref, parent: row.parent, box: row.box });
      }
      // Settled click stability. A control can jump fully inside its panel,
      // leaving a different action under the pointer. Compare the same live
      // handle, never two controls that merely share a label. Small motions
      // retaining the original click point are harmless.
      const hit = step.done;
      if (hit?.action === "click" && hit.ref && hit.x !== undefined && hit.y !== undefined) {
        const row = rows.find(r => r.ref === hit.ref);
        if (row?.box && row.role === hit.role && row.name === hit.name) {
          const [x, y, w, h] = row.box;
          if (w > 0 && h > 0 && (hit.x < x || hit.x >= x+w || hit.y < y || hit.y >= y+h))
            return { issues, shift: { ref: hit.ref, from: [hit.x, hit.y], to: [x+w/2, y+h/2] } };
        }
      }
      return { issues };
    }
    const nodes = p.a11y ? rows.filter(r => r.name || r.role !== "view") : rows;
    const tree = nodes.map(r => "  ".repeat(r.depth) + r.ref + " " + r.role +
      (r.name ? " " + r.name.replaceAll("\n", " ") : "") +
      (r.box ? " [" + r.box.join(",") + "]" : "") + (r.source ? " " + r.source : "")).join("\n");
    return { tree, nodes };
  }
}
