// The front end from source, over the checker of this checkout's native compiler: an edit of a pass needs no build, one of the checker
// or of the TIR writer builds the compiler first.
import { RemoteChecker } from "../../packages/compiler/src/host/checker-node.mjs";
import { nativeLith } from "./native-lith.mjs";

/** The checker of a front-end session in `cwd` (FrontendHost.checker). `targetOs`: see TirClientOptions. */
export const openChecker = (cwd, opts) => new RemoteChecker(nativeLith({ checkerOnly: true }), cwd, opts);
