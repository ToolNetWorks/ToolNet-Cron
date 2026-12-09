import { encryptRequest, readStoredRequest } from "../auth/requestSecrets";
import type { Env, JobRow } from "../types";

/** Encrypt legacy requests in place after deployment; compare-and-swap protects concurrent edits. */
export async function encryptLegacyRequests(env: Env): Promise<void> {
  const rows = await env.DB.prepare(
    "SELECT id, headers, body FROM jobs WHERE request_encrypted IS NULL LIMIT 100",
  ).all<JobRow>();
  const statements: D1PreparedStatement[] = [];
  for (const row of rows.results ?? []) {
    const encrypted = await encryptRequest(env, await readStoredRequest(env, row));
    statements.push(env.DB.prepare(
      "UPDATE jobs SET request_encrypted = ?, headers = '{}', body = NULL WHERE id = ? AND request_encrypted IS NULL AND headers = ? AND body IS ?",
    ).bind(encrypted, row.id, row.headers, row.body));
  }
  if (statements.length) await env.DB.batch(statements);
}
