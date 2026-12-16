/**
 * @symbol #gui-room
 *
 * #gui-room: the seam between the session rail and the room leaf (design 2d: roster, leases, notices).
 * The leaf is not built here. `ROOM_LEAF_READY` is false, so the rail draws no room key, and `openRoomLeaf` opens
 * nothing. The rail's view model already carries each room key's counts (core/room.ts RoomKeyView), and the room
 * state keeps the rows a leaf composes its notices from (RoomState.notices) and the "seen" mark of a room
 * (RoomState.markSeen).
 */

/** Whether the rail draws the room key. */
export const ROOM_LEAF_READY: boolean = false;

/** Open the room leaf of one repo, from the key that was pressed (focus returns to it when the leaf folds). */
export function openRoomLeaf(repoId: string, opener: HTMLElement | null): void {
  void repoId;
  void opener;
}
