import {
    applyGraphicsPreset,
    applySteamLanguageDefault,
    battleMarksPrefs,
    buildingDamageBeside,
    CAMERA_SHAKE_LEVELS,
    CAMERA_SMOOTHING_LEVELS,
    detectGraphicsPreset,
    effectiveDpr,
    MAX_RESOLUTIONS,
    GRAPHICS_PRESET_IDS,
    PACK_PICKUPS,
    prefs,
    resetSettingsStorage,
    updatePrefs,
    VOICE_LANGUAGES,
    type GraphicsPreset,
    type PackPickup,
    type Prefs,
    type VoiceLanguage,
} from '../game/prefs';
import { isElectron, steam, storage, win } from 'steam-electron-build/native';

import { availableTransports } from '../game/multiplayerTransport';
import {
    LANGUAGE_IDS,
    LANGUAGE_NATIVE_NAMES,
    setLanguage,
    t,
    type LanguageId,
} from '../i18n';
import { applyLanguageFont } from '../theme';
import { removeWithDialogFade, withDialogFade } from './dialogFade';
import { audio, LOGO_LINE_COUNT } from '../game/audio';
import { escapeHtml as esc } from './escapeHtml';

/** the two Move a pack choices (Settings → Input): the game's, the editor's */
const PICKUP_PREFS = ['packPickup', 'packPickupEditor'] as const;
type PickupPref = (typeof PICKUP_PREFS)[number];

const STEAM_URL = 'https://steam.melodan.com';

/**
 * The settings dialog — one shared overlay, opened from the main menu and
 * from the in-game top bar. Options apply immediately and persist.
 * Tabs: General · Audio · Graphics.
 */
/** dismiss the shared settings overlay if open (menu or in-match). */
export function closeSettings(immediate = false): void {
    const el = document.querySelector<HTMLElement>('.mechili-settings');
    if (!el) return;
    if (immediate) el.remove();
    else removeWithDialogFade(el, () => el.remove());
}

export function openSettings(parent: HTMLElement): void {
    if (document.querySelector('.mechili-settings')) return; // already open
    audio.unlock();

    const langOptions = LANGUAGE_IDS.map(
        (id) => `<option value="${id}">${LANGUAGE_NATIVE_NAMES[id]}</option>`,
    ).join('');
    const voiceLangOptions = VOICE_LANGUAGES.map(
        (id) => `<option value="${id}">${LANGUAGE_NATIVE_NAMES[id]}</option>`,
    ).join('');

    const overlay = withDialogFade(document.createElement('div'));
    overlay.classList.add('mechili-settings');
    // #match-ui-root is pointer-events:none — without this, in-match Settings
    // (opened from pause) looks fine but nothing inside is clickable.
    overlay.style.pointerEvents = 'auto';

    type SettingsTab = 'general' | 'audio' | 'graphics' | 'input';
    const TAB_KEYS: Record<SettingsTab, string> = {
        general: 'settings:general',
        audio: 'settings:audio',
        graphics: 'settings:graphics',
        input: 'settings:input',
    };

    const GRAPHICS_GROUPS = ['picture', 'world', 'battle', 'interface'] as const;

    const paintChrome = (): void => {
        overlay.querySelector('.s-title')!.textContent = t('settings:title');
        for (const button of overlay.querySelectorAll<HTMLButtonElement>('.s-tab[data-tab]')) {
            const id = button.dataset.tab as SettingsTab;
            button.textContent = t(TAB_KEYS[id]);
        }
        overlay.querySelector('.s-look-head')!.textContent = t('settings:look');
        overlay.querySelector('.s-lang-label')!.textContent = t('common:language');
        overlay.querySelector('.s-shake-label')!.textContent = t('settings:cameraShake');
        for (const opt of overlay.querySelectorAll<HTMLOptionElement>('.s-shake option')) {
            opt.textContent = t(`settings:shake.${opt.value}`);
        }
        const controlsHead = overlay.querySelector<HTMLElement>('.s-controls-head');
        if (controlsHead) controlsHead.textContent = t('settings:controls');
        overlay.querySelector('.s-smooth-label')!.textContent = t('settings:cameraSmoothing', { defaultValue: 'Camera smoothing' });
        for (const opt of overlay.querySelectorAll<HTMLOptionElement>('.s-smooth option')) {
            opt.textContent = t(`settings:smoothing.${opt.value}`);
        }
        overlay.querySelector('[data-act="controls-help"]')!.textContent = t('settings:controlsHelp');
        for (const label of overlay.querySelectorAll<HTMLElement>('.s-pickup-label')) {
            label.textContent =
                label.dataset.pref === 'packPickupEditor'
                    ? t('settings:packPickupEditor', { defaultValue: 'Move a pack (Editor)' })
                    : t('settings:packPickup', { defaultValue: 'Move a pack' });
        }
        for (const opt of overlay.querySelectorAll<HTMLOptionElement>('.s-pickup option')) {
            opt.textContent = t(`settings:packPickupMode.${opt.value}`, {
                defaultValue:
                    opt.value === 'mixed'
                        ? 'Units one click, buildings double click'
                        : opt.value === 'fast'
                          ? 'Fast (one click)'
                          : 'Classic (double click)',
            });
        }
        overlay.querySelector('.s-chat-head')!.textContent = t('settings:chat');
        overlay.querySelector('.s-combat-text')!.textContent = t('settings:combatChat');
        overlay.querySelector('.s-hall-text')!.textContent = t('settings:hallNotices');
        overlay.querySelector('.s-audio-mute-text')!.textContent = t('settings:audioMuted');
        overlay.querySelector('.s-voices-text')!.textContent = t('settings:voicesEnabled');
        overlay.querySelector('.s-mute-bg-text')!.textContent = t('settings:muteInBackground');
        overlay.querySelector('.s-voice-lang-label')!.textContent = t('settings:voiceLanguage');
        overlay.querySelector('.s-master-vol-label')!.textContent = t('settings:masterVolume');
        overlay.querySelector('.s-sfx-vol-label')!.textContent = t('settings:sfxVolume');
        overlay.querySelector('.s-music-vol-label')!.textContent = t('settings:musicVolume');
        overlay.querySelector('.s-ui-vol-label')!.textContent = t('settings:uiVolume');
        overlay.querySelector('.s-mp-head')!.textContent = t('settings:multiplayer');
        overlay.querySelector('.s-mp-label')!.textContent = t('settings:connection');
        overlay.querySelector('.s-debug-head')!.textContent = t('settings:debug');
        overlay.querySelector('.s-debug-text')!.textContent = t('settings:debugOverlay');
        overlay.querySelector('.s-debug-hint')!.textContent = t('settings:debugHint');
        overlay.querySelector('[data-act="reset"]')!.textContent = t('settings:resetAll');
        overlay.querySelector('[data-act="close"]')!.textContent = t('settings:close');
        const note = overlay.querySelector<HTMLElement>('.s-mp-note');
        if (note) {
            note.innerHTML = t('settings:mpNote', {
                link: `<a href="${STEAM_URL}" target="_blank" rel="noopener noreferrer">${STEAM_URL}</a>`,
            });
        }
        const fsText = overlay.querySelector<HTMLElement>('.s-fullscreen-text');
        if (fsText) fsText.textContent = t('settings:gfx.fullscreen');
        const fsHint = overlay.querySelector<HTMLElement>('.s-fullscreen-hint');
        if (fsHint) fsHint.textContent = t('settings:gfx.fullscreenHint');
        const vsText = overlay.querySelector<HTMLElement>('.s-vsync-text');
        if (vsText) vsText.textContent = t('settings:gfx.vsync');
        const vsHint = overlay.querySelector<HTMLElement>('.s-vsync-hint');
        if (vsHint) vsHint.textContent = t('settings:gfx.vsyncHint');
        for (const option of overlay.querySelectorAll<HTMLOptionElement>('.s-preset-select option')) {
            const id = option.value;
            option.textContent =
                id === 'custom' ? t('settings:gfx.presetCustom') : t(`settings:gfx.preset${id.charAt(0).toUpperCase()}${id.slice(1)}`);
        }
        overlay.querySelector('.s-preset-label')!.textContent = t('settings:gfx.presetLabel');
        overlay.querySelector('.s-group-tabs')!.setAttribute('aria-label', t('settings:gfx.advanced'));
        for (const id of GRAPHICS_GROUPS) {
            const name = t(`settings:gfx.group.${id}`);
            overlay.querySelector(`.s-tab[data-group="${id}"]`)!.textContent = name;
            overlay.querySelector(`.s-group[data-group="${id}"] > .s-section-head`)!.textContent = name;
        }
        const setLabel = (sel: string, key: string) => {
            const el = overlay.querySelector<HTMLElement>(sel);
            if (el) el.textContent = t(key);
        };
        setLabel('.s-scenery-label', 'settings:gfx.scenery');
        setLabel('.s-scenery-hint', 'settings:gfx.sceneryHint');
        setLabel('.s-ground-label', 'settings:gfx.groundEffects');
        setLabel('.s-ground-hint', 'settings:gfx.groundHint');
        setLabel('.s-fire-label', 'settings:gfx.fireEffects');
        setLabel('.s-fire-hint', 'settings:gfx.fireHint');
        setLabel('.s-blood-label', 'settings:gfx.battleMarks');
        setLabel('.s-blood-hint', 'settings:gfx.battleMarksHint');
        setLabel('.s-dpr-label', 'settings:gfx.resolution');
        setLabel('.s-shadows-label', 'settings:gfx.shadows');
        setLabel('.s-shadows-hint', 'settings:gfx.shadowsHint');
        setLabel('.s-aa-text', 'settings:gfx.antialias');
        setLabel('.s-aa-hint', 'settings:gfx.antialiasHint');
        setLabel('.s-bloom-label', 'settings:gfx.postFx');
        setLabel('.s-bloom-hint', 'settings:gfx.postFxHint');
        setLabel('.s-ao-label', 'settings:gfx.ao');
        setLabel('.s-ao-hint', 'settings:gfx.aoHint');
        setLabel('.s-uifx-label', 'settings:gfx.uiEffects');
        setLabel('.s-uifx-hint', 'settings:gfx.uiEffectsHint');
        setLabel('.s-uiscale-label', 'settings:gfx.uiSize');
        setLabel('.s-uiscale-hint', 'settings:gfx.uiHint');
        const fillOpts = (selectSel: string, map: Record<string, string>) => {
            const sel = overlay.querySelector<HTMLSelectElement>(selectSel);
            if (!sel) return;
            for (const opt of sel.options) {
                const key = map[opt.value];
                if (key) opt.textContent = t(key);
            }
        };
        const quality = {
            ultra: 'settings:gfx.presetUltra',
            high: 'settings:gfx.presetHigh',
            medium: 'settings:gfx.presetMedium',
            low: 'settings:gfx.presetLow',
            off: 'settings:gfx.presetOff',
        };
        fillOpts('.s-scenery', quality);
        fillOpts('.s-ground', quality);
        fillOpts('.s-fire', quality);
        fillOpts('.s-blood', quality);
        fillOpts('.s-shadows', quality);
        fillOpts('.s-uifx', {
            high: 'settings:gfx.presetHigh',
            low: 'settings:gfx.presetLow',
            off: 'settings:gfx.presetOff',
        });
        fillOpts('.s-bloom', {
            ultra: 'settings:gfx.presetUltra',
            high: 'settings:gfx.presetHigh',
            off: 'settings:gfx.presetOff',
        });
        fillOpts('.s-ao', {
            ultra: 'settings:gfx.presetUltra',
            high: 'settings:gfx.presetHigh',
            off: 'settings:gfx.presetOff',
        });
        fillOpts('.s-dpr', {
            native: 'settings:gfx.resNative',
            '2160': 'settings:gfx.resMax4k',
            '1440': 'settings:gfx.resMax1440',
            '1080': 'settings:gfx.resMaxFullHd',
            '900': 'settings:gfx.resMax900',
            '720': 'settings:gfx.resMax720',
            '540': 'settings:gfx.resMax540',
        });
        fillOpts('.s-uiscale', {
            '0.25': '25%',
            '0.5': '50%',
            '0.75': '75%',
            '1': 'settings:gfx.uiNormal',
            '1.25': '125%',
            '1.5': '150%',
            '2': '200%',
        });
    };

    overlay.innerHTML =
        `<div class="box m-frame">` +
        `<div class="s-title"></div>` +
        `<div class="s-tabs" role="tablist">` +
        `<button type="button" class="s-tab active" role="tab" data-tab="general" aria-selected="true"></button>` +
        `<button type="button" class="s-tab" role="tab" data-tab="audio" aria-selected="false"></button>` +
        `<button type="button" class="s-tab" role="tab" data-tab="graphics" aria-selected="false"></button>` +
        `<button type="button" class="s-tab" role="tab" data-tab="input" aria-selected="false"></button>` +
        `</div>` +
        `<div class="s-body">` +
        `<div class="s-panel" data-panel="general" role="tabpanel">` +
        `<section class="s-section">` +
        `<div class="s-section-head s-look-head"></div>` +
        `<label class="s-row s-lang-row">` +
        `<svg class="s-lang-globe" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">` +
        `<circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.25"/>` +
        `<ellipse cx="8" cy="8" rx="2.6" ry="6.25" fill="none" stroke="currentColor" stroke-width="1.1"/>` +
        `<path d="M2.1 8h11.8M3.2 4.8h9.6M3.2 11.2h9.6" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"/>` +
        `</svg>` +
        `<span class="s-lang-label"></span> <select class="s-lang">${langOptions}</select></label>` +
        `<label class="s-row"><span class="s-shake-label"></span> <select class="s-shake">` +
        CAMERA_SHAKE_LEVELS.map((id) => `<option value="${id}"></option>`).join('') +
        `</select></label>` +
        // no "Controls" head for now (settings:controls stays translated for later)
        `<label class="s-row"><span class="s-smooth-label"></span> <select class="s-smooth">` +
        CAMERA_SMOOTHING_LEVELS.map((id) => `<option value="${id}"></option>`).join('') +
        `</select></label>` +
        `<button type="button" class="m-btn-bronze s-help-btn" data-act="controls-help"></button>` +
        `</section>` +
        `<section class="s-section">` +
        `<div class="s-section-head s-chat-head"></div>` +
        `<label class="s-row"><input type="checkbox" class="s-combat" /> <span class="s-combat-text"></span></label>` +
        `<label class="s-row"><input type="checkbox" class="s-hall" /> <span class="s-hall-text"></span></label>` +
        `</section>` +
        `<section class="s-section">` +
        `<div class="s-section-head s-mp-head"></div>` +
        `<label class="s-row"><span class="s-mp-label"></span> <select class="s-mp">` +
        `<option value="steam">Steam</option>` +
        `<option value="matchmaking">Web</option>` +
        `<option value="lan">LAN</option>` +
        `</select></label>` +
        `<div class="s-hint s-mp-hint"></div>` +
        // Web build only: Steam and LAN show as unavailable there, which invites
        // the question this answers.
        (!isElectron() ? `<div class="s-hint s-mp-note"></div>` : '') +
        `</section>` +
        `<section class="s-section">` +
        `<div class="s-section-head s-debug-head"></div>` +
        `<label class="s-row"><input type="checkbox" class="s-debug" /> <span class="s-debug-text"></span>` +
        ` <span class="s-hint s-debug-hint"></span></label>` +
        `</section>` +
        `</div>` +
        `<div class="s-panel" data-panel="audio" role="tabpanel" hidden>` +
        `<section class="s-section">` +
        `<label class="s-row"><input type="checkbox" class="s-audio-mute" /> <span class="s-audio-mute-text"></span></label>` +
        `<label class="s-row"><input type="checkbox" class="s-voices" /> <span class="s-voices-text"></span></label>` +
        `<label class="s-row"><input type="checkbox" class="s-mute-bg" /> <span class="s-mute-bg-text"></span></label>` +
        `<label class="s-row"><span class="s-voice-lang-label"></span> <select class="s-voice-lang">${voiceLangOptions}</select></label>` +
        `</section>` +
        `<section class="s-section">` +
        `<label class="s-row s-audio-slider"><span class="s-master-vol-label"></span> <input type="range" class="s-master-vol" min="0" max="100" step="1" /></label>` +
        `<label class="s-row s-audio-slider"><span class="s-sfx-vol-label"></span> <input type="range" class="s-sfx-vol" min="0" max="100" step="1" /></label>` +
        `<label class="s-row s-audio-slider"><span class="s-music-vol-label"></span> <input type="range" class="s-music-vol" min="0" max="100" step="1" /></label>` +
        `<label class="s-row s-audio-slider"><span class="s-ui-vol-label"></span> <input type="range" class="s-ui-vol" min="0" max="100" step="1" /></label>` +
        `</section>` +
        `</div>` +
        `<div class="s-panel" data-panel="input" role="tabpanel" hidden>` +
        `<section class="s-section">` +
        PICKUP_PREFS.map(
            (pref) =>
                `<label class="s-row"><span class="s-pickup-label" data-pref="${pref}"></span> <select class="s-pickup" data-pref="${pref}">` +
                PACK_PICKUPS.map((id) => `<option value="${id}"></option>`).join('') +
                `</select></label>`,
        ).join('') +
        `</section>` +
        `</div>` +
        `<div class="s-panel" data-panel="graphics" role="tabpanel" hidden>` +
        // the resolution stands apart from the presets, above them: how many pixels a machine manages
        // depends on its screen and window, not on how pretty the picture is
        `<label class="s-row s-resolution"><span class="s-dpr-label"></span> <select class="s-dpr">` +
        MAX_RESOLUTIONS.map((step) => `<option value="${step}"></option>`).join('') +
        `</select></label>` +
        // one frame round the preset and everything it sets
        `<div class="s-preset-box">` +
        `<label class="s-row s-preset"><span class="s-preset-label"></span><span class="s-busy" role="status"></span> <select class="s-preset-select">` +
        GRAPHICS_PRESET_IDS.map((id) => `<option value="${id}"></option>`).join('') +
        // not a choice: it only reports that the options below match no preset
        `<option value="custom" disabled></option>` +
        `</select></label>` +
        // a large window shows every group at once; a small one shows the group picked here
        `<div class="s-tabs s-group-tabs" role="tablist">` +
        GRAPHICS_GROUPS.map(
            (id, i) =>
                `<button type="button" class="s-tab${i ? '' : ' active'}" role="tab" data-group="${id}" aria-selected="${!i}"></button>`,
        ).join('') +
        `</div>` +
        `<section class="s-section s-group active" data-group="picture">` +
        `<div class="s-section-head"></div>` +
        `<label class="s-row"><input type="checkbox" class="s-aa" /> <span class="s-aa-text"></span> <span class="s-hint s-aa-hint"></span></label>` +
        `<label class="s-row"><span class="s-bloom-label"></span> <select class="s-bloom">` +
        `<option value="ultra"></option>` +
        `<option value="high"></option>` +
        `<option value="off"></option>` +
        `</select> <span class="s-hint s-bloom-hint"></span></label>` +
        // Desktop only: browsers refuse fullscreen without a user gesture, and
        // the window mode is remembered by the app (window-state.json), not prefs.
        (isElectron()
            ? `<label class="s-row"><input type="checkbox" class="s-fullscreen" /> <span class="s-fullscreen-text"></span> <span class="s-hint s-fullscreen-hint"></span></label>`
            : '') +
        // Desktop only, and not part of the presets. A Chromium launch switch: the
        // app reads launch.json at start, so it applies after a restart. On unless
        // launch.json says vsync:false. Browsers always sync to the monitor.
        // Not on macOS: the switches crash the GPU process there (blank white
        // window), so the runtime ignores the option and the row would do nothing.
        (isElectron() && !/Mac/i.test(navigator.platform)
            ? `<label class="s-row"><input type="checkbox" class="s-vsync" /> <span class="s-vsync-text"></span> <span class="s-hint s-vsync-hint"></span></label>`
            : '') +
        `</section>` +
        `<section class="s-section s-group" data-group="world">` +
        `<div class="s-section-head"></div>` +
        `<label class="s-row"><span class="s-scenery-label"></span> <select class="s-scenery">` +
        `<option value="ultra"></option>` +
        `<option value="high"></option>` +
        `<option value="medium"></option>` +
        `<option value="low"></option>` +
        `<option value="off"></option>` +
        `</select> <span class="s-hint s-scenery-hint"></span></label>` +
        `<label class="s-row"><span class="s-shadows-label"></span> <select class="s-shadows">` +
        `<option value="ultra"></option>` +
        `<option value="high"></option>` +
        `<option value="medium"></option>` +
        `<option value="low"></option>` +
        `<option value="off"></option>` +
        `</select> <span class="s-hint s-shadows-hint"></span></label>` +
        `<label class="s-row"><span class="s-ao-label"></span> <select class="s-ao">` +
        `<option value="ultra"></option>` +
        `<option value="high"></option>` +
        `<option value="off"></option>` +
        `</select> <span class="s-hint s-ao-hint"></span></label>` +
        `</section>` +
        `<section class="s-section s-group" data-group="battle">` +
        `<div class="s-section-head"></div>` +
        `<label class="s-row"><span class="s-fire-label"></span> <select class="s-fire">` +
        `<option value="ultra"></option>` +
        `<option value="high"></option>` +
        `<option value="medium"></option>` +
        `<option value="low"></option>` +
        `<option value="off"></option>` +
        `</select> <span class="s-hint s-fire-hint"></span></label>` +
        `<label class="s-row"><span class="s-blood-label"></span> <select class="s-blood">` +
        `<option value="ultra"></option>` +
        `<option value="high"></option>` +
        `<option value="medium"></option>` +
        `<option value="low"></option>` +
        `<option value="off"></option>` +
        `</select> <span class="s-hint s-blood-hint"></span></label>` +
        `<label class="s-row"><span class="s-ground-label"></span> <select class="s-ground">` +
        `<option value="high"></option>` +
        `<option value="medium"></option>` +
        `<option value="low"></option>` +
        `<option value="off"></option>` +
        `</select> <span class="s-hint s-ground-hint"></span></label>` +
        `</section>` +
        `<section class="s-section s-group" data-group="interface">` +
        `<div class="s-section-head"></div>` +
        `<label class="s-row"><span class="s-uifx-label"></span> <select class="s-uifx">` +
        `<option value="high"></option>` +
        `<option value="low"></option>` +
        `<option value="off"></option>` +
        `</select> <span class="s-hint s-uifx-hint"></span></label>` +
        // Electron only: a browser has no page zoom we may drive, and the OS
        // already applies display scaling there.
        (isElectron()
            ? `<label class="s-row"><span class="s-uiscale-label"></span> <select class="s-uiscale">` +
              `<option value="0.25">25%</option>` +
              `<option value="0.5">50%</option>` +
              `<option value="0.75">75%</option>` +
              `<option value="1"></option>` +
              `<option value="1.25">125%</option>` +
              `<option value="1.5">150%</option>` +
              `<option value="2">200%</option>` +
              `</select> <span class="s-hint s-uiscale-hint"></span></label>`
            : '') +
        `</section>` +
        `</div>` +
        `</div>` +
        `</div>` +
        `<div class="actions">` +
        `<button type="button" class="s-reset" data-act="reset"></button>` +
        `<button type="button" class="m-btn-bronze primary" data-act="close"></button>` +
        `</div>` +
        `</div>`;

    paintChrome();

    const showTab = (tab: SettingsTab): void => {
        for (const button of overlay.querySelectorAll<HTMLButtonElement>('.s-tab[data-tab]')) {
            const on = button.dataset.tab === tab;
            button.classList.toggle('active', on);
            button.setAttribute('aria-selected', on ? 'true' : 'false');
        }
        for (const panel of overlay.querySelectorAll<HTMLElement>('.s-panel[data-panel]')) {
            panel.hidden = panel.dataset.panel !== tab;
        }
    };
    for (const button of overlay.querySelectorAll<HTMLButtonElement>('.s-tab[data-tab]')) {
        button.addEventListener('click', () => {
            const tab = button.dataset.tab as SettingsTab | undefined;
            if (tab) showTab(tab);
        });
    }
    for (const button of overlay.querySelectorAll<HTMLButtonElement>('.s-tab[data-group]')) {
        button.addEventListener('click', () => {
            for (const el of overlay.querySelectorAll<HTMLElement>('[data-group]')) {
                const on = el.dataset.group === button.dataset.group;
                el.classList.toggle('active', on);
                if (el.classList.contains('s-tab')) el.setAttribute('aria-selected', on ? 'true' : 'false');
            }
        });
    }

    const fullscreen = overlay.querySelector<HTMLInputElement>('.s-fullscreen');
    const vsync = overlay.querySelector<HTMLInputElement>('.s-vsync');
    const debugToggle = overlay.querySelector<HTMLInputElement>('.s-debug')!;
    const combat = overlay.querySelector<HTMLInputElement>('.s-combat')!;
    const hallNotices = overlay.querySelector<HTMLInputElement>('.s-hall')!;
    const audioMute = overlay.querySelector<HTMLInputElement>('.s-audio-mute')!;
    const voicesToggle = overlay.querySelector<HTMLInputElement>('.s-voices')!;
    const muteBgToggle = overlay.querySelector<HTMLInputElement>('.s-mute-bg')!;
    const voiceLangSel = overlay.querySelector<HTMLSelectElement>('.s-voice-lang')!;
    const masterVol = overlay.querySelector<HTMLInputElement>('.s-master-vol')!;
    const sfxVol = overlay.querySelector<HTMLInputElement>('.s-sfx-vol')!;
    const musicVol = overlay.querySelector<HTMLInputElement>('.s-music-vol')!;
    const uiVol = overlay.querySelector<HTMLInputElement>('.s-ui-vol')!;
    const mpSel = overlay.querySelector<HTMLSelectElement>('.s-mp')!;
    const mpHint = overlay.querySelector<HTMLElement>('.s-mp-hint')!;
    const langSel = overlay.querySelector<HTMLSelectElement>('.s-lang')!;
    const shakeSel = overlay.querySelector<HTMLSelectElement>('.s-shake')!;
    const smoothSel = overlay.querySelector<HTMLSelectElement>('.s-smooth')!;
    const pickupSels = [...overlay.querySelectorAll<HTMLSelectElement>('.s-pickup')];
    const scenery = overlay.querySelector<HTMLSelectElement>('.s-scenery')!;
    const ground = overlay.querySelector<HTMLSelectElement>('.s-ground')!;
    const fire = overlay.querySelector<HTMLSelectElement>('.s-fire')!;
    const blood = overlay.querySelector<HTMLSelectElement>('.s-blood')!;
    const dpr = overlay.querySelector<HTMLSelectElement>('.s-dpr')!;
    const uiScaleSel = overlay.querySelector<HTMLSelectElement>('.s-uiscale');
    const shadows = overlay.querySelector<HTMLSelectElement>('.s-shadows')!;
    const aa = overlay.querySelector<HTMLInputElement>('.s-aa')!;
    const bloom = overlay.querySelector<HTMLSelectElement>('.s-bloom')!;
    const ao = overlay.querySelector<HTMLSelectElement>('.s-ao')!;
    const uiFxSel = overlay.querySelector<HTMLSelectElement>('.s-uifx')!;
    const presetSel = overlay.querySelector<HTMLSelectElement>('.s-preset-select')!;
    const body = overlay.querySelector<HTMLElement>('.s-body')!;
    const busy = overlay.querySelector<HTMLElement>('.s-busy')!;

    const mpHintKeys: Record<Prefs['multiplayerTransport'], string> = {
        steam: 'settings:mpHintSteam',
        matchmaking: 'settings:mpHintMatchmaking',
        lan: 'settings:mpHintLan',
    };

    const syncFromPrefs = (): void => {
        const p = prefs();
        debugToggle.checked = p.debugOverlay;
        combat.checked = p.combatChat;
        hallNotices.checked = p.hallNotices;
        audioMute.checked = p.audioMuted;
        voicesToggle.checked = p.voicesEnabled;
        muteBgToggle.checked = p.muteInBackground;
        voiceLangSel.value = p.voiceLanguage;
        voiceLangSel.disabled = !p.voicesEnabled;
        masterVol.value = String(Math.round(p.masterVolume * 100));
        sfxVol.value = String(Math.round(p.sfxVolume * 100));
        musicVol.value = String(Math.round(p.musicVolume * 100));
        uiVol.value = String(Math.round(p.uiVolume * 100));
        mpSel.value = p.multiplayerTransport;
        mpHint.textContent = t(mpHintKeys[p.multiplayerTransport]);
        langSel.value = p.language;
        shakeSel.value = p.cameraShake;
        smoothSel.value = p.cameraSmoothing;
        for (const sel of pickupSels) sel.value = p[sel.dataset.pref as PickupPref];
        scenery.value = p.scenery;
        ground.value = p.groundEffects;
        fire.value = p.fireVfx;
        blood.value = p.bloodFx;
        dpr.value = p.maxResolution;
        if (uiScaleSel) uiScaleSel.value = String(p.uiScale);
        updateDprHint();
        shadows.value = p.shadows;
        aa.checked = p.antialias;
        bloom.value = p.bloom;
        ao.value = p.ao;
        uiFxSel.value = p.uiEffects;
        const active = detectGraphicsPreset(p);
        presetSel.value = active ?? 'custom';
        presetSel.classList.toggle('custom', active === null);
        paintChrome();
    };

    /**
     * What the 3D canvas renders at in this window, and how much of its own pixels that is —
     * a cap means nothing without the window it applies to.
     */
    function updateDprHint(): void {
        const ratio = effectiveDpr();
        const own = window.devicePixelRatio || 1;
        const w = Math.round(window.innerWidth * ratio);
        const h = Math.round(window.innerHeight * ratio);
        // on hover only (the select stays flush right)
        dpr.title = `${w} × ${h} px (${Math.round((ratio / own) * 100)}%)`;
    }

    // Resizing the window while this is open changes the answer. Self-cleaning:
    // the dialog is removed from the DOM rather than hidden.
    const dprObserver = new ResizeObserver(() => {
        if (!overlay.isConnected) {
            dprObserver.disconnect();
            return;
        }
        updateDprHint();
    });
    dprObserver.observe(document.documentElement);

    // Options that cannot work here are disabled rather than hidden: a browser
    // has neither Steam nor the LAN host, and a desktop launched without Steam
    // never gets it back (steam.init runs once at process start). Leaving them
    // visible answers "where is Steam?" instead of raising it.
    void availableTransports().then((available) => {
        for (const option of [...mpSel.options]) {
            const id = option.value as Prefs['multiplayerTransport'];
            if (available.includes(id)) continue;
            option.disabled = true;
            // Flag rather than sniff the label: the suffix is translated, so
            // "does it already say unavailable" is not a text question.
            if (option.dataset.unavailable) continue;
            option.dataset.unavailable = '1';
            option.textContent += t('settings:mpUnavailable');
        }
    });

    syncFromPrefs();

    // Window mode is owned by the main process (window-state.json), so read the
    // live value rather than a pref — they would drift on F11 otherwise.
    if (fullscreen) {
        void win.isFullscreen().then((on) => { fullscreen.checked = on; });
        fullscreen.addEventListener('change', () => {
            void win.setFullscreen(fullscreen.checked);
        });
    }
    // Machine-specific like the window mode: lives in launch.json (read by the
    // desktop app at start), not in prefs, and "reset all" leaves it alone.
    if (vsync) {
        vsync.checked = true;
        void storage.load('launch.json').then((launch) => { vsync.checked = launch.vsync !== false; }).catch(() => {});
        vsync.addEventListener('change', () => {
            void storage.load('launch.json')
                .catch(() => ({}))
                .then((launch) => storage.save({ ...launch, vsync: vsync.checked }, 'launch.json'));
        });
    }

    debugToggle.addEventListener('change', () => updatePrefs({ debugOverlay: debugToggle.checked }));
    combat.addEventListener('change', () => updatePrefs({ combatChat: combat.checked }));
    hallNotices.addEventListener('change', () => updatePrefs({ hallNotices: hallNotices.checked }));
    shakeSel.addEventListener('change', () => {
        updatePrefs({ cameraShake: shakeSel.value as Prefs['cameraShake'] });
    });
    for (const sel of pickupSels) {
        sel.addEventListener('change', () => updatePrefs({ [sel.dataset.pref as PickupPref]: sel.value as PackPickup }));
    }
    smoothSel.addEventListener('change', () => {
        updatePrefs({ cameraSmoothing: smoothSel.value as Prefs['cameraSmoothing'] });
    });
    audioMute.addEventListener('change', () => updatePrefs({ audioMuted: audioMute.checked }));
    muteBgToggle.addEventListener('change', () => updatePrefs({ muteInBackground: muteBgToggle.checked }));
    voicesToggle.addEventListener('change', () => {
        updatePrefs({ voicesEnabled: voicesToggle.checked });
        syncFromPrefs();
    });
    voiceLangSel.addEventListener('change', () => {
        updatePrefs({ voiceLanguage: voiceLangSel.value as VoiceLanguage });
        // a sample in the new language: one of the narrator's title lines
        audio.playLogoLine(1 + Math.floor(Math.random() * LOGO_LINE_COUNT));
    });
    const onVol = (el: HTMLInputElement, key: 'masterVolume' | 'sfxVolume' | 'musicVolume' | 'uiVolume') => {
        el.addEventListener('input', () => {
            updatePrefs({ [key]: Math.max(0, Math.min(1, Number(el.value) / 100)) });
        });
    };
    onVol(masterVol, 'masterVolume');
    onVol(sfxVol, 'sfxVolume');
    onVol(musicVol, 'musicVolume');
    onVol(uiVol, 'uiVolume');
    mpSel.addEventListener('change', () => {
        updatePrefs({
            multiplayerTransport: mpSel.value as Prefs['multiplayerTransport'],
            transportChosen: true,
        });
        syncFromPrefs();
    });
    langSel.addEventListener('change', () => {
        const language = langSel.value as LanguageId;
        updatePrefs({ language });
        void (async () => {
            await setLanguage(language);
            await applyLanguageFont(language);
            syncFromPrefs();
        })();
    });

    const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
    /**
     * A change that can rebuild the running match: seconds of work, part of it blocking the
     * page. The notice is painted first (hence the two frames), and stays until the match is done.
     */
    const applyGraphics = async (change: () => Promise<void>): Promise<void> => {
        const focused = document.activeElement as HTMLElement | null;
        busy.textContent = t('menu:bootWarming');
        body.classList.add('busy');
        body.inert = true;
        // long enough to be read when there is nothing to rebuild (the main menu)
        const shown = new Promise<void>((done) => setTimeout(done, 400));
        await nextFrame();
        await nextFrame();
        try {
            await Promise.all([change(), shown]);
        } finally {
            body.inert = false;
            body.classList.remove('busy');
            busy.textContent = '';
            syncFromPrefs();
            if (focused && body.contains(focused)) focused.focus();
        }
    };

    scenery.addEventListener('change', () => {
        void applyGraphics(() => updatePrefs({ scenery: scenery.value as Prefs['scenery'] }));
    });
    ground.addEventListener('change', () => {
        void applyGraphics(() => updatePrefs({ groundEffects: ground.value as Prefs['groundEffects'] }));
    });
    fire.addEventListener('change', () => {
        // the buildings' damage follows the fire, as the presets pair them
        const fireVfx = fire.value as Prefs['fireVfx'];
        void applyGraphics(() => updatePrefs({ fireVfx, buildingDamage: buildingDamageBeside(fireVfx) }));
    });
    blood.addEventListener('change', () => {
        // battle marks: blood, stuck shafts and the fallen together (as the presets set them)
        updatePrefs(battleMarksPrefs(blood.value as Prefs['bloodFx']));
        syncFromPrefs();
    });
    dpr.addEventListener('change', () => {
        void applyGraphics(() => updatePrefs({ maxResolution: dpr.value as Prefs['maxResolution'] }));
    });
    uiScaleSel?.addEventListener('change', () => {
        const factor = Number(uiScaleSel.value) as Prefs['uiScale'];
        updatePrefs({ uiScale: factor });
        void win.setUiScale(factor);
        syncFromPrefs();
    });
    shadows.addEventListener('change', () => {
        void applyGraphics(() => updatePrefs({ shadows: shadows.value as Prefs['shadows'] }));
    });
    aa.addEventListener('change', () => {
        updatePrefs({ antialias: aa.checked });
        syncFromPrefs();
    });
    bloom.addEventListener('change', () => {
        // post effects: vignette and bloom together (and the sharpening that rides on them)
        const level = bloom.value as Prefs['bloom'];
        updatePrefs({ bloom: level, vignette: level });
        syncFromPrefs();
    });
    uiFxSel.addEventListener('change', () => {
        updatePrefs({ uiEffects: uiFxSel.value as Prefs['uiEffects'] });
        syncFromPrefs();
    });
    ao.addEventListener('change', () => {
        updatePrefs({ ao: ao.value as Prefs['ao'] });
        syncFromPrefs();
    });

    presetSel.addEventListener('change', () => {
        const preset = presetSel.value as GraphicsPreset | 'custom';
        if (preset === 'custom') return;
        void applyGraphics(() => applyGraphicsPreset(preset));
    });

    // Prefer the game wrapper over #match-ui-root (pointer-events:none shell).
    const host =
        parent.id === 'match-ui-root' && parent.parentElement ? parent.parentElement : parent;

    overlay.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;
        if (target.closest('[data-act="controls-help"]')) {
            openControlsHelp(host);
            return;
        }
        if (target.closest('[data-act="reset"]')) {
            if (!window.confirm(t('settings:resetConfirm'))) {
                return;
            }
            resetSettingsStorage();
            void (async () => {
                await applySteamLanguageDefault();
                await setLanguage(prefs().language);
                await applyLanguageFont(prefs().language);
                syncFromPrefs();
            })();
            return;
        }
        if (target === overlay || target.closest('[data-act="close"]')) {
            removeWithDialogFade(overlay, () => overlay.remove());
        }
    });
    window.addEventListener(
        'keydown',
        function onKey(e: KeyboardEvent) {
            if (e.key !== 'Escape') return;
            if (document.querySelector('.mechili-controls-help')) return;
            removeWithDialogFade(overlay, () => overlay.remove());
            window.removeEventListener('keydown', onKey);
        },
    );
    host.appendChild(overlay);
}

function row(keys: string, text: string): string {
    return (
        `<div class="ch-row">` +
        `<span class="ch-keys">${keys
            .split(' · ')
            .map((k) => `<kbd>${esc(k)}</kbd>`)
            .join('')}</span>` +
        `<span class="ch-desc">${esc(text)}</span>` +
        `</div>`
    );
}

function section(title: string, body: string): string {
    return `<section class="ch-section"><h2>${esc(title)}</h2>${body}</section>`;
}

/** `settings:controlsKeys.*` — the gesture / device labels inside a `<kbd>`.
 *  Physical key caps (W A S D, Shift+N, F11, gamepad faces) stay literal. */
function keyLabel(id: string): string {
    return t(`settings:controlsKeys.${id}`);
}

/** Full-screen controls reference — opened from Settings → Controls → Help. */
export function openControlsHelp(parent: HTMLElement): void {
    if (document.querySelector('.mechili-controls-help')) return;

    const overlay = withDialogFade(document.createElement('div'));
    overlay.classList.add('mechili-controls-help');
    overlay.style.pointerEvents = 'auto';
    overlay.innerHTML =
        `<div class="ch-box m-frame">` +
        `<div class="ch-head">` +
        `<div class="ch-title">${esc(t('settings:controlsTitle'))}</div>` +
        `<button type="button" class="m-btn-bronze primary" data-act="close">${esc(t('common:close'))}</button>` +
        `</div>` +
        `<div class="ch-body">` +
        section(
            t('settings:controlsTouch.head'),
            row(keyLabel('tap1'), t('settings:controlsTouch.tap')) +
                row(keyLabel('pinch2'), t('settings:controlsTouch.pinch')) +
                row(keyLabel('drag2'), t('settings:controlsTouch.pan')) +
                row(keyLabel('drag3'), t('settings:controlsTouch.orbit')),
        ) +
        section(
            t('settings:controlsMouse.head'),
            row(keyLabel('leftClick'), t('settings:controlsMouse.select')) +
                row(keyLabel('leftDrag'), t('settings:controlsMouse.box')) +
                row(keyLabel('rightClick'), t('settings:controlsMouse.cancel')) +
                row(keyLabel('rightDrag'), t('settings:controlsMouse.pan')) +
                row(keyLabel('middleClick'), t('settings:controlsMouse.rotate')) +
                row(keyLabel('middleDrag'), t('settings:controlsMouse.orbit')) +
                row(keyLabel('wheel'), t('settings:controlsMouse.zoom')) +
                row(keyLabel('edges'), t('settings:controlsMouse.edgePan')) +
                row(keyLabel('speedButton'), t('settings:controlsMouse.speed')),
        ) +
        section(
            t('settings:controlsKeyboard.head'),
            row(`W A S D · ${keyLabel('arrows')}`, t('settings:controlsKeyboard.pan')) +
                row('Q · E', t('settings:controlsKeyboard.heading')) +
                row('+ · −', t('settings:controlsKeyboard.zoom')) +
                row('Home', t('settings:controlsKeyboard.resetView')) +
                row('R', t('settings:controlsKeyboard.rotate')) +
                row('Delete · Backspace', t('settings:controlsKeyboard.sellNew', { defaultValue: 'Sell what you bought this round' })) +
                row('Escape', t('settings:controlsKeyboard.pause')) +
                row('Enter', t('settings:controlsKeyboard.chat')) +
                row('F11 · Alt+Enter', t('settings:controlsKeyboard.fullscreen')),
        ) +
        section(
            t('settings:controlsGamepad.head'),
            row(keyLabel('leftStick'), t('settings:controlsGamepad.cursor')) +
                row(keyLabel('rightStick'), t('settings:controlsGamepad.pan')) +
                row(`RB + ${keyLabel('rightStick')}`, t('settings:controlsGamepad.orbit')) +
                row('LB', t('settings:controlsGamepad.views')) +
                row('A', t('settings:controlsGamepad.click')) +
                row('B', t('settings:controlsGamepad.cancel')) +
                row('D-Pad', t('settings:controlsGamepad.dpad')) +
                row('Y', t('settings:controlsGamepad.endDeploy')) +
                row('X', t('settings:controlsGamepad.rotate')) +
                row('Start', t('settings:controlsGamepad.pause')) +
                row('Back / Select', t('settings:controlsGamepad.resetView')) +
                row('LT · RT', t('settings:controlsGamepad.zoom')) +
                row('L3', t('settings:controlsGamepad.prevPack')) +
                row('R3', t('settings:controlsGamepad.nextPack')) +
                // the trackpads (Steam Controller, Deck) and any rebinding: Steam's own layout for the game
                (steam.isAvailable()
                    ? `<label class="s-row"><input type="checkbox" data-act="swap-pads"${prefs().swapTrackpads ? ' checked' : ''} /> ${esc(t('settings:controlsGamepad.swapPads'))}</label>` +
                      `<p class="ch-note">${esc(t('settings:controlsGamepad.steamNote'))}</p>` +
                      `<button type="button" class="m-btn-bronze" data-act="steam-pad">${esc(t('settings:controlsGamepad.steamLayout'))}</button>`
                    : ''),
        ) +
        section(
            t('settings:debugHelp.head'),
            `<p class="ch-note">${esc(t('settings:debugHelp.note'))}</p>` +
                row('Shift+N', t('settings:debugHelp.scene')) +
                row('Shift+X', t('settings:debugHelp.season')) +
                row('Shift+V', t('settings:debugHelp.weather')) +
                row('Shift+Y', t('settings:debugHelp.timeOfDay')) +
                row('Shift+U', t('settings:debugHelp.spawnAll')) +
                row('Ctrl+Shift+U', t('settings:debugHelp.spawnAllPlus')) +
                row('Shift+P', t('settings:debugHelp.secretUnits')) +
                row('Shift+H', t('settings:debugHelp.hordePacks')) +
                row('Shift+I', t('settings:debugHelp.skipRound')) +
                row('Shift+K', t('settings:debugHelp.killStronghold')) +
                row('Shift+C', t('settings:debugHelp.cinema')) +
                row('Shift+T', t('settings:debugHelp.material')) +
                row('Shift+1 … 7', t('settings:debugHelp.layers')) +
                row('Shift+0', t('settings:debugHelp.layersOn')),
        ) +
        `</div>` +
        `</div>`;

    const close = (): void => {
        removeWithDialogFade(overlay, () => overlay.remove());
        window.removeEventListener('keydown', onKey, true);
    };
    const onKey = (e: KeyboardEvent): void => {
        if (e.key !== 'Escape') return;
        e.stopImmediatePropagation();
        close();
    };
    overlay.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;
        if (target === overlay || target.closest('[data-act="close"]')) close();
        if (target.closest('[data-act="steam-pad"]')) void steam.openControllerConfig();
    });
    overlay.addEventListener('change', (e) => {
        const box = (e.target as HTMLElement).closest<HTMLInputElement>('[data-act="swap-pads"]');
        if (box) updatePrefs({ swapTrackpads: box.checked });
    });
    window.addEventListener('keydown', onKey, true);
    parent.appendChild(overlay);
}
