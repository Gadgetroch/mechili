// Writes steam_notifications/tokens.vdf, the texts of backend/steam.php for Steamworks
// (Community > Async Localization), from the sentences of the game: node scripts/gen-steam-notification-texts.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
export const vdfFile = join(root, 'steam_notifications/tokens.vdf');

// the game's language codes and Steam's names for them
const LANGUAGES = {
    ar: 'arabic', bg: 'bulgarian', zh: 'schinese', 'zh-Hant': 'tchinese', cs: 'czech', da: 'danish', nl: 'dutch', en: 'english',
    fi: 'finnish', fr: 'french', de: 'german', el: 'greek', hu: 'hungarian', id: 'indonesian', it: 'italian', ja: 'japanese',
    ko: 'koreana', ms: 'malay', nb: 'norwegian', pl: 'polish', pt: 'portuguese', 'pt-BR': 'brazilian', ro: 'romanian',
    ru: 'russian', es: 'spanish', 'es-419': 'latam', sv: 'swedish', th: 'thai', tr: 'turkish', uk: 'ukrainian', vi: 'vietnamese',
};

const quoted = (text) => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

export function steamTexts() {
    const languages = Object.entries(LANGUAGES).map(([code, steam]) => {
        const { correspondence } = JSON.parse(readFileSync(join(root, 'locales', code, 'menu.json'), 'utf8'));
        const tokens = {
            melodan_match: 'Melodan: {{names}}',
            melodan_your_turn: correspondence.yourTurn,
            melodan_waiting: correspondence.waiting,
            melodan_commander: correspondence.alertCommander,
            melodan_round: correspondence.alertRound,
        };
        const lines = Object.entries(tokens).map(([token, text]) => `\t\t\t${quoted(token)}\t\t${quoted(text)}`);
        return `\t${quoted(steam)}\n\t{\n\t\t"Tokens"\n\t\t{\n${lines.join('\n')}\n\t\t}\n\t}`;
    });
    return `"lang"\n{\n${languages.join('\n')}\n}\n`;
}

if (process.argv[1] === import.meta.filename) writeFileSync(vdfFile, steamTexts());
