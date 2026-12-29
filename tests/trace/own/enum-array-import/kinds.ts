export const enum Kind {
  View = 1,
  Text = 4,
  Icon = 5,
}

export enum Color {
  Red = "red",
  Blue = "blue",
}

export interface Item {
  kind: Kind;
  color: Color;
}

export function make(kind: Kind, color: Color): Item {
  return { kind, color };
}

export function describe(item: Item): string {
  return `${item.kind === Kind.Icon ? "icon" : "other"}:${item.color}`;
}

export const answer = 42;
