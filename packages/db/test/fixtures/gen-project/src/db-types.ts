// Types the queries' aliases name (lith.db[].types).
export type UserId = number & { readonly __brand: "UserId" };

export interface Settings {
  theme: string;
  fontSize: number;
}
