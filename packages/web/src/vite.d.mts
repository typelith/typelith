type Output = {
  code: string;
  map: { version: number; sources: string[]; names: string[]; mappings: string };
} | null;
export function lith(options?: { tsconfig?: string }): {
  name: "lith";
  enforce: "pre";
  config(): { optimizeDeps: { noDiscovery: true } };
  resolveId(id: string): string | null;
  transform(code: string, id: string): Output | Promise<Output>;
  closeBundle(): Promise<void>;
};
export default lith;
