// Collaborative editing operations, Foundry socket sync, and GM approval chat cards.

import {
    MODULE_ID,
    SOCKET_NAME,
    SETTING_ALLOW_PLAYER_EDIT,
    SETTING_REQUIRE_APPROVAL,
    loc
} from './constants.js';
import { MindMapData, parseMapRef } from './data.js';

const externalListeners = new Set();

export function onMindMapExternalEvent(fn) {
    if (typeof fn === 'function') externalListeners.add(fn);
    return () => externalListeners.delete(fn);
}

function emitExternalEvent(event) {
    for (const fn of externalListeners) {
        try { fn(event); } catch (err) { console.error('[LAR-MindMap] External listener error:', err); }
    }
}

export function isPrimaryActiveGM() {
    if (!game.user?.isGM) return false;
    if (game.users?.activeGM) return game.users.activeGM.id === game.user.id;
    const activeGMs = (game.users || []).filter(u => u.isGM && u.active).sort((a, b) => a.id.localeCompare(b.id));
    return activeGMs.length > 0 && activeGMs[0].id === game.user.id;
}

function pruneOrphanConnections(mapData) {
    const validNodes = new Set((mapData.nodes || []).map(n => n.id));
    const validGroups = new Set((mapData.groups || []).map(g => g.id));
    let changed = true;
    while (changed) {
        changed = false;
        const validConns = new Set((mapData.connections || []).map(c => c.id));
        const before = (mapData.connections || []).length;
        mapData.connections = (mapData.connections || []).filter(c => {
            const okFrom = validNodes.has(c.from) || validGroups.has(c.from) || validConns.has(c.from);
            const okTo = validNodes.has(c.to) || validGroups.has(c.to) || validConns.has(c.to);
            return c.from !== c.to && okFrom && okTo;
        });
        if (mapData.connections.length !== before) changed = true;
    }
}

function findEntity(mapData, entityId) {
    return (mapData.nodes || []).find(n => n.id === entityId)
        || (mapData.groups || []).find(g => g.id === entityId)
        || (mapData.connections || []).find(c => c.id === entityId)
        || null;
}

export function applyMapOperation(mapData, op, { isGM = false, userId = '', authorName = '' } = {}) {
    if (!mapData || !op || !op.action) return { ok: false, reason: 'invalid_op' };
    if (!Array.isArray(mapData.nodes)) mapData.nodes = [];
    if (!Array.isArray(mapData.groups)) mapData.groups = [];
    if (!Array.isArray(mapData.connections)) mapData.connections = [];

    switch (op.action) {
        case 'move_nodes': {
            const moves = Array.isArray(op.moves) ? op.moves : [];
            for (const m of moves) {
                const node = mapData.nodes.find(n => n.id === m.id);
                if (!node) continue;
                if (!isGM && node.hidden) continue;
                if (Number.isFinite(Number(m.x))) node.x = Number(m.x);
                if (Number.isFinite(Number(m.y))) node.y = Number(m.y);
            }
            return { ok: true };
        }

        case 'resize_node': {
            const node = mapData.nodes.find(n => n.id === op.id);
            if (!node || (!isGM && node.hidden)) return { ok: false, reason: 'not_found' };
            if (Number.isFinite(Number(op.width))) node.width = Math.max(50, Number(op.width));
            if (Number.isFinite(Number(op.height))) node.height = Math.max(30, Number(op.height));
            return { ok: true };
        }

        case 'move_group': {
            const group = mapData.groups.find(g => g.id === op.id);
            if (!group || (!isGM && group.hidden)) return { ok: false, reason: 'not_found' };
            if (group.locked) return { ok: false, reason: 'locked' };
            const dx = Number.isFinite(Number(op.x)) ? (Number(op.x) - group.x) : 0;
            const dy = Number.isFinite(Number(op.y)) ? (Number(op.y) - group.y) : 0;
            group.x += dx;
            group.y += dy;
            const childIds = new Set(Array.isArray(op.nodeIds) ? op.nodeIds : []);
            for (const node of mapData.nodes) {
                if (!childIds.has(node.id)) continue;
                if (!isGM && node.hidden) continue;
                node.x += dx;
                node.y += dy;
            }
            return { ok: true };
        }

        case 'resize_group': {
            const group = mapData.groups.find(g => g.id === op.id);
            if (!group || (!isGM && group.hidden)) return { ok: false, reason: 'not_found' };
            if (group.locked) return { ok: false, reason: 'locked' };
            if (Number.isFinite(Number(op.width))) group.width = Math.max(50, Number(op.width));
            if (Number.isFinite(Number(op.height))) group.height = Math.max(50, Number(op.height));
            return { ok: true };
        }

        case 'add_node': {
            const incoming = op.node ? foundry.utils.deepClone(op.node) : null;
            if (!incoming) return { ok: false, reason: 'invalid_node' };
            incoming.id = incoming.id || foundry.utils.randomID();
            if (!isGM) incoming.hidden = false;
            if (userId && !incoming.createdBy) incoming.createdBy = userId;
            if (authorName && !incoming.createdByName) incoming.createdByName = authorName;
            mapData.nodes.push(incoming);
            return { ok: true, id: incoming.id };
        }

        case 'update_node': {
            const node = mapData.nodes.find(n => n.id === op.id);
            if (!node || (!isGM && node.hidden)) return { ok: false, reason: 'not_found' };
            const patch = op.patch && typeof op.patch === 'object' ? op.patch : {};
            const allowed = ['name', 'backgroundColor', 'comment', 'showTooltip', 'hasNotes', 'style', 'width', 'height'];
            if (isGM) allowed.push('hidden', 'commentLink', 'commentLinkName', 'img');
            for (const key of allowed) {
                if (Object.prototype.hasOwnProperty.call(patch, key)) {
                    node[key] = patch[key];
                }
            }
            return { ok: true };
        }

        case 'delete_nodes': {
            // Removes references from the mindmap only; Foundry documents remain untouched.
            const ids = new Set(Array.isArray(op.ids) ? op.ids : []);
            if (!ids.size) return { ok: false, reason: 'empty' };
            mapData.nodes = mapData.nodes.filter(n => {
                if (!ids.has(n.id)) return true;
                if (!isGM && n.hidden) return true;
                return false;
            });
            pruneOrphanConnections(mapData);
            return { ok: true };
        }

        case 'add_group': {
            const incoming = op.group ? foundry.utils.deepClone(op.group) : null;
            if (!incoming) return { ok: false, reason: 'invalid_group' };
            incoming.id = incoming.id || foundry.utils.randomID();
            if (!isGM) incoming.hidden = false;
            incoming.locked = Boolean(incoming.locked);
            mapData.groups.push(incoming);
            return { ok: true, id: incoming.id };
        }

        case 'update_group': {
            const group = mapData.groups.find(g => g.id === op.id);
            if (!group || (!isGM && group.hidden)) return { ok: false, reason: 'not_found' };
            const patch = op.patch && typeof op.patch === 'object' ? op.patch : {};
            const allowed = ['name', 'color', 'alpha', 'hasNotes'];
            if (isGM) allowed.push('hidden', 'locked', 'bgImage');
            for (const key of allowed) {
                if (Object.prototype.hasOwnProperty.call(patch, key)) {
                    group[key] = patch[key];
                }
            }
            return { ok: true };
        }

        case 'delete_group': {
            const group = mapData.groups.find(g => g.id === op.id);
            if (!group || (!isGM && group.hidden)) return { ok: false, reason: 'not_found' };
            mapData.groups = mapData.groups.filter(g => g.id !== op.id);
            pruneOrphanConnections(mapData);
            return { ok: true };
        }

        case 'add_connection': {
            const incoming = op.connection ? foundry.utils.deepClone(op.connection) : null;
            if (!incoming || !incoming.from || !incoming.to || incoming.from === incoming.to) {
                return { ok: false, reason: 'invalid_connection' };
            }
            incoming.id = incoming.id || foundry.utils.randomID();
            if (!isGM) incoming.hidden = false;
            mapData.connections.push(incoming);
            return { ok: true, id: incoming.id };
        }

        case 'update_connection': {
            const conn = mapData.connections.find(c => c.id === op.id);
            if (!conn || (!isGM && conn.hidden)) return { ok: false, reason: 'not_found' };
            const patch = op.patch && typeof op.patch === 'object' ? op.patch : {};
            const allowed = ['text', 'color', 'style', 'strokeType', 'arrow', 'pinned', 'cx', 'cy', 'hasNotes', 'from', 'to'];
            if (isGM) allowed.push('hidden');
            for (const key of allowed) {
                if (Object.prototype.hasOwnProperty.call(patch, key)) {
                    conn[key] = patch[key];
                }
            }
            return { ok: true };
        }

        case 'delete_connection': {
            const conn = mapData.connections.find(c => c.id === op.id);
            if (!conn || (!isGM && conn.hidden)) return { ok: false, reason: 'not_found' };
            mapData.connections = mapData.connections.filter(c => c.id !== op.id);
            pruneOrphanConnections(mapData);
            return { ok: true };
        }

        case 'add_note': {
            const entity = findEntity(mapData, op.entityId);
            if (!entity || (!isGM && entity.hidden)) return { ok: false, reason: 'not_found' };
            const text = String(op.text || '').trim();
            if (!text) return { ok: false, reason: 'empty' };
            if (!Array.isArray(entity.notes)) entity.notes = [];
            entity.hasNotes = true;
            entity.notes.push({
                id: foundry.utils.randomID(),
                text,
                author: String(op.author || authorName || 'Player'),
                userId: String(userId || ''),
                isGM: isGM ? Boolean(op.isGM) : false
            });
            return { ok: true };
        }

        case 'delete_note': {
            const entity = findEntity(mapData, op.entityId);
            if (!entity || !Array.isArray(entity.notes)) return { ok: false, reason: 'not_found' };
            const note = entity.notes.find(n => n.id === op.noteId);
            if (!note) return { ok: false, reason: 'not_found' };
            if (!isGM && (note.isGM || (userId && note.userId && note.userId !== userId))) {
                return { ok: false, reason: 'forbidden' };
            }
            entity.notes = entity.notes.filter(n => n.id !== op.noteId);
            return { ok: true };
        }

        default:
            return { ok: false, reason: 'unknown_action' };
    }
}

export function needsGmApproval(op, { isGM = false, scope = 'shared' } = {}) {
    if (isGM || scope !== 'shared') return false;
    if (!game.settings.get(MODULE_ID, SETTING_REQUIRE_APPROVAL)) return false;
    return ['delete_nodes', 'delete_group', 'delete_connection'].includes(op?.action);
}

export function describeMapOperation(mapData, op) {
    if (!op) return '';
    switch (op.action) {
        case 'add_node':
            return loc('SIMPLE_MINDMAP.APPROVAL_ACT_ADD_NODE', { name: op.node?.name || 'Node' });
        case 'add_group':
            return loc('SIMPLE_MINDMAP.APPROVAL_ACT_ADD_GROUP', { name: op.group?.name || 'Group' });
        case 'delete_nodes': {
            const ids = Array.isArray(op.ids) ? op.ids : [];
            const names = ids.map(id => {
                const n = (mapData?.nodes || []).find(x => x.id === id);
                return n ? `"${n.name}"` : id;
            }).join(', ');
            return loc('SIMPLE_MINDMAP.APPROVAL_ACT_DELETE_NODES', { names: names || '—' });
        }
        case 'delete_group': {
            const g = (mapData?.groups || []).find(x => x.id === op.id);
            return loc('SIMPLE_MINDMAP.APPROVAL_ACT_DELETE_GROUP', { name: g?.name || op.id });
        }
        case 'delete_connection': {
            const c = (mapData?.connections || []).find(x => x.id === op.id);
            return loc('SIMPLE_MINDMAP.APPROVAL_ACT_DELETE_CONN', { name: c?.text || 'Link' });
        }
        default:
            return op.action;
    }
}

function renderApprovalCardHtml({ mapName, requesterName, summary, status = 'pending' }) {
    let footerHtml = '';
    if (status === 'approved') {
        footerHtml = `<div class="lar-mm-approval-status approved"><i class="fas fa-check"></i> ${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.APPROVAL_STATUS_APPROVED'))}</div>`;
    } else if (status === 'declined') {
        footerHtml = `<div class="lar-mm-approval-status declined"><i class="fas fa-times"></i> ${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.APPROVAL_STATUS_DECLINED'))}</div>`;
    } else {
        footerHtml = `
            <div class="lar-mm-approval-btns">
                <button type="button" class="lar-mm-approval-btn approve" data-lar-mm-action="approve">
                    <i class="fas fa-check"></i> ${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.APPROVAL_BTN_ALLOW'))}
                </button>
                <button type="button" class="lar-mm-approval-btn deny" data-lar-mm-action="deny">
                    <i class="fas fa-times"></i> ${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.APPROVAL_BTN_DENY'))}
                </button>
            </div>
        `;
    }

    return `
        <div class="lar-mm-approval-card">
            <div class="lar-mm-approval-title"><i class="fas fa-project-diagram"></i> ${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.APPROVAL_TITLE'))}</div>
            <div class="lar-mm-approval-meta">${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.APPROVAL_FROM', { author: requesterName }))} • ${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.APPROVAL_MAP', { mapName }))}</div>
            <div class="lar-mm-approval-action">${foundry.utils.escapeHTML(summary)}</div>
            <div class="lar-mm-approval-sub">${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.APPROVAL_SUB'))}</div>
            ${footerHtml}
        </div>
    `;
}

export async function createGmApprovalRequest({ mapRef, op, requesterId = '', requesterName = 'Player', source = 'foundry', actorId = '' }) {
    if (!game.user?.isGM) return { ok: false, reason: 'not_gm' };
    const found = MindMapData.getMapByRef(mapRef);
    if (!found) return { ok: false, reason: 'map_not_found' };

    const summary = describeMapOperation(found.map, op);
    const gmIds = (game.users || []).filter(u => u.isGM).map(u => u.id);

    const requestPayload = {
        mapRef,
        mapName: found.map.name,
        op,
        summary,
        requesterId,
        requesterName,
        source,
        actorId,
        status: 'pending'
    };

    await ChatMessage.create({
        whisper: gmIds,
        content: renderApprovalCardHtml(requestPayload),
        flags: {
            [MODULE_ID]: {
                approvalRequest: requestPayload
            }
        }
    });

    return { ok: true, pending: true, summary };
}

export async function resolveApprovalRequest(message, approved) {
    if (!game.user?.isGM || !message) return;
    const req = message.getFlag(MODULE_ID, 'approvalRequest');
    if (!req || req.status !== 'pending') return;

    const status = approved ? 'approved' : 'declined';
    if (approved) {
        const found = MindMapData.getMapByRef(req.mapRef);
        if (found) {
            const res = applyMapOperation(found.map, req.op, {
                isGM: false,
                userId: req.requesterId,
                authorName: req.requesterName
            });
            if (res.ok) {
                await MindMapData.saveMapByRef(req.mapRef, found.map);
            }
        }
    }

    const updatedReq = { ...req, status };
    await message.update({
        content: renderApprovalCardHtml(updatedReq),
        [`flags.${MODULE_ID}.approvalRequest`]: updatedReq
    });

    if (req.source === 'foundry' && req.requesterId) {
        game.socket.emit(SOCKET_NAME, {
            type: 'approval_result',
            targetUserId: req.requesterId,
            approved,
            summary: req.summary
        });
    }

    emitExternalEvent({
        type: 'approval_result',
        source: req.source,
        actorId: req.actorId,
        requesterId: req.requesterId,
        mapRef: req.mapRef,
        approved,
        summary: req.summary
    });
}

export async function processPlayerOperationOnGM({ mapRef, op, requesterId = '', requesterName = 'Player', source = 'foundry', actorId = '' }) {
    if (!game.user?.isGM) return { ok: false, reason: 'not_gm' };
    const parsed = parseMapRef(mapRef);
    const found = MindMapData.getMapByRef(mapRef);
    if (!found) return { ok: false, reason: 'map_not_found' };

    if (parsed.scope === 'shared') {
        if (found.map.hidden) return { ok: false, reason: 'hidden' };
        if (!game.settings.get(MODULE_ID, SETTING_ALLOW_PLAYER_EDIT)) {
            return { ok: false, reason: 'edit_disabled' };
        }
        if (needsGmApproval(op, { isGM: false, scope: 'shared' })) {
            return await createGmApprovalRequest({ mapRef, op, requesterId, requesterName, source, actorId });
        }
    }

    const result = applyMapOperation(found.map, op, {
        isGM: parsed.scope !== 'shared',
        userId: requesterId,
        authorName: requesterName
    });

    if (result.ok) {
        await MindMapData.saveMapByRef(mapRef, found.map);
    }
    return result;
}

export async function submitMapOperation(mapRef, op) {
    const parsed = parseMapRef(mapRef);

    // Direct write for GM or owner of a personal map
    if (MindMapData.canUserDirectEdit(mapRef, game.user)) {
        const found = MindMapData.getMapByRef(mapRef);
        if (!found) return { ok: false, reason: 'map_not_found' };
        const result = applyMapOperation(found.map, op, {
            isGM: game.user.isGM || parsed.scope !== 'shared',
            userId: game.user.id,
            authorName: game.user.name
        });
        if (!result.ok) {
            if (result.reason === 'locked') ui.notifications?.warn(loc('SIMPLE_MINDMAP.NOTIFICATION_GROUP_LOCKED'));
            return result;
        }
        await MindMapData.saveMapByRef(mapRef, found.map);
        return result;
    }

    // Player editing a shared map via Foundry socket
    if (parsed.scope === 'shared' && game.settings.get(MODULE_ID, SETTING_ALLOW_PLAYER_EDIT)) {
        const hasActiveGM = Boolean(game.users?.activeGM) || (game.users || []).some(u => u.isGM && u.active);
        if (!hasActiveGM) {
            ui.notifications?.warn(loc('SIMPLE_MINDMAP.NOTIFICATION_NO_GM'));
            return { ok: false, reason: 'no_gm' };
        }

        const willNeedApproval = needsGmApproval(op, { isGM: false, scope: 'shared' });
        game.socket.emit(SOCKET_NAME, {
            type: 'op_request',
            mapRef,
            op,
            requesterId: game.user.id,
            requesterName: game.user.name
        });

        if (willNeedApproval) {
            ui.notifications?.info(loc('SIMPLE_MINDMAP.NOTIFICATION_REQUEST_SENT'));
            return { ok: true, pending: true };
        }
        return { ok: true };
    }

    return { ok: false, reason: 'forbidden' };
}

export function registerMindMapSocket() {
    game.socket.on(SOCKET_NAME, async (payload) => {
        if (!payload || !payload.type) return;

        if (payload.type === 'op_request') {
            if (!isPrimaryActiveGM()) return;
            await processPlayerOperationOnGM({
                mapRef: payload.mapRef,
                op: payload.op,
                requesterId: payload.requesterId,
                requesterName: payload.requesterName,
                source: 'foundry'
            });
        } else if (payload.type === 'approval_result') {
            if (payload.targetUserId !== game.user?.id) return;
            const key = payload.approved
                ? 'SIMPLE_MINDMAP.NOTIFICATION_REQUEST_APPROVED'
                : 'SIMPLE_MINDMAP.NOTIFICATION_REQUEST_DECLINED';
            const msg = loc(key, { summary: payload.summary || '' });
            if (payload.approved) ui.notifications?.info(msg);
            else ui.notifications?.warn(msg);
        }
    });
}
