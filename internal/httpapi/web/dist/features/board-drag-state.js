const moves = new Map();
let revision = 0;
export function boardDragRevision() {
    return revision;
}
export function recordDragStart() {
    revision++;
}
export function isBoardMoveLocked(slug) {
    return !!slug && moves.has(slug);
}
export function isBoardMovePending(slug) {
    const move = slug ? moves.get(slug) : undefined;
    return !!move && !move.recovering;
}
export function boardMoveRecovery(slug) {
    const move = slug ? moves.get(slug) : undefined;
    return move?.recovering ? move : undefined;
}
export function beginBoardMove(slug, unlock) {
    if (moves.has(slug))
        return null;
    const move = { slug, recovering: false, unlock };
    moves.set(slug, move);
    revision++;
    return move;
}
export function finishBoardMove(move) {
    if (moves.get(move.slug) !== move)
        return;
    moves.delete(move.slug);
    revision++;
    move.unlock();
}
export function requireBoardMoveRecovery(move) {
    if (moves.get(move.slug) !== move)
        return;
    move.recovering = true;
    revision++;
}
export function completeBoardMoveRecovery(slug, readRevision) {
    const move = boardMoveRecovery(slug);
    if (move && readRevision === revision)
        finishBoardMove(move);
}
export const BOARD_MOVE_TIMEOUT_MS = 15000;
export async function withBoardRequestDeadline(request) {
    const controller = new AbortController();
    let timer;
    try {
        return await Promise.race([
            request(controller.signal),
            new Promise((_, reject) => {
                timer = setTimeout(() => {
                    reject(new DOMException("Board request timed out", "TimeoutError"));
                    controller.abort();
                }, BOARD_MOVE_TIMEOUT_MS);
            }),
        ]);
    }
    finally {
        clearTimeout(timer);
    }
}
