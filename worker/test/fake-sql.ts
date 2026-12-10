import { DatabaseSync } from "node:sqlite";

/**
 * A stand-in for a Durable Object's SqlStorage, backed by Node's built-in SQLite, so the stores can be
 * tested with real SQL. Only the parts the stores use are implemented: exec(), toArray() and one().
 */
export function fakeSql(): SqlStorage {
  const db = new DatabaseSync(":memory:");
  const exec = (query: string, ...bindings: unknown[]) => {
    let rows: Record<string, unknown>[] = [];
    if (bindings.length === 0 && query.trim().replace(/;\s*$/, "").includes(";")) db.exec(query);
    else {
      const stmt = db.prepare(query);
      if (/^\s*select/i.test(query)) rows = stmt.all(...bindings) as Record<string, unknown>[];
      else stmt.run(...bindings);
    }
    return {
      toArray: () => rows,
      one: () => {
        if (rows.length !== 1) throw new Error(`Expected one row, got ${rows.length}`);
        return rows[0];
      },
    };
  };
  return { exec } as unknown as SqlStorage;
}
