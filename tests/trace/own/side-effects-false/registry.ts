const list: string[] = [];
export function add(s: string): void { list.push(s); }
export function get(): string { return `[${list.join()}]`; }
