/**
 * @symbol #repo-room
 *
 * #repo-room (spec §3.10, 8.3:linked-sessions slices 7-10): the room. identity, lanes, fold, footprint and leases are
 * the pure core; lines and fence are the pure text shapes; service is the one owner of the state in a running kernel
 * (membership, the queue, the timer) and verbs are the four tools of the kernel's `gnomon` MCP server. The permission
 * path, the git verbs, loop land and the dispatcher do not read the room yet.
 */
export * from './identity.js';
export * from './lanes.js';
export * from './fold.js';
export * from './footprint.js';
export * from './leases.js';
export * from './lines.js';
export * from './fence.js';
export * from './service.js';
export * from './verbs.js';
