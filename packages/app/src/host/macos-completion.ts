import type * as Contract from "../contract.d.ts";
import { Completion } from "./macos-services.js";

export const beginCompletion: typeof Contract.beginCompletion = async name => Completion.init(name);
