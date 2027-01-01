// The natives of crates/lapis-camera and crates/lith-barcode, for type checks outside of a build.
declare module "lith:native:camera" {
  export function installCamera(): boolean;
  export class MacCamera {
    static declared(): boolean;
    static start(camera: MacCamera, user: boolean): Promise<Uint8Array>;
    static capture(camera: MacCamera): Promise<Uint8Array>;
    static read(camera: MacCamera, formats: string[]): Promise<Uint8Array>;
    static close(camera: MacCamera): Promise<Uint8Array>;
    failed(): boolean;
    formats(): string[];
    preview(): number;
    detach(ticket: number): void;
    stop(): void;
  }
}
declare module "lith:native:barcode" {
  export function installScanner(): boolean;
}
