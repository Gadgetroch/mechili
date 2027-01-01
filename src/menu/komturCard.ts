/**
 * The lobby's Komtur card: his picture and how strong his waves are, as a row
 * of skulls on a track that catches fire up to the chosen one. The room's
 * setting itself stays a (hidden) select, `.cg-horde`, which the lobby form
 * reads like every other — the card shows it and changes it.
 */
import { HORDE_ALGORITHMS, hordeAlgorithmById } from '../game/hordeAlgorithms';
import { t } from '../i18n';
import { iconHtml } from '../ui/iconAtlas';
import portraitUrl from '../../assets/lore/komtur/03-komtur.webp?url';

export function komturCardHtml(): string {
    const stops = HORDE_ALGORITHMS.map(
        (a, i) =>
            `<button type="button" class="m-komtur-stop" role="radio" data-horde="${a.id}" style="--i:${i}">` +
            `<span class="m-komtur-mark">${i === 0 ? '' : iconHtml('ui-horde', 'm-komtur-skull')}</span>` +
            `<span class="m-komtur-name"></span></button>`,
    ).join('');
    return (
        `<div class="m-komtur" style="--portrait:url('${portraitUrl}');--stops:${HORDE_ALGORITHMS.length}">` +
        `<label style="display:none"><select class="cg-horde"></select></label>` +
        `<div class="m-komtur-head"><span class="m-komtur-title"></span><span class="m-komtur-note"></span></div>` +
        `<div class="m-komtur-track" role="radiogroup">${stops}</div>` +
        `</div>`
    );
}

/** the two halves of a strength's line: its name, and what it means */
function halves(id: string): [string, string] {
    const [name, ...rest] = hordeAlgorithmById(id).describe().split(/\s*— /);
    return [name ?? '', rest.join('— ')];
}

export class KomturCard {
    private readonly el: HTMLElement;
    private readonly stops: HTMLButtonElement[];

    constructor(private readonly select: HTMLSelectElement) {
        this.el = select.closest<HTMLElement>('.m-komtur')!;
        this.stops = [...this.el.querySelectorAll<HTMLButtonElement>('.m-komtur-stop')];
        this.stops.forEach((b, i) => {
            b.addEventListener('click', () => this.pick(i));
            b.addEventListener('keydown', (e) => {
                const ahead = this.el.matches(':dir(rtl)') ? 'ArrowLeft' : 'ArrowRight';
                const back = ahead === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
                const step = e.key === ahead || e.key === 'ArrowUp' ? 1 : e.key === back || e.key === 'ArrowDown' ? -1 : 0;
                const to = this.stops[i + step];
                if (!step || !to) return;
                e.preventDefault();
                to.focus();
                this.pick(i + step);
            });
        });
    }

    private pick(i: number): void {
        const id = this.stops[i]!.dataset.horde!;
        if (this.select.disabled || this.select.value === id) return;
        this.select.value = id;
        this.select.dispatchEvent(new Event('change'));
    }

    /** shows the select's value, its names in the current language, and whether it may be changed */
    sync(): void {
        const at = Math.max(0, this.stops.findIndex((b) => b.dataset.horde === this.select.value));
        this.el.style.setProperty('--at', String(at));
        this.el.classList.toggle('is-off', at === 0);
        this.el.classList.toggle('is-max', at === this.stops.length - 1);
        this.el.classList.toggle('is-changed', this.select.classList.contains('is-changed'));
        // how many times the weakest strength's income this one has (Ultra's 5.7 reads as 6)
        const strength = HORDE_ALGORITHMS[at]!;
        const factor = Math.round(strength.income() / HORDE_ALGORITHMS[1]!.income());
        this.el.querySelector('.m-komtur-title')!.textContent = factor > 1 ? `${factor}× ${t('menu:horde')}` : t('menu:horde');
        this.el.querySelector('.m-komtur-track')!.setAttribute('aria-label', t('menu:horde'));
        this.el.querySelector('.m-komtur-note')!.textContent =
            at === 0 ? halves('off')[1] : t(`menu:komturMood.${strength.id}`);
        this.stops.forEach((b, i) => {
            b.querySelector('.m-komtur-name')!.textContent = halves(b.dataset.horde!)[0];
            b.classList.toggle('is-lit', i > 0 && i <= at);
            b.classList.toggle('is-active', i === at);
            b.setAttribute('aria-checked', i === at ? 'true' : 'false');
            b.tabIndex = i === at ? 0 : -1;
            b.disabled = this.select.disabled;
        });
    }
}
