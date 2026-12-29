// The natives of crates/lapis-camera and crates/lith-barcode, for type checks outside of a build.
declare module "lith:native:camera" {
  export function installCamera(): boolean;
}
declare module "lith:native:barcode" {
  export function installScanner(): boolean;
}
