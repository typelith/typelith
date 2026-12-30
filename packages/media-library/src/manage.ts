import type * as Contract from "./contract.d.ts";
import * as host from "#host/manage";

export type { MediaLibraryPermission, MediaAsset, AssetInfo } from "./contract.d.ts";
export { PlatformError, type Source, type Lease } from "@lapisui/capability-types";
export const getPermission: typeof Contract.getPermission = host.getPermission;
export const requestPermission: typeof Contract.requestPermission = host.requestPermission;
export const manageSelection: typeof Contract.manageSelection = host.manageSelection;
export const listAssets: typeof Contract.listAssets = host.listAssets;
export const assetInfo: typeof Contract.assetInfo = host.assetInfo;
export const openAsset: typeof Contract.openAsset = host.openAsset;
export const deleteAsset: typeof Contract.deleteAsset = host.deleteAsset;
