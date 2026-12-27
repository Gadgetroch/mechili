/**
 * The player's plate, top left of the main menu: the very chip a match shows top left (the
 * commander's portrait in its old frame, the banner hanging out of it, the name under it —
 * hudStyles' .mechili-fightbar, injected for the menu too). The banner is filled by how far
 * this player has come through the tutorial and the campaigns (lessons + levels won), and
 * where a match shows the hit points it shows the MMR. Click: the profile dialog.
 */
import { builtInCampaigns, campaignSummary, completedLevels } from '../game/campaign';
import { getCachedProfile } from '../game/account';
import { getAvatarDataUrl } from '../game/avatar';
import { getPlayerName } from '../game/player';
import { doneTutorialLessons } from '../game/tutorialProgress';

/** the tutorial's lessons (menu data-mode tutorial-N) */
const TUTORIAL_LESSONS = [1, 2, 3, 4, 6, 7];

/** lessons and campaign levels won, of all there are */
export function playerProgress(): { done: number; total: number } {
    const lessons = new Set(doneTutorialLessons());
    let done = TUTORIAL_LESSONS.filter((id) => lessons.has(id)).length;
    let total = TUTORIAL_LESSONS.length;
    for (const campaign of builtInCampaigns()) {
        const levels = campaignSummary(campaign).scenarios;
        const won = completedLevels(campaign.id);
        total += levels.length;
        done += levels.filter((sc) => won.has(sc.id)).length;
    }
    return { done, total };
}

export interface ProfilePlate {
    el: HTMLElement;
    /** name, picture, MMR and progress again */
    refresh(): void;
}

export function createProfilePlate(opts: { onOpen: () => void; title: (done: number, total: number) => string }): ProfilePlate {
    const el = document.createElement('div');
    el.className = 'mechili-fightbar m-profile-plate';
    const stack = document.createElement('div');
    stack.className = 'fighter-stack player';
    const card = document.createElement('div');
    card.className = 'fighter player';
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    // (data-act: the controller's cursor counts it among the buttons to step to)
    card.dataset.act = 'profile';
    card.addEventListener('click', () => opts.onOpen());
    card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            opts.onOpen();
        }
    });

    const group = document.createElement('div');
    group.className = 'portrait-group';
    const portrait = document.createElement('div');
    portrait.className = 'portrait main';
    const mount = document.createElement('div');
    mount.className = 'portrait-mount';
    mount.append(portrait);
    group.append(mount);

    const track = document.createElement('div');
    track.className = 'hp-track';
    const lag = document.createElement('div');
    lag.className = 'hp-lag';
    const fill = document.createElement('div');
    fill.className = 'hp-fill';
    const val = document.createElement('span');
    val.className = 'hp-val';
    track.append(lag, fill, val);
    const name = document.createElement('span');
    name.className = 'fname';
    const info = document.createElement('div');
    info.className = 'fighter-info';
    info.append(track, name);

    card.append(group, info);
    stack.append(card);
    el.append(stack);

    const refresh = () => {
        const n = getPlayerName();
        name.textContent = n;
        name.classList.toggle('tall', /\p{Lu}/u.test(n));
        // the picture: the avatar, or the match's empty-frame mark
        const avatar = getAvatarDataUrl();
        portrait.replaceChildren();
        portrait.classList.toggle('empty', !avatar);
        if (avatar) {
            const img = document.createElement('img');
            img.className = 'fighter-portrait-img';
            img.alt = '';
            img.draggable = false;
            img.src = avatar;
            portrait.append(img);
        } else {
            const mark = document.createElement('span');
            mark.className = 'portrait-placeholder';
            mark.setAttribute('aria-hidden', 'true');
            portrait.append(mark);
        }
        // the banner: progress; its number: the MMR (none offline — no profile yet)
        const { done, total } = playerProgress();
        const p = total > 0 ? done / total : 0;
        // (a sliver even at nothing: the banner hangs out of the frame)
        const shown = Math.max(0.04, p);
        fill.style.transform = `scaleX(${shown})`;
        track.style.setProperty('--hp', String(shown));
        val.style.setProperty('--hp', String(shown));
        const mmr = getCachedProfile()?.mmr;
        val.textContent = mmr !== undefined ? String(mmr) : '';
        // (not `hidden`: the fight bar's display:flex would win over it)
        val.style.display = mmr === undefined ? 'none' : '';
        val.classList.toggle('outside', shown < 0.9);
        card.title = opts.title(done, total);
    };
    refresh();
    return { el, refresh };
}
