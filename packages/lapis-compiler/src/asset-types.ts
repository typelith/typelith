// Style consumers need the descriptor without loading the build host or compiler SDK.
import type { FontFace, FontFormat } from "./fonts.js";

/** Kind of an asset */
export type AssetKind = "image" | "font" | "svg" | "bytes";

/** One variant of an image (including itself, the 1x light one) */
export interface AssetVariant {
  path: string;
  source: string;
  scale: number;
  dark: boolean;
  hash: string;
  size: number;
  width: number;
  height: number;
}

/**
 * Full description of one asset import (result of describeAsset; `asset` of a collection entry `{ kind: 'asset', name, asset }`).
 * Images also have width / height / variants; fonts have format / faces.
 */
export interface AssetDescriptor {
  kind: AssetKind;
  path: string;
  source: string;
  hash: string;
  size: number;
  width?: number;
  height?: number;
  variants?: AssetVariant[];
  format?: FontFormat;
  faces?: FontFace[];
}
