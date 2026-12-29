// Storage layer for shared maps, personal User/Actor maps, reputation data, and spoiler filtering.

import {
    MODULE_ID,
    SETTING_KEY,
    LAST_MAP_KEY,
    REP_SETTING_KEY,
    CHARS_SETTING_KEY,
    PERSONAL_MAPS_FLAG,
    SETTING_ALLOW_PLAYER_EDIT,
    SETTING_ALLOW_PERSONAL
} from './constants.js';

export function parseMapRef(ref) {
    const raw = String(ref || '');
    if (!raw) return { scope: 'shared', ownerId: null, mapId: '', fullId: '' };

    if (raw.startsWith('user:')) {
        const parts = raw.split(':');
        if (parts.length >= 3) {
            return {
                scope: 'user',
                ownerId: parts[1],
                mapId: parts.slice(2).join(':'),
                fullId: raw
            };
        }
    }

    if (raw.startsWith('actor:')) {
        const parts = raw.split(':');
        if (parts.length >= 3) {
            return {
                scope: 'actor',
                ownerId: parts[1],
                mapId: parts.slice(2).join(':'),
                fullId: raw
            };
        }
    }

    return { scope: 'shared', ownerId: null, mapId: raw, fullId: raw };
}

export function buildMapRef(scope, ownerId, mapId) {
    if (scope === 'user' && ownerId) return `user:${ownerId}:${mapId}`;
    if (scope === 'actor' && ownerId) return `actor:${ownerId}:${mapId}`;
    return String(mapId || '');
}

function createEmptyMapObject(id, name, extra = {}) {
    return {
        id,
        name: String(name || 'Untitled Map'),
        nodes: [],
        connections: [],
        groups: [],
        hidden: false,
        defaultView: { x: 0, y: 0, zoom: 1 },
        ...extra
    };
}

export class MindMapData {
    static getMaps() {
        const data = game.settings.get(MODULE_ID, SETTING_KEY);
        return foundry.utils.deepClone(data || {});
    }

    static async saveMaps(data) {
        if (game.user.isGM) {
            await game.settings.set(MODULE_ID, SETTING_KEY, foundry.utils.deepClone(data));
        }
    }

    static getLastMapId() {
        return game.settings.get(MODULE_ID, LAST_MAP_KEY);
    }

    static async setLastMapId(id) {
        await game.settings.set(MODULE_ID, LAST_MAP_KEY, String(id || ''));
    }

    static async createMap(name) {
        if (!game.user.isGM) return null;
        const maps = this.getMaps();
        const id = foundry.utils.randomID();
        maps[id] = createEmptyMapObject(id, name);
        await this.saveMaps(maps);
        return id;
    }

    static async deleteMap(id) {
        if (!game.user.isGM) return;
        const maps = this.getMaps();
        if (maps[id]) {
            delete maps[id];
            await this.saveMaps(maps);
            if (this.getLastMapId() === id) {
                const keys = Object.keys(maps);
                await this.setLastMapId(keys.length > 0 ? keys[0] : '');
            }
        }
    }

    static async updateMap(id, mapData) {
        if (!game.user.isGM) return;
        const maps = this.getMaps();
        if (!id || !mapData) return;
        maps[id] = mapData;
        await this.saveMaps(maps);
    }

    static getPersonalMapsForUser(userId) {
        const user = game.users?.get(userId);
        if (!user) return {};
        const raw = user.getFlag(MODULE_ID, PERSONAL_MAPS_FLAG);
        return foundry.utils.deepClone(raw && typeof raw === 'object' ? raw : {});
    }

    static async savePersonalMapsForUser(userId, maps) {
        const user = game.users?.get(userId);
        if (!user) return;
        if (!game.user.isGM && game.user.id !== userId) return;
        await user.setFlag(MODULE_ID, PERSONAL_MAPS_FLAG, foundry.utils.deepClone(maps || {}));
    }

    static getPersonalMapsForActor(actorId) {
        const actor = game.actors?.get(actorId);
        if (!actor) return {};
        const raw = actor.getFlag(MODULE_ID, PERSONAL_MAPS_FLAG);
        return foundry.utils.deepClone(raw && typeof raw === 'object' ? raw : {});
    }

    static async savePersonalMapsForActor(actorId, maps) {
        const actor = game.actors?.get(actorId);
        if (!actor) return;
        if (!game.user.isGM && !actor.isOwner) return;
        await actor.setFlag(MODULE_ID, PERSONAL_MAPS_FLAG, foundry.utils.deepClone(maps || {}));
    }

    static getMapByRef(ref) {
        const parsed = parseMapRef(ref);
        if (!parsed.mapId) return null;

        if (parsed.scope === 'shared') {
            const maps = this.getMaps();
            const map = maps[parsed.mapId];
            if (!map) return null;
            return {
                map,
                meta: { ...parsed, ownerName: '' }
            };
        }

        if (parsed.scope === 'user') {
            const user = game.users?.get(parsed.ownerId);
            if (!user) return null;
            const maps = this.getPersonalMapsForUser(parsed.ownerId);
            const map = maps[parsed.mapId];
            if (!map) return null;
            return {
                map,
                meta: { ...parsed, ownerName: user.name }
            };
        }

        if (parsed.scope === 'actor') {
            const actor = game.actors?.get(parsed.ownerId);
            if (!actor) return null;
            const maps = this.getPersonalMapsForActor(parsed.ownerId);
            const map = maps[parsed.mapId];
            if (!map) return null;
            return {
                map,
                meta: { ...parsed, ownerName: actor.name }
            };
        }

        return null;
    }

    static async saveMapByRef(ref, mapData) {
        const parsed = parseMapRef(ref);
        if (!parsed.mapId || !mapData) return;

        if (parsed.scope === 'shared') {
            await this.updateMap(parsed.mapId, mapData);
            return;
        }

        if (parsed.scope === 'user') {
            const maps = this.getPersonalMapsForUser(parsed.ownerId);
            maps[parsed.mapId] = mapData;
            await this.savePersonalMapsForUser(parsed.ownerId, maps);
            return;
        }

        if (parsed.scope === 'actor') {
            const maps = this.getPersonalMapsForActor(parsed.ownerId);
            maps[parsed.mapId] = mapData;
            await this.savePersonalMapsForActor(parsed.ownerId, maps);
        }
    }

    static async createPersonalMap(name, { scope = 'user', ownerId = null } = {}) {
        const targetOwner = ownerId || game.user?.id;
        if (!targetOwner) return null;
        const id = foundry.utils.randomID();
        const obj = createEmptyMapObject(id, name, {
            isPersonal: true,
            ownerScope: scope,
            ownerId: targetOwner
        });

        if (scope === 'actor') {
            const maps = this.getPersonalMapsForActor(targetOwner);
            maps[id] = obj;
            await this.savePersonalMapsForActor(targetOwner, maps);
            return buildMapRef('actor', targetOwner, id);
        }

        const maps = this.getPersonalMapsForUser(targetOwner);
        maps[id] = obj;
        await this.savePersonalMapsForUser(targetOwner, maps);
        return buildMapRef('user', targetOwner, id);
    }

    static async deleteMapByRef(ref) {
        const parsed = parseMapRef(ref);
        if (!parsed.mapId) return;

        if (parsed.scope === 'shared') {
            await this.deleteMap(parsed.mapId);
            return;
        }

        if (parsed.scope === 'user') {
            const user = game.users?.get(parsed.ownerId);
            if (!user || (!game.user.isGM && game.user.id !== parsed.ownerId)) return;
            await user.unsetFlag(MODULE_ID, `${PERSONAL_MAPS_FLAG}.${parsed.mapId}`);
            return;
        }

        if (parsed.scope === 'actor') {
            const actor = game.actors?.get(parsed.ownerId);
            if (!actor || (!game.user.isGM && !actor.isOwner)) return;
            await actor.unsetFlag(MODULE_ID, `${PERSONAL_MAPS_FLAG}.${parsed.mapId}`);
        }
    }

    static canUserViewMap(ref, user = game.user) {
        const parsed = parseMapRef(ref);
        const found = this.getMapByRef(ref);
        if (!found) return false;
        if (user?.isGM) return true;
        if (parsed.scope === 'shared') return !found.map.hidden;
        if (parsed.scope === 'user') return parsed.ownerId === user?.id;
        if (parsed.scope === 'actor') {
            const actor = game.actors?.get(parsed.ownerId);
            return Boolean(actor?.isOwner);
        }
        return false;
    }

    static canUserDirectEdit(ref, user = game.user) {
        const parsed = parseMapRef(ref);
        if (user?.isGM) return true;
        if (parsed.scope === 'user') return parsed.ownerId === user?.id;
        if (parsed.scope === 'actor') {
            const actor = game.actors?.get(parsed.ownerId);
            return Boolean(actor?.isOwner);
        }
        return false;
    }

    static canUserEditMap(ref, user = game.user) {
        if (!this.canUserViewMap(ref, user)) return false;
        if (this.canUserDirectEdit(ref, user)) return true;
        const parsed = parseMapRef(ref);
        if (parsed.scope === 'shared') {
            return Boolean(game.settings.get(MODULE_ID, SETTING_ALLOW_PLAYER_EDIT));
        }
        return false;
    }

    static canCreatePersonalMaps(user = game.user) {
        if (user?.isGM) return true;
        return Boolean(game.settings.get(MODULE_ID, SETTING_ALLOW_PERSONAL));
    }

    static getAccessibleMapsCatalog(user = game.user) {
        const isGM = Boolean(user?.isGM);
        const shared = [];
        const ownPersonal = [];
        const playerPersonal = [];
        const actorPersonal = [];

        const sharedMaps = this.getMaps();
        for (const [id, map] of Object.entries(sharedMaps)) {
            if (!isGM && map.hidden) continue;
            shared.push({
                ref: id,
                id,
                scope: 'shared',
                ownerId: null,
                ownerName: '',
                name: map.name,
                hidden: Boolean(map.hidden)
            });
        }

        if (user) {
            const ownMaps = this.getPersonalMapsForUser(user.id);
            for (const [id, map] of Object.entries(ownMaps)) {
                ownPersonal.push({
                    ref: buildMapRef('user', user.id, id),
                    id,
                    scope: 'user',
                    ownerId: user.id,
                    ownerName: user.name,
                    name: map.name,
                    hidden: false
                });
            }
        }

        if (isGM) {
            for (const u of (game.users || [])) {
                if (u.id === user.id) continue;
                const uMaps = this.getPersonalMapsForUser(u.id);
                for (const [id, map] of Object.entries(uMaps)) {
                    playerPersonal.push({
                        ref: buildMapRef('user', u.id, id),
                        id,
                        scope: 'user',
                        ownerId: u.id,
                        ownerName: u.name,
                        name: map.name,
                        hidden: false
                    });
                }
            }

            for (const a of (game.actors || [])) {
                const aMaps = this.getPersonalMapsForActor(a.id);
                for (const [id, map] of Object.entries(aMaps)) {
                    actorPersonal.push({
                        ref: buildMapRef('actor', a.id, id),
                        id,
                        scope: 'actor',
                        ownerId: a.id,
                        ownerName: a.name,
                        name: map.name,
                        hidden: false
                    });
                }
            }
        }

        return { shared, ownPersonal, playerPersonal, actorPersonal };
    }

    static filterMapForPlayer(mapData, visibleSharedIds = null) {
        if (!mapData) return null;
        const src = foundry.utils.deepClone(mapData);

        const hiddenGroupIds = new Set();
        const hiddenNodeIds = new Set();

        for (const g of (src.groups || [])) {
            if (g.hidden) hiddenGroupIds.add(g.id);
        }
        for (const n of (src.nodes || [])) {
            if (n.hidden) hiddenNodeIds.add(n.id);
        }

        for (const n of (src.nodes || [])) {
            if (hiddenNodeIds.has(n.id)) continue;
            const w = n.width || (n.nodeType === 'text' ? 100 : 160);
            const h = n.height || (n.nodeType === 'text' ? 30 : 50);
            const cx = n.x + w / 2;
            const cy = n.y + h / 2;
            for (const gid of hiddenGroupIds) {
                const g = (src.groups || []).find(x => x.id === gid);
                if (g && cx >= g.x && cx <= g.x + g.width && cy >= g.y && cy <= g.y + g.height) {
                    hiddenNodeIds.add(n.id);
                    break;
                }
            }
        }

        const stripNotes = (notes) => (Array.isArray(notes) ? notes.filter(n => !n.isGM) : []);

        const groups = (src.groups || [])
            .filter(g => !hiddenGroupIds.has(g.id))
            .map(g => ({ ...g, notes: stripNotes(g.notes) }));

        const nodes = (src.nodes || [])
            .filter(n => {
                if (hiddenNodeIds.has(n.id)) return false;
                if (n.type === 'map' && visibleSharedIds && n.targetId && !visibleSharedIds.has(n.targetId)) {
                    return false;
                }
                return true;
            })
            .map(n => ({ ...n, notes: stripNotes(n.notes) }));

        const validEntityIds = new Set([
            ...nodes.map(n => n.id),
            ...groups.map(g => g.id)
        ]);

        let connections = (src.connections || [])
            .filter(c => !c.hidden && c.from !== c.to)
            .map(c => ({ ...c, notes: stripNotes(c.notes) }));

        let changed = true;
        while (changed) {
            changed = false;
            const connIds = new Set(connections.map(c => c.id));
            const next = connections.filter(c =>
                (validEntityIds.has(c.from) || connIds.has(c.from)) &&
                (validEntityIds.has(c.to) || connIds.has(c.to))
            );
            if (next.length !== connections.length) {
                connections = next;
                changed = true;
            }
        }

        return {
            id: src.id,
            name: src.name,
            hidden: false,
            defaultView: src.defaultView || { x: 0, y: 0, zoom: 1 },
            groups,
            nodes,
            connections
        };
    }

    static getReputationData() {
        const data = game.settings.get(MODULE_ID, REP_SETTING_KEY);
        return foundry.utils.deepClone(data || { folders: [], elements: [] });
    }

    static async saveReputationData(data) {
        if (game.user.isGM) {
            await game.settings.set(MODULE_ID, REP_SETTING_KEY, foundry.utils.deepClone(data));
        }
    }

    static getReputationChars() {
        const data = game.settings.get(MODULE_ID, CHARS_SETTING_KEY);
        return foundry.utils.deepClone(data || []);
    }

    static async saveReputationChars(data) {
        if (game.user.isGM) {
            await game.settings.set(MODULE_ID, CHARS_SETTING_KEY, foundry.utils.deepClone(data));
        }
    }
}
