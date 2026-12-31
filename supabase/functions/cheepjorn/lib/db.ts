// Database connection. Every query in this project goes through tagged templates,
// so values are always sent as parameters and never pasted into SQL text.

import postgres from "npm:postgres@3.4.7";

export const createSql = (url: string) =>
  postgres(url, {
    prepare: false, // works through a connection pooler as well as directly
    max: 4,
    idle_timeout: 20,
    connect_timeout: 10,
    onnotice: () => {},
    types: {
      // WHOOP ids and millisecond counts fit safely in a JavaScript number.
      bigint: { to: 20, from: [20], parse: (x: string) => Number(x), serialize: (x: number) => String(x) },
    },
  });

export type Sql = ReturnType<typeof createSql>;

/** Inserts rows, or updates them when the incoming copy is at least as new as the stored one. */
export async function upsert(sql: Sql, table: string, key: string, rows: Record<string, unknown>[]): Promise<void> {
  if (rows.length === 0) return;
  const columns = Object.keys(rows[0]!);
  const name = sql(`cheepjorn.${table}`);
  // Column names come from the mapping code in this project, never from a request.
  const assignments = columns.filter((c) => c !== key).map((c) => `"${c}" = excluded."${c}"`).join(", ");
  await sql`
    insert into ${name} ${sql(rows as never, columns as never)}
    on conflict (${sql(key)}) do update set ${sql.unsafe(assignments)}
    where excluded.updated_at >= ${name}.updated_at`;
}
