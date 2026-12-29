// Module entry point for LAR - MindMap (id: simple-mindmap).

import {
    MODULE_ID,
    SETTING_KEY,
    LAST_MAP_KEY,
    REP_SETTING_KEY,
    CHARS_SETTING_KEY,
    PERSONAL_MAPS_FLAG,
    PATREON_URL,
    SETTING_ALLOW_PLAYER_EDIT,
    SETTING_REQUIRE_APPROVAL,
    SETTING_ALLOW_PERSONAL,
    SETTING_SHOW_REP,
    SETTING_NEUTRAL_RANGE,
    SETTING_THEME,
    SETTING_FONT,
    SETTING_RESET_BTN,
    loc
} from './constants.js';
import { MindMapData, parseMapRef, buildMapRef } from './data.js';
import {
    registerMindMapSocket,
    applyMapOperation,
    processPlayerOperationOnGM,
    resolveApprovalRequest,
    onMindMapExternalEvent
} from './socket.js';
import { createCharSettingsAppClass } from './reputation.js';
import { MindMapEditor, openEditors, refreshAllEditors, closeAllEditors, applyViewportToEditors } from './editor.js';

const MindMapCharSettingsApp = createCharSettingsAppClass(refreshAllEditors);

export async function startMindMap(preferredRef = null, { remoteTv = false } = {}) {
    let targetRef = preferredRef || MindMapData.getLastMapId();
    if (!targetRef || !MindMapData.canUserViewMap(targetRef, game.user)) {
        const catalog = MindMapData.getAccessibleMapsCatalog(game.user);
        const first = catalog.shared[0] || catalog.ownPersonal[0] || catalog.playerPersonal[0] || catalog.actorPersonal[0];
        targetRef = first ? first.ref : '';
    }

    const existing = Array.from(openEditors)[0];
    if (existing && existing.rendered) {
        existing.remoteTvMode = Boolean(remoteTv);
        existing.mapId = targetRef;
        existing._loadMapData();
        existing._applyDefaultView();
        await existing.render({ force: true });
        if (typeof existing.bringToFront === 'function') existing.bringToFront();
        else if (typeof existing.bringToTop === 'function') existing.bringToTop();
        if (remoteTv) {
            requestAnimationFrame(() => existing.fitView());
        }
    } else {
        const editor = new MindMapEditor(targetRef, { remoteTv: Boolean(remoteTv) });
        await editor.render({ force: true });
    }
}

function attachChatApprovalHandlers(message, htmlElement) {
    const root = htmlElement instanceof HTMLElement ? htmlElement : htmlElement?.[0];
    if (!root || !game.user?.isGM) return;

    const req = message?.getFlag?.(MODULE_ID, 'approvalRequest');
    if (!req || req.status !== 'pending') return;

    const buttons = root.querySelectorAll('.lar-mm-approval-btn[data-lar-mm-action]');
    buttons.forEach(btn => {
        if (btn.dataset.bound) return;
        btn.dataset.bound = '1';
        btn.addEventListener('click', async (ev) => {
            ev.preventDefault();
            const action = btn.dataset.larMmAction;
            buttons.forEach(b => { b.disabled = true; });
            await resolveApprovalRequest(message, action === 'approve');
        });
    });
}

function createFloatingButton() {
    if ($('#simple-mindmap-floating-btn').length > 0) return;

    const title = loc('SIMPLE_MINDMAP.TITLE');
    const btn = $(`<div id="simple-mindmap-floating-btn" title="${foundry.utils.escapeHTML(title)}" style="position:fixed;left:15px;top:85vh;width:46px;height:46px;background:rgba(30,30,30,0.85);border:2px solid #555;border-radius:10px;display:flex;align-items:center;justify-content:center;color:#ff6400;cursor:pointer;box-shadow:0 4px 15px rgba(0,0,0,0.6);z-index:100;font-size:22px;backdrop-filter:blur(4px);transition:transform 0.2s ease-in-out,border-color 0.2s,color 0.2s,background 0.2s;"><i class="fas fa-project-diagram"></i></div>`);

    const savedPosStr = localStorage.getItem('simple-mindmap-btn-pos');
    if (savedPosStr) {
        try {
            const savedPos = JSON.parse(savedPosStr);
            let left = parseInt(savedPos.left, 10);
            let top = parseInt(savedPos.top, 10);
            if (!Number.isFinite(left) || left < 0) left = 15;
            if (!Number.isFinite(top) || top < 0) top = 15;
            if (left > window.innerWidth - 50) left = window.innerWidth - 60;
            if (top > window.innerHeight - 50) top = window.innerHeight - 60;
            btn.css({ left: `${left}px`, top: `${top}px`, bottom: 'auto' });
        } catch (_) {}
    }

    btn.hover(
        function () {
            if (!$(this).hasClass('dragging')) {
                $(this).css({ transform: 'scale(1.1) translateY(-2px)', borderColor: '#ff6400', color: '#fff', background: 'rgba(50,50,50,0.95)' });
            }
        },
        function () {
            if (!$(this).hasClass('dragging')) {
                $(this).css({ transform: 'scale(1) translateY(0)', borderColor: '#555', color: '#ff6400', background: 'rgba(30,30,30,0.85)' });
            }
        }
    );

    let isDragging = false;
    let dragThresholdMet = false;
    let startX = 0;
    let startY = 0;
    let initialLeft = 0;
    let initialTop = 0;

    btn.on('mousedown', (e) => {
        if (e.button !== 0) return;
        isDragging = true;
        dragThresholdMet = false;
        startX = e.clientX;
        startY = e.clientY;
        const pos = btn.position();
        initialLeft = pos.left;
        initialTop = pos.top;

        const onMouseMove = (ev) => {
            if (!isDragging) return;
            if (Math.abs(ev.clientX - startX) > 3 || Math.abs(ev.clientY - startY) > 3) {
                dragThresholdMet = true;
                btn.addClass('dragging').css({
                    left: initialLeft + (ev.clientX - startX),
                    top: initialTop + (ev.clientY - startY),
                    bottom: 'auto',
                    cursor: 'grabbing',
                    transform: 'scale(1) translateY(0)'
                });
            }
        };

        const onMouseUp = () => {
            isDragging = false;
            $(document).off('mousemove', onMouseMove);
            $(document).off('mouseup', onMouseUp);
            btn.removeClass('dragging').css('cursor', 'pointer');
            if (dragThresholdMet) {
                localStorage.setItem('simple-mindmap-btn-pos', JSON.stringify({ left: btn.css('left'), top: btn.css('top') }));
            }
        };

        $(document).on('mousemove', onMouseMove);
        $(document).on('mouseup', onMouseUp);
    });

    btn.on('click', (e) => {
        if (dragThresholdMet) {
            e.preventDefault();
            e.stopPropagation();
            dragThresholdMet = false;
            return;
        }
        startMindMap();
    });

    $('body').append(btn);
}

function ensureMindMapStylesheet() {
    const relPath = `modules/${MODULE_ID}/styles/mindmap.css`;
    const alreadyLinked = Array.from(document.querySelectorAll('link[rel="stylesheet"]'))
        .some(link => (link.getAttribute('href') || '').includes(`${MODULE_ID}/styles/mindmap.css`));
    if (alreadyLinked || document.getElementById('lar-mindmap-stylesheet')) return;

    const link = document.createElement('link');
    link.id = 'lar-mindmap-stylesheet';
    link.rel = 'stylesheet';
    link.href = typeof foundry?.utils?.getRoute === 'function'
        ? foundry.utils.getRoute(relPath)
        : relPath;
    document.head.appendChild(link);
}

Hooks.once('init', () => {
    ensureMindMapStylesheet();
    game.settings.register(MODULE_ID, SETTING_KEY, {
        name: 'MindMap Data',
        scope: 'world',
        config: false,
        type: Object,
        default: {},
        onChange: () => refreshAllEditors({ reloadData: true })
    });

    game.settings.register(MODULE_ID, LAST_MAP_KEY, {
        name: 'Last Map',
        scope: 'client',
        config: false,
        type: String,
        default: ''
    });

    game.settings.register(MODULE_ID, REP_SETTING_KEY, {
        name: 'Reputation Data',
        scope: 'world',
        config: false,
        type: Object,
        default: { folders: [], elements: [] },
        onChange: () => refreshAllEditors({ reloadData: false })
    });

    game.settings.register(MODULE_ID, CHARS_SETTING_KEY, {
        name: 'Reputation Chars',
        scope: 'world',
        config: false,
        type: Array,
        default: [],
        onChange: () => refreshAllEditors({ reloadData: false })
    });

    game.settings.register(MODULE_ID, SETTING_ALLOW_PLAYER_EDIT, {
        name: 'SIMPLE_MINDMAP.SETTINGS.ALLOW_PLAYER_EDIT_NAME',
        hint: 'SIMPLE_MINDMAP.SETTINGS.ALLOW_PLAYER_EDIT_HINT',
        scope: 'world',
        config: true,
        type: Boolean,
        default: true,
        onChange: () => refreshAllEditors({ reloadData: false })
    });

    game.settings.register(MODULE_ID, SETTING_REQUIRE_APPROVAL, {
        name: 'SIMPLE_MINDMAP.SETTINGS.REQUIRE_APPROVAL_NAME',
        hint: 'SIMPLE_MINDMAP.SETTINGS.REQUIRE_APPROVAL_HINT',
        scope: 'world',
        config: true,
        type: Boolean,
        default: true
    });

    game.settings.register(MODULE_ID, SETTING_ALLOW_PERSONAL, {
        name: 'SIMPLE_MINDMAP.SETTINGS.ALLOW_PERSONAL_NAME',
        hint: 'SIMPLE_MINDMAP.SETTINGS.ALLOW_PERSONAL_HINT',
        scope: 'world',
        config: true,
        type: Boolean,
        default: true,
        onChange: () => refreshAllEditors({ reloadData: false })
    });

    game.settings.registerMenu(MODULE_ID, 'charSettingsMenu', {
        name: 'SIMPLE_MINDMAP.CHAR_SETTINGS_BTN',
        label: 'SIMPLE_MINDMAP.CHAR_SETTINGS_BTN',
        hint: 'SIMPLE_MINDMAP.CHAR_SETTINGS_HINT',
        icon: 'fas fa-users',
        type: MindMapCharSettingsApp,
        restricted: true
    });

    game.settings.register(MODULE_ID, SETTING_NEUTRAL_RANGE, {
        name: 'SIMPLE_MINDMAP.SETTINGS.NEUTRAL_RANGE_NAME',
        hint: 'SIMPLE_MINDMAP.SETTINGS.NEUTRAL_RANGE_HINT',
        scope: 'world',
        config: true,
        type: Number,
        default: 3,
        onChange: () => refreshAllEditors({ reloadData: false })
    });

    game.settings.register(MODULE_ID, SETTING_THEME, {
        name: 'SIMPLE_MINDMAP.SETTINGS.THEME_NAME',
        scope: 'client',
        config: true,
        type: String,
        choices: {
            dark: 'SIMPLE_MINDMAP.SETTINGS.THEME_DARK',
            light: 'SIMPLE_MINDMAP.SETTINGS.THEME_LIGHT'
        },
        default: 'dark',
        onChange: () => refreshAllEditors({ reloadData: false })
    });

    game.settings.register(MODULE_ID, SETTING_FONT, {
        name: 'SIMPLE_MINDMAP.SETTINGS.FONT_NAME',
        scope: 'client',
        config: true,
        type: String,
        choices: {
            Signika: 'Signika',
            Arial: 'Arial',
            'Courier New': 'Courier New',
            'Times New Roman': 'Times New Roman',
            'Modesto Condensed': 'Modesto Condensed'
        },
        default: 'Signika',
        onChange: () => refreshAllEditors({ reloadData: false })
    });

    game.settings.register(MODULE_ID, SETTING_SHOW_REP, {
        name: 'SIMPLE_MINDMAP.TOGGLE_NODE_REP',
        scope: 'client',
        config: false,
        type: Boolean,
        default: true
    });

    game.settings.register(MODULE_ID, SETTING_RESET_BTN, {
        name: 'SIMPLE_MINDMAP.SETTINGS.RESET_BTN_NAME',
        hint: 'SIMPLE_MINDMAP.SETTINGS.RESET_BTN_HINT',
        scope: 'client',
        config: true,
        type: Boolean,
        default: false,
        onChange: (val) => {
            if (!val) return;
            const w = (window.innerWidth / 2) - 23;
            const h = (window.innerHeight / 2) - 23;
            localStorage.setItem('simple-mindmap-btn-pos', JSON.stringify({ left: `${w}px`, top: `${h}px` }));
            const btn = $('#simple-mindmap-floating-btn');
            if (btn.length) btn.css({ left: `${w}px`, top: `${h}px`, bottom: 'auto' });
            setTimeout(() => game.settings.set(MODULE_ID, SETTING_RESET_BTN, false), 200);
        }
    });

    // Public globals kept compatible with existing macros
    window.SimpleMindMap = { open: startMindMap };
    window.LARMindMap = { open: startMindMap };
    window.SimpleMindMapManager = class { render() { startMindMap(); } };
});

Hooks.once('ready', () => {
    registerMindMapSocket();
    createFloatingButton();

    const mod = game.modules.get(MODULE_ID);
    if (mod) {
        mod.api = {
            open: startMindMap,
            closeAll: closeAllEditors,
            applyViewport: applyViewportToEditors,
            parseMapRef,
            buildMapRef,
            data: MindMapData,
            applyMapOperation,
            processPlayerOperationOnGM,
            onExternalEvent: onMindMapExternalEvent,
            refreshEditors: refreshAllEditors
        };
    }
});

Hooks.on('updateUser', (_user, changes) => {
    if (changes?.flags?.[MODULE_ID]?.[PERSONAL_MAPS_FLAG] !== undefined) {
        refreshAllEditors({ reloadData: true });
    }
});

Hooks.on('updateActor', (_actor, changes) => {
    if (changes?.flags?.[MODULE_ID]?.[PERSONAL_MAPS_FLAG] !== undefined) {
        refreshAllEditors({ reloadData: true });
    }
});

// Support both Foundry v13/v14 (renderChatMessageHTML) and v12 (renderChatMessage)
Hooks.on('renderChatMessageHTML', (message, html) => attachChatApprovalHandlers(message, html));
Hooks.on('renderChatMessage', (message, html) => attachChatApprovalHandlers(message, html));

Hooks.on('renderSettingsConfig', (_app, html) => {
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!root) return;

    const section = root.querySelector(`section[data-tab="${MODULE_ID}"], section[data-category="${MODULE_ID}"], [data-category-id="${MODULE_ID}"]`);
    if (!section || section.querySelector('.lar-patreon-banner')) return;

    const banner = document.createElement('div');
    banner.className = 'lar-patreon-banner';
    banner.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;margin:0 0 12px;border:1px solid rgba(212,168,79,0.45);border-radius:6px;background:rgba(20,22,30,0.65);';
    banner.innerHTML = `
        <div style="min-width:0;">
            <div style="font-weight:bold;color:#f0c050;font-size:13px;">${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.PATREON.TITLE'))}</div>
            <div style="font-size:11.5px;opacity:0.85;margin-top:2px;">${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.PATREON.DESC'))}</div>
        </div>
        <a href="${PATREON_URL}" target="_blank" rel="noopener noreferrer" style="flex-shrink:0;display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:5px;background:#d4a84f;color:#14151b;font-weight:bold;font-size:12px;text-decoration:none;">
            <i class="fa-brands fa-patreon"></i> ${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.PATREON.BTN'))}
        </a>
    `;

    const heading = section.querySelector('h2, h3, .module-header');
    if (heading) heading.insertAdjacentElement('afterend', banner);
    else section.prepend(banner);
});
