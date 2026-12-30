import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const getPermission: typeof Contract.getPermission = reject;
export const requestPermission: typeof Contract.requestPermission = reject;
export const manageSelection: typeof Contract.manageSelection = reject;
export const listAssets: typeof Contract.listAssets = reject;
export const assetInfo: typeof Contract.assetInfo = reject;
export const openAsset: typeof Contract.openAsset = reject;
export const deleteAsset: typeof Contract.deleteAsset = reject;
