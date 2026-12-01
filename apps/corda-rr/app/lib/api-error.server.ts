import { randomBytes } from 'node:crypto';

/**
 * The one place a caught error becomes a response. Nothing derived from the failure goes back —
 * only the `error` code callers already branch on, plus an `errorId` to find the log line by.
 *
 * The `.server` suffix is load-bearing: it makes Vite refuse the import from browser code, which
 * would otherwise pull this logging of internal detail into the client bundle.
 */

/** Opaque handle tying a response to its log line. Sixteen hex digits, matching what the Rust and
 *  Kotlin services emit, so one grep pattern finds an id from any of them. */
function errorId(): string {
  return randomBytes(8).toString('hex');
}

/** Logs `cause` and answers with the same id, in one call so the two cannot drift. */
export function apiError(code: string, status: number, context: string, cause?: unknown): Response {
  const id = errorId();
  console.error(`[api-error] ${context} (errorId=${id}) code=${code}`, cause);
  return Response.json({ error: code, errorId: id }, { status });
}
