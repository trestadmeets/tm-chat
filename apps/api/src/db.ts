import postgres from 'postgres';

export type Sql = postgres.Sql<{}>;
export type Tx = postgres.TransactionSql<{}>;

export function createSql(url: string): Sql {
  return postgres(url, {
    max: 10,
    onnotice: () => {},
    transform: postgres.camel,
    // bigint (t.ex. count(*) och bigserial) som vanliga tal – värdena ryms gott i 2^53
    types: { bigint: { to: 20, from: [20], parse: (x: string) => Number(x), serialize: (x: number) => String(x) } },
  });
}

/**
 * Kör en transaktion och gör klientens krypterade IP-nät tillgängligt för
 * databasens revisionstriggers (via inställningen tm.ip, som hex).
 */
export async function withTx<T>(sql: Sql, ip: Buffer | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return sql.begin(async (tx) => {
    if (ip) await tx`SELECT set_config('tm.ip', ${ip.toString('hex')}, true)`;
    return fn(tx);
  }) as Promise<T>;
}
