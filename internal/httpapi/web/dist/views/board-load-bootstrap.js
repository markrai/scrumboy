import { withBoardRequestDeadline } from '../features/board-drag-state.js';
import { evictProjectMembersRequest, fetchProjectMembers } from '../members-cache.js';
import { getAuthStatusAvailable, getUser } from '../state/selectors.js';
import { setBoardLaneMeta, setBoardMembers, setProjectId, setSearch, setSlug, } from '../state/mutations.js';
import { isAnonymousBoard } from '../utils.js';
import { getBoardColumns } from './board-rendering.js';
function laneMetaKeyCandidates(key) {
    const lower = key.toLowerCase();
    const upper = key.toUpperCase();
    const out = [key, lower, upper];
    if (lower === "doing" || upper === "IN_PROGRESS")
        out.push("IN_PROGRESS", "doing");
    return Array.from(new Set(out));
}
function buildLaneMetaFromBoard(board) {
    const rawMeta = (board?.columnsMeta ?? {});
    const keys = new Set();
    getBoardColumns(board).forEach((c) => keys.add(c.key));
    Object.keys(board?.columns ?? {}).forEach((k) => keys.add(k));
    Object.keys(rawMeta).forEach((k) => keys.add(k));
    const out = {};
    keys.forEach((key) => {
        let source;
        for (const candidate of laneMetaKeyCandidates(key)) {
            if (rawMeta[candidate] != null) {
                source = rawMeta[candidate];
                break;
            }
        }
        out[key] = {
            hasMore: source?.hasMore === true,
            nextCursor: source?.nextCursor ?? null,
            loading: false,
            totalCount: source?.totalCount,
        };
    });
    return out;
}
export async function bootstrapLoadedBoardView(args) {
    const { board, slug, search } = args;
    const projectId = board?.project?.id;
    if (!projectId) {
        throw new Error("Invalid board response");
    }
    const applyIdentity = () => {
        setSlug(slug);
        setProjectId(projectId);
        setSearch(search || "");
        setBoardLaneMeta(buildLaneMetaFromBoard(board));
    };
    if (!args.beforeApply)
        applyIdentity();
    const canApply = () => {
        if (!args.isCurrent())
            return false;
        if (args.beforeApply) {
            if (!args.beforeApply())
                return false;
            applyIdentity();
        }
        return true;
    };
    const user = getUser();
    if (user && projectId && !isAnonymousBoard(board)) {
        const membersRequest = fetchProjectMembers(projectId);
        try {
            const members = args.boundMemberHydration
                ? await withBoardRequestDeadline(() => membersRequest)
                : await membersRequest;
            if (!canApply())
                return false;
            setBoardMembers(members);
            const currentMember = members.find((m) => m.userId === user.id);
            args.setResolvedRole(currentMember ? currentMember.role : null);
            args.markMembersFetched(projectId);
        }
        catch (err) {
            const timedOut = args.boundMemberHydration === true
                && typeof err === "object"
                && err != null
                && err.name === "TimeoutError";
            if (timedOut) {
                // Bound the recovery wait without leaving a poisoned cache entry or a
                // detached render of this captured board response.
                void membersRequest.then(() => undefined, () => undefined);
                evictProjectMembersRequest(projectId, membersRequest);
                if (!canApply())
                    return false;
                if (!args.canRetainMemberState?.()) {
                    setBoardMembers([]);
                    args.setResolvedRole(null);
                }
            }
            else {
                if (!canApply())
                    return false;
                setBoardMembers([]);
                args.setResolvedRole(null);
            }
        }
    }
    else {
        if (args.beforeApply && !canApply())
            return false;
        args.setResolvedRole(null);
    }
    const showBackToProjects = !!getAuthStatusAvailable();
    const minimalTopbar = !!board?.project?.expiresAt && (!showBackToProjects || getUser() == null);
    args.renderLoadedBoard({
        projectId,
        backHref: showBackToProjects && getUser() != null ? "/" : "",
        minimalTopbar,
    });
    args.markLoadSuccess(slug);
    return true;
}
