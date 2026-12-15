/**
 * @symbol #repo-room
 *
 * #repo-room (spec §3.10, 8.3:linked-sessions slices 7-11): the room. identity, lanes, fold, footprint and leases are
 * the pure core; lines and fence are the pure text shapes; gate is the pure permission gate; service is the one owner
 * of the state in a running kernel (membership, the queue, the timer, the HEAD watchers, the three gates) and verbs
 * are the four tools of the kernel's `gnomon` MCP server. The dispatcher does not read the room yet (slice 12).
 */
export * from './identity.js';
export * from './lanes.js';
export * from './fold.js';
export * from './footprint.js';
export * from './leases.js';
export * from './lines.js';
export * from './gate.js';
export * from './fence.js';
export * from './service.js';
export * from './verbs.js';
