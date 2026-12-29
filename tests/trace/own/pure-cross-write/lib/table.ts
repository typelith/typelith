let table: number[] | null = null;
function build(): number[] { return [1, 2, 3]; }
export const init = (table = build());
export function size(): number { return table === null ? -1 : table.length; }
