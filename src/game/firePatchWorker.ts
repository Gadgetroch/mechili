/** Bakes the fire patches' tile away from the page (see firePatchTexture). */
import { bakeFirePatches } from './firePatchBake';

self.onmessage = (e: MessageEvent<number>) => {
    const data = bakeFirePatches(e.data);
    self.postMessage(data, { transfer: [data.buffer] });
};
