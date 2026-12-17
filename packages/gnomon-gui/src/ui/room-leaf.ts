/**
 * @symbol #gui-room
 *
 * #gui-room: the seam between the session rail and the room leaf (design 2d: roster, leases, notices). The leaf itself
 * is ui/room-panel.ts; app.ts mounts it once and gives it to this seam (`setRoomPanel`), and the rail's room key calls
 * `openRoomLeaf`. `ROOM_LEAF_READY` is true, so the rail draws the room key (a kernel without the hello feature
 * `rooms` still gets no key: core/room.ts buildRail gives its groups no roomKey).
 */
import type { RoomPanel } from './room-panel.js';

/** Whether the rail draws the room key. */
export const ROOM_LEAF_READY: boolean = true;

let panel: RoomPanel | null = null;
/** The page's one room leaf (app.ts, at mount). */
export function setRoomPanel(p: RoomPanel | null): void {
  panel = p;
}

/** Open the room leaf of one repo, from the key that was pressed (focus returns to it when the leaf folds). */
export function openRoomLeaf(repoId: string, opener: HTMLElement | null): void {
  panel?.open(repoId, opener);
}
