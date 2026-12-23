export type BoardMove = {
  slug: string;
  recovering: boolean;
  uncertain: boolean;
  reconciliationReadyAt: number | null;
  unlock: () => void;
};

const moves = new Map<string, BoardMove>();
let revision = 0;

export const BOARD_MOVE_TIMEOUT_MS = 15000;
export const BOARD_MOVE_RECOVERY_RETRY_MS = 5000;

export function boardDragRevision(): number {
  return revision;
}

export function recordDragStart(): void {
  revision++;
}

export function isBoardMoveLocked(slug: string | null): boolean {
  return !!slug && moves.has(slug);
}

export function isBoardMovePending(slug: string | null): boolean {
  const move = slug ? moves.get(slug) : undefined;
  return !!move && !move.recovering;
}

export function boardMoveRecovery(slug: string | null): BoardMove | undefined {
  const move = slug ? moves.get(slug) : undefined;
  return move?.recovering ? move : undefined;
}

export function beginBoardMove(slug: string, unlock: () => void): BoardMove | null {
  if (moves.has(slug)) return null;
  const move = { slug, recovering: false, uncertain: false, reconciliationReadyAt: null, unlock };
  moves.set(slug, move);
  revision++;
  return move;
}

export function finishBoardMove(move: BoardMove): void {
  if (moves.get(move.slug) !== move) return;
  moves.delete(move.slug);
  revision++;
  move.unlock();
}

export function requireBoardMoveRecovery(move: BoardMove, uncertain = false): void {
  if (moves.get(move.slug) !== move) return;
  move.recovering = true;
  if (uncertain) move.uncertain = true;
  revision++;
}

export function completeBoardMoveRecovery(slug: string, readRevision: number, readStartedAt?: number): void {
  const move = boardMoveRecovery(slug);
  if (!move || readRevision !== revision) return;
  if (move.uncertain) {
    // The first successful recovery read restores presentation. A later read
    // qualifies only when that authoritative GET was initiated at or after the
    // monotonic reconciliation deadline. Completion time is not eligibility.
    // Missing read-start timestamps cannot unlock and are not replaced with a
    // completion-time default. This remains bounded best-effort reconciliation,
    // not proof that the original mutation has settled.
    if (typeof readStartedAt !== "number" || !Number.isFinite(readStartedAt)) return;
    if (move.reconciliationReadyAt == null) {
      move.reconciliationReadyAt = performance.now() + BOARD_MOVE_RECOVERY_RETRY_MS;
      return;
    }
    if (readStartedAt < move.reconciliationReadyAt) return;
  }
  finishBoardMove(move);
}

export async function withBoardRequestDeadline<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      request(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new DOMException("Board request timed out", "TimeoutError"));
          controller.abort();
        }, BOARD_MOVE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
