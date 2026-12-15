/**
 * @symbol #repo-room
 *
 * #repo-room (spec §3.10, 8.3:linked-sessions slices 7-9): the room's kernel core. Pure modules; nothing here is
 * wired to the supervisor, the kernel MCP server, the dispatcher, the git verbs or the permission path yet.
 */
export * from './identity.js';
export * from './lanes.js';
export * from './fold.js';
export * from './footprint.js';
export * from './leases.js';
