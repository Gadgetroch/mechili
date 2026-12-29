/**
 * Older builds stay online next to the current one, each under a page of its own
 * (`play-<version>-<build>.html`, written by the build, kept by the deploy with the assets it
 * names): a match started before an update is finished with the build it was started with.
 */
/** content and code: changes with every commit that touches the game, even when the version does not */
export const BUILD_ID: string = __BUILD_ID__;

const pageOf = (version: number, build: string): string => `play-${version}-${build.slice(0, 8)}.html`;

/** The address, on this same site, of the build a match was started with; null = this one, or no longer online. */
export async function findBuild(version: number, build: string): Promise<string | null> {
    if (!Number.isInteger(version) || !/^[a-f0-9]{8}/.test(build) || build === BUILD_ID) return null;
    const page = pageOf(version, build);
    if (location.pathname.endsWith(`/${page}`)) return null;
    const answer = await fetch(page, { method: 'HEAD', cache: 'no-cache' }).catch(() => null);
    return answer?.ok ? new URL(page, location.href).href : null;
}

/** On an older build's page without a match to finish: back to the current game. */
export function leaveOldBuild(): boolean {
    if (!/\/play-\d+-[a-f0-9]{8}\.html$/.test(location.pathname)) return false;
    location.replace(new URL('./', location.href).href);
    return true;
}
