// Standalone tsc. lith build reads the av module from the archive.
declare module "lith:native:av" {
  export class Av {
    private constructor();
    static start(url: string, headers: string[], video: boolean, muted: boolean): Promise<Av>;
    resetSource(): number;
    static push(player: Av, generation: number, bytes: Uint8Array, failed: boolean): Promise<boolean>;
    static command(player: Av, name: string, value: number, url: string, fields: string[]): Promise<string>;
    static changed(player: Av, revision: number): Promise<boolean>;
    static closed(player: Av): Promise<void>;
    cancel(): void;
    revision(): number;
    state(): string;
    snapshot(): number[];
  }
}
