// Node test host only. Exercise E4's actual migrations, prepared queries,
// transactions, FTS and Loro blobs with node:sqlite via @typelith/db's driver API.
import { DatabaseSync } from "node:sqlite"
import { createSyncDatabase } from "@typelith/db/driver"

export function openSync(path, { schema, migrate = true, wal = false, busyTimeoutMs = 0 }) {
  const sqlite = new DatabaseSync(path)
  if (busyTimeoutMs > 0) sqlite.exec(`PRAGMA busy_timeout=${busyTimeoutMs}`)
  if (wal) sqlite.exec("PRAGMA journal_mode=WAL")
  const db = createSyncDatabase(
    {
      dialect: "sqlite",
      close() {
        sqlite.close()
      },
      exec(sql) {
        sqlite.exec(sql)
      },
      prepare(sql) {
        const stmt = sqlite.prepare(sql)
        stmt.setReturnArrays(true)
        const columns = stmt.columns().map(c => ({ ...c, declaredType: c.type }))
        return {
          info: { columns, paramCount: null },
          close() {
            /* node:sqlite owns statement finalization */
          },
          execute(args) {
            const result = stmt.run(...args)
            return { rowsAffected: result.changes, lastInsertId: result.lastInsertRowid }
          },
          query(args) {
            const rows = stmt.all(...args)
            return {
              next(limit) {
                if (!rows.length) return null
                const batch = rows.splice(0, limit)
                return { rowCount: batch.length, columns: columns.map((_, i) => batch.map(r => r[i])) }
              },
              close() {
                rows.length = 0
              },
            }
          },
        }
      },
    },
    schema,
  )
  try {
    if (migrate) db.migrate()
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
