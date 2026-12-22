/**
 * @symbol #repo-room
 *
 * #repo-room (spec §3.10, 8.3:linked-sessions slices 7-11): the room. identity, lanes, fold, footprint and leases are
 * the pure core; lines and fence are the pure text shapes; gate is the pure permission gate; service is the one owner
 * of the state in a running kernel (membership, the queue, the timer, the HEAD watchers, the three gates) and verbs
 * are the four tools of the kernel's `gnomon` MCP server. status and requests are the human's surface (slice 12): the
 * dispatcher serves `status.rooms` and the two lease requests from them.
 */
export * from './path-alias.js';
export * from './identity.js';
export * from './lanes.js';
export * from './fold.js';
export * from './footprint.js';
export * from './leases.js';
export * from './lines.js';
export * from './gate.js';
export * from './fence.js';
export * from './status.js';
export * from './service.js';
export * from './requests.js';
export * from './verbs.js';
