import type * as Contract from "./contract.d.ts";
import * as host from "#host/manage";

export type { MediaLibraryPermission, MediaAsset, AssetInfo } from "./contract.d.ts";
export { PlatformError, type Permission, type Source, type Lease } from "@lapisui/capability-types";
export const permission: typeof Contract.permission = host.permission;
export const manageSelection: typeof Contract.manageSelection = host.manageSelection;
export const list: typeof Contract.list = host.list;
export const info: typeof Contract.info = host.info;
export const open: typeof Contract.open = host.open;
export const remove: typeof Contract.remove = host.remove;
