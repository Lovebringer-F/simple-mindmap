// Reputation calculations, character management dialog, and GM sidebar rendering.

import {
    MODULE_ID,
    SETTING_NEUTRAL_RANGE,
    BaseFormApplication,
    BaseDialog,
    loc
} from './constants.js';
import { MindMapData } from './data.js';

export function getElementCalculatedRep(element, chars) {
    let sum = 0;
    let activeCount = 0;

    for (const c of (chars || [])) {
        if (c.isActive !== false) {
            activeCount++;
            sum += (element.charReps && element.charReps[c.id]) ? element.charReps[c.id] : 0;
        }
    }

    const avg = (element.autoCalc && activeCount > 0) ? Math.round(sum / activeCount) : (element.rep || 0);
    return { sum, avg, activeCount };
}

export function getFolderCalculatedRep(folder, allFolders, allElements, chars) {
    let sum = 0;
    let count = 0;

    const calcRecursive = (targetFolderId) => {
        const els = allElements.filter(el => el.folderId === targetFolderId);
        for (const el of els) {
            sum += getElementCalculatedRep(el, chars).avg;
            count++;
        }
        const subs = allFolders.filter(f => f.parentId === targetFolderId);
        for (const sub of subs) calcRecursive(sub.id);
    };

    calcRecursive(folder.id);
    const val = (folder.isAveraged && count > 0) ? sum / count : sum;
    return { sum, count, val };
}

export function getCircleHTML(value, targetId, itemId) {
    let html = `<div class="rep-circles" data-target="${targetId}" data-item-id="${itemId}">`;
    const abs = Math.min(10, Math.abs(value));
    const colorClass = value > 0 ? 'green' : (value < 0 ? 'red' : '');
    for (let i = 0; i < 10; i++) {
        html += `<div class="rep-circle ${i < abs ? colorClass : ''}"></div>`;
    }
    html += '</div>';
    return html;
}

export function getRepStripClass(val) {
    const neutralRange = game.settings.get(MODULE_ID, SETTING_NEUTRAL_RANGE) ?? 3;
    if (val > neutralRange) return 'rep-strip-green';
    if (val < -neutralRange) return 'rep-strip-red';
    return 'rep-strip-yellow';
}

export function createCharSettingsAppClass(refreshAllEditors) {
    return class MindMapCharSettingsApp extends BaseFormApplication {
        static get defaultOptions() {
            return foundry.utils.mergeObject(super.defaultOptions, {
                id: 'mindmap-char-settings',
                title: loc('SIMPLE_MINDMAP.CHAR_SETTINGS_TITLE'),
                width: 450,
                height: 500,
                classes: ['mindmap-window']
            });
        }

        get template() { return ''; }

        async _renderInner() {
            const chars = MindMapData.getReputationChars();
            let rows = '';
            for (const c of chars) {
                const safeName = foundry.utils.escapeHTML(c.name || '');
                const safeColor = foundry.utils.escapeHTML(c.color || '#ffffff');
                rows += `
                    <div class="mm-dialog-row char-row" data-id="${c.id}" style="display:flex;gap:10px;margin-bottom:8px;align-items:center;">
                        <input type="color" value="${safeColor}" class="char-color" style="flex:0 0 35px;height:35px;padding:0;border:1px solid #555;border-radius:4px;cursor:pointer;">
                        <input type="text" value="${safeName}" class="char-name" style="flex:1;height:35px;background:rgba(0,0,0,0.1);border:1px solid #555;color:inherit;padding:0 8px;border-radius:4px;">
                        <button type="button" class="delete-char" style="flex:0 0 35px;height:35px;background:#f44336;border:none;border-radius:4px;color:#fff;cursor:pointer;"><i class="fas fa-trash"></i></button>
                    </div>
                `;
            }

            const html = $(`
                <div class="mm-char-settings-form" style="padding:15px;background:var(--mm-bg,#1a1c24);color:var(--mm-text,#eee);display:flex;flex-direction:column;height:100%;box-sizing:border-box;">
                    <p style="margin-top:0;margin-bottom:15px;font-size:13px;color:#888;flex:0 0 auto;">${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.CHAR_SETTINGS_HINT'))}</p>
                    <div id="char-settings-container" style="flex:1;overflow-y:auto;padding-right:5px;margin-bottom:10px;">${rows}</div>
                    <div style="flex:0 0 auto;">
                        <button type="button" id="add-char-btn" style="margin-bottom:10px;width:100%;height:35px;cursor:pointer;"><i class="fas fa-plus"></i> ${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.ADD_CHAR'))}</button>
                        <hr style="margin:0 0 10px 0;border-color:#555;">
                        <button type="button" id="save-chars-btn" style="width:100%;height:40px;cursor:pointer;"><i class="fas fa-save"></i> ${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.BUTTON_SAVE'))}</button>
                    </div>
                </div>
            `);

            html.find('#add-char-btn').on('click', (e) => {
                e.preventDefault();
                html.find('#char-settings-container').append(`
                    <div class="mm-dialog-row char-row" data-id="${foundry.utils.randomID()}" style="display:flex;gap:10px;margin-bottom:8px;align-items:center;">
                        <input type="color" value="#444444" class="char-color" style="flex:0 0 35px;height:35px;padding:0;border:1px solid #555;border-radius:4px;cursor:pointer;">
                        <input type="text" value="Character" class="char-name" style="flex:1;height:35px;background:rgba(0,0,0,0.1);border:1px solid #555;color:inherit;padding:0 8px;border-radius:4px;">
                        <button type="button" class="delete-char" style="flex:0 0 35px;height:35px;background:#f44336;border:none;border-radius:4px;color:#fff;cursor:pointer;"><i class="fas fa-trash"></i></button>
                    </div>
                `);
            });

            html.on('click', '.delete-char', (e) => {
                e.preventDefault();
                $(e.currentTarget).closest('.char-row').remove();
            });

            html.find('#save-chars-btn').on('click', async (e) => {
                e.preventDefault();
                await this._updateObject(e, null);
                this.close();
            });

            return html;
        }

        async _updateObject() {
            const html = this.element;
            const oldChars = MindMapData.getReputationChars();
            const newChars = [];
            html.find('.char-row').each((_i, el) => {
                const id = $(el).data('id');
                const old = oldChars.find(c => c.id === id);
                newChars.push({
                    id,
                    name: $(el).find('.char-name').val() || 'Unknown',
                    color: $(el).find('.char-color').val() || '#ffffff',
                    isActive: old && old.isActive !== undefined ? old.isActive : true
                });
            });
            await MindMapData.saveReputationChars(newChars);
            refreshAllEditors();
        }
    };
}

export function renderReputationSidebar(editor, html) {
    if (!html) return;
    const container = html.find('#rep-content-list');
    if (!container.length) return;
    container.empty();

    const repData = MindMapData.getReputationData();
    const chars = MindMapData.getReputationChars();
    const folders = repData.folders || [];
    const elements = repData.elements || [];
    const term = editor.repSearchTerm;

    const visibleFolders = new Set();
    const visibleElements = new Set();

    if (term) {
        for (const el of elements) {
            if ((el.name || '').toLowerCase().includes(term)) {
                visibleElements.add(el.id);
                let currF = folders.find(f => f.id === el.folderId);
                while (currF) {
                    visibleFolders.add(currF.id);
                    currF = folders.find(f => f.id === currF.parentId);
                }
            }
        }
        for (const f of folders) {
            if ((f.name || '').toLowerCase().includes(term)) {
                visibleFolders.add(f.id);
                let currF = folders.find(p => p.id === f.parentId);
                while (currF) {
                    visibleFolders.add(currF.id);
                    currF = folders.find(p => p.id === currF.parentId);
                }
            }
        }
    } else {
        for (const el of elements) visibleElements.add(el.id);
        for (const f of folders) visibleFolders.add(f.id);
    }

    const rootFolders = folders.filter(f => !f.parentId);
    for (const folder of rootFolders) {
        const folderHtml = buildFolderHTML(editor, folder, repData, chars, visibleFolders, visibleElements);
        if (folderHtml) container.append(folderHtml);
    }

    const rootElements = elements.filter(el => !el.folderId);
    for (const el of rootElements) {
        if (visibleElements.has(el.id)) {
            container.append(buildRepItemHTML(editor, el, chars));
        }
    }

    container.find('.rep-folder').each((_i, el) => {
        el.addEventListener('dragenter', (e) => { e.preventDefault(); e.stopPropagation(); $(el).addClass('drag-hover'); });
        el.addEventListener('dragleave', (e) => { e.preventDefault(); e.stopPropagation(); $(el).removeClass('drag-hover'); });
        el.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); });
        el.addEventListener('drop', (e) => handleRepDropFolder(editor, e, $(el).data('id'), html, $(el)));
    });
}

function buildFolderHTML(editor, folder, repData, chars, visibleFolders, visibleElements) {
    if (!visibleFolders.has(folder.id)) return '';

    const allFolders = repData.folders || [];
    const allElements = repData.elements || [];
    const childFolders = allFolders.filter(f => f.parentId === folder.id);
    const childElements = allElements.filter(el => el.folderId === folder.id);

    const calc = getFolderCalculatedRep(folder, allFolders, allElements, chars);
    const folderRepClass = getRepStripClass(calc.val);
    const folderColor = folder.color || '#555555';

    const folderHtml = $(`
        <div class="rep-folder ${folder.expanded ? 'expanded' : ''} ${folderRepClass}" data-id="${folder.id}">
            <div class="rep-folder-header" style="background:${folderColor}33;" draggable="true">
                <i class="fas fa-folder"></i>
                <span class="folder-name">${foundry.utils.escapeHTML(folder.name)}</span>
                <i class="fas fa-cog rep-folder-settings" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.FOLDER_SETTINGS'))}"></i>
            </div>
            <div class="rep-folder-content"></div>
        </div>
    `);

    const contentDiv = folderHtml.find('.rep-folder-content');
    for (const cf of childFolders) {
        const cfHtml = buildFolderHTML(editor, cf, repData, chars, visibleFolders, visibleElements);
        if (cfHtml) contentDiv.append(cfHtml);
    }
    for (const el of childElements) {
        if (visibleElements.has(el.id)) {
            contentDiv.append(buildRepItemHTML(editor, el, chars));
        }
    }

    return folderHtml;
}

function buildRepItemHTML(editor, element, chars) {
    let charsHtml = '';
    const charNotesObj = element.charNotes || {};

    for (const c of chars) {
        const val = (element.charReps && element.charReps[c.id]) ? element.charReps[c.id] : 0;
        const cNote = charNotesObj[c.id] || '';
        const isActive = c.isActive !== false;
        const noteKey = `${element.id}_${c.id}`;
        const isNotesExpanded = editor.expandedCharNotes.has(noteKey);

        charsHtml += `
            <div class="rep-char-block">
                <div class="rep-char-row">
                    <input type="checkbox" class="rep-char-cb" data-char-id="${c.id}" ${isActive ? 'checked' : ''} title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.CHAR_ACTIVE'))}">
                    <div class="rep-char-name">
                        <div class="rep-char-color" style="background:${foundry.utils.escapeHTML(c.color)};"></div>
                        ${foundry.utils.escapeHTML(c.name)}
                    </div>
                    ${getCircleHTML(val, c.id, element.id)}
                    <i class="fas ${isNotesExpanded ? 'fa-chevron-up' : 'fa-chevron-down'} rep-char-notes-toggle" data-key="${noteKey}" style="cursor:pointer;padding:2px 5px;color:var(--mm-text-muted);"></i>
                </div>
                <textarea class="rep-char-notes" data-char-id="${c.id}" placeholder="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.NOTE_PLACEHOLDER'))}" style="display:${isNotesExpanded ? 'block' : 'none'};">${foundry.utils.escapeHTML(cNote)}</textarea>
            </div>
        `;
    }

    const calc = getElementCalculatedRep(element, chars);
    const repClass = getRepStripClass(calc.avg);

    return $(`
        <div class="rep-item ${editor.expandedRepItems.has(element.id) ? 'expanded' : ''} ${repClass}" data-id="${element.id}" draggable="true">
            <div class="rep-item-top">
                <div class="rep-item-portrait">
                    <img src="${foundry.utils.escapeHTML(element.img || 'icons/svg/book.svg')}">
                    <div class="rep-autocalc-btn ${element.autoCalc ? 'active' : ''}" data-id="${element.id}" title="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.ITEM_AUTOCALC'))}">A</div>
                </div>
                <div class="rep-item-info">
                    <div class="rep-item-name">${foundry.utils.escapeHTML(element.name)}</div>
                    ${getCircleHTML(calc.avg, 'main', element.id)}
                </div>
                <i class="fas ${editor.expandedRepItems.has(element.id) ? 'fa-chevron-up' : 'fa-chevron-down'} rep-expand-btn"></i>
            </div>
            <div class="rep-expanded">
                <textarea class="rep-main-notes" placeholder="${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.NOTE_PLACEHOLDER'))}">${foundry.utils.escapeHTML(element.notes || '')}</textarea>
                <div class="rep-group-sum">${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.GROUP_SUM'))} <span>${calc.sum}</span></div>
                <div class="rep-chars-list">${charsHtml}</div>
            </div>
        </div>
    `);
}

export async function addRepFolder(editor) {
    const repData = MindMapData.getReputationData();
    repData.folders.push({
        id: foundry.utils.randomID(),
        parentId: null,
        name: loc('SIMPLE_MINDMAP.ADD_FOLDER'),
        color: '#555555',
        expanded: true,
        isAveraged: false
    });
    await MindMapData.saveReputationData(repData);
    renderReputationSidebar(editor, editor.element);
}

export function editRepFolder(editor, id, html) {
    const repData = MindMapData.getReputationData();
    const folder = repData.folders.find(f => f.id === id);
    if (!folder) return;

    new BaseDialog({
        title: loc('SIMPLE_MINDMAP.DIALOG_FOLDER_EDIT_TITLE'),
        content: `
            <div class="form-group"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_NAME'))}</label><input type="text" name="fname" value="${foundry.utils.escapeHTML(folder.name)}"></div>
            <div class="form-group"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.FOLDER_COLOR'))}</label><input type="color" name="fcolor" value="${foundry.utils.escapeHTML(folder.color || '#555555')}" style="height:30px;"></div>
            <div class="form-group"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.FOLDER_AVERAGE'))}</label><input type="checkbox" name="faverage" ${folder.isAveraged ? 'checked' : ''}></div>
        `,
        buttons: {
            save: {
                label: loc('SIMPLE_MINDMAP.BUTTON_SAVE'),
                callback: async (dHtml) => {
                    folder.name = dHtml.find('[name="fname"]').val() || folder.name;
                    folder.color = dHtml.find('[name="fcolor"]').val() || '#555555';
                    folder.isAveraged = dHtml.find('[name="faverage"]').is(':checked');
                    await MindMapData.saveReputationData(repData);
                    renderReputationSidebar(editor, html);
                }
            },
            delete: {
                label: loc('SIMPLE_MINDMAP.BUTTON_DELETE'),
                callback: async () => {
                    const parentId = folder.parentId || null;
                    repData.folders = repData.folders.filter(f => f.id !== id);
                    repData.elements.forEach(e => { if (e.folderId === id) e.folderId = parentId; });
                    repData.folders.forEach(f => { if (f.parentId === id) f.parentId = parentId; });
                    await MindMapData.saveReputationData(repData);
                    renderReputationSidebar(editor, html);
                }
            }
        },
        default: 'save'
    }).render(true);
}

export function editRepItem(editor, id, html) {
    const repData = MindMapData.getReputationData();
    const item = repData.elements.find(e => e.id === id);
    if (!item) return;

    let folderOptions = `<option value="">${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_NO_FOLDER'))}</option>`;
    const buildOptions = (parentId, depth) => {
        const children = repData.folders.filter(f => (f.parentId || null) === parentId);
        for (const f of children) {
            const prefix = '&nbsp;'.repeat(depth * 4);
            folderOptions += `<option value="${f.id}" ${item.folderId === f.id ? 'selected' : ''}>${prefix}${foundry.utils.escapeHTML(f.name)}</option>`;
            buildOptions(f.id, depth + 1);
        }
    };
    buildOptions(null, 0);

    new BaseDialog({
        title: loc('SIMPLE_MINDMAP.DIALOG_ITEM_EDIT_TITLE'),
        content: `
            <div class="form-group"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_NAME'))}</label><input type="text" name="iname" value="${foundry.utils.escapeHTML(item.name)}"></div>
            <div class="form-group"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.LABEL_FOLDER'))}</label><select name="ifolder">${folderOptions}</select></div>
            <div class="form-group"><label>${foundry.utils.escapeHTML(loc('SIMPLE_MINDMAP.ITEM_AUTOCALC'))}</label><input type="checkbox" name="iautocalc" ${item.autoCalc ? 'checked' : ''}></div>
        `,
        buttons: {
            save: {
                label: loc('SIMPLE_MINDMAP.BUTTON_SAVE'),
                callback: async (dHtml) => {
                    item.name = dHtml.find('[name="iname"]').val() || item.name;
                    item.folderId = dHtml.find('[name="ifolder"]').val() || null;
                    item.autoCalc = dHtml.find('[name="iautocalc"]').is(':checked');
                    await MindMapData.saveReputationData(repData);
                    renderReputationSidebar(editor, html);
                    editor._renderGraph();
                }
            },
            delete: {
                label: loc('SIMPLE_MINDMAP.BUTTON_DELETE'),
                callback: async () => {
                    repData.elements = repData.elements.filter(e => e.id !== id);
                    await MindMapData.saveReputationData(repData);
                    renderReputationSidebar(editor, html);
                    editor._renderGraph();
                }
            }
        },
        default: 'save'
    }).render(true);
}

export async function handleRepDropGlobal(editor, e, html) {
    e.preventDefault();
    e.stopPropagation();

    let data;
    try { data = JSON.parse(e.dataTransfer.getData('text/plain')); } catch (_) { return; }

    const repData = MindMapData.getReputationData();
    if (data.isFolder) {
        const folder = repData.folders.find(x => x.id === data.folderId);
        if (folder) folder.parentId = null;
    } else if (data.isRepItem) {
        const el = repData.elements.find(x => x.id === data.repId);
        if (el) el.folderId = null;
    } else {
        let doc;
        if (data.uuid) doc = await fromUuid(data.uuid);
        else if (data.type === 'Actor') doc = game.actors.get(data.id);
        else if (data.type === 'Item') doc = game.items.get(data.id);
        else if (data.type === 'JournalEntry') doc = game.journal.get(data.id);
        if (!doc) return;

        repData.elements.push({
            id: foundry.utils.randomID(),
            folderId: null,
            name: doc.name,
            uuid: doc.uuid,
            docType: doc.documentName || 'Actor',
            img: doc.img || 'icons/svg/book.svg',
            rep: 0,
            autoCalc: false,
            charReps: {},
            charNotes: {},
            notes: ''
        });
    }

    await MindMapData.saveReputationData(repData);
    renderReputationSidebar(editor, html);
    editor._renderGraph();
}

export async function handleRepDropFolder(editor, e, folderId, html, elNode) {
    e.preventDefault();
    e.stopPropagation();
    elNode.removeClass('drag-hover');

    let data;
    try { data = JSON.parse(e.dataTransfer.getData('text/plain')); } catch (_) { return; }

    const repData = MindMapData.getReputationData();
    if (data.isFolder) {
        if (data.folderId === folderId) return;
        let curr = repData.folders.find(f => f.id === folderId);
        while (curr) {
            if (curr.id === data.folderId) {
                ui.notifications?.warn(loc('SIMPLE_MINDMAP.NOTIFICATION_CYCLIC_FOLDER'));
                return;
            }
            curr = repData.folders.find(f => f.id === curr.parentId);
        }
        const folderToMove = repData.folders.find(f => f.id === data.folderId);
        if (folderToMove) folderToMove.parentId = folderId;
    } else if (data.isRepItem) {
        const el = repData.elements.find(x => x.id === data.repId);
        if (el) el.folderId = folderId;
    } else {
        let doc;
        if (data.uuid) doc = await fromUuid(data.uuid);
        if (!doc) return;
        repData.elements.push({
            id: foundry.utils.randomID(),
            folderId,
            name: doc.name,
            uuid: doc.uuid,
            docType: doc.documentName || 'Actor',
            img: doc.img || 'icons/svg/book.svg',
            rep: 0,
            autoCalc: false,
            charReps: {},
            charNotes: {},
            notes: ''
        });
    }

    await MindMapData.saveReputationData(repData);
    renderReputationSidebar(editor, html);
    editor._renderGraph();
}
