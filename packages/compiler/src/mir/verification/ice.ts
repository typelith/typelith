// Internal compiler errors. MIR has no user diagnostics: unsupported input or a failed check always throws one, with the module and the source position.

export class MirIce extends Error {
  readonly moduleKey: string;
  readonly pos: number;

  constructor(moduleKey: string, pos: number, what: string) {
    super(`ICE [${moduleKey}${pos >= 0 ? `@${pos}` : ""}]: ${what}`);
    this.moduleKey = moduleKey;
    this.pos = pos;
  }
}
