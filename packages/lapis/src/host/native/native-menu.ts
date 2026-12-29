export type HapticKind = 'selection' | 'impact-light' | 'impact-medium' | 'impact-heavy' | 'success' | 'warning' | 'error';
export const hapticKinds: readonly HapticKind[] = [
  'selection', 'impact-light', 'impact-medium', 'impact-heavy', 'success', 'warning', 'error',
];
type MenuRole = 'app' | 'file' | 'edit' | 'view' | 'window' | 'help';
const roles: readonly MenuRole[] = ['app', 'file', 'edit', 'view', 'window', 'help'];

export type NativeMenuItem =
  | { readonly kind: 'item'; readonly id: string; readonly title: string; readonly icon?: string;
      readonly shortcut?: string; readonly enabled?: boolean; readonly checked?: boolean;
      readonly radio?: boolean; readonly tone?: 'default' | 'destructive' }
  | { readonly kind: 'separator' }
  | { readonly kind: 'submenu'; readonly role?: MenuRole; readonly title: string; readonly icon?: string;
      readonly enabled?: boolean; readonly items: readonly NativeMenuItem[] };

/** Window points. Keyboard and accessibility anchors use the center of the element box. */
export interface MenuAnchor { readonly x: number; readonly y: number; readonly height?: number; readonly width?: number }
type Present = (rows: number[], strings: string[], x: number, y: number) => number;

/** One per NativeWindowSession. Only row numbers cross the bridge, never application ids. */
export class NativeMenus {
  private readonly pending = new Map<number, (row: number) => void>();

  private bar: undefined | { request: number; select: (row: number) => void; clear: () => void };

  private encode(items: readonly NativeMenuItem[], bar: boolean) {
    const rows: number[] = [], strings: string[] = [], ids: (string | null)[] = [];
    const seen = new Set<string>();
    function append(list: readonly NativeMenuItem[], parent: number): boolean {
      if (!list.length) return false;
      let leaf = false;
      for (const item of list) {
        if (ids.length >= 128) return false;
        const index = ids.length;
        if (item.kind === 'separator') {
          rows.push(parent, 1);
          strings.push('', '', '');
          ids.push(null);
          continue;
        }
        if (!item.title) return false;
        const disabled = item.enabled === false ? 4 : 0;
        strings.push(item.title, item.kind === 'item' ? item.shortcut ?? '' : '', item.icon ?? '');
        if (item.kind === 'submenu') {
          if (parent !== -1) return false;
          const role = bar && item.role ? roles.indexOf(item.role) + 1 : 0;
          rows.push(parent, 2 | disabled | (role << 7));
          ids.push(null);
          if (!append(item.items, index)) return false;
        } else {
          if (!item.id || seen.has(item.id)) return false;
          seen.add(item.id);
          rows.push(parent, disabled | (item.checked ? 8 : 0) | (item.tone === 'destructive' ? 16 : 0)
            | (item.radio ? 32 : 0) | (item.checked !== undefined || item.radio ? 64 : 0));
          ids.push(disabled || (parent >= 0 && (rows[parent * 2 + 1]! & 4)) ? null : item.id);
        }
        leaf = true;
      }
      return leaf;
    }
    return append(items, -1) ? { rows, strings, ids } : null;
  }

  setBar(items: readonly NativeMenuItem[], onSelect: (id: string) => void,
         publish: (rows: number[], strings: string[]) => number): () => void {
    if (!items.length) { this.bar?.clear(); return () => {}; }
    const data = this.encode(items, true);
    if (!data) return () => {};
    const request = publish(data.rows, data.strings);
    if (!request) return () => {};
    const clear = () => {
      if (this.bar?.request !== request) return;
      this.bar = undefined;
      publish([], []);
    };
    this.bar = { request, clear, select: row => {
      const id = data.ids[row - 1];
      if (id) onSelect(id);
    } };
    return clear;
  }

  open(items: readonly NativeMenuItem[], at: MenuAnchor, present: Present): Promise<string | null> | undefined {
    const data = this.encode(items, false);
    if (!data) return Promise.resolve(null);
    const { rows, strings, ids } = data;
    const x = at.x + (at.width ?? 0) / 2, y = at.y + (at.height ?? 0) / 2;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return Promise.resolve(null);
    const request = present(rows, strings, x, y);
    if (request === 0) return undefined;
    return new Promise<string | null>(resolve => {
      this.pending.set(request, row => resolve(ids[row - 1] ?? null));
    });
  }

  complete(request: number, row: number): void {
    if (this.bar?.request === request) { this.bar.select(row); return; }
    const finish = this.pending.get(request);
    this.pending.delete(request);
    if (finish) finish(row);
  }

  dispose(): void {
    for (const finish of this.pending.values()) finish(0);
    this.pending.clear();
    this.bar?.clear();
  }
}
