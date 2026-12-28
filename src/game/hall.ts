/**
 * The hall of this process: under Steam the Steam lobby one (steamHall.ts), anywhere else the
 * PeerJS one (webHall.ts) — the web build is the test bench, several tabs see one another.
 */

import { steam } from 'steam-electron-build/native';
import type { Hall } from './hallCommon';
import { SteamHall } from './steamHall';
import { WebHall } from './webHall';

export type { Hall, HallEvent, HallJoin, HallLine, HallMember, HallRoom, HallStatus } from './hallCommon';

export const hall: Hall = steam.isAvailable() ? new SteamHall() : new WebHall();
