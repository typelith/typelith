import { ServerFailure, ServerPool, ServerSession, ServerStatement, serverDetail, serverExecute } from "lith:native:db_postgres";
import { BasePool, createServerBackend, failure, type Backend, type Options } from "./drivers/server-core.js";

export function backend(url: string, max: number): Backend {
  const pool = new ServerPool(url, max);
  return createServerBackend<ServerSession, ServerStatement>({
    session: () => pool.session(), close: () => ServerPool.close(pool),
    connect: s => ServerSession.connect(s), disconnect: s => ServerSession.close(s),
    exec: (s, sql) => ServerSession.exec(s, sql), statement: (s, sql) => s.statement(sql),
    describe: t => ServerStatement.describe(t), query: (t, params) => t.query(params),
    read: (t, generation, limit) => ServerStatement.read(t, generation, limit),
    execute: (t, params) => serverExecute(t, params),
    interrupt: t => t.interrupt(), release: (t, generation) => t.release(generation), finalize: t => t.close(),
    detail: e => {
      if (!(e instanceof ServerFailure)) return e;
      const d = serverDetail(e);
      return failure(d.kindCode, d.message, d.errno, d.sqlState, d.constraint);
    },
  });
}

export class Pool extends BasePool {
  constructor(url: string, options: Options) { super(url, options, "pg", backend); }
}
