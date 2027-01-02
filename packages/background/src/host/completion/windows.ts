import type * as Contract from "../../contract.d.ts";

/** Background completion tokens are a mobile notion: nothing suspends a desktop Windows process, so the lease is empty. */
export const begin: typeof Contract.begin = async () => {
  const close = async (): Promise<void> => {};
  return { close, [Symbol.asyncDispose]: close };
};
