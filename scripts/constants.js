// Module constants, setting keys, flags, and compatibility helpers.

export const MODULE_ID = 'simple-mindmap';
export const SETTING_KEY = 'maps_data';
export const LAST_MAP_KEY = 'last_map_id';
export const REP_SETTING_KEY = 'reputation_data';
export const CHARS_SETTING_KEY = 'reputation_chars';
export const PERSONAL_MAPS_FLAG = 'personal_maps';
export const SOCKET_NAME = `module.${MODULE_ID}`;
export const PATREON_URL = 'https://www.patreon.com/larbattlemaps';

export const SETTING_ALLOW_PLAYER_EDIT = 'allowPlayerEdit';
export const SETTING_REQUIRE_APPROVAL = 'requireGmApproval';
export const SETTING_ALLOW_PERSONAL = 'allowPersonalMaps';
export const SETTING_SHOW_REP = 'showRepOnNodes';
export const SETTING_NEUTRAL_RANGE = 'neutralRepRange';
export const SETTING_THEME = 'theme';
export const SETTING_FONT = 'fontFamily';
export const SETTING_RESET_BTN = 'resetFloatingButton';

export const BaseApplicationV2 = foundry.applications?.api?.ApplicationV2 ?? null;
export const BaseApplication = globalThis.Application ?? foundry.appv1?.api?.Application;
export const BaseFormApplication = globalThis.FormApplication ?? foundry.appv1?.api?.FormApplication;
export const BaseDialog = globalThis.Dialog ?? foundry.appv1?.api?.Dialog;

export function openFilePicker(options) {
    const PickerClass = foundry.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker;
    if (!PickerClass) return null;
    return new PickerClass(options).render(true);
}

export function loc(key, data = null) {
    try {
        if (data && typeof game?.i18n?.format === 'function' && game.i18n.has?.(key)) {
            return game.i18n.format(key, data);
        }
        if (typeof game?.i18n?.localize === 'function' && (!game.i18n.has || game.i18n.has(key))) {
            const val = game.i18n.localize(key);
            if (val && val !== key) return val;
        }
    } catch (_) {}
    return key;
}
