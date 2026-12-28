# Plugins (experimental)

**Experimental until the release (March 2027) — then removed or replaced.** Small scripts that run
next to the game, to try an idea quickly (performance, visuals, comfort) before it is built into the
game properly. Idea and first version: Gadgetroch (PR #4).

## Who loads them

- **Dev server** (`npm run dev`): the files listed under `enabled` in `plugins.json`.
- **A build**: only those named in `MELODAN_PLUGINS` — `MELODAN_PLUGINS=a.js,b.js npm run build`,
  or `MELODAN_PLUGINS=all`. `plugins.json` is ignored by builds.
- **The official builds (Steam, melodan.com) never load any.**

Only files from this folder are loaded — never from an address, a link or another player.

## The game shows them

- In a room's chat, once: `🧩 Plugins: …` — everyone sees that this game runs with plugins.
- In every diagnostics report (desyncs, errors), as `plugins`.

## Writing one

One plain script, without imports. The game sends two events on `window`:

| Event | When |
| --- | --- |
| `mechili:match` | A match is ready: board, HUD and effects exist |
| `mechili:match-end` | The match is about to be torn down |

`event.detail` is `{ api, game }`. `api` (now 1) is raised when the events change; `game` is the
running `Game` — an **internal** object that changes with any version, so check that what you use
exists. See `example.js`.

## The one rule

**A plugin may change the drawing, the HUD and the pace of frames — never the simulation or the
commands.** Both players compute the same battle; a change on one side ends in a desync.
