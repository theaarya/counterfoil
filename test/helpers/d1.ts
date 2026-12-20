import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

// A D1Database stand-in over node:sqlite, covering the calls this repo makes:
// prepare().bind().all/first/run/raw, batch() and exec(). Tests only.

const MIGRATIONS_DIR = join(import.meta.dirname, "../../migrations");

class Statement {
  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
    private readonly params: SQLInputValue[] = [],
  ) {}

  bind(...params: unknown[]): Statement {
    return new Statement(this.db, this.sql, params.map((p) => (p === undefined ? null : (p as SQLInputValue))));
  }

  // Runs once: rows when the statement returns any (SELECT, RETURNING), else the change count.
  execute() {
    const stmt = this.db.prepare(this.sql);
    if (stmt.columns().length > 0) {
      return { success: true, results: stmt.all(...this.params) as Record<string, unknown>[], meta: { changes: 0, last_row_id: 0 } };
    }
    const result = stmt.run(...this.params);
    return { success: true, results: [] as Record<string, unknown>[], meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
  }

  async all() {
    return this.execute();
  }

  async first(column?: string) {
    const row = this.execute().results[0];
    if (!row) return null;
    return column ? row[column] : row;
  }

  async run() {
    return this.execute();
  }

  async raw() {
    return this.execute().results.map((row) => Object.values(row));
  }
}

class FakeD1 {
  constructor(private readonly sqlite: DatabaseSync) {}

  prepare(sql: string) {
    return new Statement(this.sqlite, sql);
  }

  async batch(statements: Statement[]) {
    this.sqlite.exec("BEGIN");
    try {
      const results = statements.map((s) => s.execute());
      this.sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  async exec(sql: string) {
    this.sqlite.exec(sql);
    return { count: 0, duration: 0 };
  }
}

export function createTestDb(): D1Database {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
  }
  return new FakeD1(sqlite) as unknown as D1Database;
}
