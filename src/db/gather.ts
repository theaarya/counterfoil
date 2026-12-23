// Reads asked for together travel together. A page starts many reads at once, each from its own function; sent one by one
// each is a call of its own to the database, with its own overhead. This holds the reads of one turn and sends them as a
// single batch, then hands every function its own rows. Writes go straight through, and only page views use it.

const READ = /^\s*(SELECT|WITH)\b/i;

interface Waiting {
  statements: D1PreparedStatement[];
  done: (results: D1Result[]) => void;
  failed: (error: unknown) => void;
}

/** The same database, sending the reads started in one turn as one batch. */
export function gather(db: D1Database): D1Database {
  /** The database's own statement behind each one handed out, and whether it only reads. */
  const known = new WeakMap<object, { statement: D1PreparedStatement; reads: boolean }>();
  let waiting: Waiting[] = [];

  const alone = (w: Waiting) => (w.statements.length === 1 ? (w.statements[0] as D1PreparedStatement).all().then((r) => [r]) : db.batch(w.statements)).then(w.done, w.failed);
  const send = async () => {
    const group = waiting;
    waiting = [];
    if (group.length === 1) return alone(group[0] as Waiting);
    let results: D1Result[];
    try {
      results = await db.batch(group.flatMap((w) => w.statements));
    } catch {
      // One bad statement fails a whole batch: asked for one by one, only its own reader hears of it.
      return Promise.all(group.map(alone));
    }
    let from = 0;
    // biome-ignore lint/suspicious/noAssignInExpressions: a running total, added up as it is read.
    for (const w of group) w.done(results.slice(from, (from += w.statements.length)));
  };
  const ask = (statements: D1PreparedStatement[]) =>
    new Promise<D1Result[]>((done, failed) => {
      waiting.push({ statements, done, failed });
      // A few steps on, so a function that first awaits something already there still joins in.
      if (waiting.length === 1) void Promise.resolve().then(() => {}).then(() => {}).then(send);
    });

  const hold = (statement: D1PreparedStatement, reads: boolean): D1PreparedStatement => {
    const held = new Proxy(statement, {
      get(target, key) {
        if (key === "bind") return (...values: unknown[]) => hold(target.bind(...values), reads);
        if (reads && key === "all") return async () => (await ask([target]))[0];
        if (reads && key === "first")
          return async (column?: string) => {
            const row = (await ask([target]))[0]?.results[0] as Record<string, unknown> | undefined;
            return row === undefined ? null : column === undefined ? row : row[column];
          };
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    known.set(held, { statement, reads });
    return held;
  };

  return new Proxy(db, {
    get(target, key) {
      if (key === "prepare") return (sql: string) => hold(target.prepare(sql), READ.test(sql));
      if (key === "batch")
        return (list: D1PreparedStatement[]) => {
          const own = list.map((s) => known.get(s) ?? { statement: s, reads: false });
          const statements = own.map((o) => o.statement);
          return own.length > 0 && own.every((o) => o.reads) ? ask(statements) : target.batch(statements);
        };
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
