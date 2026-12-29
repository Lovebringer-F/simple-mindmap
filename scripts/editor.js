// Interactive MindMap editor window with shared/personal maps, group locks, and edge ports.

import {
    MODULE_ID,
    SETTING_SHOW_REP,
    SETTING_THEME,
    SETTING_FONT,
    BaseApplicationV2,
    BaseApplication,
    BaseDialog,
    openFilePicker,
    loc
} from './constants.js';
import { MindMapData, parseMapRef } from './data.js';
import { submitMapOperation } from './socket.js';
import {
    getElementCalculatedRep,
    getFolderCalculatedRep,
    getCircleHTML,
    getRepStripClass,
    renderReputationSidebar,
    addRepFolder,
    editRepFolder,
    editRepItem,
    handleRepDropGlobal
} from './reputation.js';

export const openEditors = new Set();

export function refreshAllEditors({ reloadData = true } = {}) {
    for (const editor of openEditors) {
        if (!editor.rendered) continue;
        if (reloadData) editor._loadMapData();
        editor.render({ force: false });
    }
}

export async function closeAllEditors() {
    const targets = new Set(openEditors);

    if (foundry.applications?.instances) {
        for (const app of foundry.applications.instances.values()) {
            if (app?.id === 'mindmap-editor' || app instanceof MindMapEditor) {
                targets.add(app);
            }
        }
    }

    for (const w of Object.values(ui.windows || {})) {
        if (w?.id === 'mindmap-editor' || w instanceof MindMapEditor) {
            targets.add(w);
        }
    }

    for (const editor of targets) {
        try {
            await editor.close({ animate: false, force: true });
        } catch (err) {
            console.warn('[LAR-MindMap] Failed to close editor instance:', err);
        }
    }

    openEditors.clear();
    const stray = document.getElementById('mindmap-editor');
    if (stray) {
        try { stray.remove(); } catch (_) {}
    }
}

export function applyViewportToEditors(cmd) {
    for (const editor of openEditors) {
        if (!editor.rendered) continue;
        editor.applyRemoteViewport(cmd);
    }
}

const EditorBaseClass = BaseApplicationV2 || BaseApplication;
const IS_APP_V2 = Boolean(BaseApplicationV2);

export class MindMapEditor extends EditorBaseClass {
    static DEFAULT_OPTIONS = {
        id: 'mindmap-editor',
        classes: ['mindmap-window'],
        tag: 'div',
        window: {
            title: 'LAR - MindMap',
            icon: 'fas fa-project-diagram',
            frame: true,
            positioned: true,
            resizable: true,
            minimizable: true
        },
        position: {
            width: 1100,
            height: 700
        }
    };

    constructor(mapRef, options = {}) {
        const ctorOpts = (typeof mapRef === 'object' && mapRef !== null && !options.mapData)
            ? mapRef
            : options;
        const resolvedRef = (typeof mapRef === 'string') ? mapRef : (ctorOpts?.mapId || '');
        super(ctorOpts);
        this.mapId = resolvedRef || '';
        this.remoteTvMode = Boolean(ctorOpts?.remoteTv);
        this.mapMeta = null;
        this.zoom = 1;
        this.pan = { x: 0, y: 0 };
        this._boundWin = null;
        this._visObserver = null;
        this._visTimer = null;
        this._enforcingVis = false;
        this._closing = false;

        if (options.mapData) {
            this.mapData = options.mapData;
            this.mapMeta = parseMapRef(this.mapId);
            this._applyDefaultView();
        } else {
            this._loadMapData();
            this._applyDefaultView();
        }

        this.draggingNodes = new Set();
        this.connectingSource = null;
        this.clickConnectSource = null;
        this.portDragStart = null;
        this.tempLine = null;
        this.dragOffsets = {};
        this.selectedNodeIds = new Set();
        this.isDraggingNode = false;

        this.draggingGroup = null;
        this.resizingGroup = null;
        this.groupDragStart = { x: 0, y: 0 };
        this.groupResizeStart = { w: 0, h: 0, x: 0, y: 0 };
        this.draggingGroupNodes = [];

        this.resizingNode = null;
        this.nodeResizeStart = { w: 0, h: 0, x: 0, y: 0 };
        this.draggingConnection = null;
        this.reconnecting = null;
        this.defaultLineStyle = 'curve';

        this.isPanning = false;
        this.rmbStartNode = null;
        this.rmbStartPos = { x: 0, y: 0 };

        this.isSelecting = false;
        this.selectionStart = { x: 0, y: 0 };
        this.selectionRect = { x: 0, y: 0, w: 0, h: 0 };

        this._handlers = {};
        this.isHovered = false;

        this.sidebarOpen = false;
        this.mapSearchTerm = '';
        this.repSearchTerm = '';

        this.showRepOnNodes = Boolean(game.settings.get(MODULE_ID, SETTING_SHOW_REP));
        this.expandedRepItems = new Set();
        this.expandedCharNotes = new Set();
    }

    static get defaultOptions() {
        return foundry.utils.mergeObject(super.defaultOptions, {
            id: 'mindmap-editor',
            classes: ['mindmap-window'],
            title: 'LAR - MindMap',
            resizable: true,
            width: 1100,
            height: 700
        });
    }

    get title() {
        const titlePart = loc('SIMPLE_MINDMAP.WINDOW_TITLE');
        const mapNamePart = this.mapData ? this.mapData.name : loc('SIMPLE_MINDMAP.SELECT_MAP');
        const ownerSuffix = (this.mapMeta && this.mapMeta.scope !== 'shared' && this.mapMeta.ownerName && game.user.isGM && this.mapMeta.ownerId !== game.user.id)
            ? ` [${this.mapMeta.ownerName}]`
            : '';
        return `${titlePart}: ${mapNamePart}${ownerSuffix}`;
    }

    _isPersonalMap() {
        return Boolean(this.mapMeta && this.mapMeta.scope !== 'shared');
    }

    _canEditCurrentMap() {
        if (!this.mapId || !this.mapData) return false;
        return MindMapData.canUserEditMap(this.mapId, game.user);
    }

    _canManageCurrentMap() {
        if (!this.mapId || !this.mapData) return false;
        if (game.user.isGM) return true;
        return this._isPersonalMap() && MindMapData.canUserDirectEdit(this.mapId, game.user);
    }

    _applyDefaultView() {
        if (this.mapData && this.mapData.defaultView) {
            this.pan = { x: this.mapData.defaultView.x || 0, y: this.mapData.defaultView.y || 0 };
            this.zoom = this.mapData.defaultView.zoom || 1;
        } else {
            this.pan = { x: 0, y: 0 };
            this.zoom = 1;
        }
    }

    _loadMapData() {
        if (this.mapId && MindMapData.canUserViewMap(this.mapId, game.user)) {
            const found = MindMapData.getMapByRef(this.mapId);
            if (found) {
                this.mapData = found.map;
                this.mapMeta = found.meta;
                MindMapData.setLastMapId(this.mapId);
                return;
            }
        }

        const catalog = MindMapData.getAccessibleMapsCatalog(game.user);
        const allAvailable = [
            ...catalog.shared,
            ...catalog.ownPersonal,
            ...catalog.playerPersonal,
            ...catalog.actorPersonal
        ];

        if (allAvailable.length > 0) {
            const first = allAvailable[0];
            const found = MindMapData.getMapByRef(first.ref);
            this.mapId = first.ref;
            this.mapData = found ? found.map : null;
            this.mapMeta = found ? found.meta : null;
            if (this.mapId) MindMapData.setLastMapId(this.mapId);
        } else {
            this.mapId = '';
            this.mapData = null;
            this.mapMeta = null;
        }
    }

    _buildMapSelectorHtml() {
        const catalog = MindMapData.getAccessibleMapsCatalog(game.user);
        const isGM = game.user.isGM;
        const groups = [];

        if (catalog.shared.length > 0) {
            const opts = catalog.shared.map(m => {
                const sel = m.ref === this.mapId ? 'selected' : '';
                const hiddenTag = (isGM && m.hidden) ? ' [Hidden]' : '';
                return `<option value="${foundry.utils.escapeHTML(m.ref)}" ${sel}>${foundry.utils.escapeHTML(m.name)}${hiddenTag}</option>`;
            }).join('');
            groups.push(`<optgroup label="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.GROUP_SHARED_MAPS'))}">${opts}</optgroup>`);
        }

        if (catalog.ownPersonal.length > 0) {
            const opts = catalog.ownPersonal.map(m => {
                const sel = m.ref === this.mapId ? 'selected' : '';
                return `<option value="${foundry.utils.escapeHTML(m.ref)}" ${sel}>${foundry.utils.escapeHTML(m.name)}</option>`;
            }).join('');
            groups.push(`<optgroup label="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.GROUP_MY_PERSONAL_MAPS'))}">${opts}</optgroup>`);
        }

        if (isGM && catalog.playerPersonal.length > 0) {
            const opts = catalog.playerPersonal.map(m => {
                const sel = m.ref === this.mapId ? 'selected' : '';
                return `<option value="${foundry.utils.escapeHTML(m.ref)}" ${sel}>[${foundry.utils.escapeHTML(m.ownerName)}] ${foundry.utils.escapeHTML(m.name)}</option>`;
            }).join('');
            groups.push(`<optgroup label="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.GROUP_PLAYER_PERSONAL_MAPS'))}">${opts}</optgroup>`);
        }

        if (isGM && catalog.actorPersonal.length > 0) {
            const opts = catalog.actorPersonal.map(m => {
                const sel = m.ref === this.mapId ? 'selected' : '';
                return `<option value="${foundry.utils.escapeHTML(m.ref)}" ${sel}>[${foundry.utils.escapeHTML(m.ownerName)}] ${foundry.utils.escapeHTML(m.name)}</option>`;
            }).join('');
            groups.push(`<optgroup label="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.GROUP_ACTOR_PERSONAL_MAPS'))}">${opts}</optgroup>`);
        }

        if (groups.length === 0) {
            return `<option value="" disabled selected>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.NO_MAPS'))}</option>`;
        }
        return groups.join('');
    }

    _renderNotesHTML(entity) {
        const hasExistingNotes = Array.isArray(entity.notes) && entity.notes.length > 0;
        if (!entity.hasNotes && !hasExistingNotes) return '';
        const isGM = game.user.isGM;
        const isPersonal = this._isPersonalMap();
        const canAddNote = this._canEditCurrentMap();
        let gmNotesHtml = '';
        let playerNotesHtml = '';

        for (const note of (entity.notes || [])) {
            const canDelete = isGM || isPersonal || (note.userId && note.userId === game.user.id);
            const noteHtml = `<div class="note-item"><span>${foundry.utils.escapeHTML(note.text)}</span> <small>- ${foundry.utils.escapeHTML(note.author || '')}</small>${canDelete ? ` <i class="fas fa-times delete-note" data-target="${entity.id}" data-note="${note.id}"></i>` : ''}</div>`;
            if (note.isGM) gmNotesHtml += noteHtml;
            else playerNotesHtml += noteHtml;
        }

        let html = `<div class="entity-notes" data-id="${entity.id}" style="display:flex;flex-direction:column;overflow:hidden;width:100%;height:100%;">`;
        if (isGM && !isPersonal) {
            html += `<div class="notes-section-title">${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.NOTES_GM'))}</div>`;
            html += `<div class="notes-list" style="flex:1;overflow-y:auto;min-height:20px;max-height:none;padding-right:2px;">${gmNotesHtml || '<div style="color:#666;font-style:italic;">...</div>'}</div>`;
        }
        html += `<div class="notes-section-title">${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.NOTES_PLAYERS'))}</div>`;
        html += `<div class="notes-list" style="flex:1;overflow-y:auto;min-height:20px;max-height:none;padding-right:2px;">${playerNotesHtml || '<div style="color:#666;font-style:italic;">...</div>'}</div>`;

        if (canAddNote) {
            const gmCheckbox = (isGM && !isPersonal)
                ? `<label title="GM-only note" style="display:flex;align-items:center;gap:2px;font-size:10px;"><input type="checkbox" class="is-gm-note-cb" style="width:12px;height:12px;margin:0;"> GM</label>`
                : '';
            html += `<div class="note-input-row">
                <input type="text" class="new-note-input" placeholder="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.NOTE_PLACEHOLDER'))}">
                ${gmCheckbox}
                <button type="button" class="add-note-btn"><i class="fas fa-plus"></i></button>
            </div>`;
        }
        html += '</div>';
        return html;
    }

    _getOwnerDocument() {
        const el = this._getRootElement();
        return el?.ownerDocument || document;
    }

    _getOwnerWindow() {
        return this._getOwnerDocument()?.defaultView || window;
    }

    _getRootElement() {
        if (!this.element) return null;
        return this.element instanceof HTMLElement ? this.element : this.element[0] || null;
    }

    _getJQueryElement() {
        const el = this._getRootElement();
        return el ? $(el) : null;
    }

    _enforceVisibilityOverHideUI() {
        const el = this._getRootElement();
        if (!el || this._enforcingVis || this._closing) return;
        this._enforcingVis = true;
        try {
            const doc = el.ownerDocument || document;
            if (el.parentElement && el.parentElement !== doc.body) {
                doc.body.appendChild(el);
            }
            el.classList.add('lar-mm-force-visible');
            el.style.setProperty('display', 'flex', 'important');
            el.style.setProperty('visibility', 'visible', 'important');
            el.style.setProperty('opacity', '1', 'important');
            el.style.setProperty('pointer-events', 'auto', 'important');
            if (!el.style.zIndex || Number(el.style.zIndex) < 100) {
                el.style.setProperty('z-index', '9999', 'important');
            }

            if (this.remoteTvMode) {
                const vw = (doc.defaultView || window).innerWidth || 1280;
                const vh = (doc.defaultView || window).innerHeight || 720;
                const targetW = Math.max(640, Math.round(vw * 0.92));
                const targetH = Math.max(420, Math.round(vh * 0.90));
                if (typeof this.setPosition === 'function') {
                    this.setPosition({
                        width: targetW,
                        height: targetH,
                        left: Math.round((vw - targetW) / 2),
                        top: Math.round((vh - targetH) / 2)
                    });
                }
            }
        } catch (_) {
        } finally {
            this._enforcingVis = false;
        }
    }

    _installVisibilityObserver() {
        const el = this._getRootElement();
        if (!el || typeof MutationObserver === 'undefined') return;
        if (this._visObserver) {
            try { this._visObserver.disconnect(); } catch (_) {}
            this._visObserver = null;
        }
        this._visObserver = new MutationObserver(() => {
            if (this._enforcingVis || this._closing || !this.rendered) return;
            const cs = (el.ownerDocument?.defaultView || window).getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) {
                this._enforceVisibilityOverHideUI();
            }
        });
        this._visObserver.observe(el, { attributes: true, attributeFilter: ['style', 'class'] });
    }

    fitView() {
        if (!this.mapData || !this.container?.[0]) return;
        const rect = this.container[0].getBoundingClientRect();
        const cw = rect.width || 900;
        const ch = rect.height || 600;

        const isGM = game.user.isGM;
        const isPersonal = this._isPersonalMap();
        const items = [
            ...(this.mapData.nodes || []).filter(n => isGM || isPersonal || !n.hidden),
            ...(this.mapData.groups || []).filter(g => isGM || isPersonal || !g.hidden)
        ];

        if (!items.length) {
            this.pan = { x: cw / 2, y: ch / 2 };
            this.zoom = 1;
            this._updateTransform();
            return;
        }

        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const it of items) {
            const w = it.width || (it.nodeType === 'text' ? 120 : 180);
            const h = it.height || (it.nodeType === 'text' ? 40 : 64);
            minX = Math.min(minX, it.x);
            minY = Math.min(minY, it.y);
            maxX = Math.max(maxX, it.x + w);
            maxY = Math.max(maxY, it.y + h);
        }

        const pad = 70;
        const bw = Math.max(200, (maxX - minX) + pad * 2);
        const bh = Math.max(160, (maxY - minY) + pad * 2);
        const zoom = Math.max(0.2, Math.min(1.35, Math.min(cw / bw, ch / bh)));
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;

        this.zoom = zoom;
        this.pan = {
            x: cw / 2 - cx * zoom,
            y: ch / 2 - cy * zoom
        };
        this._updateTransform();
    }

    applyRemoteViewport(cmd) {
        if (!cmd || !this.container?.[0]) return;
        if (cmd.mode === 'fit') {
            this.fitView();
            return;
        }
        if (cmd.mode === 'delta') {
            const dx = Number(cmd.dx) || 0;
            const dy = Number(cmd.dy) || 0;
            const scaleFactor = Number(cmd.scaleFactor) || 1;
            if (dx || dy) {
                this.pan.x += dx;
                this.pan.y += dy;
            }
            if (scaleFactor !== 1 && Number.isFinite(scaleFactor) && scaleFactor > 0) {
                const rect = this.container[0].getBoundingClientRect();
                const cx = (rect.width || 900) / 2;
                const cy = (rect.height || 600) / 2;
                const wx = (cx - this.pan.x) / this.zoom;
                const wy = (cy - this.pan.y) / this.zoom;
                this.zoom = Math.max(0.15, Math.min(4, this.zoom * scaleFactor));
                this.pan.x = cx - wx * this.zoom;
                this.pan.y = cy - wy * this.zoom;
            }
            this._updateTransform();
        }
    }

    async _renderHTML() {
        const $inner = await this._renderInner();
        return $inner[0];
    }

    _replaceHTML(result, content) {
        if (content && result) {
            content.replaceChildren(result);
        }
    }

    _onRender() {
        this._closing = false;
        const $el = this._getJQueryElement();
        if (!$el) return;
        const titleEl = this._getRootElement()?.querySelector('.window-title');
        if (titleEl) titleEl.textContent = this.title;
        this._bindEditorListeners($el);
        this._enforceVisibilityOverHideUI();
        this._installVisibilityObserver();
        clearTimeout(this._visTimer);
        this._visTimer = setTimeout(() => {
            if (!this._closing && this.rendered) this._enforceVisibilityOverHideUI();
        }, 60);
        if (this.remoteTvMode) {
            requestAnimationFrame(() => this.fitView());
        }
    }

    _onClose() {
        this._closing = true;
        clearTimeout(this._visTimer);
        this._visTimer = null;
        openEditors.delete(this);
        this._removeGlobalListeners();
        if (this._visObserver) {
            try { this._visObserver.disconnect(); } catch (_) {}
            this._visObserver = null;
        }
    }

    async _renderInner() {
        const isGM = game.user.isGM;
        const isPersonal = this._isPersonalMap();
        const canEdit = this._canEditCurrentMap();
        const canManage = this._canManageCurrentMap();
        const canCreatePersonal = MindMapData.canCreatePersonalMaps(game.user);
        const isMapHiddenForPlayer = !isGM && !isPersonal && this.mapData?.hidden;
        const theme = game.settings.get(MODULE_ID, SETTING_THEME) || 'dark';
        const font = game.settings.get(MODULE_ID, SETTING_FONT) || 'Signika';
        const optionsHtml = this._buildMapSelectorHtml();

        const htmlContent = `
        <div class="mm-app-wrapper theme-${theme}" style="--mm-font:'${font}',sans-serif;">
            <div class="mm-main-area">
                <div class="mm-toolbar">
                    <select id="mm-map-selector" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.TOOLBAR_SELECT_MAP'))}">${optionsHtml}</select>
                    ${isPersonal ? `<span class="mm-scope-badge">${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.PERSONAL_BADGE'))}</span>` : ''}

                    ${canEdit && !isMapHiddenForPlayer ? `
                    <div class="mm-toolbar-sep"></div>
                    <select id="mm-line-style-select" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.TOOLBAR_LINE_STYLE'))}">
                        <option value="curve" ${this.defaultLineStyle === 'curve' ? 'selected' : ''}>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LINE_STYLE_CURVE'))}</option>
                        <option value="straight" ${this.defaultLineStyle === 'straight' ? 'selected' : ''}>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LINE_STYLE_STRAIGHT'))}</option>
                        <option value="orthogonal" ${this.defaultLineStyle === 'orthogonal' ? 'selected' : ''}>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LINE_STYLE_ORTHOGONAL'))}</option>
                    </select>
                    <div class="mm-toolbar-sep"></div>
                    <button type="button" class="mm-toolbar-btn" id="mm-add-group" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.TOOLBAR_ADD_GROUP'))}"><i class="fas fa-vector-square"></i></button>
                    <button type="button" class="mm-toolbar-btn" id="mm-add-card" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.TOOLBAR_ADD_CARD'))}"><i class="fas fa-id-card"></i></button>
                    <button type="button" class="mm-toolbar-btn" id="mm-add-text" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.TOOLBAR_ADD_TEXT'))}"><i class="fas fa-font"></i></button>
                    ${isGM && !isPersonal ? `<button type="button" class="mm-toolbar-btn" id="mm-add-link" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.TOOLBAR_ADD_LINK'))}"><i class="fas fa-link"></i></button>` : ''}
                    ` : ''}

                    ${(isGM || canManage || canCreatePersonal) ? '<div class="mm-toolbar-sep"></div>' : ''}
                    ${isGM ? `<button type="button" class="mm-toolbar-btn" id="mm-new" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.TOOLBAR_NEW'))}"><i class="fas fa-plus"></i></button>` : ''}
                    ${canCreatePersonal ? `<button type="button" class="mm-toolbar-btn" id="mm-new-personal" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.TOOLBAR_NEW_PERSONAL'))}"><i class="fas fa-user-plus"></i></button>` : ''}
                    ${canManage ? `
                    <button type="button" class="mm-toolbar-btn" id="mm-rename" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.TOOLBAR_RENAME'))}"><i class="fas fa-pen"></i></button>
                    <button type="button" class="mm-toolbar-btn danger" id="mm-delete" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.TOOLBAR_DELETE'))}"><i class="fas fa-trash"></i></button>
                    ` : ''}

                    ${isGM && !isPersonal ? `
                    <div class="mm-toolbar-sep"></div>
                    <button type="button" class="mm-toolbar-btn ${this.mapData?.hidden ? 'danger' : ''}" id="mm-map-visibility" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.TOOLBAR_TOGGLE_VISIBILITY'))}"><i class="fas ${this.mapData?.hidden ? 'fa-eye-slash' : 'fa-eye'}"></i></button>
                    <button type="button" class="mm-toolbar-btn ${this.showRepOnNodes ? 'active-toggle' : ''}" id="mm-toggle-node-rep" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.TOGGLE_NODE_REP'))}"><i class="fas fa-star-half-alt"></i></button>
                    ` : ''}

                    <div class="mm-toolbar-sep"></div>
                    <input type="text" id="mm-search-map" placeholder="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.TOOLBAR_SEARCH_MAP'))}" value="${foundry.utils.escapeHTML(this.mapSearchTerm)}">

                    ${isGM ? `
                    <div style="flex:1;"></div>
                    <button type="button" class="mm-toolbar-btn ${this.sidebarOpen ? 'active-toggle' : ''}" id="mm-toggle-sidebar" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.SIDEBAR_TITLE'))}"><i class="fas fa-address-book"></i></button>
                    ` : ''}
                </div>

                <div class="mindmap-container" id="mm-canvas">
                    <div class="mm-connect-banner ${this.clickConnectSource ? 'active' : ''}" id="mm-connect-banner">${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LINK_CONNECT_HINT'))}</div>
                    ${!this.mapData ? `<div style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);color:#777;">${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.CANVAS_HINT'))}</div>` : ''}
                    ${isMapHiddenForPlayer ? `<div style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);color:#777;font-size:20px;">${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.MAP_HIDDEN_GM'))}</div>` : ''}

                    ${!isMapHiddenForPlayer ? `
                    <div class="selection-lasso" id="mm-lasso"></div>
                    <div class="mindmap-ui">
                        <div class="mindmap-ui-top">
                            <button type="button" class="mm-btn" id="refresh-map" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.HELP_RESET_VIEW'))}"><i class="fas fa-compress-arrows-alt"></i></button>
                            ${canManage ? `<button type="button" class="mm-btn" id="save-view" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.HELP_SAVE_VIEW'))}"><i class="fas fa-crosshairs"></i></button>` : ''}
                            <button type="button" class="mm-btn" id="toggle-help" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.TOOLBAR_HELP'))}"><i class="fas fa-question"></i></button>
                        </div>
                        <div class="help-text" id="help-text-content">
                            <b>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.HELP_TEXT_1'))}</b><br>
                            <b>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.HELP_TEXT_2'))}</b><br>
                            ${canEdit ? `
                            <b>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.HELP_TEXT_3'))}</b><br>
                            <b>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.HELP_TEXT_4'))}</b><br>
                            <b>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.HELP_TEXT_5'))}</b><br>
                            <b>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.HELP_TEXT_6'))}</b><br>
                            <b>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.HELP_TEXT_7'))}</b><br>
                            <b>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.HELP_TEXT_8'))}</b>` : ''}
                        </div>
                    </div>
                    <div class="mindmap-content">
                        <div class="groups-layer"></div>
                        <svg class="mindmap-svg-layer"></svg>
                        <div class="connection-nodes-layer"></div>
                        <div class="nodes-layer"></div>
                    </div>
                    ` : ''}
                </div>
            </div>

            ${isGM ? `
            <div class="mm-sidebar ${this.sidebarOpen ? 'open' : 'closed'}" id="mm-rep-sidebar">
                <div class="mm-sidebar-header">
                    <input type="text" id="mm-search-rep" placeholder="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.SEARCH_REP'))}" value="${foundry.utils.escapeHTML(this.repSearchTerm)}">
                    <button type="button" class="mm-toolbar-btn" id="rep-add-folder" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.ADD_FOLDER'))}"><i class="fas fa-folder-plus"></i></button>
                </div>
                <div class="mm-sidebar-content" id="rep-content-list"></div>
            </div>
            ` : ''}
        </div>`;

        return $(htmlContent);
    }

    activateListeners(html) {
        if (!IS_APP_V2 && typeof super.activateListeners === 'function') {
            super.activateListeners(html);
        }
        this._bindEditorListeners(html);
        this._enforceVisibilityOverHideUI();
        this._installVisibilityObserver();
        if (this.remoteTvMode) {
            requestAnimationFrame(() => this.fitView());
        }
    }

    _bindGlobalWindowListeners() {
        const ownerWin = this._getOwnerWindow();
        if (this._boundWin === ownerWin && this._handlers.mousemove) return;
        this._removeGlobalListeners();
        this._boundWin = ownerWin;

        this._handlers.mousemove = this._onMouseMove.bind(this);
        this._handlers.mouseup = this._onMouseUp.bind(this);
        this._handlers.keydown = this._onKeyDown.bind(this);
        this._handlers.globalMousedown = this._onGlobalMousedown.bind(this);

        ownerWin.addEventListener('mousemove', this._handlers.mousemove);
        ownerWin.addEventListener('mouseup', this._handlers.mouseup);
        ownerWin.addEventListener('keydown', this._handlers.keydown);
        ownerWin.addEventListener('mousedown', this._handlers.globalMousedown);
    }

    _bindEditorListeners(html) {
        openEditors.add(this);
        this._removeGlobalListeners();

        this.container = html.find('#mm-canvas');
        this.content = html.find('.mindmap-content');
        this.groupsLayer = html.find('.groups-layer');
        this.nodesLayer = html.find('.nodes-layer');
        this.connectionLayer = html.find('.connection-nodes-layer');
        this.svgLayer = html.find('.mindmap-svg-layer')[0];
        this.lasso = html.find('#mm-lasso');

        const isGM = game.user.isGM;
        const canEdit = this._canEditCurrentMap();
        const canManage = this._canManageCurrentMap();

        if (this.mapData && (!this.mapData.hidden || isGM || this._isPersonalMap())) {
            this._renderGraph();
            this._updateTransform();
            if (this.mapSearchTerm) this._applyMapSearch(this.mapSearchTerm);
        }

        if (isGM) {
            renderReputationSidebar(this, html);
        }

        html.find('#mm-map-selector').on('change', (e) => this._switchMap(e.target.value));
        html.find('#mm-search-map').on('input', (e) => {
            this.mapSearchTerm = e.target.value.toLowerCase();
            this._applyMapSearch(this.mapSearchTerm);
        });

        html.find('#refresh-map').on('click', () => {
            const dv = this.mapData?.defaultView;
            if (dv && (dv.x || dv.y || (dv.zoom && dv.zoom !== 1))) {
                this._applyDefaultView();
                this._updateTransform();
            } else {
                this.fitView();
            }
        });
        html.find('#toggle-help').on('click', () => {
            html.find('#help-text-content').toggleClass('active');
        });

        if (canEdit) {
            html.find('#mm-line-style-select').on('change', (e) => { this.defaultLineStyle = e.target.value; });
            html.find('#mm-add-group').on('click', () => this._addGroup());
            html.find('#mm-add-card').on('click', () => this._addCardNodeDialog());
            html.find('#mm-add-text').on('click', () => this._addTextNode());
        }

        if (MindMapData.canCreatePersonalMaps(game.user)) {
            html.find('#mm-new-personal').on('click', () => this._createPersonalMapDialog());
        }

        if (canManage) {
            html.find('#mm-rename').on('click', () => this._renameMapDialog());
            html.find('#mm-delete').on('click', () => this._deleteMapDialog());
            html.find('#save-view').on('click', async () => {
                if (!this.mapData) return;
                this.mapData.defaultView = { x: this.pan.x, y: this.pan.y, zoom: this.zoom };
                await MindMapData.saveMapByRef(this.mapId, this.mapData);
                ui.notifications?.info(loc('SIMPLE_MINDMAP.NOTIFICATION_VIEW_SAVED'));
            });
        }

        if (isGM) {
            html.find('#mm-new').on('click', () => this._createMapDialog());
            html.find('#mm-add-link').on('click', () => this._addMapLinkDialog());
            html.find('#mm-map-visibility').on('click', async () => {
                if (!this.mapData || this._isPersonalMap()) return;
                this.mapData.hidden = !this.mapData.hidden;
                await MindMapData.saveMapByRef(this.mapId, this.mapData);
                this.render({ force: false });
            });
            html.find('#mm-toggle-node-rep').on('click', async (e) => {
                this.showRepOnNodes = !this.showRepOnNodes;
                await game.settings.set(MODULE_ID, SETTING_SHOW_REP, this.showRepOnNodes);
                $(e.currentTarget).toggleClass('active-toggle', this.showRepOnNodes);
                this._renderGraph();
            });
            this._activateSidebarListeners(html);
        }

        const dropEl = this.container[0];
        if (dropEl && (isGM || this._isPersonalMap())) {
            dropEl.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
            dropEl.addEventListener('drop', this._onDropEntity.bind(this));
        }

        this.container.on('dragstart', '.mindmap-node img', this._onExternalDragStart.bind(this));
        this.container.on('wheel', this._onWheel.bind(this));
        this.container.on('contextmenu', (e) => e.preventDefault());
        this.container.on('mousedown', this._onContainerMouseDown.bind(this));
        this.container.on('mousedown', '.mindmap-node', this._onNodeMouseDown.bind(this));
        this.container.on('click', '.comment-link', this._onCommentLinkClick.bind(this));
        this.container.on('mousedown dblclick', '.entity-notes', (e) => e.stopPropagation());
        this.container.on('click', '.add-note-btn', this._onAddNote.bind(this));
        this.container.on('click', '.delete-note', this._onDeleteNote.bind(this));
        this.container.on('keydown', '.new-note-input', (e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
                e.preventDefault();
                $(e.currentTarget).siblings('.add-note-btn').trigger('click');
            }
        });

        if (canEdit) {
            this.container.on('mousedown', '.node-port', this._onPortMouseDown.bind(this));
            this.container.on('click', '.group-lock-toggle', this._onGroupLockToggle.bind(this));
            this.container.on('click', '.conn-settings-btn', (e) => {
                if (e.shiftKey) return;
                const handle = $(e.currentTarget).closest('.connection-handle');
                this._onConnectionDblClick(e, handle);
            });
            this.container.on('click', '.conn-lock-toggle', this._onConnLockToggle.bind(this));
            this.container.on('mousedown', '.conn-move-handle', (e) => {
                e.stopPropagation();
                if ($(e.currentTarget).hasClass('disabled')) return;
                const handle = $(e.currentTarget).closest('.connection-handle');
                this.draggingConnection = handle.data('id');
            });
            this.container.on('mousedown', '.conn-endpoint-svg', (e) => {
                e.stopPropagation();
                if (e.button !== 0) return;
                const connId = $(e.currentTarget).attr('data-conn-id');
                const end = $(e.currentTarget).attr('data-end');
                const c = (this.mapData.connections || []).find(x => x.id === connId);
                if (!c) return;
                this.reconnecting = { connId: c.id, end, fixedNode: end === 'to' ? c.from : c.to, connData: { ...c } };
                this.connectingSource = this.reconnecting.fixedNode;
                this.container.addClass('show-anchors');
            });
            this.container.on('dblclick', '.connection-svg-path', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const connId = $(e.currentTarget).attr('data-conn-id');
                const target = this.connectionLayer.find(`[data-id="${connId}"]`);
                this._onConnectionDblClick(e, target.length ? target : $(`<div data-id="${connId}"></div>`));
            });
            this.container.on('mousedown dblclick', '.node-controls, .conn-part-btn:not(.conn-move-handle), .group-btn', (e) => e.stopPropagation());
            this.container.on('mousedown', '.group-header, .group-handle', this._onGroupHandleMouseDown.bind(this));
            this.container.on('mousedown', '.group-resize', this._onGroupResizeMouseDown.bind(this));
            this.container.on('mousedown', '.node-resize', this._onNodeResizeMouseDown.bind(this));
            this.container.on('dblclick', '.mindmap-node', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this._onNodeDblClick(e, $(e.currentTarget));
            });
            this.container.on('dblclick', '.connection-handle', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this._onConnectionDblClick(e, $(e.currentTarget));
            });
            this.container.on('dblclick', '.group-header', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this._onGroupDblClick(e, $(e.currentTarget));
            });
            this.container.on('mousedown', '.connection-handle', (e) => {
                if (e.shiftKey) return this._onConnectionMouseDown(e);
                if ($(e.target).closest('.conn-part-btn, .conn-part-text, .entity-notes').length) return;
                this._onConnectionMouseDown(e);
            });
        }

        if (isGM && !this._isPersonalMap()) {
            this.container.on('click', '.group-visibility-toggle', this._onGroupVisibilityToggle.bind(this));
            this.container.on('click', '.node-vis-toggle, .conn-vis-toggle', this._onQuickVisToggle.bind(this));
        }

        this._bindGlobalWindowListeners();

        const $root = this._getJQueryElement();
        if ($root) {
            $root.off('.larmmhover');
            $root.on('mouseenter.larmmhover', () => {
                this.isHovered = true;
                this._bindGlobalWindowListeners();
            });
            $root.on('mouseleave.larmmhover', () => { this.isHovered = false; });
        }
    }

    _activateSidebarListeners(html) {
        html.find('#mm-toggle-sidebar').on('click', (e) => {
            this.sidebarOpen = !this.sidebarOpen;
            const sidebar = html.find('#mm-rep-sidebar');
            const btn = $(e.currentTarget);
            sidebar.toggleClass('closed', !this.sidebarOpen);
            btn.toggleClass('active-toggle', this.sidebarOpen);
        });

        html.find('#mm-search-rep').on('input', (e) => {
            this.repSearchTerm = e.target.value.toLowerCase();
            renderReputationSidebar(this, html);
        });

        html.find('#rep-add-folder').off('click').on('click', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            await addRepFolder(this);
        });

        const repContentList = html.find('#rep-content-list');

        repContentList.off('click', '.rep-folder-header').on('click', '.rep-folder-header', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            if ($(e.target).closest('.rep-folder-settings').length) return;
            const folderId = $(e.currentTarget).closest('.rep-folder').data('id');
            const repData = MindMapData.getReputationData();
            const folder = repData.folders.find(f => f.id === folderId);
            if (folder) {
                folder.expanded = !folder.expanded;
                await MindMapData.saveReputationData(repData);
                renderReputationSidebar(this, this._getJQueryElement());
            }
        });

        repContentList.off('dragstart', '.rep-folder-header').on('dragstart', '.rep-folder-header', (e) => {
            const folderId = $(e.currentTarget).closest('.rep-folder').data('id');
            const transfer = e.originalEvent?.dataTransfer || e.dataTransfer;
            transfer.setData('text/plain', JSON.stringify({ isFolder: true, folderId }));
            e.stopPropagation();
        });

        repContentList.off('click', '.rep-expand-btn').on('click', '.rep-expand-btn', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const item = $(e.currentTarget).closest('.rep-item');
            const id = item.data('id');
            if (this.expandedRepItems.has(id)) this.expandedRepItems.delete(id);
            else this.expandedRepItems.add(id);
            item.toggleClass('expanded');
            $(e.currentTarget).toggleClass('fa-chevron-down fa-chevron-up');
        });

        repContentList.off('dblclick', '.rep-item-info').on('dblclick', '.rep-item-info', (e) => {
            e.preventDefault();
            e.stopPropagation();
            editRepItem(this, $(e.currentTarget).closest('.rep-item').data('id'), this._getJQueryElement());
        });

        repContentList.off('dblclick', '.rep-folder-header').on('dblclick', '.rep-folder-header', (e) => {
            e.preventDefault();
            e.stopPropagation();
            editRepFolder(this, $(e.currentTarget).closest('.rep-folder').data('id'), this._getJQueryElement());
        });

        repContentList.off('click', '.rep-folder-settings').on('click', '.rep-folder-settings', (e) => {
            e.preventDefault();
            e.stopPropagation();
            editRepFolder(this, $(e.currentTarget).closest('.rep-folder').data('id'), this._getJQueryElement());
        });

        repContentList.off('contextmenu', '.rep-item-info, .rep-folder-header, .rep-circles').on('contextmenu', '.rep-item-info, .rep-folder-header, .rep-circles', (e) => {
            e.preventDefault();
            e.stopPropagation();
        });

        const handleRepCircleClick = async (e) => {
            e.preventDefault();
            e.stopPropagation();
            const delta = e.button === 0 ? 1 : (e.button === 2 ? -1 : 0);
            if (delta === 0) return;

            const targetId = $(e.currentTarget).data('target');
            const itemId = $(e.currentTarget).data('item-id');
            const repData = MindMapData.getReputationData();
            const chars = MindMapData.getReputationChars();
            const element = repData.elements.find(el => el.id === itemId);
            if (!element) return;
            if (!element.charReps) element.charReps = {};

            const calcInfo = getElementCalculatedRep(element, chars);
            if (targetId === 'main') {
                if (element.autoCalc && calcInfo.activeCount > 0) {
                    for (const c of chars) {
                        if (c.isActive !== false) {
                            element.charReps[c.id] = Math.max(-10, Math.min(10, (element.charReps[c.id] || 0) + delta));
                        }
                    }
                } else {
                    element.rep = Math.max(-10, Math.min(10, (element.rep || 0) + delta));
                }
            } else {
                element.charReps[targetId] = Math.max(-10, Math.min(10, (element.charReps[targetId] || 0) + delta));
            }

            await MindMapData.saveReputationData(repData);
            const newCalc = getElementCalculatedRep(element, chars);
            const newMainHtml = getCircleHTML(newCalc.avg, 'main', element.id);
            this._getJQueryElement()?.find(`.rep-circles[data-item-id="${element.id}"][data-target="main"]`).replaceWith(newMainHtml);
            this.container.find(`.node-rep-container .rep-circles[data-item-id="${element.id}"][data-target="main"]`).replaceWith(newMainHtml);

            for (const c of chars) {
                const newCharHtml = getCircleHTML(element.charReps[c.id] || 0, c.id, element.id);
                this._getJQueryElement()?.find(`.rep-circles[data-item-id="${element.id}"][data-target="${c.id}"]`).replaceWith(newCharHtml);
            }

            this._getJQueryElement()?.find(`.rep-item[data-id="${element.id}"] .rep-group-sum span`).text(newCalc.sum);
            this._getJQueryElement()?.find(`.rep-item[data-id="${element.id}"]`)
                .removeClass('rep-strip-green rep-strip-red rep-strip-yellow')
                .addClass(getRepStripClass(newCalc.avg));

            for (const f of repData.folders) {
                const fCalc = getFolderCalculatedRep(f, repData.folders, repData.elements, chars);
                this._getJQueryElement()?.find(`.rep-folder[data-id="${f.id}"]`)
                    .removeClass('rep-strip-green rep-strip-red rep-strip-yellow')
                    .addClass(getRepStripClass(fCalc.val));
            }
        };

        repContentList.off('mousedown', '.rep-circles').on('mousedown', '.rep-circles', handleRepCircleClick);
        this.container.off('mousedown', '.rep-circles').on('mousedown', '.rep-circles', handleRepCircleClick);
        this.container.off('contextmenu', '.rep-circles').on('contextmenu', '.rep-circles', (e) => { e.preventDefault(); e.stopPropagation(); });

        repContentList.off('click', '.rep-autocalc-btn').on('click', '.rep-autocalc-btn', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            const itemId = $(e.currentTarget).data('id');
            const repData = MindMapData.getReputationData();
            const element = repData.elements.find(el => el.id === itemId);
            if (element) {
                element.autoCalc = !element.autoCalc;
                await MindMapData.saveReputationData(repData);
                renderReputationSidebar(this, this._getJQueryElement());
                this._renderGraph();
            }
        });

        repContentList.off('change', '.rep-char-cb').on('change', '.rep-char-cb', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            const charId = $(e.currentTarget).data('char-id');
            const chars = MindMapData.getReputationChars();
            const char = chars.find(c => c.id === charId);
            if (char) {
                char.isActive = $(e.currentTarget).is(':checked');
                await MindMapData.saveReputationChars(chars);
                renderReputationSidebar(this, this._getJQueryElement());
                this._renderGraph();
            }
        });

        repContentList.off('click', '.rep-char-notes-toggle').on('click', '.rep-char-notes-toggle', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const key = $(e.currentTarget).data('key');
            if (this.expandedCharNotes.has(key)) this.expandedCharNotes.delete(key);
            else this.expandedCharNotes.add(key);
            renderReputationSidebar(this, this._getJQueryElement());
        });

        repContentList.off('change', '.rep-main-notes, .rep-char-notes').on('change', '.rep-main-notes, .rep-char-notes', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            const isCharNote = $(e.currentTarget).hasClass('rep-char-notes');
            const itemId = $(e.currentTarget).closest('.rep-item').data('id');
            const repData = MindMapData.getReputationData();
            const element = repData.elements.find(el => el.id === itemId);
            if (element) {
                if (isCharNote) {
                    const charId = $(e.currentTarget).data('char-id');
                    if (!element.charNotes) element.charNotes = {};
                    element.charNotes[charId] = $(e.currentTarget).val();
                } else {
                    element.notes = $(e.currentTarget).val();
                }
                await MindMapData.saveReputationData(repData);
            }
        });

        repContentList.off('dragstart', '.rep-item').on('dragstart', '.rep-item', (e) => {
            const itemId = $(e.currentTarget).data('id');
            const repData = MindMapData.getReputationData();
            const element = repData.elements.find(el => el.id === itemId);
            if (element && element.uuid) {
                const transfer = e.originalEvent?.dataTransfer || e.dataTransfer;
                transfer.setData('text/plain', JSON.stringify({
                    type: element.docType || 'Actor',
                    uuid: element.uuid,
                    isRepItem: true,
                    repId: element.id
                }));
                e.stopPropagation();
            }
        });

        if (repContentList[0]) {
            repContentList[0].addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; });
            repContentList[0].addEventListener('drop', (e) => handleRepDropGlobal(this, e, html));
        }
    }

    async close(options = {}) {
        this._closing = true;
        clearTimeout(this._visTimer);
        this._visTimer = null;
        openEditors.delete(this);
        this._removeGlobalListeners();
        if (this._visObserver) {
            try { this._visObserver.disconnect(); } catch (_) {}
            this._visObserver = null;
        }

        const el = this._getRootElement();
        const ownerWin = el?.ownerDocument?.defaultView || null;
        if (el) {
            el.classList.remove('lar-mm-force-visible');
            el.style.removeProperty('display');
            el.style.removeProperty('visibility');
            el.style.removeProperty('opacity');
            el.style.removeProperty('pointer-events');
            el.style.removeProperty('z-index');
        }

        let res;
        try {
            res = await super.close({ animate: false, ...options });
        } catch (err) {
            console.warn('[LAR-MindMap] Error closing editor:', err);
        }

        if (el && el.isConnected) {
            try { el.remove(); } catch (_) {}
        }
        if (ownerWin && ownerWin !== window && !ownerWin.closed) {
            try { ownerWin.close(); } catch (_) {}
        }
        return res;
    }

    _removeGlobalListeners() {
        const targetWin = this._boundWin || window;
        try {
            if (this._handlers.mousemove) targetWin.removeEventListener('mousemove', this._handlers.mousemove);
            if (this._handlers.mouseup) targetWin.removeEventListener('mouseup', this._handlers.mouseup);
            if (this._handlers.keydown) targetWin.removeEventListener('keydown', this._handlers.keydown);
            if (this._handlers.globalMousedown) targetWin.removeEventListener('mousedown', this._handlers.globalMousedown);
        } catch (_) {}
        this._boundWin = null;
        this._handlers = {};
    }

    _cancelClickConnect() {
        this.clickConnectSource = null;
        this.container?.removeClass('show-anchors');
        this._getJQueryElement()?.find('#mm-connect-banner').removeClass('active');
    }

    _applyMapSearch(term) {
        if (!term) {
            this.nodesLayer.find('.mindmap-node').removeClass('search-dimmed');
            this.groupsLayer.find('.mindmap-group').removeClass('search-dimmed');
            this.connectionLayer.find('.connection-handle').removeClass('search-dimmed');
            $(this.svgLayer).find('.connection-svg-path').removeClass('search-dimmed');
            return;
        }

        for (const n of (this.mapData?.nodes || [])) {
            const el = this.nodesLayer.find(`[data-id="${n.id}"]`);
            el.toggleClass('search-dimmed', !(n.name || '').toLowerCase().includes(term));
        }
        for (const g of (this.mapData?.groups || [])) {
            const el = this.groupsLayer.find(`[data-id="${g.id}"]`);
            el.toggleClass('search-dimmed', !(g.name || '').toLowerCase().includes(term));
        }
        for (const c of (this.mapData?.connections || [])) {
            const handle = this.connectionLayer.find(`[data-id="${c.id}"]`);
            const path = $(this.svgLayer).find(`[data-conn-id="${c.id}"]`);
            const match = (c.text || '').toLowerCase().includes(term);
            handle.toggleClass('search-dimmed', !match);
            path.toggleClass('search-dimmed', !match);
        }
    }

    async _switchMap(newRef) {
        if (!newRef) return;
        await MindMapData.setLastMapId(newRef);
        this.mapId = newRef;
        this._loadMapData();
        this._applyDefaultView();
        this.selectedNodeIds.clear();
        this._cancelClickConnect();
        this.render({ force: false });
    }

    _createMapDialog() {
        new BaseDialog({
            title: loc('SIMPLE_MINDMAP.DIALOG_NEW_MAP_TITLE'),
            content: `<form><div class="form-group"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_NAME'))}</label><input type="text" name="name" autofocus></div></form>`,
            buttons: {
                ok: {
                    label: loc('SIMPLE_MINDMAP.BUTTON_CREATE'),
                    icon: '<i class="fas fa-check"></i>',
                    callback: async (html) => {
                        const name = html.find('[name="name"]').val()?.trim();
                        if (name) {
                            const id = await MindMapData.createMap(name);
                            if (id) this._switchMap(id);
                        }
                    }
                }
            },
            default: 'ok'
        }).render(true);
    }

    _createPersonalMapDialog() {
        new BaseDialog({
            title: loc('SIMPLE_MINDMAP.DIALOG_NEW_PERSONAL_TITLE'),
            content: `<form><div class="form-group"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_NAME'))}</label><input type="text" name="name" autofocus></div></form>`,
            buttons: {
                ok: {
                    label: loc('SIMPLE_MINDMAP.BUTTON_CREATE'),
                    icon: '<i class="fas fa-check"></i>',
                    callback: async (html) => {
                        const name = html.find('[name="name"]').val()?.trim();
                        if (name) {
                            const ref = await MindMapData.createPersonalMap(name, { scope: 'user', ownerId: game.user.id });
                            if (ref) this._switchMap(ref);
                        }
                    }
                }
            },
            default: 'ok'
        }).render(true);
    }

    _renameMapDialog() {
        if (!this.mapData) return;
        new BaseDialog({
            title: loc('SIMPLE_MINDMAP.DIALOG_RENAME_MAP_TITLE'),
            content: `<form><div class="form-group"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_NEW_NAME'))}</label><input type="text" name="name" value="${foundry.utils.escapeHTML(this.mapData.name)}" autofocus></div></form>`,
            buttons: {
                ok: {
                    label: loc('SIMPLE_MINDMAP.BUTTON_SAVE'),
                    callback: async (html) => {
                        const name = html.find('[name="name"]').val()?.trim();
                        if (name) {
                            this.mapData.name = name;
                            await MindMapData.saveMapByRef(this.mapId, this.mapData);
                            this.render({ force: false });
                        }
                    }
                }
            },
            default: 'ok'
        }).render(true);
    }

    _deleteMapDialog() {
        if (!this.mapData) return;
        const content = loc('SIMPLE_MINDMAP.CONFIRM_DELETE', { mapName: this.mapData.name });
        BaseDialog.confirm({
            title: loc('SIMPLE_MINDMAP.DIALOG_DELETE_MAP_TITLE'),
            content: `<p>${foundry.utils.escapeHTML(content)}</p>`,
            yes: async () => {
                await MindMapData.deleteMapByRef(this.mapId);
                this.mapId = '';
                this._loadMapData();
                this._applyDefaultView();
                this.render({ force: false });
            }
        });
    }

    _addMapLinkDialog() {
        if (!this.mapId) return;
        const maps = MindMapData.getMaps();
        let options = '';
        for (const [id, map] of Object.entries(maps)) {
            if (id !== this.mapId && (game.user.isGM || !map.hidden)) {
                options += `<option value="${id}">${foundry.utils.escapeHTML(map.name)}</option>`;
            }
        }

        if (!options) {
            ui.notifications?.warn(loc('SIMPLE_MINDMAP.NOTIFICATION_NO_OTHER_MAPS'));
            return;
        }

        new BaseDialog({
            title: loc('SIMPLE_MINDMAP.DIALOG_ADD_LINK_TITLE'),
            content: `<div class="mm-dialog-content"><div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_MAP'))}</label><select id="link-map-select">${options}</select></div></div>`,
            buttons: {
                add: {
                    label: loc('SIMPLE_MINDMAP.BUTTON_ADD'),
                    icon: '<i class="fas fa-link"></i>',
                    callback: async (html) => {
                        const targetMapId = html.find('#link-map-select').val();
                        const targetMap = maps[targetMapId];
                        if (!targetMap) return;
                        const centerX = (this.container.width() / 2 - this.pan.x) / this.zoom;
                        const centerY = (this.container.height() / 2 - this.pan.y) / this.zoom;
                        await submitMapOperation(this.mapId, {
                            action: 'add_node',
                            node: {
                                id: foundry.utils.randomID(),
                                nodeType: 'card',
                                docType: 'Map',
                                type: 'map',
                                targetId: targetMapId,
                                name: targetMap.name,
                                img: 'icons/svg/direction.svg',
                                x: centerX - 75,
                                y: centerY - 25,
                                hidden: false,
                                backgroundColor: ''
                            }
                        });
                    }
                }
            },
            default: 'add'
        }).render(true);
    }

    _addCardNodeDialog() {
        if (!this.mapData) return;
        new BaseDialog({
            title: loc('SIMPLE_MINDMAP.DIALOG_ADD_CARD_TITLE'),
            content: `<div class="mm-dialog-content">
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_NAME'))}</label><input type="text" id="card-name" autofocus></div>
                <div class="mm-dialog-row" style="align-items:flex-start;"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_COMMENT'))}</label><textarea id="card-comment" rows="2"></textarea></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_BG_COLOR'))}</label><div style="display:flex;flex:1;gap:5px;align-items:center;">
                    <input type="color" id="card-bg" value="#2b2b2b" style="flex:1;">
                    <label style="flex:0 0 auto;display:flex;align-items:center;gap:3px;font-weight:normal;font-size:12px;"><input type="checkbox" id="card-bg-default" checked> ${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_DEFAULT'))}</label>
                </div></div>
            </div>`,
            buttons: {
                add: {
                    label: loc('SIMPLE_MINDMAP.BUTTON_ADD'),
                    icon: '<i class="fas fa-plus"></i>',
                    callback: async (html) => {
                        const name = html.find('#card-name').val()?.trim();
                        if (!name) return;
                        const comment = html.find('#card-comment').val()?.trim() || '';
                        const backgroundColor = html.find('#card-bg-default').is(':checked') ? '' : html.find('#card-bg').val();
                        const centerX = (this.container.width() / 2 - this.pan.x) / this.zoom;
                        const centerY = (this.container.height() / 2 - this.pan.y) / this.zoom;
                        await submitMapOperation(this.mapId, {
                            action: 'add_node',
                            node: {
                                id: foundry.utils.randomID(),
                                nodeType: 'card',
                                docType: 'Note',
                                name,
                                img: 'icons/svg/book.svg',
                                comment,
                                x: centerX - 80,
                                y: centerY - 25,
                                hidden: false,
                                backgroundColor
                            }
                        });
                    }
                }
            },
            default: 'add'
        }).render(true);
    }

    async _addTextNode() {
        if (!this.mapData) return;
        const centerX = (this.container.width() / 2 - this.pan.x) / this.zoom;
        const centerY = (this.container.height() / 2 - this.pan.y) / this.zoom;
        const font = game.settings.get(MODULE_ID, SETTING_FONT) || 'Signika';

        await submitMapOperation(this.mapId, {
            action: 'add_node',
            node: {
                id: foundry.utils.randomID(),
                nodeType: 'text',
                name: 'Text',
                x: centerX,
                y: centerY,
                hidden: false,
                backgroundColor: 'transparent',
                style: { fontSize: 16, fontFamily: font, color: '#ffffff' }
            }
        });
    }

    async _addGroup() {
        if (!this.mapData) return;
        const centerX = (this.container.width() / 2 - this.pan.x) / this.zoom;
        const centerY = (this.container.height() / 2 - this.pan.y) / this.zoom;

        await submitMapOperation(this.mapId, {
            action: 'add_group',
            group: {
                id: foundry.utils.randomID(),
                name: 'Group',
                x: centerX - 100,
                y: centerY - 100,
                width: 220,
                height: 200,
                color: '#333333',
                alpha: 0.5,
                hidden: false,
                locked: false,
                bgImage: ''
            }
        });
    }

    _getCanvasCoords(e) {
        if (!this.container?.[0]) return { x: 0, y: 0 };
        const rect = this.container[0].getBoundingClientRect();
        return {
            x: (e.clientX - rect.left - this.pan.x) / this.zoom,
            y: (e.clientY - rect.top - this.pan.y) / this.zoom
        };
    }

    _getScreenCoords(e) {
        if (!this.container?.[0]) return { x: 0, y: 0 };
        const rect = this.container[0].getBoundingClientRect();
        return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }

    _updateTransform() {
        if (this.content && this.mapData) {
            this.content.css('transform', `translate(${this.pan.x}px, ${this.pan.y}px) scale(${this.zoom})`);
            if (this.zoom > 0.8) {
                this.container.addClass('show-grid');
                this.container.css({
                    'background-size': `${25 * this.zoom}px ${25 * this.zoom}px`,
                    'background-position': `${this.pan.x}px ${this.pan.y}px`
                });
            } else {
                this.container.removeClass('show-grid');
                this.container.css({ 'background-size': '25px 25px', 'background-position': '0px 0px' });
            }
        }
    }

    _onWheel(e) {
        e.preventDefault();
        if (!this.mapData) return;
        const ev = e.originalEvent || e;
        const factor = Math.exp((ev.deltaY < 0 ? 1 : -1) * 0.1);
        const rect = this.container[0].getBoundingClientRect();
        const mouseX = ev.clientX - rect.left;
        const mouseY = ev.clientY - rect.top;
        const worldX = (mouseX - this.pan.x) / this.zoom;
        const worldY = (mouseY - this.pan.y) / this.zoom;

        this.zoom = Math.max(0.1, Math.min(this.zoom * factor, 5));
        this.pan.x = mouseX - worldX * this.zoom;
        this.pan.y = mouseY - worldY * this.zoom;
        this._updateTransform();
    }

    _onContainerMouseDown(e) {
        this._bindGlobalWindowListeners();
        if (e.button === 2) {
            this.isPanning = true;
            this.container.addClass('panning');
            return;
        }

        if (this.clickConnectSource) {
            const targetGroup = $(e.target).closest('.mindmap-group');
            if (targetGroup.length && targetGroup.data('id') !== this.clickConnectSource) {
                this._completeConnection(this.clickConnectSource, targetGroup.data('id'));
                return;
            }
            this._cancelClickConnect();
        }

        if (e.target.classList.contains('mindmap-container') || e.target.closest('.mindmap-content')) {
            if (!this._canEditCurrentMap()) return;
            if (!e.shiftKey && !e.ctrlKey) {
                this.selectedNodeIds.clear();
                this._renderSelection();
            }
            this.isSelecting = true;
            const coords = this._getScreenCoords(e);
            this.selectionStart = coords;
            this.lasso.css({ left: coords.x, top: coords.y, width: 0, height: 0, display: 'block' });
        }
    }

    async _onDropEntity(e) {
        e.preventDefault();
        if (!this.mapId || !this.mapData) {
            ui.notifications?.warn(loc('SIMPLE_MINDMAP.NOTIFICATION_CREATE_FIRST'));
            return;
        }
        try {
            const transfer = e.dataTransfer || e.originalEvent?.dataTransfer;
            let data;
            try { data = JSON.parse(transfer.getData('text/plain')); } catch (_) { return; }

            let doc;
            if (data.uuid) doc = await fromUuid(data.uuid);
            else if (data.type === 'Actor') doc = game.actors.get(data.id);
            else if (data.type === 'Item') doc = game.items.get(data.id);
            else if (data.type === 'JournalEntry') doc = game.journal.get(data.id);
            else if (data.type === 'Scene') doc = game.scenes.get(data.id);
            else if (data.type === 'Macro') doc = game.macros.get(data.id);

            if (!doc) {
                ui.notifications?.warn(loc('SIMPLE_MINDMAP.NOTIFICATION_UNKNOWN_DOC'));
                return;
            }

            const img = (doc.documentName === 'Scene' ? (doc.thumb || doc.img) : (doc.img || doc.texture?.src)) || 'icons/svg/book.svg';
            const coords = this._getCanvasCoords(e);

            await submitMapOperation(this.mapId, {
                action: 'add_node',
                node: {
                    id: foundry.utils.randomID(),
                    nodeType: 'card',
                    docType: doc.documentName || 'Default',
                    uuid: doc.uuid,
                    name: doc.name,
                    img,
                    x: coords.x - 75,
                    y: coords.y - 25,
                    hidden: false,
                    backgroundColor: ''
                }
            });
        } catch (err) {
            console.error('[LAR-MindMap] Drop error:', err);
        }
    }

    _onExternalDragStart(e) {
        const img = $(e.currentTarget);
        const nodeId = img.closest('.mindmap-node').data('id');
        const node = (this.mapData?.nodes || []).find(n => n.id === nodeId);

        if (!game.user.isGM || !node || !node.uuid) {
            e.preventDefault();
            return;
        }

        let type = node.docType;
        if (!type || type === 'Default') {
            if (node.uuid.includes('Actor')) type = 'Actor';
            else if (node.uuid.includes('Item')) type = 'Item';
            else if (node.uuid.includes('JournalEntry')) type = 'JournalEntry';
            else if (node.uuid.includes('Scene')) type = 'Scene';
            else if (node.uuid.includes('Macro')) type = 'Macro';
            else if (node.uuid.includes('RollTable')) type = 'RollTable';
        }

        const transfer = e.originalEvent?.dataTransfer || e.dataTransfer;
        transfer.setData('text/plain', JSON.stringify({ type, uuid: node.uuid }));
        e.stopPropagation();

        img.one('dragend', () => {
            this.selectedNodeIds.delete(nodeId);
            this._renderSelection();
        });
    }

    _renderGraph() {
        if (!this.svgLayer || !this.nodesLayer) return;
        while (this.svgLayer.firstChild) this.svgLayer.removeChild(this.svgLayer.firstChild);
        this.nodesLayer.empty();
        this.connectionLayer.empty();
        this.groupsLayer.empty();
        if (!this.mapData) return;

        const isGM = game.user.isGM;
        const isPersonal = this._isPersonalMap();
        const canEdit = this._canEditCurrentMap();
        const canLockGroup = isGM || (isPersonal && canEdit);

        const defs = this._getOwnerDocument().createElementNS('http://www.w3.org/2000/svg', 'defs');
        this.svgLayer.appendChild(defs);

        const explicitlyHiddenGroups = new Set();
        const explicitlyHiddenNodes = new Set();
        const repData = isGM && !isPersonal ? MindMapData.getReputationData() : { elements: [] };

        if (!isPersonal) {
            for (const g of (this.mapData.groups || [])) { if (g.hidden) explicitlyHiddenGroups.add(g.id); }
            for (const n of (this.mapData.nodes || [])) { if (n.hidden) explicitlyHiddenNodes.add(n.id); }

            for (const n of (this.mapData.nodes || [])) {
                const w = n.width || (n.nodeType === 'text' ? 100 : 160);
                const h = n.height || (n.nodeType === 'text' ? 30 : 50);
                const cx = n.x + w / 2;
                const cy = n.y + h / 2;
                for (const gid of explicitlyHiddenGroups) {
                    const g = (this.mapData.groups || []).find(x => x.id === gid);
                    if (g && cx >= g.x && cx <= g.x + g.width && cy >= g.y && cy <= g.y + g.height) {
                        explicitlyHiddenNodes.add(n.id);
                        break;
                    }
                }
            }
        }

        for (const group of (this.mapData.groups || [])) {
            if (!isGM && !isPersonal && group.hidden) continue;
            const color = group.color || '#333333';
            const alpha = group.alpha !== undefined ? group.alpha : 0.5;
            let r = 0, g = 0, b = 0;
            if (color.length === 4) {
                r = parseInt(color[1] + color[1], 16);
                g = parseInt(color[2] + color[2], 16);
                b = parseInt(color[3] + color[3], 16);
            } else if (color.length === 7) {
                r = parseInt(color.substring(1, 3), 16);
                g = parseInt(color.substring(3, 5), 16);
                b = parseInt(color.substring(5, 7), 16);
            }
            const rgba = `rgba(${r},${g},${b},${alpha})`;
            const gmHiddenClass = (isGM && !isPersonal && group.hidden) ? 'gm-hidden-item' : '';
            const lockedClass = group.locked ? 'locked' : '';
            const bgImageStyle = group.bgImage
                ? `background-image:url('${foundry.utils.escapeHTML(group.bgImage)}');background-size:cover;background-position:center;background-blend-mode:overlay;`
                : '';

            const visBtn = (isGM && !isPersonal)
                ? `<div class="group-btn group-visibility-toggle ${group.hidden ? 'active' : ''}" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.VIS_TOOLTIP'))}"><i class="fas ${group.hidden ? 'fa-eye-slash' : 'fa-eye'}"></i></div>`
                : '';

            const lockBtn = canLockGroup
                ? `<div class="group-btn group-lock-toggle ${group.locked ? 'active' : ''}" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LOCK_TOOLTIP'))}"><i class="fas ${group.locked ? 'fa-lock' : 'fa-lock-open'}"></i></div>`
                : (group.locked ? `<div class="group-btn active" style="cursor:default;" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.NOTIFICATION_GROUP_LOCKED'))}"><i class="fas fa-lock"></i></div>` : '');

            const el = $(`
                <div class="mindmap-group ${gmHiddenClass} ${lockedClass}" data-id="${group.id}" style="--group-color:${color};--group-bg-color:${rgba};left:${group.x}px;top:${group.y}px;width:${group.width}px;height:${group.height}px;border-color:${color};background-color:${rgba};${bgImageStyle}">
                    <div class="group-header">
                        <div class="group-label">${foundry.utils.escapeHTML(group.name)}</div>
                        ${visBtn}${lockBtn}
                    </div>
                    ${canEdit && !group.locked ? '<div class="group-handle"><i class="fas fa-arrows-alt"></i></div><div class="group-resize"></div>' : ''}
                    <div class="group-notes-container">${this._renderNotesHTML(group)}</div>
                </div>
            `);
            this.groupsLayer.append(el);
        }

        const portsHtml = canEdit
            ? '<div class="node-port port-top" data-port="top"></div><div class="node-port port-right" data-port="right"></div><div class="node-port port-bottom" data-port="bottom"></div><div class="node-port port-left" data-port="left"></div>'
            : '';

        for (const node of (this.mapData.nodes || [])) {
            if (!isGM && !isPersonal && explicitlyHiddenNodes.has(node.id)) continue;
            const gmHiddenClass = (isGM && !isPersonal && explicitlyHiddenNodes.has(node.id)) ? 'gm-hidden-item' : '';
            const selected = this.selectedNodeIds.has(node.id) ? 'selected' : '';
            const widthStyle = node.width ? `width:${node.width}px;` : '';
            const heightStyle = node.height ? `height:${node.height}px;` : '';
            const sizeStyle = widthStyle + heightStyle;
            const bgColorStyle = node.backgroundColor ? `background-color:${node.backgroundColor};` : 'background-color:transparent;';
            const controlsHtml = (isGM && !isPersonal)
                ? `<div class="node-controls"><div class="node-control-btn node-vis-toggle ${node.hidden ? 'active' : ''}" data-id="${node.id}"><i class="fas ${node.hidden ? 'fa-eye-slash' : 'fa-eye'}"></i></div></div>`
                : '';

            let el;
            if (node.nodeType === 'text') {
                const style = node.style || { fontSize: 16, color: '#ffffff', fontFamily: 'Signika' };
                el = $(`
                    <div class="mindmap-node node-text ${selected} ${gmHiddenClass}" data-id="${node.id}" style="left:${node.x}px;top:${node.y}px;${sizeStyle}${bgColorStyle}font-size:${style.fontSize}px;color:${style.color};font-family:${style.fontFamily || 'var(--mm-font)'};">
                        ${portsHtml}
                        <div class="node-layout-wrapper"><div class="node-main-content" style="justify-content:center;align-items:center;">${foundry.utils.escapeHTML(node.name)}</div>${controlsHtml}</div>
                        ${this._renderNotesHTML(node)}
                        ${canEdit ? '<div class="node-resize"></div>' : ''}
                    </div>
                `);
            } else {
                const cardBgColor = node.backgroundColor || 'var(--mm-node-bg)';
                let commentHtml = '';
                let linkHtml = '';
                if (node.commentLink) {
                    linkHtml = `<a class="comment-link" data-uuid="${foundry.utils.escapeHTML(node.commentLink)}"><i class="fas fa-external-link-alt"></i> ${foundry.utils.escapeHTML(node.commentLinkName || 'Open Link')}</a>`;
                }
                if (node.showTooltip && node.comment) {
                    if (linkHtml) commentHtml = `<div class="node-comment">${linkHtml}</div>`;
                } else if (node.comment || node.commentLink) {
                    commentHtml = `<div class="node-comment">${foundry.utils.escapeHTML(node.comment || '')}${node.comment && linkHtml ? '<br>' : ''}${linkHtml}</div>`;
                }

                let nodeRepHtml = '';
                if (this.showRepOnNodes && node.uuid && isGM && !isPersonal) {
                    const linkedElement = repData.elements.find(x => x.uuid === node.uuid);
                    if (linkedElement) {
                        const calcInfo = getElementCalculatedRep(linkedElement, MindMapData.getReputationChars());
                        nodeRepHtml = `<div class="node-rep-container">${getCircleHTML(calcInfo.avg, 'main', linkedElement.id)}</div>`;
                    }
                }

                const isDraggable = Boolean(node.uuid) && isGM;
                el = $(`
                    <div class="mindmap-node node-card ${selected} ${gmHiddenClass}" data-id="${node.id}" style="left:${node.x}px;top:${node.y}px;background-color:${cardBgColor};${sizeStyle}">
                        ${portsHtml}
                        <div class="node-layout-wrapper"><div class="node-main-content"><img src="${foundry.utils.escapeHTML(node.img || 'icons/svg/book.svg')}" draggable="${isDraggable}"><span>${foundry.utils.escapeHTML(node.name)}</span></div>${controlsHtml}</div>
                        ${nodeRepHtml}${commentHtml}${this._renderNotesHTML(node)}
                        ${canEdit ? '<div class="node-resize"></div>' : ''}
                    </div>
                `);
                if (node.showTooltip && node.comment) el.attr('data-tooltip', node.comment);
            }
            this.nodesLayer.append(el);
        }

        for (const c of (this.mapData.connections || [])) {
            if (c.from === c.to) continue;
            const fromHidden = !isPersonal && (explicitlyHiddenNodes.has(c.from) || explicitlyHiddenGroups.has(c.from));
            const toHidden = !isPersonal && (explicitlyHiddenNodes.has(c.to) || explicitlyHiddenGroups.has(c.to));
            const isConnFullyHidden = !isPersonal && (c.hidden || fromHidden || toHidden);
            if (!isGM && isConnFullyHidden) continue;

            const validSrc = (this.mapData.nodes || []).some(n => n.id === c.from)
                || (this.mapData.groups || []).some(g => g.id === c.from)
                || (this.mapData.connections || []).some(x => x.id === c.from);
            const validDst = (this.mapData.nodes || []).some(n => n.id === c.to)
                || (this.mapData.groups || []).some(g => g.id === c.to)
                || (this.mapData.connections || []).some(x => x.id === c.to);

            if (validSrc && validDst) {
                const g = this._drawConnection(this._getEntityBounds(c.from), this._getEntityBounds(c.to), c, false, isConnFullyHidden);
                if (isGM && isConnFullyHidden) g.classList.add('gm-hidden-item');
            }
        }
    }

    _renderSelection() {
        this.nodesLayer.find('.mindmap-node').removeClass('selected');
        for (const id of this.selectedNodeIds) {
            this.nodesLayer.find(`.mindmap-node[data-id="${id}"]`).addClass('selected');
        }
    }

    _getEntityBounds(id, visited = new Set()) {
        if (visited.has(id)) return { x: 0, y: 0, w: 0, h: 0 };
        visited.add(id);

        const node = (this.mapData?.nodes || []).find(n => n.id === id);
        if (node) {
            const el = this.nodesLayer.find(`[data-id="${node.id}"]`);
            if (el.length && !el.hasClass('hidden')) return { x: node.x, y: node.y, w: el.outerWidth(), h: el.outerHeight() };
            if (node.nodeType === 'text') return { x: node.x, y: node.y, w: node.width || 100, h: node.height || 30 };
            return { x: node.x, y: node.y, w: node.width || 160, h: node.height || 50 };
        }

        const group = (this.mapData?.groups || []).find(g => g.id === id);
        if (group) return { x: group.x, y: group.y, w: group.width, h: group.height };

        const conn = (this.mapData?.connections || []).find(c => c.id === id);
        if (conn) {
            const srcBounds = this._getEntityBounds(conn.from, visited);
            const dstBounds = this._getEntityBounds(conn.to, visited);
            const x1 = srcBounds.x + srcBounds.w / 2;
            const y1 = srcBounds.y + srcBounds.h / 2;
            const x2 = dstBounds.x + dstBounds.w / 2;
            const y2 = dstBounds.y + dstBounds.h / 2;
            let posx, posy;
            if (conn.pinned && conn.cx !== undefined && conn.cy !== undefined) {
                posx = conn.cx;
                posy = conn.cy;
            } else if (conn.style === 'curve') {
                const t = 0.5;
                const midX = (x1 + x2) / 2;
                posx = Math.pow(1 - t, 3) * x1 + 3 * Math.pow(1 - t, 2) * t * midX + 3 * (1 - t) * Math.pow(t, 2) * midX + Math.pow(t, 3) * x2;
                posy = Math.pow(1 - t, 3) * y1 + 3 * Math.pow(1 - t, 2) * t * y1 + 3 * (1 - t) * Math.pow(t, 2) * y2 + Math.pow(t, 3) * y2;
            } else {
                posx = (x1 + x2) / 2;
                posy = (y1 + y2) / 2;
            }
            return { x: posx, y: posy, w: 14, h: 14 };
        }

        return { x: 0, y: 0, w: 0, h: 0 };
    }

    _getEdgePoint(sourcePoint, targetRect) {
        const cx = targetRect.x + targetRect.w / 2;
        const cy = targetRect.y + targetRect.h / 2;
        if (targetRect.w === 0 && targetRect.h === 0) return { x: cx, y: cy };
        const dx = sourcePoint.x - cx;
        const dy = sourcePoint.y - cy;
        if (dx === 0 && dy === 0) return { x: cx, y: cy };
        const scale = Math.min((targetRect.w / 2) / Math.abs(dx || 0.001), (targetRect.h / 2) / Math.abs(dy || 0.001));
        return { x: cx + dx * scale, y: cy + dy * scale };
    }

    _drawConnection(boundsA, boundsB, connData, isTemp = false, isConnFullyHidden = false) {
        const cx1 = boundsA.x + boundsA.w / 2;
        const cy1 = boundsA.y + boundsA.h / 2;
        const cx2 = boundsB.x + boundsB.w / 2;
        const cy2 = boundsB.y + boundsB.h / 2;
        const hxApprox = (connData.pinned && connData.cx !== undefined) ? connData.cx : (cx1 + cx2) / 2;
        const hyApprox = (connData.pinned && connData.cy !== undefined) ? connData.cy : (cy1 + cy2) / 2;
        const p1 = this._getEdgePoint({ x: hxApprox, y: hyApprox }, boundsA);
        const p2 = this._getEdgePoint({ x: hxApprox, y: hyApprox }, boundsB);
        const x1 = p1.x, y1 = p1.y, x2 = p2.x, y2 = p2.y;

        const color = connData.color || '#aaaaaa';
        const style = connData.style || 'curve';
        const strokeType = connData.strokeType || 'solid';
        const canEdit = this._canEditCurrentMap();
        const isGM = game.user.isGM;
        const isPersonal = this._isPersonalMap();

        let pathD = '';
        let posx = hxApprox;
        let posy = hyApprox;

        if (style === 'straight') {
            if (!connData.pinned) {
                pathD = `M ${x1} ${y1} L ${x2} ${y2}`;
                posx = (x1 + x2) / 2;
                posy = (y1 + y2) / 2;
            } else {
                pathD = `M ${x1} ${y1} L ${hxApprox} ${hyApprox} L ${x2} ${y2}`;
            }
        } else if (style === 'orthogonal') {
            if (!connData.pinned) {
                const midX = (x1 + x2) / 2;
                pathD = `M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}`;
                posx = midX;
                posy = (y1 + y2) / 2;
            } else {
                pathD = `M ${x1} ${y1} L ${hxApprox} ${y1} L ${hxApprox} ${hyApprox} L ${x2} ${hyApprox} L ${x2} ${y2}`;
            }
        } else if (!connData.pinned) {
            const midX = (x1 + x2) / 2;
            pathD = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
            const t = 0.5;
            posx = Math.pow(1 - t, 3) * x1 + 3 * Math.pow(1 - t, 2) * t * midX + 3 * (1 - t) * Math.pow(t, 2) * midX + Math.pow(t, 3) * x2;
            posy = Math.pow(1 - t, 3) * y1 + 3 * Math.pow(1 - t, 2) * t * y1 + 3 * (1 - t) * Math.pow(t, 2) * y2 + Math.pow(t, 3) * y2;
        } else {
            const ctrlX = 2 * hxApprox - 0.5 * (x1 + x2);
            const ctrlY = 2 * hyApprox - 0.5 * (y1 + y2);
            pathD = `M ${x1} ${y1} Q ${ctrlX} ${ctrlY} ${x2} ${y2}`;
        }

        const g = this._getOwnerDocument().createElementNS('http://www.w3.org/2000/svg', 'g');
        const path = this._getOwnerDocument().createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', pathD);
        path.setAttribute('stroke', color);
        path.setAttribute('stroke-width', '2');
        path.setAttribute('fill', 'none');
        if (strokeType === 'dashed') path.setAttribute('stroke-dasharray', '8,4');
        else if (strokeType === 'dotted') path.setAttribute('stroke-dasharray', '2,4');

        if (connData.arrow && !isTemp) {
            const defs = this.svgLayer.querySelector('defs');
            const markerId = `arrow-${color.replace('#', '')}`;
            if (defs && !defs.querySelector(`#${markerId}`)) {
                const marker = this._getOwnerDocument().createElementNS('http://www.w3.org/2000/svg', 'marker');
                marker.setAttribute('id', markerId);
                marker.setAttribute('viewBox', '0 0 10 10');
                marker.setAttribute('refX', '10');
                marker.setAttribute('refY', '5');
                marker.setAttribute('markerWidth', '6');
                marker.setAttribute('markerHeight', '6');
                marker.setAttribute('orient', 'auto-start-reverse');
                const p = this._getOwnerDocument().createElementNS('http://www.w3.org/2000/svg', 'path');
                p.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
                p.setAttribute('fill', color);
                marker.appendChild(p);
                defs.appendChild(marker);
            }
            path.setAttribute('marker-end', `url(#${markerId})`);
        }

        if (isTemp) {
            path.setAttribute('stroke-dasharray', '5,5');
            g.style.pointerEvents = 'none';
        }
        g.appendChild(path);

        const clickPath = this._getOwnerDocument().createElementNS('http://www.w3.org/2000/svg', 'path');
        clickPath.setAttribute('d', pathD);
        clickPath.setAttribute('stroke', 'transparent');
        clickPath.setAttribute('stroke-width', '15');
        clickPath.setAttribute('fill', 'none');
        if (canEdit && !isTemp) {
            clickPath.setAttribute('class', 'connection-svg-path');
            clickPath.setAttribute('data-conn-id', connData.id);
        }
        g.appendChild(clickPath);

        const dot1 = this._getOwnerDocument().createElementNS('http://www.w3.org/2000/svg', 'circle');
        dot1.setAttribute('cx', x1);
        dot1.setAttribute('cy', y1);
        dot1.setAttribute('r', '4');
        dot1.setAttribute('fill', color);
        if (canEdit && !isTemp) {
            dot1.setAttribute('class', 'conn-endpoint-svg');
            dot1.setAttribute('data-conn-id', connData.id);
            dot1.setAttribute('data-end', 'from');
        }
        g.appendChild(dot1);

        const dot2 = this._getOwnerDocument().createElementNS('http://www.w3.org/2000/svg', 'circle');
        dot2.setAttribute('cx', x2);
        dot2.setAttribute('cy', y2);
        dot2.setAttribute('r', '4');
        dot2.setAttribute('fill', (!connData.arrow || isTemp) ? color : 'transparent');
        if (canEdit && !isTemp) {
            dot2.setAttribute('class', 'conn-endpoint-svg');
            dot2.setAttribute('data-conn-id', connData.id);
            dot2.setAttribute('data-end', 'to');
        }
        g.appendChild(dot2);

        this.svgLayer.appendChild(g);

        const isBranch = (this.mapData.connections || []).some(x => x.id === connData.from || x.id === connData.to);
        const hasConnNotes = Boolean(connData.hasNotes) || (Array.isArray(connData.notes) && connData.notes.length > 0);
        const shouldHideHTML = isBranch && !connData.text && !hasConnNotes;

        if (!isTemp && !shouldHideHTML) {
            let handleHtml = '';
            const gmHiddenClass = (isGM && !isPersonal && (connData.hidden || isConnFullyHidden)) ? 'gm-hidden-item' : '';
            if (canEdit) {
                const visToggle = (isGM && !isPersonal)
                    ? `<div class="conn-part-btn conn-vis-toggle ${connData.hidden ? 'active' : ''}" data-id="${connData.id}"><i class="fas ${connData.hidden ? 'fa-eye-slash' : 'fa-eye'}"></i></div>`
                    : '';
                handleHtml = `<div class="connection-handle gm-handle ${gmHiddenClass}" data-id="${connData.id}" style="left:${posx}px;top:${posy}px;">
                    <div class="conn-inner">
                        <div class="conn-top-row"><div class="conn-part-text conn-settings-btn">${connData.text ? foundry.utils.escapeHTML(connData.text) : '<i class="fas fa-link"></i>'}</div></div>
                        <div class="conn-bottom-row">
                            ${visToggle}
                            <div class="conn-part-btn conn-lock-toggle ${connData.pinned ? 'active' : ''}" data-id="${connData.id}"><i class="fas fa-thumbtack"></i></div>
                            <div class="conn-part-btn conn-move-handle ${connData.pinned ? '' : 'disabled'}" data-id="${connData.id}"><i class="fas fa-arrows-alt"></i></div>
                        </div>
                    </div>${hasConnNotes ? `<div class="connection-notes-wrapper">${this._renderNotesHTML(connData)}</div>` : ''}</div>`;
            } else if (connData.text) {
                handleHtml = `<div class="connection-handle player-handle" data-id="${connData.id}" style="left:${posx}px;top:${posy}px;"><div class="conn-inner"><div class="conn-top-row"><div class="conn-part-text">${foundry.utils.escapeHTML(connData.text)}</div></div></div>${hasConnNotes ? `<div class="connection-notes-wrapper">${this._renderNotesHTML(connData)}</div>` : ''}</div>`;
            } else {
                handleHtml = `<div class="connection-handle player-handle empty-handle" data-id="${connData.id}" style="left:${posx}px;top:${posy}px;"><div class="conn-inner"></div>${hasConnNotes ? `<div class="connection-notes-wrapper">${this._renderNotesHTML(connData)}</div>` : ''}</div>`;
            }
            this.connectionLayer.append($(handleHtml));
        }

        return g;
    }

    _onPortMouseDown(e) {
        if (e.button !== 0 || !this._canEditCurrentMap()) return;
        e.stopPropagation();
        e.preventDefault();
        const nodeId = $(e.currentTarget).closest('.mindmap-node').data('id');
        if (!nodeId) return;
        this.connectingSource = nodeId;
        this.portDragStart = { x: e.clientX, y: e.clientY };
        this.tempLine = null;
        this.container.addClass('show-anchors');
    }

    async _completeConnection(fromId, toId) {
        this._cancelClickConnect();
        if (!fromId || !toId || fromId === toId) return;
        await submitMapOperation(this.mapId, {
            action: 'add_connection',
            connection: {
                id: foundry.utils.randomID(),
                from: fromId,
                to: toId,
                color: '#aaaaaa',
                text: '',
                style: this.defaultLineStyle,
                strokeType: 'solid',
                arrow: false,
                hidden: false
            }
        });
    }

    _onNodeMouseDown(e) {
        this._bindGlobalWindowListeners();
        const el = $(e.currentTarget);
        const id = el.data('id');

        if (this.clickConnectSource) {
            e.stopPropagation();
            if (id !== this.clickConnectSource) {
                this._completeConnection(this.clickConnectSource, id);
            } else {
                this._cancelClickConnect();
            }
            return;
        }

        if (!this._canEditCurrentMap()) {
            if (e.button === 2) {
                this.rmbStartNode = id;
                this.rmbStartPos = { x: e.clientX, y: e.clientY };
            }
            return;
        }

        e.stopPropagation();
        const node = (this.mapData?.nodes || []).find(n => n.id === id);
        if ($(e.target).closest('.node-control-btn, .entity-notes, .node-port').length) return;
        if (e.target.tagName === 'IMG' && node?.uuid && game.user.isGM) return;

        this.isDraggingNode = false;
        if (e.button === 2) {
            this.rmbStartNode = id;
            this.rmbStartPos = { x: e.clientX, y: e.clientY };
            return this._onContainerMouseDown(e);
        }

        const pos = this._getCanvasCoords(e);
        if (e.shiftKey) {
            this.connectingSource = id;
            this.portDragStart = null;
            this.tempLine = null;
            this.container.addClass('show-anchors');
            return;
        }

        if (e.ctrlKey) {
            if (this.selectedNodeIds.has(id)) this.selectedNodeIds.delete(id);
            else this.selectedNodeIds.add(id);
        } else if (!this.selectedNodeIds.has(id)) {
            this.selectedNodeIds.clear();
            this.selectedNodeIds.add(id);
        }

        this._renderSelection();
        this.draggingNodes = new Set();
        this.dragOffsets = {};
        for (const nodeId of this.selectedNodeIds) {
            const n = (this.mapData.nodes || []).find(x => x.id === nodeId);
            if (n) {
                this.draggingNodes.add(nodeId);
                this.dragOffsets[nodeId] = { x: pos.x - n.x, y: pos.y - n.y };
            }
        }
    }

    _onConnectionMouseDown(e) {
        if (!this._canEditCurrentMap()) return;
        const connId = $(e.currentTarget).data('id');
        if (this.clickConnectSource && connId !== this.clickConnectSource) {
            e.stopPropagation();
            this._completeConnection(this.clickConnectSource, connId);
            return;
        }
        if (e.shiftKey) {
            e.stopPropagation();
            e.preventDefault();
            this.connectingSource = connId;
            this.portDragStart = null;
            this.tempLine = null;
            this.container.addClass('show-anchors');
        }
    }

    _onCommentLinkClick(e) {
        e.preventDefault();
        e.stopPropagation();
        const uuid = $(e.currentTarget).data('uuid');
        if (uuid) {
            fromUuid(uuid).then(doc => {
                if (!doc) return;
                if (doc.documentName === 'Scene') doc.view();
                else if (doc.sheet) doc.sheet.render(true, { editable: false });
            });
        }
    }

    async _onGroupVisibilityToggle(e) {
        e.preventDefault();
        e.stopPropagation();
        if (!game.user.isGM || this._isPersonalMap()) return;
        const groupId = $(e.currentTarget).closest('.mindmap-group').data('id');
        const group = (this.mapData.groups || []).find(g => g.id === groupId);
        if (group) {
            await submitMapOperation(this.mapId, {
                action: 'update_group',
                id: groupId,
                patch: { hidden: !group.hidden }
            });
        }
    }

    async _onGroupLockToggle(e) {
        e.preventDefault();
        e.stopPropagation();
        if (!game.user.isGM && !this._isPersonalMap()) return;
        const groupId = $(e.currentTarget).closest('.mindmap-group').data('id');
        const group = (this.mapData.groups || []).find(g => g.id === groupId);
        if (group) {
            await submitMapOperation(this.mapId, {
                action: 'update_group',
                id: groupId,
                patch: { locked: !group.locked }
            });
        }
    }

    _onGroupHandleMouseDown(e) {
        if ($(e.target).closest('.group-btn').length) return;
        e.stopPropagation();
        const groupId = $(e.currentTarget).closest('.mindmap-group').data('id');
        const group = (this.mapData?.groups || []).find(g => g.id === groupId);
        if (!group || !this._canEditCurrentMap()) return;
        if (group.locked) return;

        this.draggingGroup = group;
        this.groupDragStart = this._getCanvasCoords(e);
        this.draggingGroupNodes = [];
        for (const node of (this.mapData.nodes || [])) {
            if (!game.user.isGM && !this._isPersonalMap() && node.hidden) continue;
            const cx = node.x + (node.width || 160) / 2;
            const cy = node.y + (node.height || 50) / 2;
            if (cx >= group.x && cx <= group.x + group.width && cy >= group.y && cy <= group.y + group.height) {
                this.draggingGroupNodes.push(node);
            }
        }
    }

    _onGroupResizeMouseDown(e) {
        e.stopPropagation();
        const groupId = $(e.currentTarget).closest('.mindmap-group').data('id');
        const group = (this.mapData?.groups || []).find(g => g.id === groupId);
        if (!group || !this._canEditCurrentMap() || group.locked) return;
        this.resizingGroup = group;
        const coords = this._getCanvasCoords(e);
        this.groupResizeStart = { w: group.width, h: group.height, x: coords.x, y: coords.y };
    }

    _onNodeResizeMouseDown(e) {
        e.stopPropagation();
        const nodeEl = $(e.currentTarget).closest('.mindmap-node');
        if (!nodeEl.length) return;
        const node = (this.mapData?.nodes || []).find(n => n.id === nodeEl.data('id'));
        if (!node || !this._canEditCurrentMap()) return;
        this.resizingNode = node;
        const coords = this._getCanvasCoords(e);
        this.nodeResizeStart = { w: nodeEl.outerWidth(), h: nodeEl.outerHeight(), x: coords.x, y: coords.y };
    }

    _onMouseMove(e) {
        if (!this.container?.length) return;
        if (this.isPanning) {
            this.pan.x += e.movementX;
            this.pan.y += e.movementY;
            this._updateTransform();
            return;
        }

        const pos = this._getCanvasCoords(e);

        if (this.isSelecting) {
            const cur = this._getScreenCoords(e);
            const w = cur.x - this.selectionStart.x;
            const h = cur.y - this.selectionStart.y;
            this.selectionRect = {
                x: w < 0 ? cur.x : this.selectionStart.x,
                y: h < 0 ? cur.y : this.selectionStart.y,
                w: Math.abs(w),
                h: Math.abs(h)
            };
            this.lasso.css({ left: this.selectionRect.x, top: this.selectionRect.y, width: this.selectionRect.w, height: this.selectionRect.h });
            return;
        }

        if (this.draggingNodes.size > 0) {
            this.isDraggingNode = true;
            for (const nodeId of this.draggingNodes) {
                const n = (this.mapData.nodes || []).find(x => x.id === nodeId);
                const offset = this.dragOffsets[nodeId];
                if (n && offset) {
                    n.x = pos.x - offset.x;
                    n.y = pos.y - offset.y;
                    this.nodesLayer.find(`[data-id="${nodeId}"]`).css({ left: n.x, top: n.y });
                }
            }
            this._rerenderLinesOnly();
        }

        if (this.draggingGroup) {
            const dx = pos.x - this.groupDragStart.x;
            const dy = pos.y - this.groupDragStart.y;
            this.draggingGroup.x += dx;
            this.draggingGroup.y += dy;
            this.groupDragStart = pos;
            this.groupsLayer.find(`[data-id="${this.draggingGroup.id}"]`).css({ left: this.draggingGroup.x, top: this.draggingGroup.y });
            for (const node of this.draggingGroupNodes) {
                node.x += dx;
                node.y += dy;
                this.nodesLayer.find(`[data-id="${node.id}"]`).css({ left: node.x, top: node.y });
            }
            if (this.draggingGroupNodes.length > 0) this._rerenderLinesOnly();
        }

        if (this.resizingGroup) {
            this.resizingGroup.width = Math.max(50, this.groupResizeStart.w + (pos.x - this.groupResizeStart.x));
            this.resizingGroup.height = Math.max(50, this.groupResizeStart.h + (pos.y - this.groupResizeStart.y));
            this.groupsLayer.find(`[data-id="${this.resizingGroup.id}"]`).css({ width: this.resizingGroup.width, height: this.resizingGroup.height });
        }

        if (this.resizingNode) {
            this.resizingNode.width = Math.max(50, this.nodeResizeStart.w + (pos.x - this.nodeResizeStart.x));
            this.resizingNode.height = Math.max(30, this.nodeResizeStart.h + (pos.y - this.nodeResizeStart.y));
            this.nodesLayer.find(`[data-id="${this.resizingNode.id}"]`).css({ width: this.resizingNode.width, height: this.resizingNode.height });
            this._rerenderLinesOnly();
        }

        if (this.draggingConnection) {
            const c = (this.mapData.connections || []).find(x => x.id === this.draggingConnection);
            if (c) {
                c.cx = pos.x;
                c.cy = pos.y;
                c.pinned = true;
                this._rerenderLinesOnly();
            }
        }

        if (this.connectingSource) {
            if (this.tempLine) this.tempLine.remove();
            this.tempLine = this._drawConnection(
                this._getEntityBounds(this.connectingSource),
                { x: pos.x, y: pos.y, w: 0, h: 0 },
                { color: '#ff6400', style: this.defaultLineStyle },
                true
            );
        }
    }

    async _onMouseUp(e) {
        if (e.button === 2 && this.rmbStartNode) {
            if (Math.hypot(e.clientX - this.rmbStartPos.x, e.clientY - this.rmbStartPos.y) < 5) {
                await this._openNodeDocument(this.rmbStartNode);
            }
            this.rmbStartNode = null;
        }

        if (this.isPanning) {
            this.isPanning = false;
            this.container.removeClass('panning');
        }

        if (this.isSelecting) {
            this.isSelecting = false;
            this.lasso.hide();
            this._finalizeSelection();
        }

        if (this.draggingNodes.size > 0) {
            const movedIds = Array.from(this.draggingNodes);
            this.draggingNodes.clear();
            if (this.isDraggingNode) {
                const moves = movedIds.map(id => {
                    const n = (this.mapData.nodes || []).find(x => x.id === id);
                    return n ? { id, x: n.x, y: n.y } : null;
                }).filter(Boolean);
                this.isDraggingNode = false;
                if (moves.length > 0) {
                    await submitMapOperation(this.mapId, { action: 'move_nodes', moves });
                }
            }
            this.isDraggingNode = false;
        }

        if (this.draggingGroup) {
            const grp = this.draggingGroup;
            const nodeIds = this.draggingGroupNodes.map(n => n.id);
            this.draggingGroup = null;
            this.draggingGroupNodes = [];
            await submitMapOperation(this.mapId, {
                action: 'move_group',
                id: grp.id,
                x: grp.x,
                y: grp.y,
                nodeIds
            });
        }

        if (this.resizingGroup) {
            const grp = this.resizingGroup;
            this.resizingGroup = null;
            await submitMapOperation(this.mapId, {
                action: 'resize_group',
                id: grp.id,
                width: grp.width,
                height: grp.height
            });
        }

        if (this.resizingNode) {
            const node = this.resizingNode;
            this.resizingNode = null;
            await submitMapOperation(this.mapId, {
                action: 'resize_node',
                id: node.id,
                width: node.width,
                height: node.height
            });
        }

        if (this.draggingConnection) {
            const connId = this.draggingConnection;
            this.draggingConnection = null;
            const c = (this.mapData.connections || []).find(x => x.id === connId);
            if (c) {
                await submitMapOperation(this.mapId, {
                    action: 'update_connection',
                    id: connId,
                    patch: { cx: c.cx, cy: c.cy, pinned: true }
                });
            }
        }

        if (this.connectingSource) {
            const sourceId = this.connectingSource;
            const dragOrigin = this.portDragStart;
            const reconnecting = this.reconnecting;
            this.connectingSource = null;
            this.portDragStart = null;
            this.reconnecting = null;
            if (this.tempLine) {
                this.tempLine.remove();
                this.tempLine = null;
            }

            // Short click on an edge port toggles click-to-connect mode
            if (dragOrigin && Math.hypot(e.clientX - dragOrigin.x, e.clientY - dragOrigin.y) < 6) {
                this.clickConnectSource = sourceId;
                this.container.addClass('show-anchors');
                this._getJQueryElement()?.find('#mm-connect-banner').addClass('active');
                return;
            }

            this.container.removeClass('show-anchors');
            const hit = $(this._getOwnerDocument().elementFromPoint(e.clientX, e.clientY));
            const targetNode = hit.closest('.mindmap-node');
            const targetConn = hit.closest('.connection-handle');
            const targetGroup = hit.closest('.mindmap-group');
            const targetPath = hit.closest('.connection-svg-path');

            const tid = targetNode.length ? targetNode.data('id')
                : targetConn.length ? targetConn.data('id')
                : targetGroup.length ? targetGroup.data('id')
                : targetPath.length ? targetPath.attr('data-conn-id')
                : null;

            if (tid && tid !== sourceId) {
                if (reconnecting) {
                    const patch = reconnecting.end === 'to' ? { to: tid } : { from: tid };
                    await submitMapOperation(this.mapId, {
                        action: 'update_connection',
                        id: reconnecting.connId,
                        patch
                    });
                } else {
                    await this._completeConnection(sourceId, tid);
                }
            }
        }
    }

    async _openNodeDocument(nodeId) {
        const node = (this.mapData?.nodes || []).find(n => n.id === nodeId);
        if (!node || node.nodeType === 'text') return;
        if (node.type === 'map' && node.targetId) {
            if (MindMapData.canUserViewMap(node.targetId, game.user)) {
                this._switchMap(node.targetId);
            } else {
                const maps = MindMapData.getMaps();
                if (maps[node.targetId]?.hidden) ui.notifications?.warn(loc('SIMPLE_MINDMAP.MAP_HIDDEN_GM'));
                else ui.notifications?.warn(loc('SIMPLE_MINDMAP.NOTIFICATION_MAP_DELETED'));
            }
            return;
        }
        if (!node.uuid) return;
        try {
            const doc = await fromUuid(node.uuid);
            if (!doc) {
                ui.notifications?.warn(loc('SIMPLE_MINDMAP.NOTIFICATION_DOC_NOT_FOUND', { docName: node.name }));
                return;
            }
            if (doc.documentName === 'Macro') return doc.execute();
            if (doc.documentName === 'Scene') return doc.view();
            if (doc.sheet) doc.sheet.render(true, { editable: false });
        } catch (err) {
            console.error('[LAR-MindMap] Failed to open linked document:', err);
        }
    }

    _finalizeSelection() {
        const rect = this.selectionRect;
        if (rect.w < 2 && rect.h < 2) return;
        const nodes = this.container.find('.mindmap-node:not(.hidden)');
        const containerRect = this.container[0].getBoundingClientRect();
        const lassoAbs = {
            l: containerRect.left + rect.x,
            t: containerRect.top + rect.y,
            r: containerRect.left + rect.x + rect.w,
            b: containerRect.top + rect.y + rect.h
        };
        nodes.each((_i, el) => {
            const nr = el.getBoundingClientRect();
            if (!(nr.right < lassoAbs.l || nr.left > lassoAbs.r || nr.bottom < lassoAbs.t || nr.top > lassoAbs.b)) {
                this.selectedNodeIds.add($(el).data('id'));
            }
        });
        this._renderSelection();
    }

    _onGlobalMousedown(e) {
        const rootEl = this._getRootElement();
        if (rootEl && !rootEl.contains(e.target)) {
            if ($(e.target).closest('.dialog, .filepicker, .tox').length) return;
            if (this.selectedNodeIds.size > 0) {
                this.selectedNodeIds.clear();
                this._renderSelection();
            }
        }
    }

    _rerenderLinesOnly() {
        while (this.svgLayer.firstChild) this.svgLayer.removeChild(this.svgLayer.firstChild);
        this.connectionLayer.empty();
        this.svgLayer.appendChild(this._getOwnerDocument().createElementNS('http://www.w3.org/2000/svg', 'defs'));

        const isGM = game.user.isGM;
        const isPersonal = this._isPersonalMap();

        for (const c of (this.mapData?.connections || [])) {
            if (c.from === c.to) continue;
            const fromHidden = !isPersonal && ((this.mapData.nodes || []).some(n => n.id === c.from && n.hidden) || (this.mapData.groups || []).some(g => g.id === c.from && g.hidden));
            const toHidden = !isPersonal && ((this.mapData.nodes || []).some(n => n.id === c.to && n.hidden) || (this.mapData.groups || []).some(g => g.id === c.to && g.hidden));
            if (!isGM && !isPersonal && (c.hidden || fromHidden || toHidden)) continue;

            const hasFrom = (this.mapData.nodes || []).some(n => n.id === c.from) || (this.mapData.groups || []).some(g => g.id === c.from) || (this.mapData.connections || []).some(x => x.id === c.from);
            const hasTo = (this.mapData.nodes || []).some(n => n.id === c.to) || (this.mapData.groups || []).some(g => g.id === c.to) || (this.mapData.connections || []).some(x => x.id === c.to);
            if (hasFrom && hasTo) {
                const g = this._drawConnection(this._getEntityBounds(c.from), this._getEntityBounds(c.to), c, false, !isPersonal && (c.hidden || fromHidden || toHidden));
                if (isGM && !isPersonal && (c.hidden || fromHidden || toHidden)) g.classList.add('gm-hidden-item');
            }
        }
    }

    async _onKeyDown(e) {
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
        if (e.key === 'Escape' && this.clickConnectSource) {
            this._cancelClickConnect();
            return;
        }
        if (e.key === 'Delete' && this._canEditCurrentMap() && this.isHovered && this.selectedNodeIds.size > 0) {
            const ids = Array.from(this.selectedNodeIds);
            this.selectedNodeIds.clear();
            this._renderSelection();
            await submitMapOperation(this.mapId, { action: 'delete_nodes', ids });
        }
    }

    _onConnectionDblClick(e, target) {
        e.stopPropagation();
        e.preventDefault();
        if (!this._canEditCurrentMap()) return;
        const connId = target.data('id');
        const connection = (this.mapData?.connections || []).find(c => c.id === connId);
        if (!connection) return;
        const isGM = game.user.isGM && !this._isPersonalMap();

        new BaseDialog({
            title: loc('SIMPLE_MINDMAP.DIALOG_CONN_EDIT_TITLE'),
            content: `<div class="mm-dialog-content">
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_TEXT'))}</label><input type="text" id="conn-text" value="${foundry.utils.escapeHTML(connection.text || '')}" placeholder="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.PLACEHOLDER_CAPTION'))}"></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_COLOR'))}</label><input type="color" id="conn-color" value="${foundry.utils.escapeHTML(connection.color || '#aaaaaa')}" style="height:30px;padding:0;"></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_SHAPE'))}</label><select id="conn-style">
                    <option value="curve" ${connection.style === 'curve' ? 'selected' : ''}>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LINE_STYLE_CURVE'))}</option>
                    <option value="straight" ${connection.style === 'straight' ? 'selected' : ''}>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LINE_STYLE_STRAIGHT'))}</option>
                    <option value="orthogonal" ${connection.style === 'orthogonal' ? 'selected' : ''}>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LINE_STYLE_ORTHOGONAL'))}</option>
                </select></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_TYPE'))}</label><select id="conn-stroke">
                    <option value="solid" ${connection.strokeType === 'solid' ? 'selected' : ''}>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_SOLID'))}</option>
                    <option value="dashed" ${connection.strokeType === 'dashed' ? 'selected' : ''}>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_DASHED'))}</option>
                    <option value="dotted" ${connection.strokeType === 'dotted' ? 'selected' : ''}>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_DOTTED'))}</option>
                </select></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_ARROW'))}</label><input type="checkbox" id="conn-arrow" ${connection.arrow ? 'checked' : ''}></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_PINNED'))}</label><input type="checkbox" id="conn-pinned" ${connection.pinned ? 'checked' : ''}></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_ENABLE_NOTES'))}</label><input type="checkbox" id="conn-has-notes" ${connection.hasNotes ? 'checked' : ''}></div>
                ${isGM ? `<div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_HIDDEN'))}</label><input type="checkbox" id="conn-hidden" ${connection.hidden ? 'checked' : ''}></div>` : ''}
            </div>`,
            buttons: {
                save: {
                    label: loc('SIMPLE_MINDMAP.BUTTON_SAVE'),
                    icon: '<i class="fas fa-check"></i>',
                    callback: async (html) => {
                        const newPinned = html.find('#conn-pinned').is(':checked');
                        const patch = {
                            text: html.find('#conn-text').val(),
                            color: html.find('#conn-color').val(),
                            style: html.find('#conn-style').val(),
                            strokeType: html.find('#conn-stroke').val(),
                            arrow: html.find('#conn-arrow').is(':checked'),
                            hasNotes: html.find('#conn-has-notes').is(':checked'),
                            pinned: newPinned
                        };
                        if (newPinned && !connection.pinned) {
                            const handle = this.connectionLayer.find(`[data-id="${connId}"]`);
                            if (handle.length) {
                                patch.cx = parseFloat(handle.css('left'));
                                patch.cy = parseFloat(handle.css('top'));
                            }
                        }
                        if (isGM) patch.hidden = html.find('#conn-hidden').is(':checked');
                        await submitMapOperation(this.mapId, { action: 'update_connection', id: connId, patch });
                    }
                },
                delete: {
                    label: loc('SIMPLE_MINDMAP.BUTTON_DELETE'),
                    icon: '<i class="fas fa-trash"></i>',
                    callback: async () => {
                        await submitMapOperation(this.mapId, { action: 'delete_connection', id: connId });
                    }
                }
            },
            default: 'save'
        }).render(true);
    }

    _onNodeDblClick(e, target) {
        e.stopPropagation();
        e.preventDefault();
        if (!this._canEditCurrentMap()) return;
        const nodeId = target.data('id');
        const node = (this.mapData?.nodes || []).find(n => n.id === nodeId);
        if (!node) return;
        if (node.nodeType === 'text') return this._onTextNodeDblClick(e, target);

        const isGM = game.user.isGM && !this._isPersonalMap();
        new BaseDialog({
            title: loc('SIMPLE_MINDMAP.DIALOG_NODE_EDIT_TITLE'),
            content: `<div class="mm-dialog-content">
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_NAME'))}</label><input type="text" id="node-name" value="${foundry.utils.escapeHTML(node.name)}"></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_BG_COLOR'))}</label><div style="display:flex;flex:1;gap:5px;align-items:center;">
                    <input type="color" id="node-bg" value="${foundry.utils.escapeHTML(node.backgroundColor || '#2b2b2b')}" style="flex:1;">
                    <label style="flex:0 0 auto;display:flex;align-items:center;gap:3px;font-weight:normal;font-size:12px;"><input type="checkbox" id="node-bg-default" ${!node.backgroundColor ? 'checked' : ''}> ${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_DEFAULT'))}</label>
                </div></div>
                <div class="mm-dialog-row" style="align-items:flex-start;"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_COMMENT'))}</label><textarea id="node-comment" rows="3" style="resize:vertical;">${foundry.utils.escapeHTML(node.comment || '')}</textarea></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_TOOLTIP'))}</label><input type="checkbox" id="node-tooltip" ${node.showTooltip ? 'checked' : ''}></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_ENABLE_NOTES'))}</label><input type="checkbox" id="node-has-notes" ${node.hasNotes ? 'checked' : ''}></div>
                ${isGM ? `
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_HIDDEN'))}</label><input type="checkbox" id="node-hidden" ${node.hidden ? 'checked' : ''}></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_UUID_LINK'))}</label><input type="text" id="node-link" value="${foundry.utils.escapeHTML(node.commentLink || '')}" placeholder="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.PLACEHOLDER_UUID'))}"><input type="hidden" id="node-link-name" value="${foundry.utils.escapeHTML(node.commentLinkName || '')}"></div>
                <div class="drop-zone" id="drop-zone-link">${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.DROP_ZONE_LINK'))}</div>
                ` : ''}
            </div>`,
            buttons: {
                save: {
                    label: loc('SIMPLE_MINDMAP.BUTTON_SAVE'),
                    icon: '<i class="fas fa-check"></i>',
                    callback: async (html) => {
                        const patch = {
                            name: html.find('#node-name').val(),
                            backgroundColor: html.find('#node-bg-default').is(':checked') ? '' : html.find('#node-bg').val(),
                            comment: html.find('#node-comment').val(),
                            showTooltip: html.find('#node-tooltip').is(':checked'),
                            hasNotes: html.find('#node-has-notes').is(':checked')
                        };
                        if (isGM) {
                            patch.hidden = html.find('#node-hidden').is(':checked');
                            patch.commentLink = html.find('#node-link').val();
                            patch.commentLinkName = html.find('#node-link-name').val();
                        }
                        await submitMapOperation(this.mapId, { action: 'update_node', id: nodeId, patch });
                    }
                },
                delete: {
                    label: loc('SIMPLE_MINDMAP.BUTTON_DELETE'),
                    icon: '<i class="fas fa-trash"></i>',
                    callback: async () => {
                        await submitMapOperation(this.mapId, { action: 'delete_nodes', ids: [nodeId] });
                    }
                }
            },
            default: 'save',
            render: (html) => {
                const dz = html.find('#drop-zone-link')[0];
                if (!dz) return;
                dz.addEventListener('dragenter', () => dz.classList.add('drag-hover'));
                dz.addEventListener('dragleave', () => dz.classList.remove('drag-hover'));
                dz.addEventListener('dragover', (ev) => ev.preventDefault());
                dz.addEventListener('drop', async (ev) => {
                    ev.preventDefault();
                    dz.classList.remove('drag-hover');
                    try {
                        const data = JSON.parse(ev.dataTransfer.getData('text/plain'));
                        if (data.uuid) {
                            html.find('#node-link').val(data.uuid);
                            const doc = await fromUuid(data.uuid);
                            if (doc) {
                                dz.innerText = doc.name;
                                html.find('#node-link-name').val(doc.name);
                            }
                        }
                    } catch (_) {}
                });
            }
        }).render(true);
    }

    _onTextNodeDblClick(_e, target) {
        if (!this._canEditCurrentMap()) return;
        const nodeId = target.data('id');
        const node = (this.mapData?.nodes || []).find(n => n.id === nodeId);
        if (!node) return;
        const style = node.style || { fontSize: 16, fontFamily: 'Signika', color: '#ffffff' };
        const bgColor = node.backgroundColor || 'transparent';
        const isGM = game.user.isGM && !this._isPersonalMap();

        new BaseDialog({
            title: loc('SIMPLE_MINDMAP.DIALOG_TEXT_EDIT_TITLE'),
            content: `<div class="mm-dialog-content">
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_TEXT'))}</label><input type="text" id="text-content" value="${foundry.utils.escapeHTML(node.name)}"></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_FONT_SIZE'))}</label><input type="number" id="text-size" value="${style.fontSize}"></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_TEXT_COLOR'))}</label><input type="color" id="text-color" value="${foundry.utils.escapeHTML(style.color)}"></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_BG_COLOR'))}</label><div style="display:flex;flex:1;gap:5px;align-items:center;">
                    <input type="color" id="text-bg-color" value="${bgColor === 'transparent' ? '#000000' : foundry.utils.escapeHTML(bgColor)}" style="flex:1;">
                    <label style="flex:0 0 auto;display:flex;align-items:center;gap:3px;"><input type="checkbox" id="text-bg-transparent" ${bgColor === 'transparent' ? 'checked' : ''}> ${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_TRANSPARENT'))}</label>
                </div></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_FONT'))}</label><select id="text-font">
                    <option value="Signika" ${style.fontFamily === 'Signika' ? 'selected' : ''}>Signika</option>
                    <option value="Arial" ${style.fontFamily === 'Arial' ? 'selected' : ''}>Arial</option>
                    <option value="Courier New" ${style.fontFamily === 'Courier New' ? 'selected' : ''}>Courier New</option>
                    <option value="Times New Roman" ${style.fontFamily === 'Times New Roman' ? 'selected' : ''}>Times New Roman</option>
                    <option value="Modesto Condensed" ${style.fontFamily === 'Modesto Condensed' ? 'selected' : ''}>Modesto</option>
                </select></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_ENABLE_NOTES'))}</label><input type="checkbox" id="text-has-notes" ${node.hasNotes ? 'checked' : ''}></div>
                ${isGM ? `<div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_HIDDEN'))}</label><input type="checkbox" id="text-hidden" ${node.hidden ? 'checked' : ''}></div>` : ''}
            </div>`,
            buttons: {
                save: {
                    label: loc('SIMPLE_MINDMAP.BUTTON_SAVE'),
                    callback: async (html) => {
                        const patch = {
                            name: html.find('#text-content').val(),
                            style: {
                                fontSize: parseInt(html.find('#text-size').val(), 10) || 16,
                                color: html.find('#text-color').val(),
                                fontFamily: html.find('#text-font').val()
                            },
                            backgroundColor: html.find('#text-bg-transparent').is(':checked') ? 'transparent' : html.find('#text-bg-color').val(),
                            hasNotes: html.find('#text-has-notes').is(':checked')
                        };
                        if (isGM) patch.hidden = html.find('#text-hidden').is(':checked');
                        await submitMapOperation(this.mapId, { action: 'update_node', id: nodeId, patch });
                    }
                },
                delete: {
                    label: loc('SIMPLE_MINDMAP.BUTTON_DELETE'),
                    callback: async () => {
                        await submitMapOperation(this.mapId, { action: 'delete_nodes', ids: [nodeId] });
                    }
                }
            },
            default: 'save'
        }).render(true);
    }

    _onGroupDblClick(_e, target) {
        if (!this._canEditCurrentMap()) return;
        const groupId = target.closest('.mindmap-group').data('id');
        const group = (this.mapData?.groups || []).find(g => g.id === groupId);
        if (!group) return;
        const canLock = game.user.isGM || this._isPersonalMap();
        const isGM = game.user.isGM && !this._isPersonalMap();

        new BaseDialog({
            title: loc('SIMPLE_MINDMAP.DIALOG_GROUP_EDIT_TITLE'),
            content: `<div class="mm-dialog-content">
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_NAME'))}</label><input type="text" id="group-name" value="${foundry.utils.escapeHTML(group.name)}"></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_COLOR'))}</label><input type="color" id="group-color" value="${foundry.utils.escapeHTML(group.color || '#333333')}"></div>
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_OPACITY'))}</label><input type="number" id="group-alpha" value="${group.alpha ?? 0.5}" min="0" max="1" step="0.1"></div>
                ${isGM ? `<div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_BG_IMAGE'))}</label><div style="display:flex;flex:1;gap:5px;"><input type="text" id="group-bg-image" value="${foundry.utils.escapeHTML(group.bgImage || '')}"><button type="button" class="file-picker" data-target="group-bg-image" style="flex:0 0 30px;"><i class="fas fa-file-import fa-fw"></i></button></div></div>` : ''}
                ${canLock ? `<div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_LOCKED'))}</label><input type="checkbox" id="group-locked" ${group.locked ? 'checked' : ''}></div>` : ''}
                <div class="mm-dialog-row"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_ENABLE_NOTES'))}</label><input type="checkbox" id="group-has-notes" ${group.hasNotes ? 'checked' : ''}></div>
            </div>`,
            buttons: {
                save: {
                    label: loc('SIMPLE_MINDMAP.BUTTON_SAVE'),
                    callback: async (html) => {
                        const patch = {
                            name: html.find('#group-name').val(),
                            color: html.find('#group-color').val(),
                            alpha: parseFloat(html.find('#group-alpha').val()),
                            hasNotes: html.find('#group-has-notes').is(':checked')
                        };
                        if (canLock) patch.locked = html.find('#group-locked').is(':checked');
                        if (isGM) patch.bgImage = html.find('#group-bg-image').val();
                        await submitMapOperation(this.mapId, { action: 'update_group', id: groupId, patch });
                    }
                },
                delete: {
                    label: loc('SIMPLE_MINDMAP.BUTTON_DELETE'),
                    callback: async () => {
                        await submitMapOperation(this.mapId, { action: 'delete_group', id: groupId });
                    }
                }
            },
            default: 'save',
            render: (html) => {
                html.find('.file-picker').on('click', (ev) => {
                    ev.preventDefault();
                    const targetId = $(ev.currentTarget).data('target');
                    openFilePicker({
                        type: 'image',
                        callback: (path) => { html.find(`#${targetId}`).val(path); }
                    });
                });
            }
        }).render(true);
    }

    async _onAddNote(e) {
        e.stopPropagation();
        if (!this._canEditCurrentMap()) return;
        const container = $(e.currentTarget).closest('.entity-notes');
        const entityId = container.data('id');
        const text = container.find('.new-note-input').val()?.trim();
        if (!text) return;
        const isGMNote = (game.user.isGM && !this._isPersonalMap() && container.find('.is-gm-note-cb').length)
            ? container.find('.is-gm-note-cb').is(':checked')
            : false;

        container.find('.new-note-input').val('');
        await submitMapOperation(this.mapId, {
            action: 'add_note',
            entityId,
            text,
            author: game.user.name,
            isGM: isGMNote
        });
    }

    async _onDeleteNote(e) {
        e.stopPropagation();
        if (!this._canEditCurrentMap()) return;
        const entityId = $(e.currentTarget).data('target');
        const noteId = $(e.currentTarget).data('note');
        await submitMapOperation(this.mapId, { action: 'delete_note', entityId, noteId });
    }

    async _onQuickVisToggle(e) {
        e.stopPropagation();
        if (!game.user.isGM || this._isPersonalMap()) return;
        const id = $(e.currentTarget).data('id');
        const node = (this.mapData.nodes || []).find(n => n.id === id);
        if (node) {
            await submitMapOperation(this.mapId, { action: 'update_node', id, patch: { hidden: !node.hidden } });
            return;
        }
        const conn = (this.mapData.connections || []).find(c => c.id === id);
        if (conn) {
            await submitMapOperation(this.mapId, { action: 'update_connection', id, patch: { hidden: !conn.hidden } });
        }
    }

    async _onConnLockToggle(e) {
        e.stopPropagation();
        if (!this._canEditCurrentMap()) return;
        const id = $(e.currentTarget).data('id');
        const conn = (this.mapData.connections || []).find(c => c.id === id);
        if (!conn) return;
        const nextPinned = !conn.pinned;
        const patch = { pinned: nextPinned };
        if (nextPinned) {
            const handle = this.connectionLayer.find(`[data-id="${id}"]`);
            if (handle.length) {
                patch.cx = parseFloat(handle.css('left'));
                patch.cy = parseFloat(handle.css('top'));
            }
        } else {
            patch.cx = undefined;
            patch.cy = undefined;
        }
        await submitMapOperation(this.mapId, { action: 'update_connection', id, patch });
    }
}
