// Compatibility entry for applications that choose a driver at runtime.
import { backend as postgres } from "./postgres.js";
import { backend as mysql } from "./mysql.js";
import { BasePool, type Backend, type Options } from "./drivers/server-core.js";

export function backend(url: string, max: number): Backend {
  return url.startsWith("mysql://") ? mysql(url, max) : postgres(url, max);
}

export class Pool extends BasePool {
  constructor(url: string, options: Options) { super(url, options, options.schema.dialect, backend); }
}
