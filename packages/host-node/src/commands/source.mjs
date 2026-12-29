import { createHash } from "node:crypto";
export const digest = bytes => createHash("sha256").update(bytes).digest("hex");
