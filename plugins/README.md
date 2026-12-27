# Plugins

Small scripts that run next to the game: comfort, visuals, performance. **None is enabled by default**, and without any the page is the same as before: the game only sends two events that nobody hears.

## Turning some on

List them in `plugins.json`, under `enabled`:

```json
{ "enabled": ["calm-scene.js", "vivid.js"] }
```

Or for one build only: `MELODAN_PLUGINS=all npm run build`, or `MELODAN_PLUGINS=calm-scene.js,vivid.js npm run build`.

The enabled files are copied to `dist/plugins/` and loaded by `index.html` before the game. Nothing is ever loaded from another address, a link or another player.

## Available

| File | What it does | Changes the picture |
| --- | --- | --- |
| `calm-shop.js` | Rebuilds the shop and the top bar three times per second instead of every frame when nothing changed | no |
| `calm-frames.js` | Deployment: 30 fps after 2 s without input, 20 after 15 s. Battles: 30 fps on touch devices | no |
| `calm-page.js` | Skips writing a text that is already there, so no layout pass for nothing | no |
| `calm-scene.js` | Keeps the matrices of 3D objects that did not move (three.js r185 only) | no |
| `calm-battle.js` | Keeps repeated battle and HUD computations for a moment; results stay identical | no |
| `calm-effects.js` | Contact shading (AO) at half resolution at most: only Ultra changes | barely |
| `sharp.js` | Resolution that adapts to what the device can keep up with | yes |
| `warm.js` | Decodes large textures off the page and makes the fire texture early | no |
| `light-icons.js` | Icon atlas as a short `blob:` address instead of a data URL | no |
| `vivid.js` | Stronger low sun, cloud shadows, lit edges, richer colours, a title when a battle starts | yes |
| `graphics.js` | Starts on High on a capable computer, once, never lowering a setting | yes |
| `room-link.js` | Keeps a lobby reachable when the host's phone sleeps | no |

Measurements and details: https://github.com/Gadgetroch/melodan-performance-plugins

## Writing one

A plugin is one plain script, without imports. The game sends two events on `window`:

| Event | When |
| --- | --- |
| `mechili:match` | A match is ready: board, HUD and effects exist |
| `mechili:match-end` | The match is about to be torn down |

`event.detail` is `{ api, game }`. `api` is raised when the events change; `game` is the running `Game`, an internal object that can change with any version, so check that what you use exists.

```js
(() => {
    window.addEventListener('mechili:match', ({ detail: { api, game } }) => {
        if (api === 1) console.log('round', game.round);
    });
})();
```

Then add the file to `available` in `plugins.json`.

## The one rule

**A plugin may change the drawing, the HUD and the pace of frames, never the simulation or the commands.** Both players compute the same battle; a change on one side ends in a desync.
