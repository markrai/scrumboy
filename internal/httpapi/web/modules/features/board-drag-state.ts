export type BoardMove = {
  slug: string;
  recovering: boolean;
  unlock: () => void;
};

const moves = new Map<string, BoardMove>();
let revision = 0;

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
  const move = { slug, recovering: false, unlock };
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

export function requireBoardMoveRecovery(move: BoardMove): void {
  if (moves.get(move.slug) !== move) return;
  move.recovering = true;
  revision++;
}

export function completeBoardMoveRecovery(slug: string, readRevision: number): void {
  const move = boardMoveRecovery(slug);
  if (move && readRevision === revision) finishBoardMove(move);
}

export const BOARD_MOVE_TIMEOUT_MS = 15000;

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
