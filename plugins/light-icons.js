// The game copies the picture of all its icons, as text, into each icon shown; it is given a short address to the same picture instead.
(() => {
    const ATLAS = /\/icons[^/]*\.webp(?:\?|$)/;
    const atlases = new WeakSet();

    const { fetch } = window;
    window.fetch = async function (...given) {
        const answer = await fetch.apply(this, given);
        if (answer.ok && ATLAS.test(answer.url)) {
            const { blob } = answer;
            answer.blob = async () => {
                const image = await blob.call(answer);
                atlases.add(image);
                return image;
            };
        }
        return answer;
    };

    const { readAsDataURL } = FileReader.prototype;
    FileReader.prototype.readAsDataURL = function (file) {
        if (!atlases.has(file)) return readAsDataURL.call(this, file);
        const address = URL.createObjectURL(file);
        Object.defineProperty(this, 'result', { configurable: true, get: () => address });
        queueMicrotask(() => this.dispatchEvent(new ProgressEvent('load')));
        return undefined;
    };
})();
