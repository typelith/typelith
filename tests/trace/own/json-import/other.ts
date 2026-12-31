import data from "./data.json" with { type: "json" };
export const sameAs = (value: unknown): boolean => value === data;
export const count = (): number => data.a;
