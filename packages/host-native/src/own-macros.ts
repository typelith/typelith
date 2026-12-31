import type { CliHost } from "../../compiler/src/driver/cli-host.ts";

/** The macros that are part of this program, for a compiler that cannot load any (own-macros-stage1.ts takes the place of this module). None. */
export const ownMacros: ((stdRoot: string) => CliHost["macros"]) | undefined = undefined;
