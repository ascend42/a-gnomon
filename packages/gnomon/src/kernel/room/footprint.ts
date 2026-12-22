/**
 * @symbol #repo-room
 *
 * #repo-room footprint (spec §3.10 "Concepts", 8.3:linked-sessions slice 8; G-ROOM-02): the repo-relative paths the
 * kernel saw a participant's file tools write. NO AGENT CALL FEEDS IT: it is derived only from rows the kernel
 * already writes for an allowed file-tool write, so a session that never calls a room tool still has one. The one
 * other source is the kernel's own call `Footprints.wrote`, for a local-model session's write after the kernel allowed
 * its write check (that write leaves no row of FOOTPRINT_KINDS).
 *
 * The two row shapes (both kernel-signed; `file.written` is checked with contracts `validateKindPayload`, and
 * `approval.auto`, which has no closed check there, field by field):
 *   approval.auto{hsid, tool, path, …}   a file-tool request the kernel allowed with no card (run mode auto-edits, an
 *                                        Always rule). `path` is the ABSOLUTE landing path (auto-edits.ts), so it is
 *                                        placed under one of the session's edit roots. A row with no path, a path
 *                                        outside every root, or a tool that is not a file tool (the read-only Bash
 *                                        pass also carries a path: the folder it ran in) is not a write.
 *   file.written{hsid, path, tool, root?} the accepted result of an editing tool, whichever way its request was
 *                                        allowed (a card the human approved, or a pass). `path` is relative to
 *                                        `root`. `tool: 'sweep'` (the kernel's git-status diff after a tainted
 *                                        command) is not a file tool and is left out.
 * A write that passed with no card writes both rows; a path counts once.
 *
 * AS WRITTEN OR FOLDED (Aegis's question). The source rows are not the room's and carry the path AS WRITTEN. The
 * footprint keeps each path as written, in NFC (what `status.rooms` and `room.overlap{path}` carry), and COMPARES
 * through `pathKey`: NFC, and lower-cased on darwin, whose default file system folds case. A lease target is the
 * other way round: `lease.*` rows carry the key itself (leases.ts), so a lease prefix test is a plain string test.
 *
 * The newest ROOM_CAPS.footprint (64) paths are listed, newest first, and `n` counts the distinct paths written. The
 * count is exact up to FOOTPRINT_TRACK_MAX distinct paths per participant and stays there past it (bounded memory).
 */
import * as path from 'node:path';
import { HSID_PATTERN, ROOM_CAPS, isRoomFilePath, validateKindPayload, type RoomLane } from '@a-company/gnomon-contracts';
import { FILE_WRITE_TOOL_SET } from '../supervisor/intake-sources.js';

/** The rows a footprint is derived from (log.read kinds). */
export const FOOTPRINT_KINDS: readonly string[] = Object.freeze(['approval.auto', 'file.written']);
/** Distinct paths remembered per participant, so `n` can count them. */
export const FOOTPRINT_TRACK_MAX = 4096;

export interface FootprintRow {
  kind: string;
  principal?: string;
  payload?: unknown;
}
/** One folder a session's file tools may write under, and where it sits in its checkout. */
export interface FootprintRoot {
  /** the root's realpath (what `approval.auto{path}` starts with and `file.written{root}` names) */
  root: string;
  /** the root's own path relative to ITS checkout's top, '/'-separated; '' or absent when it is the top */
  prefix?: string;
  /**
   * The lane of the checkout the root is in. A session's roots are not all in the lane it stands in: a kernel worktree
   * under its folder is another lane. Absent: the session's own lane (a caller that names no lanes).
   */
  lane?: RoomLane;
}
/** A path placed in a checkout: repo-relative (NFC), and the lane of that checkout when its root named one. */
export interface PlacedPath {
  rel: string;
  lane?: RoomLane;
}
/** `Footprints.relOf`: where a path sits, and whether a room row can carry it. */
export interface GatePlace extends PlacedPath {
  /** false: `rel` is not a room file path (a backslash, a control character, over ROOM_PATH_MAX). It is compared, and never written to a row or a line. Nothing in the source reads this yet: it is for the footprint's count of such writes. */
  nameable: boolean;
}
const laneTag = (lane: RoomLane | undefined): string => (lane === undefined ? '' : lane.kind === 'main' ? 'main' : `wt:${lane.name ?? ''}`);
export interface Footprint {
  /** distinct paths written */
  n: number;
  /** the newest ROOM_CAPS.footprint of them, newest first, as written (NFC) */
  paths: string[];
}

/** The comparison key of a repo-relative path: NFC, and lower-cased where the file system folds case (darwin). */
export function pathKey(p: string, platform: string = process.platform): string {
  const nfc = p.normalize('NFC');
  return platform === 'darwin' ? nfc.toLowerCase().normalize('NFC') : nfc;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function join(prefix: string | undefined, rel: string): string {
  const pre = (prefix ?? '').replace(/^\/+|\/+$/g, '');
  return pre === '' ? rel : `${pre}/${rel}`;
}

/**
 * The repo-relative path one row says was written, as written and in NFC, or null (not a file-tool write, not the
 * kernel's row, or a path that cannot be placed under a root).
 */
export function footprintPathOf(row: FootprintRow, o: { kernelPrincipal: string; roots: readonly FootprintRoot[]; platform?: string }): string | null {
  return footprintPlaceOf(row, o)?.rel ?? null;
}
/** `footprintPathOf`, with the lane of the root the path was placed under. */
export function footprintPlaceOf(row: FootprintRow, o: { kernelPrincipal: string; roots: readonly FootprintRoot[]; platform?: string }): PlacedPath | null {
  if (row.principal !== o.kernelPrincipal || !isObj(row.payload)) return null;
  if (!FOOTPRINT_KINDS.includes(row.kind)) return null;
  const p = row.payload;
  // file.written has a closed contract check; approval.auto has none (event.ts), so its three fields are checked here
  if (row.kind === 'file.written' ? validateKindPayload(row.kind, p).length > 0 : typeof p.hsid !== 'string' || !HSID_PATTERN.test(p.hsid)) return null;
  if (typeof p.tool !== 'string' || !FILE_WRITE_TOOL_SET.has(p.tool) || typeof p.path !== 'string') return null;
  let placed: PlacedPath | null = null;
  if (row.kind === 'file.written') {
    const at = typeof p.root === 'string' ? o.roots.find((r) => r.root === p.root) : o.roots.length === 1 ? o.roots[0] : undefined;
    if (at) placed = { rel: join(at.prefix, p.path), ...(at.lane ? { lane: at.lane } : {}) };
  } else {
    placed = relUnderRoots(p.path, o.roots, o.platform);
  }
  if (placed === null) return null;
  const nfc = placed.rel.normalize('NFC');
  return isRoomFilePath(nfc) ? { ...placed, rel: nfc } : null;
}

/**
 * An absolute path placed under the DEEPEST root that holds it (a worktree under a session's folder wins over the
 * folder), '/'-separated from that root's checkout top; null: under none. Lexical: no file is read.
 */
export function relUnderRoots(abs: string, roots: readonly FootprintRoot[], platform?: string): PlacedPath | null {
  const darwin = (platform ?? process.platform) === 'darwin';
  // darwin: the landing path and the root may differ in case only. Only the part as long as the root is compared, so a
  // name below the root cannot change the answer (lower-casing some letters, U+0130 for one, changes the length)
  const fold = (x: string): string => (darwin ? x.toLowerCase() : x);
  let best: { r: FootprintRoot; base: string } | null = null;
  for (const r of roots) {
    const base = r.root.endsWith(path.sep) ? r.root : r.root + path.sep;
    if (!path.isAbsolute(abs) || fold(abs.slice(0, base.length)) !== fold(base)) continue;
    if (best === null || base.length > best.base.length) best = { r, base };
  }
  return best === null ? null : { rel: join(best.r.prefix, abs.slice(best.base.length).split(path.sep).join('/')), ...(best.r.lane ? { lane: best.r.lane } : {}) };
}

/** One participant's footprint, kept current row by row. */
export class FootprintFold {
  /** pathKey → the path as written; insertion order = oldest write first (a rewrite moves the path to the end) */
  readonly #paths = new Map<string, string>();
  #n = 0;
  #full = false;
  readonly #platform: string;

  constructor(platform: string = process.platform) {
    this.#platform = platform;
  }

  /** A path the kernel saw written (repo-relative, as written), in `lane` when its root named one. */
  add(relPath: string, lane?: RoomLane): void {
    const k = `${laneTag(lane)}\u0000${pathKey(relPath, this.#platform)}`;
    if (this.#paths.delete(k)) {
      this.#paths.set(k, relPath.normalize('NFC'));
      return;
    }
    if (this.#paths.size >= FOOTPRINT_TRACK_MAX) {
      // bounded memory: the oldest path falls out, and the count stops rising
      this.#paths.delete(this.#paths.keys().next().value as string);
      this.#full = true;
    }
    this.#paths.set(k, relPath.normalize('NFC'));
    if (!this.#full) this.#n += 1;
  }

  get footprint(): Footprint {
    const all = [...this.#paths.values()];
    return { n: this.#n, paths: all.slice(-ROOM_CAPS.footprint).reverse() };
  }

  /** Did this participant write `relPath` (compared through pathKey)? With a lane: in that lane, or under a root that named none. */
  has(relPath: string, lane?: RoomLane): boolean {
    const k = pathKey(relPath, this.#platform);
    if (lane === undefined) {
      for (const key of this.#paths.keys()) if (key.slice(key.indexOf('\u0000') + 1) === k) return true;
      return false;
    }
    return this.#paths.has(`${laneTag(lane)}\u0000${k}`) || this.#paths.has(`\u0000${k}`);
  }
}

/**
 * A participant's footprint from its rows, in log order: a pure function of the rows, the session's roots and the
 * platform. Rows of another session are skipped.
 */
export function footprintOf(rows: Iterable<FootprintRow>, o: { kernelPrincipal: string; hsid: string; roots: readonly FootprintRoot[]; platform?: string }): Footprint {
  const fold = new FootprintFold(o.platform);
  for (const row of rows) {
    if (!isObj(row.payload) || row.payload.hsid !== o.hsid) continue;
    const p = footprintPlaceOf(row, o);
    if (p !== null) fold.add(p.rel, p.lane);
  }
  return fold.footprint;
}

/** Every participant's footprint, for the wiring: it names each session's roots at join and feeds every commit. */
export class Footprints {
  readonly #kernelPrincipal: string;
  readonly #platform: string;
  readonly #sessions = new Map<string, { roots: readonly FootprintRoot[]; fold: FootprintFold }>();

  constructor(o: { kernelPrincipal: string; platform?: string }) {
    this.#kernelPrincipal = o.kernelPrincipal;
    this.#platform = o.platform ?? process.platform;
  }

  /** A participant joined: start (or keep) its footprint under these roots. */
  track(hsid: string, roots: readonly FootprintRoot[]): void {
    const held = this.#sessions.get(hsid);
    this.#sessions.set(hsid, { roots: roots.map((r) => ({ ...r })), fold: held?.fold ?? new FootprintFold(this.#platform) });
  }

  /** The participant left for good. */
  forget(hsid: string): void {
    this.#sessions.delete(hsid);
  }

  /** One committed row; only a tracked session's own file-tool writes count. Returns the path it added and its lane, or null. */
  observe(row: FootprintRow): PlacedPath | null {
    if (!isObj(row.payload) || typeof row.payload.hsid !== 'string') return null;
    const s = this.#sessions.get(row.payload.hsid);
    if (!s) return null;
    const p = footprintPlaceOf(row, { kernelPrincipal: this.#kernelPrincipal, roots: s.roots, platform: this.#platform });
    if (p !== null) s.fold.add(p.rel, p.lane);
    return p;
  }

  /**
   * A write the kernel allowed with no row of FOOTPRINT_KINDS (a local-model session's: service.ts `wrote`): the
   * absolute path placed under the session's own roots and added. Null: not tracked, under no root, or not a room
   * file path. Lexical: no file is read.
   */
  wrote(hsid: string, abs: string): PlacedPath | null {
    const s = this.#sessions.get(hsid);
    if (!s || typeof abs !== 'string') return null;
    const placed = relUnderRoots(abs, s.roots, this.#platform);
    if (placed === null) return null;
    const nfc = placed.rel.normalize('NFC');
    if (!isRoomFilePath(nfc)) return null;
    s.fold.add(nfc, placed.lane);
    return { ...placed, rel: nfc };
  }

  /**
   * Where an absolute path sits in the session's checkout (repo-relative, NFC), whatever its name: `nameable` says
   * whether a row can carry it. Null means one thing: it is under no root of this room. THROWS when there is no root to
   * place it under (a session that is not tracked): that is the gate's own fault, and service.ts `gate` holds the rule
   * for it. Lexical over the roots named at join: no file is read (the permission gate calls this).
   */
  relOf(hsid: string, abs: string, more: readonly FootprintRoot[] = []): GatePlace | null {
    const s = this.#sessions.get(hsid);
    if (!s || s.roots.length + more.length === 0) throw new Error('#repo-room: the session has no tracked roots');
    // `more`: the tops of the room's other lanes, so a path in a checkout the session did not join with is placed there
    const placed = relUnderRoots(abs, [...s.roots, ...more], this.#platform);
    if (placed === null) return null;
    const rel = placed.rel.normalize('NFC');
    return { ...placed, rel, nameable: isRoomFilePath(rel) };
  }

  of(hsid: string): Footprint {
    return this.#sessions.get(hsid)?.fold.footprint ?? { n: 0, paths: [] };
  }

  has(hsid: string, relPath: string, lane?: RoomLane): boolean {
    return this.#sessions.get(hsid)?.fold.has(relPath, lane) ?? false;
  }
}
