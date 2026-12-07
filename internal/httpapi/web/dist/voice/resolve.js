import { classifyVoiceCommandSafety } from './command-safety.js';
import { normalizeLookup, spokenReferenceIdentity } from './normalize.js';
import { cloneCommandFailure, localizedCommandFailure, isCommandFailure, validateCommandIR } from './schema.js';
import { BUILTIN_STATUS_ALIASES } from './vocabulary.js';
import { resolveTodoTarget } from './target-resolver.js';
import { voiceText } from './i18n.js';
import { tagIdentityKey, tagLookupKey } from '../tag-names.js';
export function voiceBoardLanes(board) {
    if (board.columnOrder && board.columnOrder.length > 0) {
        return board.columnOrder.map((lane) => ({
            key: lane.key,
            name: lane.name,
            isDone: !!lane.isDone,
        }));
    }
    return Object.keys(board.columns ?? {}).map((key) => ({
        key,
        name: key.replace(/_/g, " "),
        isDone: key === "done",
    }));
}
function addAlias(aliases, alias, lane) {
    const key = normalizeLookup(alias);
    if (!key)
        return;
    const existing = aliases.get(key) ?? new Set();
    existing.add(lane);
    aliases.set(key, existing);
}
function buildLaneAliasMap(board) {
    const lanes = voiceBoardLanes(board);
    const byKey = new Map(lanes.map((lane) => [lane.key, lane]));
    const aliases = new Map();
    for (const lane of lanes) {
        addAlias(aliases, lane.name, lane);
        addAlias(aliases, lane.key, lane);
        addAlias(aliases, lane.key.replace(/_/g, " "), lane);
    }
    const doneLane = byKey.get("done") ?? lanes.find((lane) => lane.isDone);
    for (const [alias, key] of BUILTIN_STATUS_ALIASES) {
        const targetKey = key === "done" ? doneLane?.key : key;
        if (!targetKey)
            continue;
        const lane = byKey.get(targetKey);
        if (lane)
            addAlias(aliases, alias, lane);
    }
    return aliases;
}
export function resolveVoiceLane(rawStatus, board) {
    const alias = normalizeLookup(rawStatus);
    const matches = buildLaneAliasMap(board).get(alias);
    if (!matches || matches.size === 0) {
        return localizedCommandFailure("unknown_status", "voice.errors.statusNotFound", "Status was not found on this board.");
    }
    const lanes = Array.from(matches);
    if (lanes.length > 1) {
        return localizedCommandFailure("ambiguous_status", "voice.errors.statusAmbiguous", "Status matches more than one lane.");
    }
    return { ok: true, value: lanes[0] };
}
function memberAliases(member) {
    const aliases = [];
    if (member.name)
        aliases.push(member.name);
    if (member.email) {
        aliases.push(member.email);
        aliases.push(member.email.split("@")[0]);
    }
    return aliases.map(normalizeLookup).filter(Boolean);
}
function findMatchingMembers(rawUser, members) {
    const wanted = normalizeLookup(rawUser);
    if (!wanted)
        return [];
    return members.filter((member) => memberAliases(member).includes(wanted));
}
/** Shared conservative matching for local agent skills and semantic create preparation. */
export function matchVoiceMembers(reference, members) {
    const wanted = normalizeLookup(reference);
    const unique = [...new Map(members.map(member => [member.userId, member])).values()];
    const exact = unique.filter(member => normalizeLookup(member.name) === wanted || normalizeLookup(member.email) === wanted);
    return exact.length ? exact : unique.filter(member => normalizeLookup(member.name).split(' ').some(part => part === wanted || (wanted.length >= 2 && part.startsWith(wanted))));
}
export function matchVoiceTagsDetailed(reference, tags) {
    const names = [...new Set(tags.map(tag => tag.name))];
    const raw = reference.trim();
    const storedExact = names.filter(name => name === raw);
    if (storedExact.length)
        return { matches: storedExact, kind: 'stored_exact' };
    const identity = tagIdentityKey(raw);
    const identityExact = names.filter(name => tagIdentityKey(name) === identity);
    if (identityExact.length)
        return { matches: identityExact, kind: 'normalized_exact' };
    // Do not let JavaScript's Unicode full/contextual casing choose a different
    // server-owned identity. ASCII casing and NFC-equivalent spellings remain safe.
    if (tagLookupKey(raw) !== identity)
        return { matches: [], kind: 'none' };
    const wanted = spokenReferenceIdentity(reference);
    const normalizedExact = names.filter(name => normalizeLookup(name) === wanted.lookup);
    if (normalizedExact.length)
        return { matches: normalizedExact, kind: 'normalized_exact' };
    if (wanted.spelled) {
        const speechExact = names.filter(name => spokenReferenceIdentity(name).spelled === wanted.spelled);
        if (speechExact.length)
            return { matches: speechExact, kind: 'spoken_identity' };
    }
    // Prefix matching is intentionally last. Stronger equality must not become
    // ambiguous merely because another authoritative label shares a prefix.
    const prefix = names.filter(name => wanted.lookup.length >= 2 && normalizeLookup(name).split(' ').some(part => part.startsWith(wanted.lookup)));
    return { matches: prefix, kind: prefix.length ? 'prefix' : 'none' };
}
export function matchVoiceTags(reference, board) {
    const addressable = (board.tags ?? []).map((tag) => ({ name: tag.canonicalName ?? tag.name }));
    return matchVoiceTagsDetailed(reference, addressable).matches;
}
async function resolveMember(rawUser, context) {
    let matches = findMatchingMembers(rawUser, context.members);
    if (matches.length === 0 && context.callTool) {
        try {
            const data = await context.callTool("members_list", {
                projectSlug: context.projectSlug,
                includeImages: false,
            });
            if (Array.isArray(data?.items)) {
                matches = findMatchingMembers(rawUser, data.items);
            }
        }
        catch {
            return localizedCommandFailure("unknown_user", "voice.errors.assigneeNotFound", "Assignee was not found in this project.");
        }
    }
    if (matches.length === 0) {
        return localizedCommandFailure("unknown_user", "voice.errors.assigneeNotFound", "Assignee was not found in this project.");
    }
    const uniqueById = new Map(matches.map((member) => [member.userId, member]));
    if (uniqueById.size > 1) {
        return localizedCommandFailure("ambiguous_user", "voice.errors.assigneeAmbiguous", "Assignee matches more than one project member.");
    }
    return { ok: true, value: Array.from(uniqueById.values())[0] };
}
function validateResolvedIR(ir, context) {
    return validateCommandIR(ir, {
        projectId: context.projectId,
        projectSlug: context.projectSlug,
        board: context.board,
    });
}
function withDraft(failure, draft) {
    return cloneCommandFailure(failure, { draft });
}
async function resolveDraftTarget(draft, context, options) {
    const resolved = await resolveTodoTarget(draft.target, {
        projectSlug: context.projectSlug,
        board: context.board,
        callTool: context.callTool,
    }, options.selectedLocalId, options.allowedLocalIds);
    if (isCommandFailure(resolved)) {
        return resolved.code === "ambiguous_story" ? withDraft(resolved, draft) : resolved;
    }
    return resolved;
}
export function formatResolvedCommand(command) {
    switch (command.ir.intent) {
        case "todos.create": {
            const title = command.ir.entities.title;
            if ('body' in command.ir.entities) {
                const { body, tags, assigneeUserId } = command.ir.entities;
                const lines = [voiceText('voice.create.summary', 'Create "{title}" in {lane}', { title, lane: command.statusName ?? command.ir.entities.columnKey })];
                if (assigneeUserId != null)
                    lines.push(voiceText('voice.create.assign', 'Assign {person}', { person: command.assigneeName ?? String(assigneeUserId) }));
                if (tags?.length)
                    lines.push(voiceText('voice.create.tags', 'Tags: {tags}', { tags: tags.join(', ') }));
                if (body)
                    lines.push(voiceText('voice.create.notes', 'Notes: {notes}', { notes: body }));
                return { summary: lines.join('\n'), confirmLabel: voiceText('common.confirm', 'Confirm') };
            }
            return {
                summary: voiceText("voice.summary.create", "Create todo \"{title}\"", { title }),
                confirmLabel: voiceText("voice.action.create", "Create"),
            };
        }
        case "open_todo": {
            const localId = command.ir.entities.localId;
            const title = command.storyTitle ?? "";
            return {
                summary: voiceText("voice.summary.open", "Open todo #{localId}: {title}", { localId, title }),
                confirmLabel: voiceText("voice.action.open", "Open"),
            };
        }
        case "todos.delete": {
            const localId = command.ir.entities.localId;
            const title = command.storyTitle ?? "";
            return {
                summary: voiceText("voice.summary.delete", "Delete todo #{localId}: {title}", { localId, title }),
                confirmLabel: voiceText("voice.action.delete", "Delete"),
            };
        }
        case "todos.move": {
            const localId = command.ir.entities.localId;
            const title = command.storyTitle ?? "";
            const statusName = command.statusName ?? "";
            return {
                summary: voiceText("voice.summary.move", "Move todo #{localId}: {title} to {statusName}", { localId, title, statusName }),
                confirmLabel: voiceText("voice.action.move", "Move"),
            };
        }
        case "todos.assign": {
            const localId = command.ir.entities.localId;
            const title = command.storyTitle ?? "";
            const assigneeName = command.assigneeName ?? "";
            return {
                summary: voiceText("voice.summary.assign", "Assign todo #{localId}: {title} to {assigneeName}", { localId, title, assigneeName }),
                confirmLabel: voiceText("voice.action.assign", "Assign"),
            };
        }
        case "todos.update_title": {
            const localId = command.ir.entities.localId;
            const title = command.ir.entities.title;
            return {
                summary: voiceText("voice.summary.updateTitle", "Change the title of #{localId} to \"{title}\"", { localId, title }),
                confirmLabel: voiceText("voice.action.updateTitle", "Change title"),
            };
        }
        case "todos.append_notes": {
            const { localId, notes } = command.ir.entities;
            return {
                summary: voiceText("voice.summary.appendNotes", "Add to the notes of #{localId}: \"{notes}\"", { localId, notes }),
                confirmLabel: voiceText("voice.action.appendNotes", "Add notes"),
            };
        }
        case "todos.replace_notes": {
            const { localId, notes } = command.ir.entities;
            return {
                summary: voiceText("voice.summary.replaceNotes", "Replace the notes of #{localId} with \"{notes}\"", { localId, notes }),
                confirmLabel: voiceText("voice.action.replaceNotes", "Replace notes"),
            };
        }
        case "todos.add_tag": {
            const { localId, tag } = command.ir.entities;
            return {
                summary: voiceText("voice.summary.addTag", "Add tag {tag} to todo #{localId}", { localId, tag }),
                confirmLabel: voiceText("voice.action.addTag", "Add tag"),
            };
        }
        case "todos.remove_tag": {
            const { localId, tag } = command.ir.entities;
            return {
                summary: voiceText("voice.summary.removeTag", "Remove tag {tag} from todo #{localId}", { localId, tag }),
                confirmLabel: voiceText("voice.action.removeTag", "Remove tag"),
            };
        }
        case "todos.unassign": {
            const { localId } = command.ir.entities;
            return {
                summary: voiceText("voice.summary.unassign", "Unassign todo #{localId}", { localId }),
                confirmLabel: voiceText("voice.action.unassign", "Unassign"),
            };
        }
        default: {
            const exhaustive = command.ir;
            return exhaustive;
        }
    }
}
function withResolvedCommandDisplay(command) {
    const classified = { ...command, danger: classifyVoiceCommandSafety(command.ir).danger };
    return { ...classified, ...formatResolvedCommand(classified) };
}
export async function resolveTodoTitleUpdate(localId, title, context) {
    const target = await resolveTodoTarget({
        kind: "id",
        localId,
        display: String(localId),
    }, {
        projectSlug: context.projectSlug,
        board: context.board,
        callTool: context.callTool,
    });
    if (isCommandFailure(target))
        return target;
    const ir = {
        intent: "todos.update_title",
        projectId: context.projectId,
        projectSlug: context.projectSlug,
        entities: { localId: target.value.todo.localId, title },
    };
    const validated = validateResolvedIR(ir, context);
    if (isCommandFailure(validated))
        return validated;
    return {
        ok: true,
        value: withResolvedCommandDisplay({
            ir: validated.value,
            summary: "",
            confirmLabel: "",
            requiresConfirmation: true,
            storyTitle: target.value.todo.title,
        }),
    };
}
export async function resolveCommandDraft(draft, context, options = {}) {
    if (draft.intent === "todos.create") {
        const destination = voiceBoardLanes(context.board)[0];
        if (!destination) {
            return localizedCommandFailure("unknown_status", "voice.errors.statusNotFound", "Status was not found on this board.");
        }
        const ir = {
            intent: "todos.create",
            projectId: context.projectId,
            projectSlug: context.projectSlug,
            entities: { title: draft.title, columnKey: destination.key },
        };
        const validated = validateResolvedIR(ir, context);
        if (isCommandFailure(validated))
            return validated;
        return {
            ok: true,
            value: withResolvedCommandDisplay({
                ir: validated.value,
                summary: "",
                confirmLabel: "",
                requiresConfirmation: true,
            }),
        };
    }
    if (draft.intent === "open_todo") {
        const target = await resolveDraftTarget(draft, context, options);
        if (isCommandFailure(target))
            return target;
        const todo = target.value.todo;
        const ir = {
            intent: "open_todo",
            projectId: context.projectId,
            projectSlug: context.projectSlug,
            entities: { localId: todo.localId },
        };
        const validated = validateResolvedIR(ir, context);
        if (isCommandFailure(validated))
            return validated;
        return {
            ok: true,
            value: withResolvedCommandDisplay({
                ir: validated.value,
                summary: "",
                confirmLabel: "",
                requiresConfirmation: !!target.value.ambiguousId,
                storyTitle: todo.title,
            }),
        };
    }
    if (draft.intent === "todos.delete") {
        const target = await resolveDraftTarget(draft, context, options);
        if (isCommandFailure(target))
            return target;
        const todo = target.value.todo;
        const ir = {
            intent: "todos.delete",
            projectId: context.projectId,
            projectSlug: context.projectSlug,
            entities: { localId: todo.localId },
        };
        const validated = validateResolvedIR(ir, context);
        if (isCommandFailure(validated))
            return validated;
        return {
            ok: true,
            value: withResolvedCommandDisplay({
                ir: validated.value,
                summary: "",
                confirmLabel: "",
                requiresConfirmation: true,
                storyTitle: todo.title,
            }),
        };
    }
    if (draft.intent === "todos.move") {
        const lane = resolveVoiceLane(draft.rawStatus, context.board);
        if (isCommandFailure(lane))
            return lane;
        const target = await resolveDraftTarget(draft, context, options);
        if (isCommandFailure(target))
            return target;
        const todo = target.value.todo;
        const ir = {
            intent: "todos.move",
            projectId: context.projectId,
            projectSlug: context.projectSlug,
            entities: { localId: todo.localId, toColumnKey: lane.value.key },
        };
        const validated = validateResolvedIR(ir, context);
        if (isCommandFailure(validated))
            return validated;
        return {
            ok: true,
            value: withResolvedCommandDisplay({
                ir: validated.value,
                summary: "",
                confirmLabel: "",
                requiresConfirmation: true,
                storyTitle: todo.title,
                statusName: lane.value.name,
            }),
        };
    }
    const member = await resolveMember(draft.rawUser, context);
    if (isCommandFailure(member))
        return member;
    const target = await resolveDraftTarget(draft, context, options);
    if (isCommandFailure(target))
        return target;
    const todo = target.value.todo;
    const ir = {
        intent: "todos.assign",
        projectId: context.projectId,
        projectSlug: context.projectSlug,
        entities: { localId: todo.localId, assigneeUserId: member.value.userId },
    };
    const validated = validateResolvedIR(ir, context);
    if (isCommandFailure(validated))
        return validated;
    return {
        ok: true,
        value: withResolvedCommandDisplay({
            ir: validated.value,
            summary: "",
            confirmLabel: "",
            requiresConfirmation: true,
            storyTitle: todo.title,
            assigneeName: member.value.name || member.value.email,
        }),
    };
}
