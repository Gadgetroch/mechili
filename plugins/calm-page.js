// The game writes the same texts again at each frame (round, timer, prices); an identical text is no longer written, so the browser no longer redoes its layout for nothing.
(() => {
    const text = Object.getOwnPropertyDescriptor(window.Node?.prototype ?? {}, 'textContent');
    if (!text?.set) return;
    const TEXT = 3;

    Object.defineProperty(window.Node.prototype, 'textContent', {
        ...text,
        set(value) {
            const only = this.firstChild;
            if (only !== null && only.nodeType === TEXT && only.nextSibling === null && only.data === String(value ?? '')) return;
            text.set.call(this, value);
        },
    });
})();
