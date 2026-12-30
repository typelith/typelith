// Generated from the liblith.a manifest (lith driver, driver/project/app-modules.ts). Do not edit.
declare module "lith:native:compiler" {
  export function exitNow(code: number): void;
  export function forgetChild(pid: number, started: string): void;
  export function forgetDir(path: string): void;
  export function hold(): number;
  export function intlData(locales: Array<string>, groups: Array<string>): Uint8Array;
  export function release(): void;
  export function runInstead(exe: string, args: Array<string>, home: string, version: string): number;
  export function stopping(): boolean;
  export function tell(): void;
  export function told(): void;
  export function trackChild(pid: number, started: string, tree: boolean, in_terminal: boolean): void;
  export function trackDir(path: string): void;
}
