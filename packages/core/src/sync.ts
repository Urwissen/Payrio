/**
 * Offline mode: the POS keeps working without network. Every mutating action is
 * recorded as an operation with a client generated id and replayed in order once the
 * connection is back. The server deduplicates by operation id (idempotency), so a
 * replay after a lost response never creates duplicates.
 */

export interface PendingOperation {
  /** Client generated UUID, used as idempotency key */
  id: string;
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  body?: unknown;
  createdAt: string;
  attempts: number;
  lastError?: string;
}

export type ReplayOutcome = "done" | "retry" | "conflict";

/** Classifies an HTTP status for queue replay. */
export function classifyReplay(status: number): ReplayOutcome {
  if (status >= 200 && status < 300) return "done";
  if (status === 409 || status === 422 || status === 400 || status === 404) return "conflict";
  return "retry";
}

/** Exponential backoff with an upper bound, in milliseconds. */
export function backoffDelay(attempts: number, baseMs = 1000, maxMs = 60_000): number {
  return Math.min(maxMs, baseMs * 2 ** Math.max(0, attempts - 1));
}

/**
 * Replays operations strictly in order. Stops at the first operation that should be retried,
 * so later operations that may depend on it are not sent early. Conflicts are moved aside.
 */
export async function replayQueue(
  ops: PendingOperation[],
  send: (op: PendingOperation) => Promise<number>,
): Promise<{ done: string[]; conflicts: PendingOperation[]; remaining: PendingOperation[] }> {
  const done: string[] = [];
  const conflicts: PendingOperation[] = [];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    let status: number;
    try {
      status = await send(op);
    } catch (e) {
      return { done, conflicts, remaining: [{ ...op, attempts: op.attempts + 1, lastError: String(e) }, ...ops.slice(i + 1)] };
    }
    const outcome = classifyReplay(status);
    if (outcome === "done") done.push(op.id);
    else if (outcome === "conflict") conflicts.push({ ...op, lastError: `HTTP ${status}` });
    else return { done, conflicts, remaining: [{ ...op, attempts: op.attempts + 1, lastError: `HTTP ${status}` }, ...ops.slice(i + 1)] };
  }
  return { done, conflicts, remaining: [] };
}
