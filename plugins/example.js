// Example plugin: logs each match's start and end. Enable it in plugins.json to try it.
(() => {
    window.addEventListener('mechili:match', ({ detail: { api, game } }) => {
        if (api !== 1) return; // the events changed: this script no longer knows them
        console.info('[example plugin] match ready, round', game.round);
    });
    window.addEventListener('mechili:match-end', () => console.info('[example plugin] match over'));
})();
