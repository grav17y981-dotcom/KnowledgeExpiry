import { neon } from "@neondatabase/serverless";

const DEFAULT_NEON_QUERY_TIMEOUT_MILLISECONDS = 15_000;

export interface NeonSqlClient {
  query(query: string, params?: unknown[]): Promise<readonly Record<string, unknown>[]>;
}

/** HTTPS Neon client with a fresh abort deadline for every query. */
export function createNeonSqlClient(
  databaseUrl: string,
  timeoutMilliseconds = DEFAULT_NEON_QUERY_TIMEOUT_MILLISECONDS,
): NeonSqlClient {
  if (!Number.isFinite(timeoutMilliseconds) || timeoutMilliseconds <= 0) {
    throw new Error("Neon query timeout is invalid");
  }
  const sql = neon(databaseUrl);
  return {
    query: (query, params) => sql.query(query, params, {
      fetchOptions: { signal: AbortSignal.timeout(timeoutMilliseconds) },
    }),
  };
}
