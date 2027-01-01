import { moneyHtml } from './iconAtlas';

/** one sellable piece on screen: `x`/`y` where its tag's lower edge sits, in px of the parent */
export interface SaleTag {
    id: number;
    value: number;
    x: number;
    y: number;
}

/** What each piece on the board brings when sold: a small tag over it while the sell spell is in hand. */
export class SaleTags {
    private readonly el = document.createElement('div');
    private readonly tags = new Map<number, { el: HTMLDivElement; value: number; hovered: boolean }>();

    constructor(parent: HTMLElement) {
        this.el.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:5;';
        parent.appendChild(this.el);
    }

    /** shows exactly these (none: all gone); the one under the pointer larger and in front */
    sync(list: readonly SaleTag[], hoveredId: number | null): void {
        if (list.length === 0 && this.tags.size === 0) return;
        const shown = new Set<number>();
        for (const { id, value, x, y } of list) {
            shown.add(id);
            let tag = this.tags.get(id);
            if (!tag) {
                const el = document.createElement('div');
                el.style.cssText =
                    'position:absolute;left:0;top:0;padding:1px 6px;border-radius:6px;white-space:nowrap;' +
                    'font:bold 13px sans-serif;color:#ffe9a8;background:rgba(20,14,8,0.8);border:1px solid rgba(255,214,120,0.45);';
                this.el.appendChild(el);
                this.tags.set(id, (tag = { el, value: NaN, hovered: false }));
            }
            if (tag.value !== value) {
                tag.value = value;
                tag.el.innerHTML = moneyHtml(`+${value}`);
            }
            const hovered = id === hoveredId;
            if (tag.hovered !== hovered) {
                tag.hovered = hovered;
                tag.el.style.fontSize = hovered ? '19px' : '13px';
                tag.el.style.zIndex = hovered ? '1' : '';
                tag.el.style.borderColor = hovered ? '#ffd678' : 'rgba(255,214,120,0.45)';
            }
            tag.el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-100%)`;
        }
        for (const [id, tag] of this.tags) {
            if (shown.has(id)) continue;
            tag.el.remove();
            this.tags.delete(id);
        }
    }

    destroy(): void {
        this.el.remove();
        this.tags.clear();
    }
}
