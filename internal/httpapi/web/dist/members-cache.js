import { apiFetch } from './api.js';
const membersPromiseByProject = new Map();
/**
 * Fetch project members with deduplication. Returns a cached promise per project
 * so multiple callers share the same request.
 */
export function fetchProjectMembers(projectId) {
    if (!membersPromiseByProject.has(projectId)) {
        membersPromiseByProject.set(projectId, apiFetch(`/api/projects/${projectId}/members`).then((m) => Array.isArray(m) ? m : []));
    }
    return membersPromiseByProject.get(projectId);
}
/**
 * Invalidate the members cache for a project. Call after add/remove member mutations
 * so the next fetch returns fresh data.
 */
export function invalidateMembersCache(projectId) {
    membersPromiseByProject.delete(projectId);
}
/**
 * Drop a cached members request only when it is still the exact promise supplied.
 * Used after a bounded recovery wait times out so later loads do not reuse an
 * abandoned in-flight request, without evicting a newer request created after
 * invalidation.
 */
export function evictProjectMembersRequest(projectId, request) {
    if (membersPromiseByProject.get(projectId) === request) {
        membersPromiseByProject.delete(projectId);
    }
}
