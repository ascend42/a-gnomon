/**
 * @symbol $daemon-lifecycle
 *
 * $daemon-lifecycle (spec §2.4) — the PR-5 core: home (0700, read back) →
 * endpoint path (never /tmp) → O_EXCL pidfile lock → #socket at 0600 → idle
 * monitor. Exit paths (idle, signal) close the socket and release the lock
 * only if it is still ours.
 *
 * M1.4 slice 1: after the lock, the daemon opens #kernel-log with a kernel
 * key, then serves #socket through the hello/auth dispatcher. daemon.start,
 * daemon.exit, socket.connect, socket.frame.refused and every socket.hello /
 * socket.auth.* outcome are appended to the log (and still reported to
 * `onEvent`; daemon.lock.refused stays callback-only — the refused daemon
 * does not hold the log). KERNEL KEY SEAM: the key is a software Ed25519 key
 * — `opts.kernelSigner`, or an EPHEMERAL in-memory key per daemon start;
 * the daemon itself never reads a key file (§3.1). The ONE exception is the
 * DEV-ONLY `gnomon dev up` (#dev-launch), which runs startDaemon in the
 * `gnomon` CLI's own process and supplies a kernel key it read from a marked
 * dev home; gnomond never does, and refuses a dev home outright
 * (daemon-cli.ts refuseDevHome). Status reports custody `partial`. Only its PUBLIC half
 * is recorded in <home>/keys/kernel-pub.jsonl and every recorded key is loaded
 * into the log's key ring / kernelKeyIds, so verify works across restarts —
 * but across restarts a kernel signature proves nothing against a same-user
 * forger until M1.3 (identity/kernel-pub.ts). Pre-auth diagnostics
 * (socket.connect, socket.frame.refused, pre-auth closures) are COALESCED into
 * one signed counter row per kind per `diagFlushMs` window (default 10 s) and
 * at shutdown. socket.hello and socket.auth.fail are RATE-LIMITED: the first
 * `preAuthRowsPerWindow` (8) of each per window are written individually, the
 * rest are folded into that window's signed counter row of the same kind
 * (byOutcome / byReason); since #web-endpoint socket.auth.replay and
 * socket.auth.reconnect.requested are folded the same way. socket.auth.ok
 * stays individual. So an
 * unauthenticated flood adds at most 8 + 1 rows per kind per window. The keystore item
 * behind the signed helper is #identity M1.3. ROOT SEAM: `opts.rootAuthority`
 * defaults to UnprovisionedRootAuthority (no device can authenticate before
 * M1.3); the dev/test root is programmatic only, never env/argv (§15.3). The
 * one non-test caller is `gnomon dev up` (#dev-launch), which reloads it from a
 * marked DEV home file in the `gnomon` CLI process; gnomond never constructs it.
 *
 * M1.4 #web-endpoint: `requestWebLaunch(connId)` — the kernel side of
 * `gnomon open` for an authenticated HUMAN device connection on the unix
 * socket — starts the web endpoint on first use (web/endpoint.ts: the
 * `gnomon-web` transport child under the `transport` sandbox profile, the
 * pinned bundle) and mints a single-use launch token that is returned to the
 * caller in-process, never on any argv, env or file. The web endpoint runs its
 * own dispatcher (same verbs, log, status and read-token store rules; its
 * authenticator signs `ws://127.0.0.1:<port>/rpc`). It lingers 2 min after the
 * last GUI session and stops with the daemon. NOTE: §5 names no verb for
 * `gnomon open` and adding one is the M1.4 falsifier, so this is an
 * in-process API until the spec names the wire path (reported).
 *
 * M1.9: #scheduler runs log-derived timers and `automation:v1` records
 * (`opts.automations`; root-signed config supplies them later — none by
 * default, so a fresh install spends nothing, law 5) and holds idle exit while
 * a timer is due inside 10 min; DaemonChildren tracks session / local-runner /
 * mod children and every shutdown (idle included) stops them and awaits their
 * exit BEFORE `daemon.exit` is written (falsifier: daemon exits with a live
 * child); the start-up orphan sweep stops what a crashed daemon left behind
 * (`session.orphaned`, G-DMN-04); an open GUI WebSocket counts as a
 * subscriber. Not yet here: the session runner itself (M1.7/M1.8) and an
 * approved `stop` (#approval-broker, M1.6).
 *
 * M1.11 slice 2: #mod-host is constructed here (home, root authority,
 * DaemonChildren, the kernel log as its event sink, the kernel principal for
 * re-approve cards). Its `kernel.call` goes to the REAL dispatcher run as the
 * mod principal (`dispatcher.callAs`) and its own-modns `log.append` to the
 * log under the mod principal with the fields clamped (modhost/bridge.ts,
 * Aegis C2); the client relays `mod.view` / `mod.command` reach it through
 * both dispatchers (socket and web) with relayedFor stamped from the caller's
 * connection; `status.mods` lists the running and paused mods. Mods start on
 * first relay and never hold idle; every exit (idle included) stops them
 * (ModHost.stopAll, so no restart races the sweep) BEFORE the children sweep.
 */
import { VOICE_LIABILITY_ACK_HASH, VOICE_LIABILITY_ACK_TEXT } from '@a-company/gnomon-contracts';
import { generateKeyPairSync } from 'node:crypto';
import { ApprovalBroker, type ApprovalsKey } from '../broker/broker.js';
import type { HelperPush, HelperTransport, PinnedHelper } from '../identity/helper.js';
import { HELPER_OP_MIN, HELPER_TEAM, versionAtLeast } from '../identity/helper.js';
import { AppCheck } from '../identity/app-identity.js';
import { appServerIdentity } from '../apps/server-identity.js';
import { GNOMON_VERSION } from '../../version.js';
import { VoiceArmCustody } from '../broker/arm-custody.js';
import { readRegistry } from '../identity/registry.js';
import { ApiTokenBilling } from '../broker/api-token.js';
import { DaemonStopCards, type DaemonStopReason } from '../broker/daemon-stop.js';
import { LOOSEN_TIMEOUT_MS, modeSourceOf, RunModeBook, RunModeControl } from '../broker/run-mode.js';
import { StrictnessBook, StrictnessControl, strictnessSourceOf } from '../broker/strictness.js';
import { StandingGrantBook, StandingGrants, standingSourceOf } from '../broker/standing-grant.js';
import { repoKeyOf } from '../supervisor/repo-hooks.js';
import { ruleRepoKeyOf } from '../supervisor/repo-identity.js';
import { LOOPS_DRAIN_MS, paradigmCliResolver, wireLoops } from '../loops/wire.js';
import { resolveLoopsEnabled } from '../loops/gate.js'; // #loops-gate
import type { CardV1 } from '@a-company/gnomon-contracts';
import { createApprovalPort } from '../broker/port.js';
import { BudgetFuse, FUSE_RESTORE_KINDS, type FuseRow } from '../budget/fuse.js';
import { loadFuseConfig } from '../budget/config.js';
import { fileLayers } from '../budget/billing.js';
import { rmSync } from 'node:fs';
import * as path from 'node:path';
import { completePendingQuarantine, readBootSession, KernelLog, KeyRing, SoftwareEd25519Signer, type Signer } from '../log/index.js';
import { readKernelPubs, recordKernelPub, UNPROVISIONED_NS, UnprovisionedRootAuthority, type RootAuthority } from '../identity/index.js';
import {
  createKernelDispatcher,
  SubscriptionHub,
  listenSocket,
  SocketAuthenticator,
  type SocketEvent,
  type SocketLogKind,
  type SocketServerHandle,
  type SubscriptionStats,
  type KernelDispatcher,
  type HumanDeviceVerbPorts,
} from '../socket/index.js';
import { createGuiOpenHandler } from '../socket/gui-open.js';
import { RpcRefusal } from '../socket/rpc.js';
import { createDaemonStopHandler } from '../socket/daemon-stop-verb.js';
import { spkiBase64Url, WebEndpoint, type LaunchGrant } from '../web/endpoint.js';
import type { LaunchAsker } from '../web/launch-cap.js';
import { selectSocketPath, type EndpointVia } from './endpoint.js';
import { loopbackPort } from '../local/endpoint.js';
import { secureKernelPipe } from '../../platform/win32/pipe.js';
import { shieldProcess } from '../../platform/win32/shield.js';
import { ensureGnomonHome } from './home.js';
import { DEFAULT_IDLE_EXIT_MS, IdleMonitor } from './idle.js';
import { acquireDaemonLock, pidPathOf, reclaimResiduePidfile, releaseDaemonLock, type DaemonPidfile } from './pidfile.js';
import { helloProbe } from './ready.js';
import { LifecycleRefusal } from './refusal.js';
import { Scheduler } from '../scheduler/index.js';
import { DaemonChildren, sweepOrphans } from './children.js';
import { planResume, resumeAfterUpgrade, type ResumeReport, type ResumeRow } from '../supervisor/resume.js';
import { processControlFor, processStartMs } from './process-control.js';
import { SessionSupervisor, createSessionPort, lateVoicePort, SessionNames, SESSION_NAME_SEED_KINDS, sessionLive, type NameRow } from '../supervisor/index.js';
import { ClaudeRepinCards, REPIN_POLL_MS } from '../runner/repin-card.js';
import { resolveClaudeSource } from '../runner/preflight.js';
import { osUserHome, sessionNodeDir, sessionPathFor } from '../runner/env.js';
import { claudeVerifierFor } from '../../platform/claude-verifier.js';
import { claudeCodePlatform } from '../../platform/claude-code.js';
import { repoHookDecisionsFrom } from '../supervisor/repo-hooks.js';
import { catchUp, rekeyRuleOnLegacyMatch, RuleBook, ruleSourceOf } from '../supervisor/rules.js';
import { GitVerbs } from '../git/kernel-verbs.js';
import { ROOM_FOLD_KINDS } from '../room/fold.js';
import { RoomService, type RoomCommit } from '../room/service.js';
import { RoomRequests, type LeaseAsker, type LeaseRequestKind } from '../room/requests.js';
import { RoomVerbs } from '../room/verbs.js';
import { WorkCheckVerb, workCheckToolchain } from '../supervisor/work-check-verb.js';
import { createRulesRevokeHandler } from '../socket/rules-revoke.js';
import { createRulesApply, createRulesLock, rulesStatus } from '../socket/rules-apply.js';
import { loadLocalConfig, localChainHighWater, localChainRemoved, type LoadedLocalConfig } from '../local/config.js';
import { LocalConfigCards } from '../local/config-request.js';
import { defaultLocalRunner, nodeVersionOf, runnerVersionOf } from '../local/bundled-runner.js';
import { linkedFolders } from '../manifest/install.js';
import { sweepStaging } from '../manifest/snapshot.js';
import { ModHost, type KernelCallRequest } from '../modhost/host.js';
import { StagedCardPickup } from '../modhost/control.js';
import { keepRelayEvent } from '../modhost/mcp-relay-stderr.js';
import { FeedBacklog, FEED_BACKLOG_KINDS, type FeedSourceRow } from '../modhost/feed.js';
import { createModKernelCall, createModRelayPort } from '../modhost/bridge.js';
import { createModBridge, type ModBridgeOptions, type ModBridgeSeams } from '../modhost/mcp-bridge.js';
import type { BillingScanSource } from '../budget/billing.js';
import { registerSeams } from '../internal-seams.js';
import { VoiceControl } from '../voice/voice-control.js';
import { defaultBuildStampPath, describeUpdate, readBuildStamp, writeKernelBuild, type BuildStamp } from './build-stamp.js';
import { UpdateWatch } from './update-watch.js';
import { mintResumeToken, resumeRecordOf, ResumeGate, RESUME_TOKEN_TTL_MS, type ResumeRecord } from '../web/resume.js';
import type * as net from 'node:net';
import { readEnrolled } from '../voice/enrolment.js';
import { VoiceChildSupervisor, type VoiceChildOptions } from '../voice/voice-child.js';
import { createVoicePrepare, resolveVoiceClientEntry } from '../voice/voice-install.js';
import { loadedReleasePins } from './release-pins.js';
import { VoiceEnrolCards, VoiceReports } from '../voice/voice-requests.js';
import { cachedSendWordSource, parseSendWordRequest, writeSendWord, writeTrialWord } from '../voice/send-word-store.js';
import { readInputChoice, writeInputChoice } from '../voice/input-choice-store.js';
import { readReplyMode, writeReplyMode } from '../voice/reply-mode-store.js';
import { KernelSpeakable } from '../voice/speakable.js';
import { composeGuidance } from '../desk/desk-guidance.js';
import { deskRepoScope, OFFER_SEED_KINDS, OfferRouter, type CommittedRow } from '../desk/offer-router.js';
import { McpServers } from '../desk/mcp-server-cards.js';
import { McpListCache } from '../local/mcp-client.js';
import { toolRulePaused, type ToolRulePauseSource } from '../local/tool-broker.js';
import { McpTrust, trustSourceOf } from '../local/trust-book.js';
import { McpOutside, mcpOutsidePort, outsideSourceOf, type OutsideAnswer, type OutsideFacts } from '../desk/mcp-outside.js';
import { ResultPolicy, resultPolicySourceOf, rulePassesOf } from '../local/result-policy.js';
import { taintedUuidsOf } from '../supervisor/taint.js';
import { foldOutside } from '../supervisor/intake.js';
import { sessionOutsideRequest } from '../supervisor/outside-request.js';
import { MARK_WATCH_KINDS } from '../supervisor/mark-watch.js';
import { checkpointMarks, fileMarksRequest, fileReviewRequest, paradigmReviewRequest, type FileReviewDeps } from '../supervisor/file-review.js';
import { foldResetLog, readDraft, RESET_FOLD_KINDS, sessionBackRequest, sessionResetRequest, type ResetLogRow } from '../supervisor/reset-checkpoint.js';
import { REWIND_SINCE_KINDS, sessionRewindRequest } from '../supervisor/rewind.js';
import { hsidShort as hsidShortOf } from '@a-company/gnomon-contracts';
import { resolveFirstPartyParadigm, type FirstPartyResolution } from '../desk/mcp-servers.js';
import { DeskMods, deskLaunchKey, McpConfigCards, mergeDeskMcp, modEgressHosts, overrideLaunches, readMcpGrants, relayedOn, readMcpOverrides, repoServersOnly, serverNameOf, UNCONFIGURED_HINT, type RelaySpec } from '../desk/mcp-passthrough.js';
import { ModSetup } from '../desk/mcp-setup.js';
import { PICKUP_SCAN_MS } from '../modhost/control.js';
import { ModsAdmin, type ModAsker } from '../modhost/mods-admin.js';
import { DeskTally } from '../desk/desk-stats.js';
import { EconomyTally } from '../desk/turn-economy.js';
import { FolderPicker, type ChooserRunner, type FolderAsker, type FolderRow } from '../folders/folders.js';
import { ConfigPrefs, CONFIG_PREFS_SEED_KINDS, type PrefsAsker, type PrefsRow } from '../config/prefs.js';
import { VoiceLiabilityAcks, VOICE_LIABILITY_ACK_SEED_KINDS, type LiabilityAckAsker, type LiabilityAckRow } from '../voice/liability-ack.js';
import { spawn as spawnChild } from 'node:child_process';
import { childNodePath, runningAsSea } from './sea.js';
import { custodyOf, renewedCustodyCert, KERNEL_SEAL_ROW_KIND, KernelPubSealed, migrationCardLines, migrationRows, readKernelSeal, requestKernelCert, resolveCustody, type KernelCertRecord, sealFilePresent, sealRowPayload, tamperCardLines, writeKernelSeal, type CustodyResolution, type KernelCertResult, type KernelCustodyStatus, type SealRead } from '../identity/index.js';
import { HelperLogAnchor } from '../identity/log-anchor.js';
import { LOG_QUARANTINE_SCHEMA } from '../identity/decision-batch.js';
import { beginRootDecision } from '../manifest/grant-lock.js';
import { ClickMode, PresenceModeFold, PresenceModeRequests, type ClickHelperPort } from '../broker/click-mode.js';
import { mintId } from '@a-company/gnomon-contracts';
import { AppHost, APP_HOST_ROW_KINDS } from '../apps/link.js';
import type { AppCheckStarter } from '../apps/connection.js';
import { createAppRequests } from '../apps/requests.js';
import { raisePairCard } from '../apps/pair-card.js';
import { AppCertificate } from '../apps/certificate.js';
import { loadAppAliasKey } from '../apps/alias.js';
import { APP_SOCKET_NAME, validateAppViewRequest } from '@a-company/gnomon-contracts';
import { AppViewSources, APP_VIEW_ROW_KINDS } from '../apps/view-source.js';
import { ShowRouter, type ShowSettings, type WrapperWindowChannel } from '../apps/show.js';
import { appWindowFacts } from '../apps/window-facts.js';

/**
 * `stop`: an accepted daemon-stop card (§3.1 I3, F3). `upgrade`: an accepted daemon-stop{reason:'upgrade'} card,
 * after the §2.4 rule 11 drain (T-2026-10-19-014 B1). The exit class of each is EXIT_REASON_CLASS (exit-codes.ts):
 * every reason but `error` is ok, exit 0, no restart.
 */
export type DaemonExitReason = 'idle' | 'signal' | 'error' | 'stop' | 'upgrade';

/** Events named after the §9.1 `daemon` and `socket` kinds; the kernel log takes them at M1.2. */
export type DaemonEvent =
  | { kind: 'daemon.start'; pid: number; socketPath: string; via: EndpointVia; idleMs: number }
  /** #app-link (step 3): the paired-app link could not keep a promise (the person is told; see AppHost notices) */
  | { kind: 'app.link.notice'; what: string; detail?: string }
  | { kind: 'daemon.exit'; reason: DaemonExitReason }
  | { kind: 'daemon.lock.refused'; reason: string; holderPid?: number }
  /** T-2026-10-19-017: a silent holder whose process started after the pidfile was written (a recycled pid) was reclaimed. */
  | { kind: 'daemon.lock.reclaimed'; holderPid: number; startedAt: string; holderStart: string }
  /** N3: a security-relevant mod row (mod.paused, mod.effect.refused) could not be written to the chain. */
  | { kind: 'daemon.mod.row.unrecorded'; rowKind: string; name: string | null; error: string }
  /** A read-token revocation could not be written to the chain twice; it stays pending and is retried on the token timer. */
  | { kind: 'daemon.token.revocation.unrecorded'; tokenId: string; error: string }
  /** #budget-fuse: the chain's time ran ahead of the wall clock beyond the skew allowance; the wall clock keys the day (once). */
  | { kind: 'daemon.fuse.clock.skew'; chainAt: string; wall: string }
  /** TD-2026-10-19-063: #update-watch saw a new build stamp and raised (or found) the upgrade card. */
  | { kind: 'daemon.update.detected'; from: string | null; to: string; cardId: string | null }
  /**
   * TD-2026-10-20-812 (the Desk): mcp.added {hsid, server, launchHash, overridden} per desk server at spawn (L2);
   * mcp.needs-config (a non-absolute command, not launched); mcp.reserved (a repo server using a reserved desk prefix,
   * dropped, H1a); mcp.unbound (the router not bound yet: no desk servers, L3); kept.refused (M3); send.failed (L5)
   */
  | { kind: 'daemon.desk'; event: string; hsid?: string; name?: string; server?: string | null; [k: string]: unknown }
  | SocketEvent;

export interface DaemonOptions {
  /** Test seam: does a kernel answer `hello` on our socket (default helloProbe, ready.ts); judges a live pidfile holder (Aegis L2). */
  probeHolder?: (socketPath: string) => Promise<boolean>;
  /** How long a live-but-silent holder is given to start answering before `holder-silent` (default HOLDER_GRACE_MS). */
  holderGraceMs?: number;
  /** Test seam: wall-clock start (epoch ms) of a silent holder's pid, null = can't tell (default process-control.ts processStartMs). */
  holderStartMs?: (pid: number) => number | null;
  /** `gnomon mod` pickup scan period (default PICKUP_SCAN_MS); tests shorten it */
  modPickupMs?: number;
  home: string;
  /** #app-window: the DEV-ONLY home rule (a same-user app window may widen). Only `gnomon dev up` passes it; a marker file never does. */
  developmentHome?: boolean;
  idleMs?: number;
  /** Test seam: per-subscription undelivered-frame cap (default 10 000, §4.9). */
  subscriptionBacklogCap?: number;
  platform?: NodeJS.Platform;
  env?: Readonly<Record<string, string | undefined>>;
  maxFrameBytes?: number;
  onEvent?: (event: DaemonEvent) => void;
  /** Kernel key seam (software Ed25519; default: ephemeral per start). Keystore custody is M1.3. */
  kernelSigner?: Signer;
  /** Root seam (default: UnprovisionedRootAuthority). Tests pass a DevTestRootAuthority; gnomond passes the HardwareRootAuthority of a provisioned home (M1.3). */
  rootAuthority?: RootAuthority;
  /** M1.3: the approvals key (HelperApprovalsKey behind the signed helper). Default: none (approve refuses UNSUPPORTED presence). */
  approvalsKey?: ApprovalsKey & { onHelperExit?(cb: () => void): void; onHelperPush?(cb: (p: HelperPush) => void): void; closeArm?(armId: string): Promise<void> };
  /** M1.3: the helper child the keys live behind; closed (EOF: every unlock dies) at shutdown. */
  helper?: HelperTransport;
  /**
   * #app-link (step 3): the helper's CURRENT pin and version, read on each use (a re-pinned helper is the one used). The
   * app check and the kernel certificate need it. Absent: the app link is unavailable (no-certificate) and stays closed.
   */
  appHelper?: { helperPinNow(): PinnedHelper; helperVersion(): string | undefined };
  /**
   * #kernel-custody test seam (TD-2026-10-29-746 S2): treat this process as the signed SEA for the kernel cert.
   * Default: runningAsSea(). Production never passes it.
   */
  custodySea?: boolean;
  /** Test seam: the auth clock (nonce expiry). */
  clock?: () => number;
  /** Coalesced diagnostic row window (default 10 s). */
  diagFlushMs?: number;
  /** Individual socket.hello / socket.auth.fail rows per window before folding (default 8). */
  preAuthRowsPerWindow?: number;
  /** Pre-auth inbound frame cap (default 16 KiB). */
  preAuthMaxFrameBytes?: number;
  /** Pre-auth and flow-control seams (defaults: dispatch.ts / server.ts). */
  helloTimeoutMs?: number;
  preAuthTimeoutMs?: number;
  maxPreAuth?: number;
  /** Token-file refresh period at the daemon (default 60 s; records revocations with no live token connection). */
  tokenRefreshMs?: number;
  /** Read-token revocation re-check period (default dispatch.ts TOKEN_RECHECK_MS). */
  tokenRecheckMs?: number;
  maxInFlight?: number;
  writeHighWater?: number;
  /** #web-endpoint timing seams (defaults: 2 min linger, 5 s auth deadline). */
  web?: { lingerMs?: number; authDeadlineMs?: number; /** the successor's `--prefer-port`: the web endpoint starts at boot on it (TD-2026-10-19-063) */ preferPort?: number; /** Aegis H: the predecessor's inherited listening socket fd */ inheritFd?: number };
  /** #gnomon-voice V2a config: voice.ambientIdleMs — a conversation ceiling's idle auto-off (clamped, never unbounded) */
  voice?: {
    ambientIdleMs?: number;
    /**
     * V2e: the kernel-spawned voice client. `entry` = gnomon-voice dist/cli.js (null ⇒ unavailable; default resolved
     * from the workspace on darwin only). `prepare`/`spawn` are seams (tests: a fake voice-io + stub engines).
     */
    client?: { entry?: string | null; prepare?: VoiceChildOptions['prepare']; spawn?: VoiceChildOptions['spawn']; devUnsigned?: boolean; backoffMinMs?: number };
  };
  /** #scheduler: raw `automation:v1` records (validated; refused ones are logged `schedule.dropped`). None by default (law 5). */
  automations?: readonly unknown[];
  /** #scheduler clock seam (default Date.now). */
  schedulerNow?: () => number;
  /** Staged-stop grace for supervised children and orphans (default 2 s). */
  childGraceMs?: number;
  /** TD-2026-10-19-063 (Aegis M): the GUI resume record the predecessor wrote to this successor's stdin (never a file). */
  resumeHandoff?: ResumeRecord | null;
  /**
   * TD-2026-10-19-063 #update-watch: the build stamp to watch (default: the running bundle's dist/build-id.json;
   * null: none), its poll cadence (default UPDATE_POLL_MS) and the helper re-pin check run on the same tick.
   */
  update?: { stampPath?: string | null; pollMs?: number; helper?: { check(): Promise<unknown> | unknown } };
}

/**
 * TD-2026-10-19-063: what an accepted, drained upgrade hands the successor. `successorKeyPem` is the successor's
 * software kernel key (PKCS#8), minted by THIS kernel at accept so the GUI can be told its public half over the
 * already-verified channel (gui.resume); it reaches the successor on its stdin pipe only (never argv, env or a file).
 */
export interface UpgradeHandoff {
  preferPort: number | null;
  successorKeyPem: string;
  /** the GUI resume record (digest + binding) for the successor's stdin, or null */
  resume: ResumeRecord | null;
  /** Aegis H: the web listening socket, detached from the endpoint and NOT closed: the successor inherits its fd */
  listener: net.Server | null;
}

export interface DaemonStatus {
  pid: number;
  startedAt: string;
  socketPath: string;
  via: EndpointVia;
  connections: number;
  idleMs: number;
  uptimeMs: number;
}

/**
 * The per-transport dispatcher options (Aegis L1): the unix-socket dispatcher gets the common options PLUS the
 * unix-only ports (the human-device verbs); the web dispatcher gets the common options alone. Structural: a
 * GUI WebSocket can never see a human-device verb port, whatever the common object grows.
 */
export function dispatcherOptionsFor<C extends object>(transport: 'unix' | 'web', common: C, unixOnly: { humanVerbs: HumanDeviceVerbPorts }): C & { humanVerbs?: HumanDeviceVerbPorts } {
  return transport === 'unix' ? { ...common, humanVerbs: unixOnly.humanVerbs } : { ...common };
}

export interface DaemonHandle {
  readonly pidfile: DaemonPidfile;
  readonly via: EndpointVia;
  readonly log: KernelLog;
  readonly kernelSigner: Signer;
  readonly kernelPrincipal: string;
  /** Write the coalesced diagnostic rows now (tests; also runs on the window timer and at shutdown). */
  flushDiagnostics(): Promise<void>;
  readonly server: SocketServerHandle;
  /** log.read{follow} subscription telemetry (tests; status shows the counts). */
  subscriptions(): SubscriptionStats;
  status(): DaemonStatus;
  /** Resolves once the daemon has fully stopped. */
  readonly exited: Promise<DaemonExitReason>;
  shutdown(reason: DaemonExitReason): Promise<void>;
  /**
   * `gnomon daemon stop` (kernel side, T-2026-10-19-014 B0): raise (or return the pending) signed daemon-stop card
   * for an authenticated human device connection. The kernel shuts down with `reason` only when the human accepts
   * it with fresh presence; reject or expiry keeps it running. Any other connection is FORBIDDEN{matrix}.
   */
  requestStop(connId: string, reason?: DaemonStopReason): Promise<CardV1>;
  /** `gnomon open` (kernel side): start the web endpoint if needed and mint a launch token for an authenticated human device connection. */
  requestWebLaunch(connId: string, via?: LaunchAsker, o?: { appBound?: boolean; openedByApp?: boolean }): Promise<LaunchGrant>;
  /** #app-show (design 2.8): the wrapper channel attaches its writer and launch here; its `window` and `raised` lines come back through receive. */
  readonly wrapperWindows: { attach(chan: Omit<WrapperWindowChannel, 'withdraw'>): () => void; receive(line: unknown): void };
  /** The web endpoint, once started (null before the first launch). */
  web(): WebEndpoint | null;
  /** Supervised children (sessions, local runners, mods): stopped and awaited before every exit. */
  readonly children: DaemonChildren;
  /** #mod-host (M1.11): mods started on first relay, stopped at every exit. */
  readonly mods: ModHost;
  /** `gnomon mod` control (M1.11 slice 3): staged install cards raised through the broker, pause markers, start requests. */
  readonly modPickup: StagedCardPickup;
  /** The exact kernel.call function the mod host uses (bridge.ts createModKernelCall over this daemon's dispatcher and log). */
  readonly modKernelCall: (req: KernelCallRequest) => Promise<unknown>;
  /** The unix-socket dispatcher (its `callAs` is the mods' kernel.call). */
  readonly dispatcher: Pick<KernelDispatcher, 'callAs' | 'clients'>;
  /** #scheduler (log-derived timers, automations). */
  readonly scheduler: Scheduler;
  /** V2e (#gnomon-voice): the kernel-spawned voice client (tests; the human drives it with request.voice.client). */
  readonly voiceClient: Pick<VoiceChildSupervisor, 'start' | 'stop' | 'status' | 'connId'>;
  /** The start-up orphan sweep's result (G-DMN-04). */
  readonly orphanSweep: { orphans: number; stopped: number };
  /** §2.4 rule 11 (T-2026-10-19-014 B2): the resume of the sessions an upgrade drained, and the old pending cards retired. */
  readonly resume: Promise<ResumeReport>;
  /** TD-2026-10-19-063: set once an upgrade card was ACCEPTED and drained: the successor asks for this web port. */
  upgradeHandoff(): UpgradeHandoff | null;
  /** TD-2026-10-19-063 #update-watch (null when no build stamp was loaded). */
  readonly updateWatch: UpdateWatch | null;
  /** The build stamp this kernel loaded (null: none). */
  readonly buildStamp: BuildStamp | null;
  /**
   * #mcp-outside (taint arc §1b): does a result from `mcp__<sessionName>__*` in session `hsid` bring outside text in?
   * The supervisor's case `user` calls it (wiring: a later chunk); unknown and yes taint `mcp-outside`.
   */
  readonly mcpOutsideOf: (hsid: string, sessionName: string) => OutsideAnswer;
}

/** The kernel principal `p:<root ns>/kernel` (p:00000000/kernel while no root exists) — one source for the daemon and `gnomon log quarantine`. */
export function kernelPrincipalOf(authority: Pick<RootAuthority, 'ns'> = new UnprovisionedRootAuthority()): string {
  return `p:${authority.ns ?? UNPROVISIONED_NS}/kernel`;
}

/**
 * TEST SEAMS (internal-seams.ts slot `daemon`, read only by src/kernel/testing.ts):
 * the supervisor's test-rig options (a fake `#!` claude, its path, a throwaway
 * user home and env) and the fuse's law-7 billing scan source. Production
 * (`startDaemon`, gnomond, `gnomon dev up`) never passes any of them.
 */
export interface DaemonSeams {
  supervisor?: {
    claudePath?: string; allowScripts?: boolean; userHome?: string; env?: () => Readonly<Record<string, string | undefined>>; exitHold?: () => Promise<void>;
    /** S1.4 P5 (the CI e2e job, Aegis ruling 1(a)): stub ONLY the session floor's SIP answer; honoured only with `claudePath` (the fake claude) */
    sessionSipStub?: boolean;
    /** S1.4 P5 (Aegis ruling 2): a test loop origin set on the real Session at open (no production path sets one in 8.0) */
    loopOriginFor?: (req: { cwd: string }) => { loopId: string; runId: string; authoredBy: string } | undefined;
  };
  /** #mod-tool-bridge: a TEST allowlist and pin rule (production: MOD_BRIDGE_TOOLS, the dimension's three tools since S1.4 P5, and the kernel's current pins) */
  modBridge?: ModBridgeSeams & Pick<ModBridgeOptions, 'foldWindowMs'>;
  billing?: BillingScanSource;
  /** the §2.4 rule 11 drain deadline (default: the supervisor's DRAIN_DEADLINE_MS; no root-signed config names one) */
  drainDeadlineMs?: number;
  /** #folder-picker: runs the chooser instead of /usr/bin/osascript, and the platform it is offered on */
  folders?: { runChooser?: ChooserRunner; platform?: NodeJS.Platform };
  /** #app-link (step 3) test seam: the app check the daemon starts for a connection (default: the signed check child). Production never passes it. */
  appStartCheck?: AppCheckStarter;
}

/** How long a live pidfile holder whose socket is silent is given (it may be the race winner mid-start) before `holder-silent`. */
export const HOLDER_GRACE_MS = 2000;

/**
 * How far a silent holder's process start may lie AFTER the pidfile's
 * `startedAt` and still count as the pidfile's own writer. The true writer
 * started before it wrote `startedAt`; `ps -o lstart=` truncates to the second
 * (which only moves the witness earlier), so the allowance covers wall-clock
 * steps (NTP slew) between the two readings. A configured bound, not a
 * measurement.
 */
export const HOLDER_START_TOLERANCE_MS = 2000;

/**
 * T-2026-10-19-017: is a live, silent pidfile holder a recycled pid? `true`
 * only when its process provably started more than HOLDER_START_TOLERANCE_MS
 * after the pidfile's `startedAt` — the writer of that pidfile is then gone
 * (after a crash, or a reboot: every process of a later boot started after
 * the old `startedAt`). Can't tell (unparseable `startedAt`, no witness) is
 * `false`: never reclaim on doubt.
 */
export function holderIsRecycled(startedAt: string, holderStart: number | null): boolean {
  if (holderStart === null || !Number.isFinite(holderStart)) return false;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(startedAt)) return false;
  const written = Date.parse(startedAt);
  if (!Number.isFinite(written)) return false;
  return holderStart > written + HOLDER_START_TOLERANCE_MS;
}

/**
 * Aegis L2: a same-user live pid in the pidfile is a running kernel only if a
 * kernel answers `hello` on OUR socket path (never the pidfile's own
 * socketPath: the pidfile is same-user writable). A spoofed pid with a silent
 * socket is `holder-silent` (transient, restartable), never `already-running`
 * (superseded, never restarted). The pidfile is NOT reclaimed for silence
 * alone: a silent holder may be a racer between its lock and its listen, and
 * stealing its lock would make two kernels. It IS reclaimed (`'reclaim'`) when
 * the holder's start-time witness proves it started after the pidfile was
 * written (a recycled pid after a crash or reboot, T-2026-10-19-017) — a racer
 * always starts before it writes its own `startedAt`.
 */
async function judgeLiveHolder(
  refusal: LifecycleRefusal,
  home: string,
  socketPath: string,
  opts: DaemonOptions,
): Promise<LifecycleRefusal | { reclaim: true; pid: number; startedAt: string; holderStart: number }> {
  const probe = opts.probeHolder ?? ((p: string) => helloProbe(p));
  const deadline = Date.now() + (opts.holderGraceMs ?? HOLDER_GRACE_MS);
  for (;;) {
    if (await probe(socketPath)) return refusal;
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const pid = refusal.detail.pid;
  const startedAt = refusal.detail.startedAt;
  if (typeof pid === 'number' && typeof startedAt === 'string') {
    const holderStart = (opts.holderStartMs ?? ((p: number) => processStartMs(p)))(pid);
    if (holderStart !== null && holderIsRecycled(startedAt, holderStart)) return { reclaim: true, pid, startedAt, holderStart };
  }
  return new LifecycleRefusal(
    'holder-silent',
    `the pidfile names a live process (pid ${String(pid)}) but no kernel answers on ${socketPath}; if pid ${String(pid)} is not gnomond, remove ${pidPathOf(home)} and retry`,
    { ...refusal.detail },
  );
}

registerSeams('daemon', { start: (opts, seams) => startDaemonWith(opts, seams) });

export async function startDaemon(opts: DaemonOptions): Promise<DaemonHandle> {
  return startDaemonWith(opts, {});
}

async function startDaemonWith(opts: DaemonOptions, seams: DaemonSeams): Promise<DaemonHandle> {
  const emit = (e: DaemonEvent): void => opts.onEvent?.(e);
  const idleMs = opts.idleMs ?? DEFAULT_IDLE_EXIT_MS;
  // T-2026-10-17-009(a): finish a quarantine interrupted between its two
  // renames BEFORE a home is created, so no fresh unrelated log fills the gap.
  if (path.isAbsolute(opts.home)) {
    const pending = completePendingQuarantine(opts.home);
    if (pending.conflict) throw new LifecycleRefusal('quarantine-pending', `an interrupted quarantine (${pending.conflict}) names this home, but the home and its evidence both exist`, { staging: pending.conflict });
  }
  const home = ensureGnomonHome(opts.home);

  const choice = selectSocketPath({ home, ...(opts.platform ? { platform: opts.platform } : {}), ...(opts.env ? { env: opts.env } : {}) });
  if (!choice.ok) {
    throw new LifecycleRefusal('no-safe-endpoint', choice.reason, { candidates: choice.candidates });
  }

  let pidfile: DaemonPidfile | undefined;
  // At most one reclaim of a recycled-pid pidfile (T-2026-10-19-017); a second live holder is judged, never reclaimed again.
  for (let reclaims = 0; pidfile === undefined; ) {
    try {
      pidfile = acquireDaemonLock(home, process.pid, { socketPath: choice.path });
    } catch (caught) {
      let err: unknown = caught;
      if (err instanceof LifecycleRefusal && err.reason === 'already-running') {
        const verdict = await judgeLiveHolder(err, home, choice.path, opts);
        if (!(verdict instanceof LifecycleRefusal)) {
          if (reclaims === 0 && reclaimResiduePidfile(home, verdict)) {
            reclaims++;
            emit({ kind: 'daemon.lock.reclaimed', holderPid: verdict.pid, startedAt: verdict.startedAt, holderStart: new Date(verdict.holderStart).toISOString() });
            continue;
          }
          err = new LifecycleRefusal('holder-silent', `the pidfile names a live process (pid ${String(verdict.pid)}) but no kernel answers on ${choice.path}; if pid ${String(verdict.pid)} is not gnomond, remove ${pidPathOf(home)} and retry`, { pid: verdict.pid, startedAt: verdict.startedAt });
        } else {
          err = verdict;
        }
      }
      if (err instanceof LifecycleRefusal) {
        const holderPid = typeof err.detail.pid === 'number' ? err.detail.pid : undefined;
        emit({ kind: 'daemon.lock.refused', reason: err.reason, ...(holderPid !== undefined ? { holderPid } : {}) });
      }
      throw err;
    }
  }

  const kernelSigner = opts.kernelSigner ?? SoftwareEd25519Signer.generate('kernel');
  // T-2026-10-20-001 (Aegis H1): a remembered web port is NOT kept. A port reused across a stop/start lets a local
  // process squat it while the kernel is down, so a reloaded stale tab would load ITS page (and service worker) at the
  // origin the next launch URL opens into. Every plain start binds an OS-chosen port; a web-port.json left by the
  // withdrawn 945349a3 build is deleted, never read. (The upgrade successor keeps its inherited fd, TD-2026-10-19-063.)
  try {
    rmSync(path.join(home, 'web-port.json'), { force: true });
  } catch {
    /* best effort: the file is never read */
  }
  const kernelKeySource = opts.kernelSigner ? 'supplied-software' : 'ephemeral-software';
  const authority = opts.rootAuthority ?? new UnprovisionedRootAuthority();
  const kernelPrincipal = kernelPrincipalOf(authority);
  /** Principal continuity across root provisioning (M1.3): rows written before it carry the unprovisioned kernel principal. */
  const kernelPrincipals = [...new Set([kernelPrincipalOf(new UnprovisionedRootAuthority()), kernelPrincipal])];
  // Aegis L4: KernelLog.open (which may complete an interrupted rotation or
  // quarantine, i.e. WRITE the home's log) runs BEFORE the socket is published,
  // and it stays there: the orphan sweep, the dispatcher and every pre-auth row
  // need the log before the first connection is accepted, and a refused open
  // must never leave a briefly-served endpoint behind. Its exclusivity rests
  // on the pidfile lock alone, which ASSUMES every contender runs as the same
  // uid in the same pid namespace (the home is 0700, so another uid cannot
  // reach it): a holder in another pid namespace (a container sharing this
  // home) can look dead, be reclaimed, and two kernels would open one log.
  // Sharing a home across pid namespaces is unsupported.
  let log: KernelLog;
  let sealRead: SealRead = { state: 'none' };
  let custody: CustodyResolution = { mode: 'unsealed', seal: null, read: { state: 'none' }, logged: null };
  try {
    const pem = (kernelSigner as Partial<SoftwareEd25519Signer>).publicKeyPem;
    // #kernel-custody (S2): the seal, verified against the root; before it, today's behaviour (record, all partial).
    // After it, only certified and sealed legacy keys join the ring, and this start's key is recorded with its cert.
    // Aegis S2 H-1: the seal is resolved against the anchored log too; missing, invalid or replaced fails closed
    custody = resolveCustody(home, authority, kernelPrincipals); // C-1: only kernel-principal, root-authenticated seal rows
    sealRead = custody.read;
    if (typeof pem === 'string' && custody.mode === 'unsealed' && !sealFilePresent(home)) recordKernelPub(home, pem);
    const keyRing = new KeyRing();
    const pubs = readKernelPubs(home, { seal: custody.seal });
    for (const k of pubs) keyRing.addEd25519(k.publicKeyPem);
    // Aegis S2 H-2: legacy keys are kernel-authored only up to the seal; each key carries its custody label
    const bounds: Record<string, { maxSeq: number; logId: string }> = {};
    const labels: Record<string, 'certified' | 'legacy' | 'partial'> = {};
    for (const k of pubs) {
      if (k.custody) labels[k.keyId] = k.custody;
      if (k.custody === 'legacy' && custody.seal) bounds[k.keyId] = { maxSeq: custody.seal.headSeq, logId: custody.seal.logId };
    }
    log = KernelLog.open({ home, kernelPrincipal, signer: kernelSigner, keyRing, kernelKeyIds: pubs.map((k) => k.keyId), kernelKeyBounds: bounds, kernelKeyLabels: labels });
  } catch (err) {
    releaseDaemonLock(home, pidfile);
    throw err;
  }
  // #kernel-custody (TD-2026-10-29-746 S2): the kernel cert for this start (signed SEA + helper >= 1.11.0), recorded
  // on this key's kernel-pub line; no cert is custody partial, never a failed start.
  const kernelPem = (kernelSigner as Partial<SoftwareEd25519Signer>).publicKeyPem;
  let certResult: KernelCertResult =
    typeof kernelPem === 'string'
      ? await requestKernelCert({ helper: opts.helper ?? null, signer: { keyId: kernelSigner.keyId, publicKeyPem: kernelPem }, logId: log.logId, sea: opts.custodySea ?? runningAsSea() })
      : { cert: null, why: 'not-sea', detail: 'the kernel key has no public PEM' };
  let pubRefused = false;
  if (typeof kernelPem === 'string' && (certResult.cert || custody.mode !== 'unsealed' || sealFilePresent(home))) {
    try {
      recordKernelPub(home, kernelPem, new Date(), certResult.cert ? { cert: certResult.cert } : { sealed: true });
    } catch (e) {
      if (!(e instanceof KernelPubSealed)) throw e;
      pubRefused = true; // sealed and no cert: this start's rows are not kernel-authored later (custody partial)
    }
  }
  // #log-anchor (S2): read, compare and (while tracking) advance the helper's anchor; never newLog on its own
  const logAnchor = new HelperLogAnchor({ helper: opts.helper ?? null, log });
  await logAnchor.start();
  log.setAnchorHook((e) => logAnchor.hookFor(e)); // Aegis S2 M-7: narrowing rows are anchored before they resolve
  let migrationCardId: string | null = null;
  /** status view of the anchor: words only (G-HON-03: no bare numbers in status; the heads are in daemon.start and the log) */
  const anchorView = (): Record<string, unknown> => {
    const a = logAnchor.status();
    return { state: a.state, ...(a.verdict ? { verdict: a.verdict } : {}), ...(a.why ? { why: a.why } : {}), ...(a.resolve ? { resolve: a.resolve } : {}), unanchoredNarrowing: logAnchor.unanchoredNarrowing };
  };
  const custodyStatus = (): KernelCustodyStatus => {
    const c = custodyOf(certResult, sealRead, logAnchor.quarantined, custody.mode === 'tampered' ? custody.why : undefined, { anchorState: logAnchor.status().state, now: Date.now() });
    return {
      ...c,
      cert: certResult.cert ? { state: 'valid', certKeyId: certResult.cert.certKeyId, expiresAt: certResult.expiresAt ?? '' } : { state: 'none', why: certResult.why ?? 'not-sea', ...(certResult.detail ? { detail: certResult.detail } : {}) },
      ...(certResult.cert ? {} : { certWhy: certResult.why ?? 'not-sea', ...(certResult.detail ? { certDetail: certResult.detail.slice(0, 300) } : {}) }),
      seal: custody.mode === 'tampered' ? { state: 'invalid', why: `tampered: ${custody.why}` } : sealRead.state === 'sealed' ? { state: 'sealed', certKeyId: sealRead.seal.certKeyId, matchesCert: certResult.cert?.certKey === sealRead.seal.certKey } : sealRead.state === 'invalid' ? { state: 'invalid', why: sealRead.why } : { state: 'none' },
      ...(migrationCardId ? { migration: { cardId: migrationCardId } } : {}),
      ...(custody.digestMismatch ? { sealDigestMismatch: true } : {}),
      ...(custody.ignoredRows?.length ? { sealRowsIgnored: custody.ignoredRows.map((r) => r.why) } : {}),
      ...(pubRefused || logAnchor.unanchoredNarrowing
        ? { custody: 'partial' as const, partialBecause: [...c.partialBecause, ...(pubRefused ? ['kernel-pub.jsonl is sealed and this start has no cert'] : []), ...(logAnchor.unanchoredNarrowing ? ['a revocation was acknowledged before the helper anchor held it'] : [])] }
        : {}),
    };
  };
  // TD-2026-10-19-063 #gui-resume: take (read + unlink) the predecessor's GUI resume hand-off at once, under the lock
  const resumeGate = new ResumeGate({
    record: opts.resumeHandoff ?? null,
    ns: authority.ns ?? UNPROVISIONED_NS,
    isHumanDevice: (principal, deviceId) => {
      try {
        const d = readRegistry(home, authority).devices.get(deviceId);
        return d !== undefined && d.principalKind === 'human' && d.principalId === principal;
      } catch {
        return false;
      }
    },
  });
  const pendingRows = new Set<Promise<unknown>>();
  /** A kernel row, as the log holds it: the books fold it from this (#app-link). Tracked like appendRow. */
  const appendRowRecorded = (kind: string, payload: Record<string, unknown>): Promise<{ seq: number; kind: string; principal: string; keyId?: string; at?: string; payload: unknown }> => {
    const p = log.append({ kind, principal: kernelPrincipal, payload }).then((r) => ({ seq: r.seq, kind, principal: kernelPrincipal, keyId: r.event.keyId, at: r.event.at, payload }));
    pendingRows.add(p);
    void p.finally(() => pendingRows.delete(p)).catch(() => undefined);
    return p;
  };
  const appendRow = (kind: string, payload: Record<string, unknown>, ids: { connId?: string; deviceId?: string } = {}): Promise<void> => {
    const p = log.append({ kind, principal: kernelPrincipal, payload, ...ids }).then(() => undefined);
    pendingRows.add(p);
    void p.finally(() => pendingRows.delete(p)).catch(() => undefined);
    return p;
  };
  const control = processControlFor(opts.platform ?? process.platform);
  const boot = readBootSession();
  const children = new DaemonChildren({ append: (kind, payload) => appendRow(kind, payload), control, boot, holdIdle: () => idle.hold('session'), ...(opts.childGraceMs !== undefined ? { graceMs: opts.childGraceMs } : {}) });
  /** Coalesced pre-auth diagnostics: counters, flushed as one signed row per kind per window. */
  const diag = {
    windowStart: new Date().toISOString(),
    connects: 0,
    refused: new Map<string, number>(),
    preAuthClosed: new Map<string, number>(),
    individual: new Map<string, number>(), // kind → individual rows written this window
    // Aegis C4: the web endpoint's Reconnect and post-TTL replay rows are attacker-triggerable too
    folded: {
      'socket.hello': new Map<string, number>(),
      'socket.auth.fail': new Map<string, number>(),
      'socket.auth.replay': new Map<string, number>(),
      'socket.auth.reconnect.requested': new Map<string, number>(),
    } as Record<string, Map<string, number>>,
  };
  const perWindow = opts.preAuthRowsPerWindow ?? 8;
  /** Rate-limited pre-auth rows: individual up to `perWindow`, then a counter increment. */
  const logSocketRow = (kind: SocketLogKind | `socket.${string}`, payload: Record<string, unknown>, ids: { connId?: string; deviceId?: string } = {}): Promise<void> => {
    const folded = diag.folded[kind];
    if (folded) {
      const n = diag.individual.get(kind) ?? 0;
      if (n >= perWindow) {
        bump(folded, String(kind === 'socket.hello' ? payload.outcome : (payload.reason ?? payload.surface ?? kind)));
        return Promise.resolve();
      }
      diag.individual.set(kind, n + 1);
    }
    return appendRow(kind, payload, ids);
  };
  const bump = (m: Map<string, number>, k: string): void => void m.set(k, (m.get(k) ?? 0) + 1);
  const flushDiagnostics = async (): Promise<void> => {
    const windowEnd = new Date().toISOString();
    const rowsOut: Array<Promise<void>> = [];
    if (diag.connects > 0 || diag.preAuthClosed.size > 0) {
      rowsOut.push(
        appendRow('socket.connect', { coalesced: true, count: diag.connects, preAuthClosed: Object.fromEntries(diag.preAuthClosed), windowStart: diag.windowStart, windowEnd }),
      );
    }
    if (diag.refused.size > 0) {
      const byReason = Object.fromEntries(diag.refused);
      rowsOut.push(
        appendRow('socket.frame.refused', { coalesced: true, count: Object.values(byReason).reduce((a, b) => a + b, 0), byReason, windowStart: diag.windowStart, windowEnd }),
      );
    }
    for (const [kind, m] of Object.entries(diag.folded)) {
      if (m.size === 0) continue;
      const by = Object.fromEntries(m);
      const count = Object.values(by).reduce((a, b) => a + b, 0);
      rowsOut.push(appendRow(kind, { coalesced: true, count, [kind === 'socket.hello' ? 'byOutcome' : 'byReason']: by, windowStart: diag.windowStart, windowEnd }));
      m.clear();
    }
    diag.individual.clear();
    diag.windowStart = windowEnd;
    diag.connects = 0;
    diag.refused.clear();
    diag.preAuthClosed.clear();
    await Promise.all(rowsOut.map((p) => p.catch(() => undefined)));
  };
  const diagTimer = setInterval(() => void flushDiagnostics(), opts.diagFlushMs ?? 10_000);
  diagTimer.unref();

  const startedMs = Date.now();
  const releases = new Map<string, () => void>();
  let server: SocketServerHandle | null = null;
  let stopping: Promise<void> | null = null;
  let updateWatch: UpdateWatch | null = null;
  let upgradeHandoff: UpgradeHandoff | null = null;
  let resolveExited!: (r: DaemonExitReason) => void;
  const exited = new Promise<DaemonExitReason>((r) => (resolveExited = r));

  /** #app-link (step 3): the paired-app host, built at boot once the log is folded; stopped before the web endpoint */
  let appHost: AppHost | null = null;
  /** #app-requests (step 3): request.app.pair and request.app.settings, against the host of this start (refused while it is off) */
  // #app-window (R1, the development rule): only a development home lets a plain gui page the person opened widen. The
  // start option says so (`gnomon dev up` passes it); the kernel never reads a marker file on disk. Read once at this start
  const appRequests = createAppRequests(() => appHost, undefined, { developmentHome: opts.developmentHome === true });
  /** #app-link (2d): the view's inputs (rows, names, settings) for each app and for request.app.view; built with the host */
  let appViews: AppViewSources | null = null;
  const shutdown = (reason: DaemonExitReason): Promise<void> => {
    if (stopping) return stopping;
    stopping = (async () => {
      idle.stop();
      updateWatch?.stop();
      let liveChildren = 0;
      try {
        await scheduler.stop().catch(() => undefined); // an in-flight tick finishes before children stop
        // §2.4 rule 3: mod, session and transport children stop BEFORE daemon.exit — never exit with a live child
        try {
          if (mcpCardsTimer) clearInterval(mcpCardsTimer);
          modPickup.stop();
          economyTally.close(); // #turn-economy: stop folding commits
        } catch {
          /* shutdown before the pickup existed */
        }
        try {
          await voiceChild.close(); // V2e: the voice child dies with the kernel and never carries over (TD-908)
        } catch {
          /* shutdown before the voice child existed */
        }
        // #mod-tool-bridge: the folded suspect and counter rows of live sessions are written and awaited BEFORE the
        // children stop, so they are in the log ahead of each session's `session.exited` whatever the exit path's timing.
        try {
          await supervisor.flushBridge();
        } catch {
          /* shutdown before the supervisor existed */
        }
        await mods.stopAll(reason).catch(() => undefined); // first: no mod restart can race the sweep
        liveChildren = await children.stopAll(reason).catch(() => children.live());
        // #mod-tool-bridge, the second flush: a bridge call in flight when the mod above was killed is refused
        // (`mod-refused`) AFTER the first flush, and a call that arrived between the first flush and the sweep opens a
        // new suspect fold. The session's exit path (#onExit → closeSession) would write them, but shutdown never waits
        // for it (it awaits the session-env sweep and the fuse first), so they could reach a closed log. Both producers
        // are gone now (the mods and the session children are stopped), so this flush is final: it writes the folds of
        // every session #onExit has not removed and awaits the appends (bounded), before `log.close` below. A
        // session whose #onExit runs later finds its folds empty and writes nothing twice.
        try {
          await supervisor.flushBridge();
        } catch {
          /* shutdown before the supervisor existed */
        }
        // #app-link: the app socket ends first (bye to each app), then the pending revokes are retried
        await appHost?.stop(reason === 'upgrade' ? 'restarting' : 'stopping').catch(() => undefined);
        await web?.stop(reason === 'idle' ? 'idle' : 'daemon-exit').catch(() => undefined);
        emit({ kind: 'daemon.exit', reason });
        hub.close();
        try {
          voice.close(); // V2a: the idle auto-off timer goes with the daemon
        } catch {
          /* shutdown before voice existed */
        }
        await server?.close();
        try {
          // #git-verbs: the start-up push config capture writes under the home; it settles before the lock is released
          await gitVerbs.close();
        } catch {
          /* shutdown before the git verbs existed */
        }
        try {
          // #repo-room: its timer is cleared and its queued rows settle before the lock is released
          await room.close();
        } catch {
          /* shutdown before the room existed */
        }
        try {
          // #loop-events, #loop-land's revert scan and timers: the exit listener is removed, watchers and pending triggers are
          // closed, waiting lands stop retrying (their commits stay parked), and running checks are aborted, as the exit hook
          // would abort them. Nothing here lands or reverts a commit. Called last, after the children, the app socket and the
          // web endpoint have stopped (wire.ts close()).
          loops.close();
        } catch {
          /* shutdown before the loops were wired */
        }
        try {
          // the runs close() aborted write their end rows while the log is still open; bounded, and nothing after the bound.
          // Its own try: a close that threw still gets the seal (drained() is what stops the loops' late appends)
          await loops.drained(LOOPS_DRAIN_MS);
        } catch {
          /* shutdown before the loops were wired */
        }
        clearInterval(diagTimer);
        clearInterval(tokenTimer);
        clearInterval(brokerTimer);
        clearInterval(repinTimer);
        await flushDiagnostics();
        await appendRow('daemon.exit', { reason, liveChildren }).catch(() => undefined);
        await Promise.allSettled([...pendingRows]);
        log.setAnchorHook(null);
        await logAnchor.stop().catch(() => undefined); // #log-anchor: the last head, before the log closes
        await log.close();
        await opts.helper?.close().catch(() => undefined);
      } finally {
        releaseDaemonLock(home, pidfile);
        resolveExited(reason);
      }
    })();
    return stopping;
  };

  const idle = new IdleMonitor({ idleMs, onIdle: () => void shutdown('idle') });
  const scheduler = new Scheduler({
    log: {
      append: (kind, payload) => appendRow(kind, payload),
      rows: (kinds) => fullRows(kinds),
    },
    kernelPrincipals,
    holdIdle: () => idle.hold('timer'),
    ...(opts.automations ? { automations: opts.automations } : {}),
    ...(opts.schedulerNow ? { now: opts.schedulerNow } : {}),
  });
  function* fullRows(kinds: readonly string[]): Generator<{ kind: string; payload: unknown; principal: string; at: string }> {
    for (const v of log.read({ reader: { class: 'human' }, kinds })) {
      if (v.view === 'full') yield { kind: v.event.kind, payload: v.event.payload, principal: v.event.principal, at: v.event.at };
    }
  }

  const status = (): DaemonStatus => ({
    pid: pidfile.pid,
    startedAt: pidfile.startedAt,
    socketPath: pidfile.socketPath,
    via: choice.via,
    connections: server?.connections() ?? 0,
    idleMs,
    uptimeMs: Date.now() - startedMs,
  });

  // Read-token revocations are sticky across restarts: seed them from the chain (P8-D89, Aegis).
  const chainRevoked = new Set<string>();
  /** Revocations seen but not yet on the chain: retried, never dropped (Aegis follow-up 1). */
  const unrecorded = new Set<string>();
  const recordRevocation = async (tokenId: string): Promise<void> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await appendRow('key.token.revoked', { tokenId });
        unrecorded.delete(tokenId);
        return;
      } catch (err) {
        if (attempt === 1) {
          unrecorded.add(tokenId);
          emit({ kind: 'daemon.token.revocation.unrecorded', tokenId, error: err instanceof Error ? err.message : String(err) });
        }
      }
    }
  };
  for (const v of log.read({ reader: { class: 'human' }, kinds: ['key.token.revoked'] })) {
    const id = v.view === 'full' ? (v.event.payload as { tokenId?: unknown } | undefined)?.tokenId : undefined;
    if (typeof id === 'string') chainRevoked.add(id);
  }
  const authenticator = new SocketAuthenticator({
    home,
    endpointPath: choice.path,
    kernelSigner,
    trust: authority,
    readTokens: {
      revoked: chainRevoked,
      onRevoked: (tokenId) => void recordRevocation(tokenId),
      onUntrusted: (reason) => void appendRow('key.registry.malformed', { file: 'read-tokens.jsonl', reason }).catch(() => undefined),
    },
    ...(opts.clock ? { clock: opts.clock } : {}),
  });
  // Read the token file now and on a slow timer, whether or not a token connection is live,
  // so a revocation row reaches the chain promptly (Aegis follow-up 1).
  authenticator.refreshTokens();
  const tokenTimer = setInterval(() => {
    authenticator.refreshTokens();
    for (const id of [...unrecorded]) void recordRevocation(id);
  }, opts.tokenRefreshMs ?? 60_000);
  tokenTimer.unref();
  const hub = new SubscriptionHub({
    log,
    holdIdle: () => idle.hold('subscriber'),
    onDropped: (connId, payload) => void appendRow('socket.subscription.dropped', payload, { connId }).catch(() => undefined),
    ...(opts.subscriptionBacklogCap !== undefined ? { backlogCap: opts.subscriptionBacklogCap } : {}),
  });
  let web: WebEndpoint | null = null;
  const statusSource = {
    daemon: () => ({ ...status() }),
    log: () => ({ ...log.head() }),
    kernelKey: () => {
      const c = custodyStatus();
      return { keyId: kernelSigner.keyId, custody: c.custody, source: kernelKeySource, detail: { ...c, anchor: anchorView() } };
    },
    root: () => ({ state: authority.state, rootKeyId: authority.rootKeyId }),
    web: () => {
      const st = (web?.status() ?? { listening: false }) as Record<string, unknown> & { guiSessions?: { n: number; sessions: Array<Record<string, unknown> & { connId: string }> } };
      if (!st.guiSessions) return st;
      return { ...st, guiSessions: { ...st.guiSessions, sessions: st.guiSessions.sessions.map((g) => ({ ...g, unlock: approvals.unlockOf(g.connId, web?.access.session(g.connId)?.deviceId) })) } };
    },
  };
  // #approval-broker + #budget-fuse (M1.6). Production: no presence prompt, no approvals key and no keystore
  // until the signed helper (M1.3), so every presence-taking decision and every api-token activation refuses.
  const brokerLog = (kind: string, payload: Record<string, unknown>, ids: { connId?: string; session?: string } = {}): Promise<number> =>
    log.append({ kind, principal: kernelPrincipal, payload, ...(ids.connId ? { connId: ids.connId } : {}) }).then((r) => r.seq);
  // S4 (#click-approvals, TD-2026-11-29-496): Touch ID off on macOS. Only a helper-held approvals key that is NOT the
  // Windows click-class key and speaks click.open; the helper version gate (click.sign 1.11.1) is checked at start.
  const ak0 = opts.approvalsKey as (ApprovalsKey & Partial<ClickHelperPort> & { helperVersion?: () => Promise<string | null> }) | undefined;
  const clickHelper: ClickHelperPort | null = ak0 && ak0.clickClass !== true && typeof ak0.clickOpen === 'function' && typeof ak0.clickSign === 'function' && typeof ak0.presenceMode === 'function' && typeof ak0.presenceModeOn === 'function' && typeof ak0.provePresence === 'function' ? (ak0 as ClickHelperPort) : null;
  const clickMode = new ClickMode({
    helper: clickHelper,
    log: (kind, payload, ids) => brokerLog(kind, payload, ids ?? {}).then(() => undefined),
    minVersionOk: async () => versionAtLeast((await ak0?.helperVersion?.().catch(() => null)) ?? null, '1.11.1'),
    // the kernel's OWN log: the root-decided off card whose signed row hashes to the helper's rowHash, no mode-on after
    findOffRow: (rowHash) => {
      const fold = new PresenceModeFold();
      for (const v of log.read({ reader: { class: 'human' }, fromSeq: 0, toSeq: log.releasedHead(), kinds: ['approval.request', 'approval.decide', 'approval.presence.mode'] })) {
        if (v.view === 'full') fold.fold(v.event.kind, v.event.payload, v.event.seq);
      }
      const live = fold.live();
      return live && live.rowHash === rowHash ? { cardId: live.cardId } : null;
    },
  });
  const broker = new ApprovalBroker({
    kernel: kernelSigner,
    kernelPrincipal,
    log: brokerLog,
    root: authority,
    ...(clickHelper ? { click: clickMode } : {}),
    ...(opts.approvalsKey ? { approvals: opts.approvalsKey } : {}),
    guiSessions: () => ((web?.status() as { guiSessions?: { n?: number } } | undefined)?.guiSessions?.n ?? 0),
  });
  void broker.refreshHelperBatch(); // Q2: status.helper.batch from the start (re-probed before every root decision)
  // S4: read the helper's switch and check its signed row in this log (fail closed: unproved off goes back on)
  const clickStarted = clickMode.start().catch(() => undefined);
  const presenceModeRequests = new PresenceModeRequests({ click: clickMode, home, log: (kind, payload, ids) => brokerLog(kind, payload, ids ?? {}).then(() => undefined), broker, beginRootDecision, mintCardId: () => mintId('card') });
  /**
   * #kernel-custody + #log-anchor (TD-2026-10-29-746 S2): the two root cards, raised after daemon.start.
   *   - the one-time migration card (grant, action kernel-custody) while this start holds a cert and no seal names its
   *     cert key; dismissed or expired, it is offered again at the next start;
   *   - the log.quarantine card while the anchor is quarantined on ANOTHER log; allowed, the helper holds a one-time
   *     move and only then the kernel sends newLog (logAnchor.afterQuarantineDecision).
   * Each needs a root (authority.rootKeyId) and a helper whose row table knows the kind (broker.rootTableReady).
   */
  async function offerCustodyCards(): Promise<void> {
    if (!authority.rootKeyId) return;
    const cert = certResult.cert;
    // Aegis S2 H-1: the migration card only for an UNSEALED home whose anchor is tracking (a quarantined or absent anchor
    // could be a rolled-back home); a tampered seal raises the tamper card, which reseals with no legacy key
    const tamperedSeal = custody.mode === 'tampered';
    const offerMigration = custody.mode === 'unsealed' && logAnchor.status().state === 'tracking';
    if (cert && (offerMigration || tamperedSeal) && (await broker.rootTableReady('grant', { action: 'kernel-custody' }))) {
      const cardId = mintId('card');
      const all = readKernelPubs(home);
      const legacy = tamperedSeal ? [] : all.filter((e) => !(e.keyId === kernelSigner.keyId && e.cert)).map((e) => e.keyId);
      const { rows, keyIds: sealedIds } = migrationRows({ cert, legacyKeyIds: legacy, currentKeyId: kernelSigner.keyId, head: log.head(), cardId });
      const sealedN = sealedIds.length;
      migrationCardId = cardId;
      await broker.raise({
        kind: 'grant',
        cardId,
        requestedBy: kernelPrincipal,
        attended: true,
        detail: { action: 'kernel-custody', certKeyId: cert.certKeyId, legacyKeys: sealedN, logId: rows[1].logId, headSeq: rows[1].headSeq, rootRows: rows },
        lines: tamperedSeal ? tamperCardLines(custody.why ?? 'the seal does not verify') : migrationCardLines({ legacyKeys: sealedN, certKeyId: cert.certKeyId }),
        decisions: ['allow', 'deny'],
        handOnly: true,
        timeoutMs: 12 * 3600_000,
        prepare: (decision: string) => {
          if (decision !== 'allow') return null;
          const createdAt = new Date().toISOString();
          return { rows: rows.map((r) => ({ ...r, createdAt })), release: beginRootDecision(home) };
        },
        effect: async (decision, ctx) => {
          migrationCardId = null;
          if (decision !== 'allow') return;
          const [k, l] = ctx.prepared?.rows ?? [];
          const [ks, ls] = ctx.rowSigs ?? [];
          if (!k || !l || !ks || !ls) throw new Error('#kernel-custody: the seal commits only its prepared, root-signed rows');
          writeKernelSeal(home, { row: k, signer: ks.signer, sig: ks.sig }, { row: l, signer: ls.signer, sig: ls.sig }, sealedIds);
          sealRead = readKernelSeal(home, authority);
          if (sealRead.state === 'sealed') {
            await appendRow(KERNEL_SEAL_ROW_KIND, sealRowPayload(home, sealRead.seal)); // H-1: the anchored log names the seal
            custody = { mode: 'sealed', seal: sealRead.seal, read: sealRead, logged: null };
          }
        },
      }).catch(() => {
        migrationCardId = null;
      });
    }
    const q = logAnchor.quarantineRow();
    if (q && (await broker.rootTableReady('grant', { action: 'log.quarantine' }))) {
      const cardId = mintId('card');
      const row = { schemaVersion: LOG_QUARANTINE_SCHEMA, from: q.from, to: q.to, cardId };
      await broker.raise({
        kind: 'grant',
        cardId,
        requestedBy: kernelPrincipal,
        attended: true,
        detail: { action: 'log.quarantine', from: q.from, to: q.to, rootRows: [row] },
        lines: [
          "Gnomon's log does not match the helper's anchor",
          `The helper last anchored log ${q.from.logId} at entry ${q.from.seq}. This Gnomon home now has another log (${q.to}): the old one is missing or was replaced.`,
          'If you moved, restored or quarantined this home yourself, approve to anchor the new log. If not, deny and check the home first.',
          'Until then Gnomon keeps running with custody partial and does not advance the anchor.',
        ],
        decisions: ['allow', 'deny'],
        handOnly: true,
        timeoutMs: 12 * 3600_000,
        prepare: (decision: string) => (decision === 'allow' ? { rows: [{ ...row, createdAt: new Date().toISOString() }], release: beginRootDecision(home) } : null),
        effect: async (decision) => {
          if (decision === 'allow') await logAnchor.afterQuarantineDecision();
        },
      }).catch(() => undefined);
    }
  }
  // §3.1 failure modes: a helper exit drops every cached unlock; the next decision on each connection prompts again
  opts.approvalsKey?.onHelperExit?.(() => void broker.helperExited());
  // #wrapper-identity (8.2.4): the helper's verdict on Gnomon.app dies with it; the respawned helper is asked again
  opts.approvalsKey?.onHelperExit?.(() => clickMode.helperExited());
  // helper 1.6.0 (§14.7, S29-K5): voice-arm references. A helper exit or a session push (lock, sleep, user
  // switch) disarms every arm (approval.voice.disarm); a push also drops every cached-unlock reference.
  const ak = opts.approvalsKey;
  const voiceArms = new VoiceArmCustody(brokerLog, ak?.closeArm ? { closeArm: (a) => ak.closeArm!(a) } : null);
  ak?.onHelperExit?.(() => void voiceArms.helperExited());
  ak?.onHelperPush?.((p) => {
    void voiceArms.helperPushed(p);
    void broker.helperSessionEnded(p.cause);
  });
  const apiTokens = new ApiTokenBilling(broker, brokerLog);
  // T-2026-10-19-014 B0 (F3): the daemon-stop card; an accept shuts down with the card's reason. B1: an `upgrade`
  // accept drains every session first (§2.4 rule 11: session.drained before session.exited), then exits `upgrade`.
  // TD-2026-10-19-063: an accept from a live GUI session mints a single-use resume token for THAT connection (sent
  // to it alone, gui.resume); its digest is handed to the successor in a 0600 file after the drain (#gui-resume).
  const stopCards = new DaemonStopCards(broker, (reason, ctx) => {
    if (reason !== 'upgrade') return void shutdown(reason);
    if (stopping) return;
    const gui = web?.access.session(ctx.connId);
    const resumeToken = gui ? mintResumeToken() : null;
    const successorKeyPem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const successorPub = new SoftwareEd25519Signer(successorKeyPem, 'kernel').publicKeyPem;
    if (gui && resumeToken) web?.notifyConn(ctx.connId, 'gui.resume', { resumeToken, ttlMs: RESUME_TOKEN_TTL_MS, kernelPublicKey: spkiBase64Url(successorPub) });
    const st = web?.status() as { listening?: boolean; port?: number } | undefined;
    const preferPort = st?.listening && typeof st.port === 'number' ? st.port : null;
    void supervisor
      .drain(seams.drainDeadlineMs !== undefined ? { deadlineMs: seams.drainDeadlineMs } : {})
      .catch(() => undefined) // a drain that failed part way still exits: the new kernel sweeps what it left (rule 4)
      .then(() => {
        const resume = gui && resumeToken ? resumeRecordOf(resumeToken, { principal: gui.principal, deviceId: gui.deviceId, ns: authority.ns ?? UNPROVISIONED_NS, openedByApp: gui.openedByApp !== false }, Date.now()) : null;
        // Aegis H: keep the port bound: the listener leaves the endpoint open and goes to the successor as an fd
        const listener = process.platform === 'win32' ? null : (web?.detachListener() ?? null);
        upgradeHandoff = { preferPort, successorKeyPem, resume, listener };
        return shutdown('upgrade');
      });
  });
  // N2: the rollback high-water mark comes from the hash-chained log (the last signed config.loaded{version})
  let chainHighWater = 0;
  for (const v of log.read({ reader: { class: 'human' }, kinds: ['config.loaded'] })) {
    const p = v.view === 'full' ? (v.event.payload as { file?: unknown; signed?: unknown; version?: unknown } | undefined) : undefined;
    // M1.8 slice 2: rows naming another file (local.signed.json) carry THAT file's version, never the meter config's
    if (p?.file === undefined && p?.signed === true && typeof p.version === 'number' && p.version > chainHighWater) chainHighWater = p.version;
  }
  const fuseCfg = loadFuseConfig(home, authority, (kind, payload) => void appendRow(kind, payload).catch(() => undefined), { chainHighWater });
  const fuse = new BudgetFuse({
    kernel: kernelSigner,
    logId: log.head().log,
    // a turn counts under its own budget.usage row's chain time (the time restore reads back)
    log: (kind, payload, ids = {}) =>
      log.append({ kind, principal: kernelPrincipal, payload, ...(ids.connId ? { connId: ids.connId } : {}), ...(ids.session ? { session: ids.session } : {}) }).then((r) => ({ at: r.event.at })),
    onClockSkew: (d) => emit({ kind: 'daemon.fuse.clock.skew', chainAt: new Date(d.chainAt).toISOString(), wall: new Date(d.wall).toISOString() }),
    config: fuseCfg.config,
    apiTokens,
    // S-L2: day windows from the chain's last event time, never the wall clock
    lastEventTime: () => {
      const at = Date.parse(log.lastEventAt());
      return Number.isFinite(at) ? at : Date.now();
    },
    // law 7 scan: the env a child would inherit and the user settings layer; the versioned per-OS
    // managed-policy list and the mid-session watch are M1.7 (#claude-adapter, G-SUB-01/05)
    billing: seams.billing ?? {
      env: () => ({ ...process.env }),
      layers: () => fileLayers([{ where: 'user-settings', path: path.join(osUserHome(), '.claude', 'settings.json'), kind: 'settings' }]),
    },
  });
  // M1.6 slice 2: a restart no longer forgets today's spend — the meter is rebuilt from the chain. Runs BEFORE
  // daemon.start is written, so "today" is the day of the chain's last event (clamped to the wall clock + skew).
  // Only the kernel's own signed rows count (Aegis C1).
  fuse.restore(
    (function* (): Generator<FuseRow> {
      for (const v of log.read({ reader: { class: 'human' }, kinds: FUSE_RESTORE_KINDS })) {
        if (v.view === 'full') yield { kind: v.event.kind, at: v.event.at, principal: v.event.principal, ...(typeof v.event.keyId === 'string' ? { keyId: v.event.keyId } : {}), payload: (v.event.payload ?? {}) as Record<string, unknown> };
      }
    })(),
    { principals: kernelPrincipals, isKernelKey: (k, seq) => log.isKernelKey(k, seq) },
  );
  // P8-D91: an agent's spend lands in its human's user bucket. Its parent is not known at dispatch before
  // M1.7, so it is attributed to the root's human principal (8.0 is single-human: the founder).
  const founder = (): string | null => {
    const humans = [...readRegistry(home, authority).devices.values()].filter((d) => d.principalKind === 'human').map((d) => d.principalId).sort();
    return humans[0] ?? null;
  };
  // TD-2026-10-22-769: status.local (the applied local-model config, the default runner, a pending card); bound below
  let localStatus: () => Record<string, unknown> = () => ({ configured: false });
  const approvals = createApprovalPort({ broker, fuse, kernelPrincipal, extraStatus: () => ({ billing: apiTokens.status(), ...(broker.helperBatch() ? { helper: { batch: broker.helperBatch() } } : {}) }), userOf: (_p, cls) => (cls === 'agent' ? founder() : null) });
  // 8.0:rules-view (Aegis L2): late-bound below; writes approval.rule.enabled{cause:'expired'} for each off time that passed
  let rulesSweep: () => Promise<unknown> = async () => 0;
  const brokerTimer = setInterval(() => {
    void broker.expireDue().catch(() => undefined);
    void rulesSweep().catch(() => undefined);
    void apiTokens.sweep().catch(() => undefined);
  }, 5_000);
  brokerTimer.unref();
  // #supervisor (M1.7 slice 1): attended, human-started Claude Code sessions. The claude binary comes from the
  // platform's known locations (never PATH, p01) until the root-signed config names one.
  // #local-runner (M1.8 slice 2): the root-signed local lane config; its rollback high-water mark is the last
  // signed config.loaded{file: local.signed.json, version} on the chain. Anything unsigned ⇒ no local config.
  // TD-2026-10-22-769: the same high-water logic serves the boot load, the hot reload and the card's next version
  const localRows = function* (): Generator<unknown> {
    for (const v of log.read({ reader: { class: 'human' }, kinds: ['config.loaded'] })) if (v.view === 'full') yield v.event.payload;
  };
  const localHighWater = (): number => localChainHighWater(localRows());
  const localRemoved = (): number => localChainRemoved(localRows());
  const localEmit = (kind: string, payload: Record<string, unknown>): void => void appendRow(kind, payload).catch(() => undefined);
  let localCfg: LoadedLocalConfig = loadLocalConfig(home, authority, localEmit, { chainHighWater: localHighWater(), chainRemoved: localRemoved() });
  const ruleBook = new RuleBook({ principal: kernelPrincipal, isKernelKey: (k, seq) => log.isKernelKey(k, seq) });
  // S-L1: fold the KERNEL-signed approval.* rows appended since the last catch-up (rules.ts); shared by the
  // supervisor's exact-match check and the rules.revoke handler, so both read one book
  /** T-2026-11-29-011: ruleIds whose approval.rule.rekeyed row is in flight (bounded by MAX_RULES in rules.ts) */
  const rulesRekeying = new Set<string>();
  const syncRuleBook = (): RuleBook => {
    // Aegis H1: catch up to the RELEASED head only (ruleSourceOf) — the committed tip would skip rows hidden behind a pending critical row
    catchUp(ruleBook, ruleSourceOf(log));
    return ruleBook;
  };
  // slice C5'a1 (#mcp-servers trust, Arky 8): the TrustBook folds KERNEL-signed tool.trust rows; it catches up HERE,
  // before any local session can index or start a pool, and every later read catches up again (a fold re-narrows)
  const mcpTrust = new McpTrust({ principal: kernelPrincipal, isKernelKey: (k, seq) => log.isKernelKey(k, seq), source: trustSourceOf(log), append: (kind, payload) => appendRow(kind, payload), onError: (op, id) => emit({ kind: 'daemon.desk', event: 'mcp.trust.write-failed', op, id } as DaemonEvent) });
  mcpTrust.sync();
  // #mcp-outside (taint arc §1b): the per-server outside-text marks, folded from KERNEL-signed mcp.outside.mark rows.
  // Its facts come from mcpServers (built below; read at call time)
  const mcpOutside: McpOutside = new McpOutside({ principal: kernelPrincipal, isKernelKey: (k, seq) => log.isKernelKey(k, seq), source: outsideSourceOf(log), append: (kind, payload) => appendRow(kind, payload), facts: (id): OutsideFacts | null => mcpServers.outsideFacts(id), onError: (op, id) => emit({ kind: 'daemon.desk', event: 'mcp.outside.write-failed', op, id } as DaemonEvent) });
  mcpOutside.sync();
  // slice C6'a2-1 (#local-result-policy): the human's "/" result policy, folded from KERNEL-signed tool.result.policy rows
  const resultPolicy = new ResultPolicy({ principal: kernelPrincipal, isKernelKey: (k, seq) => log.isKernelKey(k, seq), source: resultPolicySourceOf(log), append: (kind, payload) => appendRow(kind, payload) });
  resultPolicy.sync();
  // slice C5'a1: the one tools/list cache (LocalLane's sessions list into it; request.mcp.trust reads its newest per id)
  const mcpListCache = new McpListCache();
  // P8-D86/D87 run modes: folded from KERNEL-signed approval.mode.set / session.open{runMode} rows (a repo's mode
  // persists across sessions and restarts); the ceiling is the repo's strictness level (wired
  // below, default L0). The control is the request.mode.set handler (dispatcher `requests`) and the session port's runMode.
  const modeBook = new RunModeBook({ principal: kernelPrincipal, isKernelKey: (k, seq) => log.isKernelKey(k, seq) });
  const syncModeBook = (): RunModeBook => {
    catchUp(modeBook, modeSourceOf(log));
    return modeBook;
  };
  // M2.11-lite (#strictness-levels): per-repo levels folded from KERNEL-signed approval.strictness.* rows (default
  // L0); the human's request.strictness.set tightens at once and loosens through a fresh-presence card. The level
  // feeds the run-mode ceiling below and the loops' effective autonomy; a raise is the repo brake (loops pause).
  const strictnessBook = new StrictnessBook({ principal: kernelPrincipal, isKernelKey: (k, seq) => log.isKernelKey(k, seq) });
  const syncStrictnessBook = (): StrictnessBook => {
    catchUp(strictnessBook, strictnessSourceOf(log));
    return strictnessBook;
  };
  let loopsBrake: (repoKey: string) => Promise<unknown> = async () => 0; // late-bound: the loops are wired below
  const strictness = new StrictnessControl({
    broker,
    book: syncStrictnessBook,
    logRequest: (payload, ids) => log.append({ kind: 'request.strictness.set', principal: kernelPrincipal, payload: { ...payload }, connId: ids.connId }).then(() => undefined),
    repoKeyOfPath: (abs) => repoKeyOf([abs]),
    onTighten: (repoKey) => loopsBrake(repoKey),
    onChange: () => supervisor.noteModeChange(),
  });
  const runModes = new RunModeControl({
    broker,
    book: syncModeBook,
    level: (repoKey) => strictness.level(repoKey),
    // the run-mode emergency brake on a repo reaches its running loops too (gnomon-loops.md §3.3)
    onRepoTighten: (repo) => loopsBrake(repo),
    sessions: { scope: (hsid) => supervisor.scopeOf(hsid), live: () => supervisor.liveScopes() },
    // Mika S6: the chip reads a session's taint from status.runModes, not only from its transcript's first rows
    taintOf: (hsid) => supervisor.taintOf(hsid),
    // the unasked-tool tripwire: status.runModes.sessions[].unasked (Claude decided an always-asked tool alone)
    unaskedOf: (hsid) => supervisor.unaskedOf(hsid),
    // #intake (8.2.4 taint arc §5): status.runModes.sessions[].outside, the small ledger beside tainted
    outsideOf: (hsid) => supervisor.outsideOf(hsid),
    logRequest: (payload, ids) => log.append({ kind: 'request.mode.set', principal: kernelPrincipal, payload: { ...payload }, connId: ids.connId, ...(ids.session ? { session: ids.session } : {}) }).then(() => undefined),
    repoKeyOfPath: (abs) => repoKeyOf([abs]),
    ...(seams.supervisor?.userHome ? { userHome: seams.supervisor.userHome } : {}),
    // Aegis L2: every applied change reaches the live sessions at once (manual re-entered ⇒ the plan is dropped)
    onChange: () => supervisor.noteModeChange(),
    // TD-2026-10-20-086 F3: the root-signed config's runModes.default (null on any fallback: fail closed)
    configDefault: () => fuseCfg.runModes.default,
    // 8.2.4 #auto-work: the mode is offered only where the work-check profile runs
    autoWorkAvailable: () => workCheck.available(),
    // 8.2.5:auto-work (arky-825 §2): status.runModes.sessions[].autoWorkOff leads with the machine reason
    autoWorkWhy: () => {
      const a = workCheck.availability();
      return a.available ? null : a.why;
    },
    // TD-2026-10-23-939 follow-up: "ask · edits allowed by rule" while an "edits in this repo" always rule stands
    editRule: (repoKey) => syncRuleBook().repoEditsRule(repoKey)?.ruleId ?? null,
  });
  // TD-2026-10-20-086 F6 (#standing-grant): the daily standing grant, folded from KERNEL-signed grant.standing* rows
  // only; the broker asks it before any presence prompt and writes its notify row after approval.decide.
  const standingBook = new StandingGrantBook({ principal: kernelPrincipal, isKernelKey: (k, seq) => log.isKernelKey(k, seq) });
  const standingGrants = new StandingGrants({
    broker,
    book: () => {
      catchUp(standingBook, standingSourceOf(log));
      return standingBook;
    },
    log: brokerLog,
    // TD-2026-11-29-483 item 2: a grant's repo is the git common dir key (the key permission cards' rules carry) AND the
    // legacy root-set key (run-mode cards' scope.repo), so both repo-scoped tuples still match
    repoKeyOfPath: (abs) => ruleRepoKeyOf([abs]),
    legacyRepoKeyOfPath: (abs) => repoKeyOf([abs]),
  });
  broker.setStanding(standingGrants);
  // TD-2026-10-19-063: the GUI re-pin of the claude binary. A refused open and a poll of the resolved source
  // pre-stage ONE re-pin card per new sha; only its approved (fresh-presence) effect writes the pin.
  const supSeams = seams.supervisor ?? {};
  // S1.4 P5 (the CI job; Aegis ruling 1): the ONE switch for the test-only SIP stub, read off DaemonSeams only: the
  // session profile's floor (supervisor sessionSipStub) and the mod profile's floor (ModHost modSipStub) answer SIP
  // true, only with a `claudePath` seam (tests pass the fake). No other floor is ever passed it.
  const sipStubOn = seams.supervisor?.sessionSipStub === true && typeof seams.supervisor.claudePath === 'string' && seams.supervisor.claudePath.length > 0;
  const claudeRow = claudeCodePlatform(process.platform);
  const repin = new ClaudeRepinCards({
    home,
    broker,
    requestedBy: kernelPrincipal,
    verifier: claudeVerifierFor(process.platform),
    source: () => (claudeRow ? (resolveClaudeSource({ ...(supSeams.claudePath ? { explicit: supSeams.claudePath } : {}), row: claudeRow, home: supSeams.userHome ?? osUserHome() })?.real ?? null) : null),
    ...(supSeams.allowScripts ? { allowScripts: true } : {}),
  });
  const repinTimer = setInterval(() => void repin.poll().catch(() => undefined), REPIN_POLL_MS);
  repinTimer.unref();
  // TD-2026-10-20-812 (the Desk): installed, granted, unpaused mods (cached on the grant table); the router is late-bound
  const deskMods = new DeskMods(home, authority);
  // #mcp-outside: the supervisor's port (a mod server taints when its manifest asks for network egress)
  const mcpOutsideOf = mcpOutsidePort({
    outside: mcpOutside,
    firstPartyServed: (hsid) => mcpServers.firstPartyServed(hsid),
    servedId: (hsid, name) => mcpServers.servedId(hsid, name),
    // Aegis 824 M1: `none` only for a server this session RELAYS (mod-mcp profile, no network) whose mod has no egress
    modNetwork: (hsid, name) => {
      const m = deskMods.list().find((x) => serverNameOf(x.name) === name);
      if (!m) return null;
      if (modEgressHosts(m).length > 0) return 'egress';
      const r = relayedOn(process.platform) ? (deskRelayed.get(hsid) ?? []).find((x) => x.server === name) : undefined;
      if (!r) return 'open';
      // founder TD: a git credential grant reaches its remotes (a pull brings outside text in); a declared loopback port
      // reaches a local app whose content Gnomon cannot see: unknown, as before M1
      if (r.grant.credentials.includes('git') && r.grant.writeRoots.length > 0) return 'egress';
      return r.loopback?.length || r.loopbackFiles?.length ? 'open' : 'none';
    },
  });
  let offerRouter: OfferRouter | null = null;
  const deskAdded = new Map<string, Set<string>>();
  /** #mod-mcp-relay: the relayed mod servers fixed for each session (bounded like deskAdded) */
  const deskRelayed = new Map<string, readonly RelaySpec[]>();
  // #git-verbs (T-2026-10-23-002): git init / push / repo create run by the kernel for a session, outside its sandbox,
  // behind ^git-init-gate / ^git-push-gate (run mode, the card, Always rules from the same RuleBook)
  const gitVerbs = new GitVerbs({
    log: (kind, payload, ids = {}) => log.append({ kind, principal: kernelPrincipal, payload, ...(ids.session ? { session: ids.session } : {}) }).then(() => undefined),
    broker,
    alwaysRule: (repoKey, tool, hash, input, ctx) => syncRuleBook().match(repoKey, tool, hash, input, ctx),
    gnomonHome: home,
    userHome: () => supSeams.userHome ?? osUserHome(),
    // #repo-room (G-ROOM-08): a foreign enforced `git` lease on the caller's lane refuses the verb (the room is built below; read at call time)
    leased: (hsid) => room.gitGate(hsid),
  });
  // 8.2.4 #auto-work (^auto-work-gate): the kernel verb gnomon_check, runs contained under the work-check profile
  const workCheck = new WorkCheckVerb({
    log: (kind, payload, ids = {}) => log.append({ kind, principal: kernelPrincipal, payload, ...(ids.session ? { session: ids.session } : {}) }).then(() => undefined),
    broker,
    home,
    userHome: () => supSeams.userHome ?? osUserHome(),
    // Aegis 825 §4: per family (only cargo reaches the rustup toolchains)
    toolchain: (family) => workCheckToolchain(family, supSeams.userHome ?? osUserHome()),
    // Aegis M1: each contained run is a tracked child (its group is killed at daemon stop)
    children,
    // Mika M2: the Resume card names the session as the rail does (sessionNames is built below; read at card time)
    sessionName: (hsid) => sessionNames.nameOf(hsid),
  });
  // Aegis H1: the push config snapshot (the human's credential helper and ssh settings only), taken at daemon start
  void gitVerbs.refreshPushConfig().catch(() => undefined);
  // #repo-room (spec §3.10, 8.3:linked-sessions slice 10): the one owner of the room's state. A fold over the kernel's
  // room.* and lease.* rows, seeded from the log, then fed EVERY commit (its only way to change). The supervisor and the
  // session names are built below and read at call time.
  const room = new RoomService({
    kernelPrincipal,
    append: (kind, payload, ids) => log.append({ kind, principal: kernelPrincipal, payload, ...(ids.session ? { session: ids.session } : {}), ...(ids.connId ? { connId: ids.connId } : {}) }),
    live: (hsid) => supervisor.roomLive(hsid),
    // a session the human hid shows its lane and leases only (the names fold is built below; read at call time)
    hidden: (hsid) => sessionNames.isHidden(hsid),
    // the deny, refusal, land-wait and card lines name a holder by its human-set name, else its hsid tail
    nameOf: (hsid) => sessionNames.nameOf(hsid),
    // a status.rooms entry that failed its own check was left out of the status
    onFault: (event, data) => emit({ kind: 'daemon.desk', event: `room.${event}`, ...data } as DaemonEvent),
    ...(opts.clock ? { now: opts.clock } : {}),
  });
  // slice 12: the human's surface of the room (status.rooms and the two lease requests; the names fold is built below)
  const roomRequests = new RoomRequests({ room, hiddenFor: (principal) => sessionNames.hiddenFor(principal), ...(opts.clock ? { now: opts.clock } : {}) });
  try {
    const seed: RoomCommit[] = [];
    for (const v of log.read({ reader: { class: 'human' }, kinds: ROOM_FOLD_KINDS })) {
      if (v.view === 'full') seed.push({ kind: v.event.kind, principal: v.event.principal, at: v.event.at, seq: v.event.seq, payload: v.event.payload });
    }
    room.seed(seed);
  } catch {
    /* an unreadable history seeds nothing: the boot sweep below then has nothing to release */
  }
  log.onCommit((e) => room.observe(e));
  const roomVerbs = new RoomVerbs({ room, nameOf: (hsid) => sessionNames.nameOf(hsid), ...(opts.clock ? { now: opts.clock } : {}) });
  // #mcp-servers (T-2026-10-23-003): the first-party Paradigm MCP (on by default) and the human's own Claude Code
  // servers they turned on, composed into every session's mcp.json (still --strict-mcp-config); names in events only
  const mcpUserHome = seams.supervisor?.userHome ?? osUserHome();
  const mcpPathDirs = (): string[] => {
    const nodeDir = sessionNodeDir(childNodePath());
    const joined = sessionPathFor(fuseCfg.sessions.path, { ...(nodeDir ? { nodeDir } : {}), home: mcpUserHome });
    return joined ? joined.split(process.platform === 'win32' ? ';' : ':').filter(Boolean) : [];
  };
  let mcpFirstParty: { at: number; r: FirstPartyResolution } | null = null;
  const mcpServers = new McpServers({
    home,
    // #mcp-outside (mark needs a listing): the desk lists a never-listed server itself, under the local lane's server profile
    listForMark: (srv) => supervisor.listForMark(srv),
    broker,
    userHome: mcpUserHome,
    pathDirs: mcpPathDirs,
    launchKey: deskLaunchKey(home),
    // resolved at most every 30 s (an install or upgrade of @a-company/paradigm is picked up by the next session)
    firstParty: () => {
      const now = Date.now();
      if (!mcpFirstParty || now - mcpFirstParty.at > 30_000) mcpFirstParty = { at: now, r: resolveFirstPartyParadigm({ execPath: childNodePath(), userHome: mcpUserHome, ...(process.env.APPDATA ? { appData: process.env.APPDATA } : {}) }) };
      return mcpFirstParty.r;
    },
    liveRepos: () => supervisor.liveScopes().map((x) => ({ cwd: x.cwd, hsid: x.hsid })),
    emit: (e) => emit({ kind: 'daemon.desk', ...e } as DaemonEvent),
    // slice C5'a1 (Arky 6): request.mcp.trust previews and commits against the lane's newest listing; trust rows
    listedOf: (id) => mcpListCache.newest(id),
    trust: mcpTrust,
    // #mcp-instructions-pin (taint arc §1d): a held-back server's text change, kernel-signed
    pinChanged: (row) => appendRow('mcp.pin.changed', row),
    kernelPrincipal,
    outside: mcpOutside,
    // #mcp-setup (Aegis items-1-2 Q3): a mod launch override's command and absolute-path args are write-denied too
    modLaunches: () => overrideLaunches(deskMods.list(), readMcpOverrides(home)),
  });
  // Aegis L3: a trusted server that is on nowhere any more is dropped again (a disabled drop row that failed to write)
  mcpServers.reconcileTrust();
  // #mod-tool-bridge (S1.4-P2): the `gnomon-mods` SDK server's ports. The mod host is built below (it needs the
  // supervisor), so it is read at call time. Receipts and the folded refusal counter are appended in-process as
  // USERLAND rows under p:<ns>/mods-mcp (L7 holds as for mod rows and the kernel-speakable row: the kernel key signs
  // them as an attestation; readers attribute by principal). Production passes no allowlist: MOD_BRIDGE_TOOLS (the
  // dimension's three tools since S1.4 P5) and isCurrentFirstPartyPin decide what a session lists.
  const modBridge = createModBridge({
    mods: () => deskMods.list(),
    host: () => mods,
    ns: () => authority.ns,
    append: (row) => log.append({ kind: row.kind, principal: row.principal, payload: row.payload, session: row.session, as: 'userland', ...(row.causes ? { causes: row.causes } : {}) }),
    ...(seams.modBridge?.foldWindowMs !== undefined ? { foldWindowMs: seams.modBridge.foldWindowMs } : {}),
  }, { ...(seams.modBridge?.allow ? { allow: seams.modBridge.allow } : {}), ...(seams.modBridge?.currentPin ? { currentPin: seams.modBridge.currentPin } : {}) });
  // #intake (8.2.4 taint arc §5): the full views of the rows the outside-text ledger folds (a forged row only adds intakes)
  const outsideRows = (): Array<{ kind: string; at: string; payload: unknown }> => {
    const out: Array<{ kind: string; at: string; payload: unknown }> = [];
    for (const v of log.read({ reader: { class: 'human' }, kinds: ['session.intake', 'rewind.anchor', 'session.tainted'] })) {
      if (v.view === 'full') out.push({ kind: v.event.kind, at: v.event.at, payload: v.event.payload, ...(typeof v.event.session === 'string' ? { session: v.event.session } : {}) });
    }
    return out;
  };
  // #session-reset (8.2.4 taint arc §4): the kernel-signed full views of `kinds` (a forged row never reaches a reset fold)
  const kernelRows = (kinds: readonly string[]): ResetLogRow[] => {
    const out: ResetLogRow[] = [];
    for (const v of log.read({ reader: { class: 'human' }, kinds })) {
      if (v.view === 'full' && kernelPrincipals.includes(v.event.principal)) out.push({ seq: v.event.seq, kind: v.event.kind, at: v.event.at, payload: v.event.payload });
    }
    return out;
  };
  /**
   * Luna A4: one press. The session-reset card bound to the hash (seedHash for a checkpoint: the seed the human reviewed;
   * sinceHash for a rewind: the since list as last built, which the human first sees after the rewind) is raised and decided with the asker's own connection: the cached unlock carries it, else the helper asks
   * for presence now. A refusal expires the card and refuses the reset.
   */
  const resetConfirm = async (decide: Parameters<typeof broker.approve>[0], c: { hsid: string; seedHash: string; lines: string[]; requestedBy: string; via: 'rewind' | 'checkpoint' }): Promise<{ cardId: string }> => {
    const bound = c.via === 'rewind' ? { sinceHash: c.seedHash } : { seedHash: c.seedHash };
    const card = await broker.raise({ kind: 'session-reset', requestedBy: c.requestedBy, hsid: c.hsid, attended: true, handOnly: true, detail: { op: 'session-reset', hsid: c.hsid, via: c.via, ...bound, by: 'you' }, lines: c.lines, decisions: ['allow', 'deny'] as never });
    try {
      await broker.approve(decide, { cardId: card.cardId, decision: 'allow' });
    } catch (err) {
      await broker.expire(card.cardId, 'refused').catch(() => false);
      throw err;
    }
    return { cardId: card.cardId };
  };
  const supervisor: SessionSupervisor = new SessionSupervisor({
    // #net-guard (8.2.4 D3): the guard backend; the supervisor checks the darwin floor itself (else `unavailable`)
    netGuard: {},
    // #mod-mcp-relay: the relayed servers deskMcp fixed for each session (names only in the events)
    modRelay: {
      specs: (hsid) => deskRelayed.get(hsid) ?? [],
      // a server's stderr tail stays in the home's private relay file; the event on stderr (the app's kernel.log) names it only
      // T-2026-11-29-008: the row and the session bar say the kernel's reason (a start clears it; a failure keeps its cause)
      event: (name, data) => void (modSetup.noteRelay(name, data), emit({ kind: 'daemon.desk', event: name, ...keepRelayEvent(home, data) } as DaemonEvent)),
      // a refused pin (remount, a swapped root) re-raises the same mod.mcp.setup card, prefilled, one press; a server that
      // needs approval (a declared write root, no pin: T-2026-11-29-008) raises it the first time
      reapprove: (spec, why, cause) => void modSetup.reapprove(spec.mod, why, cause ? { cause } : {}).catch(() => null),
    },
    mcpDenyWrite: (ctx) => mcpServers.sessionDenies(ctx),
    // TD-2026-10-27-833 slice C2': local sessions reach the same servers (first-party Paradigm + the enabled ones)
    localMcp: (ctx) => mcpServers.composeLocal(ctx),
    localMcpCache: mcpListCache,
    localMcpTrust: mcpTrust,
    localResultPolicy: resultPolicy,
    // Aegis L1 (C6'a2-1): the last day's Always-rule passes, so a restart never resets a destructive rule's day count
    localRulePasses: () => rulePassesOf(log),
    localMcpEnabled: (id, launchHash) => mcpServers.enabledAt(id, launchHash),
    // #mcp-passthrough: granted mods' provides.mcp as gnomon-<mod> servers; never a repo name; repo-muted mods skipped
    // S0b: the supervisor's base is the VERIFIED GENERATED distro mcp.json (kernel output) → `distro`, not repo-authored
    deskMcp: (distroServers, ctx) => {
      const router = offerRouter;
      if (!router) {
        // L3: fail closed until the router is bound (no desk server, reserved repo names still dropped)
        const mine = mcpServers.compose(ctx);
        const only = repoServersOnly(mine.servers, distroServers);
        mcpServers.noteMerged(ctx.hsid, mine, only.servers); // Aegis L5: after the merge
        for (const server of only.dropped) emit({ kind: 'daemon.desk', event: 'mcp.reserved', hsid: ctx.hsid, server });
        emit({ kind: 'daemon.desk', event: 'mcp.unbound', hsid: ctx.hsid });
        return only.servers;
      }
      const repo = deskRepoScope(repoKeyOf([ctx.cwd, ...(ctx.worktree ? [ctx.worktree] : [])]));
      const mine = mcpServers.compose(ctx);
      // #mod-mcp-relay (TD-2026-11-28-361 call 1): on darwin every mod server goes through the SDK relay under its own
      // mod-mcp profile; win32 keeps the stdio path for plain servers and refuses extended ones (sandbox-unavailable)
      const r = mergeDeskMcp(mine.servers, deskMods.list(), { distro: distroServers, overrides: readMcpOverrides(home), grants: readMcpGrants(home), repoMuted: (mod) => router.repoMuted(repo, mod), launchKey: deskLaunchKey(home), relay: relayedOn(process.platform) });
      if (deskRelayed.size >= 512) deskRelayed.delete(deskRelayed.keys().next().value!);
      deskRelayed.set(ctx.hsid, r.relayed);
      // (a relayed server that needs approval is refused by the relay at its first message, with cause 'needs-approval')
      for (const sk of r.skipped) if (sk.why === 'sandbox-unavailable') emit({ kind: 'daemon.desk', event: 'mcp.relay.refused', hsid: ctx.hsid, name: sk.mod, server: sk.server ?? null, why: 'sandbox-unavailable' } as DaemonEvent);
      // H1b: the servers actually added to THIS session (offers and kept go only through them)
      if (deskAdded.size >= 512) deskAdded.delete(deskAdded.keys().next().value!);
      deskAdded.set(ctx.hsid, new Set(r.added.map((a) => a.server)));
      for (const server of r.dropped) emit({ kind: 'daemon.desk', event: 'mcp.reserved', hsid: ctx.hsid, server });
      for (const server of r.shadowed) emit({ kind: 'daemon.desk', event: 'mcp.distro-shadowed', hsid: ctx.hsid, server });
      for (const a of r.added) emit({ kind: 'daemon.desk', event: 'mcp.added', hsid: ctx.hsid, name: a.mod, server: a.server, launchHash: a.launchHash, overridden: a.overridden });
      // Aegis (S2): a non-absolute command is never launched; the server is reported needs-config
      for (const sk of r.skipped) if (sk.why === 'needs-config') emit({ kind: 'daemon.desk', event: 'mcp.needs-config', hsid: ctx.hsid, name: sk.mod, server: sk.server ?? null, next: UNCONFIGURED_HINT.replace('<mod>', sk.mod) });
      mcpServers.noteMerged(ctx.hsid, mine, r.servers); // Aegis L5: only what reaches the session
      return r.servers;
    },
    onClaudeBinaryChanged: (real, found) => repin.onRefused(real, found),
    ...(localCfg.config ? { local: localCfg.config } : {}),
    // T-2026-10-18-010 L4 / P8-D94: whose hooks run inside sessions — the root-signed `config.sessions.hooks` (default `audited`)
    hooksMode: fuseCfg.sessions.hooks,
    // TD-2026-10-21-077: the session PATH — the root-signed `config.sessions.path`, else the built-in default; never the daemon PATH
    sessionPath: fuseCfg.sessions.path,
    // P8-D94: per-hook decisions, read back from KERNEL-signed gate-class.decided rows only (the last one per hook wins)
    repoHookDecisions: (repoKey, setHash) =>
      repoHookDecisionsFrom(
        (function* () {
          for (const v of log.read({ reader: { class: 'human' }, kinds: ['gate-class.decided'] })) if (v.view === 'full') yield { principal: v.event.principal, keyId: v.event.keyId, payload: v.event.payload };
        })(),
        { principal: kernelPrincipal, isKernelKey: (k, seq) => log.isKernelKey(k, seq) },
        repoKey,
        setHash,
      ),
    // S-L1: standing `always` rules, folded incrementally from KERNEL-signed approval.* rows only (rules.ts);
    // T-2026-11-29-011 item 1: a match through a legacy repo key writes approval.rule.rekeyed once (then the new key only)
    alwaysRule: (repoKey, tool, hash, input, ctx) => rekeyRuleOnLegacyMatch(syncRuleBook(), rulesRekeying, (kind, payload) => appendRow(kind, payload), repoKey, tool, hash, input, ctx),
    // TD-2026-11-29-483 (#first-party-reads): the session's paradigm server is the kernel's own (else: a lookalike)
    firstPartyMcp: (hsid) => mcpServers.firstPartyServed(hsid),
    // #mcp-outside (taint arc §1b): an MCP tool result of a server marked yes or unknown taints mcp-outside
    mcpOutsideOf,
    // #session-taint (8.2.4): a resume of a conversation that already carries a session.tainted row inherits the taint
    priorTaint: (uuid) => taintedUuidsOf(log).has(uuid),
    // #intake (§5): a resumed conversation's intake rows and frozen anchor, so its ledger survives a kernel restart
    priorOutside: (uuid) => foldOutside(outsideRows(), { uuid }),
    // #session-rewind (C7): probe p-rewind-at passed on the CLI path (--resume A --fork-session --session-id B --resume-session-at)
    rewindMode: () => 'cli',
    rewindRows: () => kernelRows(REWIND_SINCE_KINDS),
    // #file-marks (8.2.4 D5): the kernel-signed mark rows, folded once on the first read check
    markRows: () => kernelRows(MARK_WATCH_KINDS),
    // founder ruling: the new session keeps the old one's title (the human's choice on the outside-text card is the authority)
    carryName: async (principal, fromHsid, toHsid) => {
      const name = sessionNames.nameOf(fromHsid);
      if (name) await sessionNames.rename({ connId: 'kernel:session-reset', principal, principalClass: 'human', credential: 'gui' }, { hsid: toHsid, name });
    },
    // P8-D87: the effective run mode at each permission request
    runMode: (hsid, repoKey) => runModes.view(hsid, repoKey),
    gitVerbs,
    workCheck,
    room,
    roomVerbs,
    modBridge,
    ...(() => {
      // the CI SIP stub reaches the supervisor only with a `claudePath` seam (tests pass the fake); sessionSipProbe checks it again
      const { sessionSipStub: _stub, ...rest } = seams.supervisor ?? {};
      return { ...rest, ...(sipStubOn ? { sessionSipStub: true } : {}) };
    })(),
    log: (kind, payload, ids = {}) => log.append({ kind, principal: kernelPrincipal, payload, ...(ids.session ? { session: ids.session } : {}) }).then(() => undefined),
    children,
    fuse,
    broker,
    home,
    kernelPrincipal,
    sock: choice.path,
    endpointPort: () => {
      const st = web?.status() as { listening?: boolean; port?: number } | undefined;
      return st?.listening && typeof st.port === 'number' ? st.port : null;
    },
    linkedFolders: () => {
      try {
        return linkedFolders(home, authority);
      } catch {
        return [];
      }
    },
  });
  // TD-2026-10-20-262 dictation: a human send{source:'voice'} is attributed by #gnomon-voice (declared below; called
  // only once the daemon serves, so the late binding is safe)
  // TD-2026-10-21-514: the origin of a human voice send (a claim, or the fail-closed send-word backstop). Aegis M-1
  // (2026-10-23): lateVoicePort forwards voiceHint to originFor and wires releaseOrigin (both were dropped here)
  const sessions = createSessionPort(supervisor, runModes, lateVoicePort(() => voice));
  // #mod-host feed backlog (founder report 2026-10-23): ONE incremental fold of this boot's released rows (feed.ts
  // FeedBacklog; requireBoot: nothing counts until this boot's daemon.start is released, Aegis L)
  const feedFold = new FeedBacklog({ requireBoot: true });
  // #manifest-loader: copies a dead process left in mods/.staging are removed once, here, before the mod host exists
  // (entries younger than an hour are kept: `gnomon mod install` stages in the CLI process and may be mid-copy)
  sweepStaging(home);
  // #mod-host (M1.11 slice 2): kernel.call → the real dispatcher as the mod principal; own-modns appends clamped (C2)
  const mods = new ModHost({
    home,
    trust: authority,
    children,
    emit: (kind, payload) => {
      if (kind === 'manifest.staged' && typeof payload.cardId === 'string' && kernelStaged.size < 4096) kernelStaged.add(payload.cardId);
      void appendRow(kind, payload).catch((err: unknown) => {
        // N3: a lost pause / refusal row surfaces on the diag channel (as recordRevocation does)
        if (kind === 'mod.paused' || kind === 'mod.effect.refused') emit({ kind: 'daemon.mod.row.unrecorded', rowKind: kind, name: typeof payload.name === 'string' ? payload.name : null, error: err instanceof Error ? err.message : String(err) });
      });
    },
    kernelPrincipal,
    ...(opts.platform ? { platform: opts.platform } : {}),
    ...(sipStubOn ? { modSipStub: true } : {}),
    kernelCall: (req) => modKernelCall(req),
    onCallEnd: (name, callId) => modKernelCall.endCall(name, callId),
    // K3 (#paradigm-context-mod): the focused hsid → its LIVE session cwd, joined here (never from client input)
    focusCwd: (hsid) => supervisor.scopeOf(hsid)?.cwd ?? null,
    // Aegis M1: an agent/session caller is joined only to the session whose principal it is
    focusPrincipal: (hsid) => supervisor.principalOf(hsid),
    // S1.3 (Aegis A4): a first-party command's focus → the LIVE session's repo scope (`repo:<16 hex>`, the same
    // id the offer router uses); null for anything that is not a live session, so nothing is composed for it
    focusRepo: (hsid) => {
      const sc = supervisor.scopeOf(hsid);
      return sc ? deskRepoScope(sc.repoKey) : null;
    },
    // founder report 2026-10-23: a mod started after a session opened is primed with this boot's state in force.
    // Aegis M: the fold below is fed as rows are released (flushFeed), so a prime is O(state) with no disk read; only a
    // fold that missed rows (queue overflow) re-reads, bounded to this boot (fromSeq = its daemon.start seq).
    feedBacklog: () => {
      if (feedFold.stale) {
        const from = feedFold.bootSeq;
        if (from === null) return []; // Aegis L: this boot's daemon.start is not released yet: prime nothing
        const head = log.releasedHead();
        feedFold.resync(
          (function* (): Generator<FeedSourceRow> {
            for (const v of log.read({ reader: { class: 'human' }, fromSeq: from, toSeq: head, kinds: FEED_BACKLOG_KINDS })) if (v.view === 'full') yield { kind: v.event.kind, seq: v.seq, at: v.event.at, payload: v.event.payload };
          })(),
          head,
        );
      }
      return feedFold.snapshot();
    },
    ...(seams.supervisor?.userHome ? { userHome: seams.supervisor.userHome } : {}),
  });
  // M1.11 slice 3 (#mod-cli): what `gnomon mod install|link` staged on disk reaches the human only through the broker
  const kernelStaged = new Set<string>();
  // the `event` feed to log.read-granted mods (feed.ts): a projection only, and only of RELEASED rows
  // (review: a mod never sees a row the log has not released to readers). Committed rows wait in a
  // bounded queue until the release head passes them; overflow drops the oldest (display only).
  const feedQueue: Array<{ seq: number; e: Parameters<typeof mods.feed>[0] }> = [];
  let feedScheduled = false;
  const flushFeed = (head: number): void => {
    while (feedQueue.length && feedQueue[0]!.seq <= head) {
      const { e } = feedQueue.shift()!;
      try {
        feedFold.observe(e); // BEFORE the feed: a mod still priming skips this row live and gets it in its backlog
      } catch {
        feedFold.markStale();
      }
      try {
        mods.feed(e);
      } catch {
        /* a mod's feed never breaks a release */
      }
    }
  };
  // commit listeners run BEFORE the release (kernel-log.ts onCommit): deliver on the next turn, up to the released head
  log.onCommit((e) => {
    if (feedQueue.length >= 4096) {
      feedQueue.shift();
      feedFold.markStale(); // the fold missed a row: the next prime re-folds this boot from the log
    }
    feedQueue.push({ seq: e.seq, e });
    if (feedScheduled) return;
    feedScheduled = true;
    setImmediate(() => {
      feedScheduled = false;
      flushFeed(log.releasedHead());
    });
  });
  log.onRelease((head) => flushFeed(head));
  const modPickup = new StagedCardPickup({
    home,
    broker,
    authority,
    host: mods,
    emit: (kind, payload) => void appendRow(kind, payload).catch(() => undefined),
    alreadyLogged: (cardId) => kernelStaged.has(cardId),
  });
  const modKernelCall = createModKernelCall({
      callAs: (principal, verb, params) => dispatcher.callAs(principal, verb, params),
      append: async (row) => {
        // B1: modns.* is userland-owned (L7) ⇒ appended `as: 'userland'` under the MOD principal; the kernel key signs it as an
        // attestation that the kernel accepted a mod-originated row — readers attribute it by principal, never by keyId
        const r = await log.append({ kind: row.kind, principal: row.principal, payload: row.payload, as: 'userland', ...(row.audience ? { audience: row.audience } : {}), ...(row.sensitivity ? { sensitivity: row.sensitivity } : {}), ...(row.causes ? { causes: row.causes } : {}), ...(row.scope ? { scope: { org: null, team: null, repo: row.scope.repo } } : {}) });
        return { seq: r.seq };
      },
  });
  const voiceReports = new VoiceReports();
  {
    const reply = readReplyMode(home);
    if (reply) voiceReports.replyMode(reply);
    const saved = readInputChoice(home);
    if (saved) {
      try {
        voiceReports.inputChoice(saved);
      } catch {
        /* a malformed saved choice: follow the system default */
      }
    }
  }
  // 8.3:linked-sessions (spec §11.3, a consent record): the human's acknowledgement of the voice liability text, a fold
  // over the kernel-signed voice.liability.ack rows seeded from the log, so it survives a restart (the page's origin,
  // and so its localStorage, does not). The attach check below reads it; nothing else does.
  const voiceAcks = new VoiceLiabilityAcks({
    kernelPrincipal,
    append: (kind, payload, ids) => log.append({ kind, principal: kernelPrincipal, payload: { ...payload }, connId: ids.connId }).then(() => undefined),
    ...(opts.clock ? { now: opts.clock } : {}),
  });
  try {
    const seed: LiabilityAckRow[] = [];
    for (const v of log.read({ reader: { class: 'human' }, kinds: VOICE_LIABILITY_ACK_SEED_KINDS })) {
      if (v.view === 'full') seed.push({ kind: v.event.kind, principal: v.event.principal, payload: v.event.payload });
    }
    voiceAcks.seed(seed);
  } catch {
    /* an unreadable history seeds nothing: no acknowledgement is invented (the human is asked again) */
  }
  log.onCommit((e) => voiceAcks.observe(e));
  // voice slice V1 (#gnomon-voice, talk-only): attachment by human gesture, forwarding guards, voice.* shape checks.
  // Voice rows are userland (voice.* is the voice principal's grant, A23-2): appended `as: 'userland'` under the
  // appending principal, kernel-key attested like modns rows. Enrolment is read from the root-signed file each check.
  const voice = new VoiceControl({
    sessions: {
      ownerOf: (hsid) => supervisor.ownerOf(hsid),
      send: (owner, p) => supervisor.send(owner, p),
      stop: (owner, p) => supervisor.stop(owner, p),
      // V2a kernel-side busy: the supervisor's own turn state (turn.sent until the main-chain reply's end_turn message_stop)
      busy: (hsid) => supervisor.turnBusy(hsid),
    },
    append: async (row) => {
      const r = await log.append({ kind: row.kind, principal: row.principal, payload: row.payload, as: 'userland', ...(row.connId ? { connId: row.connId } : {}), ...(row.session ? { session: row.session } : {}), ...(row.sensitivity ? { sensitivity: row.sensitivity as 'normal' } : {}) });
      return { seq: r.seq, hash: r.hash, id: r.event.id };
    },
    enrolled: () => readEnrolled(home, authority),
    // 8.3:linked-sessions: a word or pieces attach with no hash passes when the kernel holds the acknowledgement row
    liabilityAcked: (principal) => voiceAcks.acked(principal),
    // Aegis M3: a voice follow subscription never outlives the attachment it was opened under; V2e: attaching
    // (or re-attaching at a wider ceiling) auto-starts the kernel-spawned voice client when it is not running
    onAttachmentChange: () => {
      void hub.endReaderClass('voice');
      if (voice.attachedHsid() !== null && !voiceChild.status().clientConnected) void voiceChild.start();
    },
    clientStatus: () => voiceChild.status(),
    reportStatus: () => voiceReports.status(),
    // Aegis M1 (T-2026-10-20-005): the kernel's acceptances cross-check the client's capture claims
    onAccepted: (connId, kind) => voiceReports.accepted(connId, kind),
    // calibration (voice drops fix): client-local capture drops, as counts, on the next voice row
    localDrops: () => voiceReports.takeLocalDrops(),
    voiceConnections: () => dispatcher.clients().filter((c) => c.principalKind === 'voice' && c.credential !== 'read-token').map((c) => c.connId),
    kernelPrincipal,
    // Aegis M-5: the voice app's send-now presses are voice-origin triggers (the kernel cannot verify the key)
    sendNowPress: () => voiceReports.sendNowPress(),
    // TD-2026-10-21-514: the held send word (GUI request and raw CLI share <home>/voice/send-word.json)
    sendWordSource: cachedSendWordSource(home),
    // the attended trial's 0600 file for the voice client: written ONLY from the kernel's own trial view (its word and
    // its expiry on the kernel clock, Aegis L-2), present only while the trial is listening
    onTrialChange: (t) => writeTrialWord(home, t ? { text: t.word } : null, t?.until ?? 0),
    // pieces is refused at strictness L2 or above (the session's repo level; null for a session that is not live)
    strictnessLevel: (hsid) => {
      const sc = supervisor.scopeOf(hsid);
      return sc ? runModes.repoView(sc.repoKey, sc.cwd).level : null;
    },
    ...(opts.voice?.ambientIdleMs !== undefined ? { ambientIdleMs: opts.voice.ambientIdleMs } : {}),
    // V2a widening to conversation: the run-mode loosening path — a `strictness` card whose allow is fresh presence
    // (classes.ts: strictness.allow = 'fresh', never a cached unlock, never voice: VOICE_ALLOWLIST names no approving row)
    presence: ({ asker, hsid, from, to, send, onAllow }) =>
      broker.raise({
        kind: 'strictness',
        requestedBy: asker.principal!,
        hsid,
        attended: true,
        detail: { op: 'voice.widen', hsid, from, to, connId: asker.connId, ...(send ? { send, liabilityAck: VOICE_LIABILITY_ACK_HASH } : {}) },
        lines: send === 'pieces'
          ? [`Voice: send ambient speech in pieces to session …${hsid.slice(-10)}`, 'Each piece is sent as it is heard, marked as a piece; it runs under the session\'s run mode and your Always rules, like a typed turn', VOICE_LIABILITY_ACK_TEXT, 'Once for this GUI login; ends after the idle timeout', 'Allow needs Touch ID; deny or no answer keeps the composer']
          : [`Voice: listen ambiently to session …${hsid.slice(-10)}`, `${from ?? 'not attached'} → ${to}: an enrolled speaker's speech is sent to the model without push-to-talk`, ...(send === 'word' ? ['Send word: a spoken send word sends the draft; it runs under the session\'s run mode and your Always rules, like a typed turn', VOICE_LIABILITY_ACK_TEXT] : []), 'Once for this GUI login; ends after the idle timeout', 'Allow needs Touch ID; deny or no answer keeps push-to-talk'],
        decisions: ['allow', 'deny'],
        timeoutMs: LOOSEN_TIMEOUT_MS,
        effect: async (decision) => {
          if (decision === 'allow') await onAllow();
        },
      }),
    // Aegis V2a L1: a denied or expired widening card is dropped and a new one raised
    presenceState: (cardId) => broker.card(cardId)?.state,
    // Aegis V2a M2: a failed idle end is counted in status.voice.idleEndFailures{n} and the timer re-armed (no new log
    // kind: the end row itself is what failed to write); send() already refuses past idleAt, so it fails closed
  });
  // table talk (TD-2026-10-20-294): while voice is attached, every send to that session carries the guidance block
  // + the Desk (TD-2026-10-20-812): ONE composite block under one guidanceHash (trace-cli extrasAgree, Aegis M2)
  supervisor.setTurnGuidance((hsid) => composeGuidance(voice.guidanceFor(hsid), offerRouter?.guidanceFor(hsid) ?? null));
  // TD-2026-10-19-063: the build stamp this kernel LOADED, read once at boot (Aegis V2e M2: it also pins the voice
  // client manifest, so it is read before the voice client is verified and copied below)
  const stampPath = opts.update?.stampPath === undefined ? defaultBuildStampPath() : opts.update.stampPath;
  const buildStamp = stampPath ? readBuildStamp(stampPath) : null;
  // V2e (#gnomon-voice): the voice client is the kernel's own supervised child, linked over an inherited socketpair
  const voiceEntry = opts.voice?.client?.entry !== undefined ? { entry: opts.voice.client.entry } : resolveVoiceClientEntry();
  const voiceChild: VoiceChildSupervisor = new VoiceChildSupervisor({
    home,
    clientEntry: voiceEntry.entry,
    ...('reason' in voiceEntry && voiceEntry.reason ? { unavailableReason: voiceEntry.reason } : {}),
    spawn: opts.voice?.client?.spawn ?? ((cmd, args, o) => spawnChild(cmd, args, o)),
    // Aegis M2: the client runs from the kernel's pinned copy in <home>/bin/voice/client, never from the workspace
    prepare: opts.voice?.client?.prepare ?? (voiceEntry.entry ? createVoicePrepare({ home, entry: voiceEntry.entry, devUnsigned: opts.voice?.client?.devUnsigned === true, expectedManifest: buildStamp?.voiceClientManifest ?? null }) : async () => Promise.reject(new Error('the voice client is not installed'))),
    ...(opts.voice?.client?.backoffMinMs !== undefined ? { backoffMinMs: opts.voice.client.backoffMinMs } : {}),
    attach: async (sock) => {
      if (!server) throw new Error('the kernel socket is not up yet');
      if (authority.ns === null) throw new Error('this home has no root identity yet (gnomon setup)');
      const ctx = server.adopt(sock);
      await dispatcher.adoptPreauthenticated(ctx, { principal: `p:${authority.ns}/voice`, client: { name: '@a-company/gnomon-voice', version: 'spawned' } });
      return ctx.connId;
    },
  });
  // V2e item 4 + GUI alignment: GUI enrolment (fresh-presence card → the root-signed row), forget (no card)
  const voiceEnrol = new VoiceEnrolCards({ home, root: authority, broker: broker as never, onEnrolled: (name) => voiceReports.requested(name) });
  // V2e item 3: the kernel's speakable reply row — watch the ATTACHED session's turn rows, append
  // voice.turn.agent{source:'kernel-speakable'} as the kernel principal (userland kind, kernel-attested)
  const speakable = new KernelSpeakable(() => voice.attachedHsid());
  log.onCommit((e) => {
    const row = speakable.observe(e);
    if (!row) return;
    setImmediate(() => void log.append({ kind: row.kind, principal: kernelPrincipal, payload: { ...row.payload }, session: row.session, as: 'userland' }).catch(() => undefined));
  });
  // #offer-router (TD-2026-10-20-812): a fold over committed rows; offer.shown / offer.kept appended as the kernel
  const router = new OfferRouter({
    kernelPrincipal,
    mods: () => deskMods.list(),
    repoScopeOf: (hsid) => {
      const sc = supervisor.scopeOf(hsid);
      return sc ? deskRepoScope(sc.repoKey) : null;
    },
    ownerOf: (hsid) => supervisor.ownerOf(hsid),
    pendingCard: (hsid) => broker.cards().some((c) => c.state === 'pending' && c.hsid === hsid),
    append: (kind, payload, ids) => log.append({ kind, principal: kernelPrincipal, payload: { ...payload }, ...(ids.session ? { session: ids.session } : {}), ...(ids.connId ? { connId: ids.connId } : {}) }).then(() => undefined),
    send: (principal, hsid, text) => supervisor.send(principal, { hsid, text, origin: 'kernel' }),
    sessionServers: (hsid) => deskAdded.get(hsid),
    diag: (event, data) => emit({ kind: 'daemon.desk', event, ...data }),
  });
  try {
    const seed: CommittedRow[] = [];
    for (const v of log.read({ reader: { class: 'human' }, kinds: OFFER_SEED_KINDS })) {
      if (v.view === 'full') seed.push({ seq: v.event.seq, kind: v.event.kind, principal: v.event.principal, session: v.event.session ?? null, payload: v.event.payload });
    }
    router.seed(seed);
  } catch {
    /* an unreadable history seeds nothing: no repo mute is invented */
  }
  offerRouter = router;
  log.onCommit((e) => {
    const rows = router.observe(e);
    for (const row of rows) setImmediate(() => void log.append({ kind: row.kind, principal: kernelPrincipal, payload: { ...row.payload }, session: row.session }).catch(() => undefined));
  });
  // #session-names (8.0:session-rename, 8.2:session-hide): a fold over session.open{by}, session.renamed and session.hidden, seeded from the log so a
  // name survives a restart; the human's request.session.rename writes the two kernel rows. Display text only.
  const sessionNames = new SessionNames({
    kernelPrincipal,
    append: (kind, payload, ids) => log.append({ kind, principal: kernelPrincipal, payload: { ...payload }, session: ids.session, connId: ids.connId }).then(() => undefined),
    // 8.2:session-hide (Aegis condition 1): liveness is the supervisor's own state (Claude and local lanes), never the GUI's
    isLive: (hsid) => sessionLive(supervisor.liveStateOf(hsid)),
    onError: (event, data) => emit({ kind: 'daemon.desk', event: `session.${event}`, hsid: data.hsid } as DaemonEvent),
  });
  try {
    const seed: NameRow[] = [];
    for (const v of log.read({ reader: { class: 'human' }, kinds: SESSION_NAME_SEED_KINDS })) {
      if (v.view === 'full') seed.push({ kind: v.event.kind, principal: v.event.principal, session: v.event.session ?? null, payload: v.event.payload });
    }
    sessionNames.seed(seed);
  } catch {
    /* an unreadable history seeds nothing: no owner or name is invented (a rename is refused NOT_FOUND) */
  }
  log.onCommit((e) => sessionNames.observe(e));
  // #config-prefs (8.3:linked-sessions, spec §11.3): presentation preferences per device, a fold over the kernel-signed
  // #config-prefs rows seeded from the log (the page's origin changes at every kernel start, so localStorage does not
  // survive one). DISPLAY STATE ONLY: its two readers are the auth result of the device's own connection (the `prefs`
  // port below) and the look hint of the device's own launch (the web endpoint's `launchLook`); nothing in the kernel
  // decides anything from it (test/config-prefs-fence.test.ts).
  const configPrefs = new ConfigPrefs({
    kernelPrincipal,
    append: (kind, payload, ids) => log.append({ kind, principal: kernelPrincipal, payload: { ...payload }, connId: ids.connId, deviceId: ids.deviceId }).then(() => undefined),
    ...(opts.clock ? { now: opts.clock } : {}),
  });
  try {
    const seed: PrefsRow[] = [];
    for (const v of log.read({ reader: { class: 'human' }, kinds: CONFIG_PREFS_SEED_KINDS })) {
      if (v.view === 'full') seed.push({ kind: v.event.kind, principal: v.event.principal, ...(v.event.deviceId ? { deviceId: v.event.deviceId } : {}), payload: v.event.payload });
    }
    configPrefs.seed(seed);
  } catch {
    /* an unreadable history seeds nothing: every device reads as defaults, rev 0 */
  }
  log.onCommit((e) => configPrefs.observe(e));
  // #folder-picker (TD-2026-10-23-162): the New session sheet's recent folders, a fold over the kernel's session.open
  // rows seeded from the log (so recents survive a restart); the chooser itself is opened by the kernel (founder C1)
  const folderPicker = new FolderPicker({ kernelPrincipal, ...(seams.supervisor?.userHome ? { userHome: seams.supervisor.userHome } : {}), ...(seams.folders?.runChooser ? { runChooser: seams.folders.runChooser } : {}), ...(seams.folders?.platform ? { platform: seams.folders.platform } : {}) });
  try {
    const seed: FolderRow[] = [];
    for (const v of log.read({ reader: { class: 'human' }, kinds: ['session.open'] })) {
      if (v.view === 'full') seed.push({ kind: v.event.kind, principal: v.event.principal, at: v.event.at, payload: v.event.payload });
    }
    folderPicker.seed(seed);
  } catch {
    /* an unreadable history seeds no recents: the sheet shows its empty state */
  }
  log.onCommit((e) => folderPicker.observe(e));
  // #mcp-passthrough (Aegis D2): `gnomon mod config` requests reach the human only as a root-class card
  let mcpCardsTimer: NodeJS.Timeout | null = null;
  const mcpCards = new McpConfigCards({ home, broker, mods: () => deskMods.list(), requestedBy: `p:${authority.ns ?? '00000000'}/cli`, launchKey: deskLaunchKey(home), busy: (mod) => modSetup.pendingOf(mod) !== null, userHome: mcpUserHome, ...(process.env.TMPDIR ? { tmpdir: process.env.TMPDIR } : {}) });
  // #mods-admin (the GUI Mods panel): the `gnomon mod` verbs as human requests + status.mods.installed/available,
  // with the Desk counts of `gnomon desk stats` kept live by #desk-stats' DeskTally
  const deskTally = new DeskTally({ log, kernelPrincipal });
  // #turn-economy: the derived per-turn economy view (no log kind of its own), seeded on first read, fed by onCommit
  const economyTally = new EconomyTally({ log, kernelPrincipal });
  // #mcp-setup (8.2 fixes item 1): set up a needs-config mod's server from the human's Claude Code config (^mod-mcp-config)
  const modSetup = new ModSetup({
    home,
    broker,
    mods: () => deskMods.list(),
    userHome: mcpUserHome,
    pathDirs: mcpPathDirs,
    liveRepos: () => supervisor.liveScopes().map((x) => x.cwd),
    launchKey: deskLaunchKey(home),
    // #mod-mcp-relay (TD-2026-11-28-361): on darwin a mod server runs outside the session under mod-mcp
    runsIn: relayedOn(process.platform) ? 'mod-mcp' : 'session',
    kernelPrincipal,
    ...(process.env.TMPDIR ? { tmpdir: process.env.TMPDIR } : {}),
    emit: (e) => emit({ kind: 'daemon.desk', ...e } as DaemonEvent),
  });
  const modsAdmin = new ModsAdmin({
    home,
    trust: authority,
    host: mods,
    scan: () => modPickup.scan(),
    scanConfig: () => mcpCards.scan(),
    setup: modSetup,
    raised: () => modPickup.raised(),
    desk: deskTally,
    logRequest: (kind, payload, ids) => log.append({ kind, principal: kernelPrincipal, payload, connId: ids.connId }).then(() => undefined),
    ...(seams.supervisor?.userHome ? { userHome: seams.supervisor.userHome } : {}),
  });
  // 8.0:loops (#loop-registry): the registry, trust cards and the human's request.loop.* (kernel/loops/wire.ts)
  // step 6 (#loop-timers): loop triggers become scheduler timers; the `loop` idle holder keeps the daemon up (D1)
  // step 9 (#loop-strictness): each loop's repo cap is its level and its repo's effective run mode
  // Aegis L1: the kernel's own loopback listeners are never a model endpoint: the web endpoint (when listening; every
  // open re-validates with the live port) and every mod egress proxy
  const kernelPorts = (): number[] => {
    const st = web?.status() as { listening?: boolean; port?: number } | undefined;
    return [...(st?.listening && typeof st.port === 'number' ? [st.port] : []), ...mods.loopbackPorts()];
  };
  // #loops-gate (TD-2026-10-24-447): resolved ONCE here from the compiled release define and GNOMON_LOOPS (honoured only in a dev build)
  const loopsEnabled = resolveLoopsEnabled();
  if (!loopsEnabled) emit({ kind: 'daemon.desk', event: 'loops.disabled', reason: 'not-in-this-build', release: loadedReleasePins().mode !== 'dev' });
  const loops = wireLoops({ enabled: loopsEnabled, home, log, kernelPrincipal, broker, root: authority, paradigmCli: paradigmCliResolver(), scheduler, holdIdle: () => idle.hold('loop'),
    // step 8 (#loop-runner): judge/summarize steps open unattended local sessions only through supervisor.openLoop
    model: { openLoop: (ref, req) => supervisor.openLoop(ref, req), configured: () => ({ endpoints: (localCfg.config?.endpoints ?? []).filter((e) => e.loops === true).map((e) => e.id), runner: localCfg.config?.runner !== undefined, any: localCfg.config?.endpoints.length ?? 0 }), settled: (runId) => supervisor.loopSessionsSettled(runId) },
    strictness: (repoKey) => ({ level: strictness.level(repoKey), mode: runModes.repoView(repoKey).effective }),
    // step 12 (#loop-agent-ops, LL5): a loop session's hsid is refused every loop.request
    isLoopSession: (hsid) => supervisor.isLoopSession(hsid),
    // step 11 (#loop-land): a land waits while a human session in the repo has a turn in flight
    humanTurns: () => supervisor.humanTurns(),
    // #repo-room (G-ROOM-08): a land waits `leased` under a foreign enforced git lease or a human-enforced path lease
    landLeased: (repo, paths, approved) => room.landGate(repo, paths, approved),
    // TD-2026-10-23-268: a `network: on` check never reaches the kernel's own web transport
    // Aegis M1: every kernel listener (the web endpoint, every mod egress proxy) and the configured local-model
    // endpoints, read live at each check
    kernelPorts: () => [...new Set([...kernelPorts(), ...(localCfg.config?.endpoints ?? []).map((e) => loopbackPort(e.base)).filter((p): p is number => p !== null)])] });
  loopsBrake = (repoKey) => loops.brake(repoKey);
  // TD-2026-10-22-769 (#local-config-request, $local-config-flow): a real home's local-model config. The human's
  // request.local.config raises a root-class card; its allow writes local.signed.json and reloads it HOT (the
  // supervisor's lane, the loop runner's configured() and the daemon-start probe all read the reloaded config); a
  // remove is notify-and-proceed. Live local sessions keep their spawn-time config.
  const reloadLocalConfig = (why: 'set' | 'removed', removedVersion?: number): LoadedLocalConfig => {
    localCfg = loadLocalConfig(home, authority, localEmit, { chainHighWater: localHighWater(), chainRemoved: localRemoved(), ...(why === 'removed' ? { missing: 'removed' as const, ...(removedVersion !== undefined ? { removedVersion } : {}) } : {}) });
    supervisor.setLocalConfig(localCfg.config);
    // the human just allowed this config: a model the lane does not know is tool-checked now (a generation they asked for)
    if (localCfg.config?.endpoints.length) void supervisor.probeLocal({ generate: true }).catch(() => undefined);
    // a loop refused at start for want of a local model clears once the cause clears (its stack alert goes with it)
    loops.localConfigApplied();
    return localCfg;
  };
  const localCards = new LocalConfigCards({ home, broker, forbiddenPorts: kernelPorts, chainHighWater: localHighWater, verify: authority, current: () => localCfg.config, lane: supervisor.localProbeSink(), onApplied: (why, removedVersion) => reloadLocalConfig(why, removedVersion) });
  localStatus = () => {
    const c = localCfg.config;
    const d = defaultLocalRunner();
    const r = c?.runner;
    const health = supervisor.localHealth();
    return {
      configured: c !== undefined,
      signed: localCfg.signed,
      fellBack: localCfg.fellBack,
      version: localCfg.version,
      signer: localCfg.signer ?? null,
      signedAt: localCfg.signedAt ?? null,
      endpoints: (c?.endpoints ?? []).map((e) => ({ id: e.id, base: e.base, model: e.model, compat: e.compat, loops: e.loops === true })),
      runner: r
        ? {
            dir: r.dir,
            entry: r.entry,
            treeSha256: r.treeSha256,
            source: d.ok && d.source === 'bundled' && d.treeSha256 === r.treeSha256 ? 'bundled' : 'override',
            version: runnerVersionOf(r.dir, r.treeSha256),
            node: r.node,
            nodeSha256: r.nodeSha256,
            nodeVersion: nodeVersionOf(r.node),
          }
        : null,
      defaultRunner: d.ok ? { source: d.source, dir: d.dir, version: runnerVersionOf(d.dir, d.treeSha256) } : { source: null, why: d.why },
      lastProbe: health.lastProbe,
      // a probe of a configured endpoint in flight (the automatic one after a set, or Check again): the GUI's "checking…"
      probing: health.probing !== null,
      ...(health.probing ? { probingSince: health.probing.since, probingEndpoint: health.probing.endpoint } : {}),
      lastFallback: health.lastFallback,
      pendingCardId: localCards.pendingCardId(),
      loopbackOnly: true,
      platform: process.platform,
      // Mika: the GUI says "not on Windows in 8.0" (a root-class decision needs the Windows root key, not built)
      unsupported: process.platform === 'win32' ? 'platform' : null,
      // request.local.config and request.local.probe are served by this kernel
      offered: true,
    };
  };
  // #rules-revoke: ONE handler (one queue) for the unix-only rules.revoke verb and the GUI's request.rules.revoke
  // 8.0:rules-view: that queue is the RULES LOCK, shared with the Rules view's batch save and its expiry sweep
  const rulesLock = createRulesLock();
  const rulesRevoke = createRulesRevokeHandler({
    lookup: (ruleId) => syncRuleBook().get(ruleId),
    append: (payload, ids) => log.append({ kind: 'approval.rule.revoked', principal: kernelPrincipal, payload: { ...payload }, connId: ids.connId }),
    lock: rulesLock,
  });
  // the repo's folder name, from a live session in it (the Rules view and the batch card say where a rule applies)
  const repoName = (repoKey: string): string | null => {
    const s = supervisor.liveScopes().find((x) => x.repoKey === repoKey);
    return s ? path.basename(s.cwd) : null;
  };
  const rulesApply = createRulesApply({
    book: syncRuleBook,
    append: (kind, payload, ids) => log.append({ kind, principal: kernelPrincipal, payload: { ...payload }, ...(ids.connId ? { connId: ids.connId } : {}) }),
    broker,
    lock: rulesLock,
    repoName,
    onChange: () => supervisor.noteModeChange(),
  });
  rulesSweep = () => rulesApply.expireDue();
  // #app-show (design 2.8, rules 1 and 10): the show router. Its books are the paired-app host's, read at each check; with the
  // link off no grant is live, so every show is refused not-allowed. The wrapper channel attaches through handle.wrapperWindows.
  const appLogLastMs = (): number | undefined => {
    const at = Date.parse(log.lastEventAt());
    return Number.isFinite(at) ? at : undefined;
  };
  const showRouter = new ShowRouter({
    now: () => Date.now(),
    live: (appId) => appHost?.grants.get(appId, Date.now(), appLogLastMs()) ?? null,
    effective: (g) => (appHost?.settings.effective({ identity: { teamId: g.binding.teamId, identifier: g.binding.identifier }, ceiling: { scopes: g.scopes, names: g.names } }) ?? {}) as unknown as ShowSettings,
    passwordOpen: () => broker.presencePromptOpen(),
    visible: (g, hsid) => appViews?.answer(g).sessions.some((x) => x.hsid === hsid && x.sent === true) ?? false,
    notify: (connId, method, params) => web?.notifyConn(connId, method, params) ?? false,
    cardInSession: (cardId, hsid) => {
      const c = broker.card(cardId);
      return c !== undefined && c.state === 'pending' && c.hsid === hsid;
    },
  });
  const dispatcherCommon = {
    voice,
    voiceClient: {
      start: (capture?: 'ptt' | 'open' | 'toggle') => voiceChild.start(capture),
      stop: () => voiceChild.stop(),
      connectionClosed: (connId: string) => {
        voiceReports.connectionClosed(connId); // Aegis L3: the closed connection's capture slot goes with it
        voiceChild.connectionClosed(connId);
      },
      enrol: (asker: { connId: string; principal: string }, p: { name: string; consent: string }) => voiceEnrol.enrol(asker, p),
      forget: (p: { name: string }) => voiceEnrol.forget(p),
      report: (p: unknown, connId?: string) => voiceReports.report(p, connId),
      stopSpeaking: () => voiceReports.stopSpeaking(),
      micToggle: () => voiceReports.micToggle(),
      micKey: (bare: boolean) => voiceReports.micKey(bare),
      micMeter: (open: boolean) => voiceReports.micMeter(open),
      // founder request 2026-10-23: the input choice, kept across restarts (<home>/voice/input.json)
      selectInput: (c: { id: unknown; name?: unknown }) => {
        const r = voiceReports.inputChoice(c);
        writeInputChoice(home, r.inputChoice);
        return r;
      },
      // #voice-reply-mode (founder 2026-10-23): Speak and show | Show only, kept across restarts (<home>/voice/reply.json)
      replyMode: (mode: unknown) => {
        const r = voiceReports.replyMode(mode);
        writeReplyMode(home, r.replyMode);
        return r;
      },
      // TD-2026-10-21-514: the human sets or clears the held send word (persisted 0600; the kernel reads it back)
      sendWord: async (p: unknown) => {
        const r = parseSendWordRequest(p);
        if (r.op === 'start' && r.trial) {
          // the attended trial: the kernel counts its takes (status.voice.sendWordTrial); its onTrialChange writes the
          // voice client's 0600 file with the kernel-clock expiry
          const t = voice.setTrialWord({ text: r.text, variants: [] });
          return { trial: t ? voice.trialStatus() : null };
        }
        if (r.op === 'save') {
          // the save rule (a correct take) is the kernel's; a refusal leaves the trial running
          const saved = voice.saveTrial(r.dropVariants);
          const w = writeSendWord(home, saved);
          return { trial: null, sendWord: w ? { text: w.text, variants: [...w.variants] } : null };
        }
        voice.setTrialWord(null);
        if (r.op === 'clear' && r.trial) return { trial: null, sendWord: ((x) => (x ? { text: x.text, variants: [...x.variants] } : null))(voice.sendWord()) };
        const w = writeSendWord(home, r.op === 'clear' ? null : { text: r.text, variants: r.variants });
        return { sendWord: w ? { text: w.text, variants: [...w.variants] } : null };
      },
    },
    mods: createModRelayPort(mods),
    sessions,
    approvals,
    requests: {
      modeSet: (asker: Parameters<RunModeControl['request']>[0], payload: unknown) => runModes.request(asker, payload),
      status: () => runModes.status(),
      autoWork: () => workCheck.status(),
      strictness: { set: (asker: Parameters<StrictnessControl['request']>[0], payload: unknown) => strictness.request(asker, payload), status: () => strictness.status() },
      standing: { request: (asker: Parameters<StandingGrants['request']>[0], payload: unknown) => standingGrants.request(asker, payload), revoke: (asker: Parameters<StandingGrants['revoke']>[0], payload: unknown) => standingGrants.revoke(asker, payload), status: () => standingGrants.status() },
      offer: { decide: (asker: Parameters<OfferRouter['decide']>[0], payload: unknown) => router.decide(asker, payload), mute: (asker: Parameters<OfferRouter['mute']>[0], payload: unknown) => router.mute(asker, payload) },
      mods: { request: (asker: ModAsker, kind: string, payload: unknown) => modsAdmin.request(asker, kind, payload), status: () => modsAdmin.status() as unknown as Record<string, unknown> },
      // TD-2026-10-23-939 follow-up: the GUI's revoke, the SAME handler (and queue) as the unix-only rules.revoke verb
      // Aegis #158: the auto-passed repin's one-click revert (the notify toast's key)
      repin: { revert: (payload: unknown) => repin.revertAuto(payload) },
      // S4 (#click-approvals): request.presence.mode{op: off | on | arm}; status.clickApprovals (human class)
      presenceMode: { request: async (asker: Parameters<PresenceModeRequests['request']>[0], payload: unknown) => (await clickStarted, presenceModeRequests.request(asker, payload)), status: (c: Parameters<PresenceModeRequests['status']>[0]) => presenceModeRequests.status(c) },
      rules: {
        revoke: (ctx: Parameters<typeof rulesRevoke>[0], payload: unknown) => rulesRevoke(ctx, payload),
        // 8.0:rules-view (#rules-apply): the Rules view's one save, and status.rules (human class only)
        apply: (asker: Parameters<typeof rulesApply.apply>[0], payload: unknown) => rulesApply.apply(asker, payload),
        status: () => {
          // 8.0:local-lane C5'a3: a tool rule's paused reason from the newest listing, the TrustBook and the enabled set
          // (read once per status; display only, matching never reads it)
          let on: Set<string> | null = null;
          const src: ToolRulePauseSource = { listed: (label) => mcpListCache.listingsByLabel(label), trust: (id) => mcpTrust.of(id), on: (id) => (on ??= mcpServers.enabledIds()).has(id) };
          return rulesStatus(syncRuleBook(), { pendingCardId: rulesApply.pendingCardId(), repoName, skipped: rulesApply.lastSkipped(), paused: (r) => toolRulePaused(r, src) });
        },
      },
      // 8.2.4 taint arc (#intake): request.session.outside{hsid}, the full ledger (live: the supervisor; else the log fold)
      sessionOutside: (asker: Parameters<typeof sessionOutsideRequest>[1], payload: unknown) => sessionOutsideRequest({
        ownerOf: (hsid) => supervisor.ownerOf(hsid) ?? sessionNames.ownerOf(hsid),
        live: (hsid) => supervisor.outsideLedgerOf(hsid),
        fold: (hsid) => foldOutside(outsideRows(), { hsid }),
        // #session-reset: the ledger's written / steers lists fold from file.written / paradigm.written (live or ended)
        writes: (hsid) => {
          const f = foldResetLog(kernelRows(['file.written', 'paradigm.written']), hsid);
          return { written: f.written, steers: f.steers };
        },
        append: (kind, payload, ids) => log.append({ kind, principal: kernelPrincipal, payload: { ...payload }, session: ids.session, connId: ids.connId }).then(() => undefined),
      }, asker, payload),
      // 8.2.4 taint arc (#session-reset, ^session-reset-gate): restart from a checkpoint, live or ended (TD-2026-12-01-894)
      sessionReset: (asker: Parameters<typeof sessionResetRequest>[1], payload: unknown) => sessionResetRequest({
        ownerOf: (hsid) => supervisor.ownerOf(hsid) ?? sessionNames.ownerOf(hsid),
        live: (hsid) => supervisor.resetStateOf(hsid),
        rows: () => kernelRows(RESET_FOLD_KINDS),
        // #file-review (§4d): the checkpoint review's per-file ticks; Restart writes file.reviewed under the same card
        marks: {
          list: (root) => checkpointMarks(supervisor.marks, root),
          review: async (items, by, cardId, shownHash, connId) => {
            for (const it of items) {
              const p = { repo: it.repo, root: it.root, path: it.path, postHash: it.postHash, by, cardId, shownHash };
              await log.append({ kind: 'file.reviewed', principal: kernelPrincipal, payload: p, connId });
              supervisor.marks.apply('file.reviewed', p);
            }
          },
        },
        readDraft: (hsid) => readDraft(path.join(home, 'sessions', hsidShortOf(hsid))),
        claudeProjectsDir: path.join(seams.supervisor?.userHome ?? osUserHome(), '.claude', 'projects'),
        append: (kind, payload, ids) => log.append({ kind, principal: kernelPrincipal, payload: { ...payload }, session: ids.session, connId: ids.connId }).then(() => undefined),
        // Luna A4: one press. The card bound to seedHash is raised and decided with the asker's own connection: the cached
        // unlock carries it, else the helper asks for presence now. A refusal expires the card and refuses the reset.
        confirm: (decide, c) => resetConfirm(decide, { ...c, via: 'checkpoint' }),
        spawn: (principal, r) => supervisor.resetSpawn(principal, r),
        carryName: async (asker, fromHsid, toHsid) => {
          const name = sessionNames.nameOf(fromHsid);
          if (name) await sessionNames.rename(asker, { hsid: toHsid, name });
        },
        // #session-rewind (C7): an ENDED session rewinds from its log-folded anchor (a live one from its card)
        rewind: (a, p) => sessionRewindRequest({
          live: (hsid) => supervisor.resetStateOf(hsid) !== undefined,
          rows: () => kernelRows(RESET_FOLD_KINDS),
          projectsDir: path.join(seams.supervisor?.userHome ?? osUserHome(), '.claude', 'projects'),
          since: (fromHsid, anchor, root) => supervisor.rewindSince(fromHsid, anchor, root),
          append: (kind, payload, ids) => log.append({ kind, principal: kernelPrincipal, payload: { ...payload }, session: ids.session, connId: ids.connId }).then(() => undefined),
          confirm: (decide, c) => resetConfirm(decide, c),
          spawn: (principal, r) => supervisor.rewindSpawn(principal, r),
        }, a, p),
      }, asker, payload),
      // 8.2.4 D6 (#file-review, ^file-review-gate): the live marks with diffs, and the human's batch review (one press, F6)
      fileReview: (kind: 'request.file.marks' | 'request.file.review' | 'request.paradigm.review', asker: Parameters<typeof fileReviewRequest>[1], payload: unknown) => {
        const deps: FileReviewDeps = {
          marks: supervisor.marks,
          append: (k, p, ids) => log.append({ kind: k, principal: kernelPrincipal, payload: { ...p }, ...(ids.session ? { session: ids.session } : {}), connId: ids.connId }).then(() => undefined),
          confirm: async (decide, c) => {
            const card = await broker.raise({ kind: 'file-review', requestedBy: c.requestedBy, attended: true, handOnly: true, detail: { op: c.op, shownHash: c.shownHash, by: 'you' }, lines: c.lines, decisions: ['allow', 'deny'] as never });
            try {
              await broker.approve(decide as Parameters<typeof broker.approve>[0], { cardId: card.cardId, decision: 'allow' });
            } catch (err) {
              await broker.expire(card.cardId, 'refused').catch(() => false);
              throw err;
            }
            return { cardId: card.cardId };
          },
        };
        return kind === 'request.file.marks' ? fileMarksRequest(deps, asker, payload) : kind === 'request.file.review' ? fileReviewRequest(deps, asker, payload) : paradigmReviewRequest(deps, asker, payload);
      },
      // #session-reset (Luna A1): Back from the reset review; narrows only, so no presence (request.session.back)
      sessionBack: (asker: Parameters<typeof sessionBackRequest>[1], payload: unknown) => sessionBackRequest({
        ownerOf: (hsid) => supervisor.ownerOf(hsid) ?? sessionNames.ownerOf(hsid),
        back: (principal, hsid) => supervisor.sessionBack(principal, hsid),
        append: (kind, payload, ids) => log.append({ kind, principal: kernelPrincipal, payload: { ...payload }, session: ids.session, connId: ids.connId }).then(() => undefined),
      }, asker, payload),
      sessionNames: { rename: (asker: Parameters<SessionNames['rename']>[0], payload: unknown) => sessionNames.rename(asker, payload), namesFor: (principal: string) => sessionNames.namesFor(principal), hide: (asker: Parameters<SessionNames['hide']>[0], payload: unknown) => sessionNames.hide(asker, payload), hiddenFor: (principal: string) => sessionNames.hiddenFor(principal) },
      prefs: { request: (asker: PrefsAsker, payload: unknown) => configPrefs.request(asker, payload), forDevice: (deviceId: string) => configPrefs.forDevice(deviceId) },
      // #app-link (step 3): status.apps for the human class; with no host (the link is off this start) it says so
      apps: {
        pair: (asker: Parameters<typeof appRequests.pair>[0], payload: unknown) => appRequests.pair(asker, payload),
        settings: (asker: Parameters<typeof appRequests.settings>[0], payload: unknown) => appRequests.settings(asker, payload),
        notice: (asker: Parameters<typeof appRequests.notice>[0], payload: unknown) => appRequests.notice(asker, payload),
        status: () => appHost?.status() ?? { available: { available: false, why: 'platform' }, pairing: null, apps: [], settings: [] },
        revoke: async (asker: { principal: string | undefined }, payload: unknown) => {
          const appId = payload !== null && typeof payload === 'object' && typeof (payload as { appId?: unknown }).appId === 'string' ? (payload as { appId: string }).appId : '';
          if (!/^app:[0-9A-HJKMNP-TV-Z]{26}$/.test(appId)) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.app.revoke takes {appId: app:<ULID>}');
          if (!appHost) throw new RpcRefusal('UNSUPPORTED', 'app-unavailable', 'the app link is off for this start');
          const r = await appHost.requestRevoke(asker.principal ?? null, appId);
          if (!r.ok) throw new RpcRefusal('NOT_FOUND', 'not-found', 'no paired app has that id');
          return {};
        },
        // #app-link (2d): request.app.view{appId}, the human's read of what that app is sent; no row, nothing changes
        view: async (_asker: { principal: string | undefined }, payload: unknown) => {
          if (validateAppViewRequest(payload).length) throw new RpcRefusal('BAD_REQUEST', 'bad-params', 'request.app.view takes {appId: app:<ULID>}');
          if (!appHost || !appViews) throw new RpcRefusal('UNSUPPORTED', 'app-unavailable', 'the app link is off for this start');
          const appId = (payload as { appId: string }).appId;
          const logLast = Date.parse(log.lastEventAt());
          const grant = appHost.grants.get(appId, Date.now(), Number.isFinite(logLast) ? logLast : undefined);
          if (grant === null) throw new RpcRefusal('NOT_FOUND', 'not-found', 'no paired app has that id');
          return appViews.answer(grant);
        },
      },
      // #app-window (design 2.8): request.app.window from a gui page (a show's answer, or Open in Gnomon), and the approve mark of an app-opened window
      appWindow: {
        request: (asker: Parameters<typeof showRouter.request>[0], payload: unknown) => {
          const r = showRouter.request(asker, payload);
          if (!r.ok) throw new RpcRefusal(r.code, r.why, `request.app.window refused: ${r.why}`);
          return {};
        },
        approveFor: (connId: string) => showRouter.appWindowApproveFor(connId),
        // #app-window-gate: what the dispatcher's gate reads for a page an app opened (the router's binding, the broker's card)
        gateDeps: {
          sessionOf: (connId: string) => showRouter.sessionOf(connId),
          approveFor: (connId: string) => showRouter.appWindowApproveFor(connId),
          cardOf: (cardId: string) => {
            const c = broker.card(cardId);
            return c === undefined ? undefined : { hsid: c.hsid, kind: String(c.kind) };
          },
        },
      },
      rooms: { request: (asker: LeaseAsker, kind: LeaseRequestKind, payload: unknown) => roomRequests.request(asker, kind, payload), status: (principal: string) => roomRequests.status(principal) },
      voiceLiabilityAck: { ack: (asker: LiabilityAckAsker, payload: unknown) => voiceAcks.ack(asker, payload), ackFor: (principal: string | undefined) => voiceAcks.ackFor(principal) },
      loops: loops.port,
      // Aegis M2: status.local is the human's (dispatch.ts gives other classes only configured / loopbackOnly / offered)
      // TD-2026-10-23-162 (#folder-picker): the folder field's three read-only asks (status.folders is the human's)
      folders: { choose: (asker: FolderAsker, payload: unknown) => folderPicker.choose(asker, payload), check: (asker: FolderAsker, payload: unknown) => folderPicker.check(asker, payload), recent: (asker: FolderAsker, payload: unknown) => folderPicker.recent(asker, payload), status: () => folderPicker.status(), connectionClosed: (connId: string) => folderPicker.connectionClosed(connId) },
      mcp: { request: (asker: Parameters<McpServers['request']>[0], kind: string, payload: unknown) => mcpServers.request(asker, kind, payload), status: () => mcpServers.status() },
      localSession: { request: (asker: Parameters<SessionSupervisor['localSessionRequest']>[0], kind: string, payload: unknown) => supervisor.localSessionRequest(asker, kind, payload) },
      local: { request: (asker: Parameters<LocalConfigCards['request']>[0], payload: unknown) => localCards.request(asker, payload), probe: (asker: Parameters<LocalConfigCards['probe']>[0], payload: unknown) => localCards.probe(asker, payload), status: () => localStatus() },
    },
    reads: { log, hub },
    ...(opts.helloTimeoutMs !== undefined ? { helloTimeoutMs: opts.helloTimeoutMs } : {}),
    ...(opts.preAuthTimeoutMs !== undefined ? { preAuthTimeoutMs: opts.preAuthTimeoutMs } : {}),
    ...(opts.maxPreAuth !== undefined ? { maxPreAuth: opts.maxPreAuth } : {}),
    ...(opts.tokenRecheckMs !== undefined ? { tokenRecheckMs: opts.tokenRecheckMs } : {}),
    onPreAuthClose: (why: Parameters<NonNullable<Parameters<typeof createKernelDispatcher>[0]['onPreAuthClose']>>[0]) => bump(diag.preAuthClosed, why),
    log: logSocketRow,
    status: statusSource,
  };
  // P8-D98 human-device verbs (#socket): UNIX SOCKET ONLY (Aegis L1). They ride in their own object, handed to the
  // unix dispatcher alone (dispatcherOptionsFor), so the web dispatcher has no port for them: its status reports
  // them unavailable and a call is refused not-implemented. gui.open is the in-process launch path, under the
  // endpoint's shared launch-grant cap as a `socket` asker (its own share, launch-cap.ts).
  // One handler module per verb (socket/<verb>.ts; daemon.stop is socket/daemon-stop-verb.ts), one key per verb here.
  const humanVerbs: HumanDeviceVerbPorts = {
    'rules.revoke': rulesRevoke,
    // S4 B1 (TD-2026-11-29-496 (1)): while Touch ID is off, gui.open refuses and hands off to the app (a browser tab is
    // never app-bound, so it could never click; opening one would only look like the app)
    'gui.open': createGuiOpenHandler({ requestLaunch: (connId: string) => (clickMode.off ? Promise.reject(new LifecycleRefusal('web-launch-refused', 'Touch ID is off for approvals, so Gnomon opens only in the Gnomon app: open Gnomon.app (or turn Touch ID back on there)', { connId })) : requestWebLaunch(connId, 'socket')), withdrawLaunch: (t: string) => void web?.withdrawLaunch(t) }),
    // T-2026-10-19-014 B0 (TD-2026-10-19-339): raises the signed daemon-stop card; stops only on a Touch ID accept
    'daemon.stop': createDaemonStopHandler({ requestStop: (connId, reason) => requestStop(connId, reason) }),
  };
  const dispatcher = createKernelDispatcher({ authenticator, ...dispatcherOptionsFor('unix', dispatcherCommon, { humanVerbs }) });
  const requestStop = (connId: string, reason: DaemonStopReason = 'stop'): Promise<CardV1> => {
    const c = dispatcher.clients().find((x) => x.connId === connId && x.phase === 'authenticated');
    const cls = c?.credential === 'read-token' ? 'readToken' : (c?.principalKind ?? 'none');
    return stopCards.request({ connId, principal: c?.principal, principalClass: cls, credential: c?.credential }, reason);
  };
  const requestWebLaunch = async (connId: string, via: LaunchAsker = 'in-process', lo: { appBound?: boolean; openedByApp?: boolean } = {}): Promise<LaunchGrant> => {
    const asker = dispatcher.clients().find((c) => c.connId === connId);
    if (!asker) throw new LifecycleRefusal('web-launch-refused', 'no authenticated unix-socket connection with that connId', { connId });
    if (typeof kernelPem !== 'string') throw new LifecycleRefusal('web-launch-refused', 'the kernel key has no public PEM to hand the page (keystore custody is M1.3)');
    return ensureWeb(kernelPem).requestLaunch(asker, via, lo);
  };
  const ensureWeb = (pem: string): WebEndpoint =>
    (web ??= WebEndpoint.create({
      home,
      ...(opts.web?.preferPort !== undefined ? { preferPort: opts.web.preferPort } : {}),
      ...(opts.web?.inheritFd !== undefined ? { inheritFd: opts.web.inheritFd } : {}),
      resume: resumeGate,
      kernelPublicKeyPem: pem,
      // the launch look hint (spec §11.2 rule 2, G-PRF-05): the fold's second reader, display only (day | night | null)
      launchLook: (deviceId: string) => configPrefs.lookHint(deviceId),
      log: (kind, payload, ids) => logSocketRow(kind as `socket.${string}`, payload, ids),
      // §2.4 rule 3 / §11.2: an open GUI WebSocket is a subscriber; a closed one counts for nothing
      holdIdle: () => idle.hold('subscriber'),
      ...(opts.web?.lingerMs !== undefined ? { lingerMs: opts.web.lingerMs } : {}),
      ...(opts.web?.authDeadlineMs !== undefined ? { authDeadlineMs: opts.web.authDeadlineMs } : {}),
      // #app-window: a page's mark is set before this runs; a page an app opened may get the show waiting for it
      onAuthed: (c) => showRouter.pageAuthed(c.connId, appWindowFacts({ credential: c.credential, surface: c.client?.surface ?? null, appBound: c.appBound, openedByApp: c.openedByApp })),
      onClosed: (connId) => showRouter.pageClosed(connId),
      dispatcher: (endpointPath, webHook) =>
        createKernelDispatcher({
          ...dispatcherOptionsFor('web', dispatcherCommon, { humanVerbs }),
          web: webHook,
          authenticator: new SocketAuthenticator({
            home,
            endpointPath,
            kernelSigner,
            trust: authority,
            // revocations are recorded by the socket authenticator's store (and its timer); this store honours them
            readTokens: { revoked: chainRevoked, onRevoked: () => undefined, onUntrusted: () => undefined },
            ...(opts.clock ? { clock: opts.clock } : {}),
          }),
        }),
    }));
  const onSocketEvent = (e: SocketEvent): void => {
    emit(e);
    if (e.kind === 'socket.connect') diag.connects++;
    else if (e.kind === 'socket.frame.refused') bump(diag.refused, e.reason);
    // socket.disconnect has no §9.1 kind: callback only (contract gap, reported).
  };

  // §2.4 rule 11 (TD-2026-10-19-908, T-2026-10-19-014 B2): BEFORE the orphan sweep, read what an upgrade drained
  // (drained + exited ⇒ resume; drained without an exit ⇒ the sweep's) and the cards the old kernel left pending
  const resumePlan = planResume(
    (function* (): Generator<ResumeRow> {
      for (const v of log.read({ reader: { class: 'human' }, kinds: ['turn.sent', 'permit.grant', 'permit.reattributed', 'session.open', 'session.sandbox', 'session.drained', 'session.exited', 'session.refused', 'approval.request', 'approval.decide', 'approval.expire'] })) {
        if (v.view === 'full') yield { id: v.event.id, kind: v.event.kind, principal: v.event.principal, ...(typeof v.event.keyId === 'string' ? { keyId: v.event.keyId } : {}), ...(v.event.session ? { session: v.event.session } : {}), at: v.event.at, payload: v.event.payload };
      }
    })(),
    { principals: kernelPrincipals, isKernelKey: (k, seq) => log.isKernelKey(k, seq) },
  );
  // #app-link (step 3): the paired-app books are folded from the log, and the pending revokes honoured, before the app
  // socket can open. Without a valid certificate and identity the socket answers nothing (fail closed): see the blockers
  // reported with this step. A failure to read the app key leaves the link off for this start, and says so.
  try {
    const appRows = [...log.read({ reader: { class: 'human' }, kinds: APP_HOST_ROW_KINDS })].flatMap((v) =>
      v.view === 'full' ? [{ seq: v.seq, kind: v.event.kind, principal: v.event.principal, keyId: v.event.keyId, at: v.event.at, payload: v.event.payload }] : [],
    );
    const appHelper = opts.appHelper;
    const kernelPublic = typeof kernelPem === 'string' ? kernelPem : null;
    // the first certificate is the one this start already has (certResult, above); later ones ask the running helper
    let firstCert: KernelCertRecord | null = certResult.cert ?? null;
    const appCert: AppCertificate = new AppCertificate({
      fetch: async () => {
        if (!appHelper || kernelPublic === null) return null;
        // a renewal is a new cert from the helper: the custody status reads it too (design: "update the custody status")
        let rec = firstCert;
        if (rec === null) {
          const renewed = await requestKernelCert({
            helper: opts.helper ?? null,
            signer: { keyId: kernelSigner.keyId, publicKeyPem: kernelPublic },
            logId: log.logId,
            sea: opts.custodySea ?? runningAsSea(),
          });
          certResult = renewedCustodyCert(certResult, renewed);
          rec = renewed.cert;
        }
        firstCert = null;
        return rec ? { record: rec, identity: appServerIdentity(kernelSigner, rec) } : null;
      },
      now: () => Date.now(),
      onChange: () => void appHost?.refresh(),
    });
    // #app-link (2d): one reader of an app's view, used by the socket (what the app is sent) and by request.app.view
    const appAliasKey = loadAppAliasKey(home);
    const views = new AppViewSources({
      now: () => Date.now(),
      liveRows: (now) => [...supervisor.viewRows(now).rows, ...supervisor.localViewRows(now).rows],
      names: sessionNames,
      settings: () => appHost!.settings,
      aliasKey: appAliasKey,
    });
    appViews = views;
    const appAvailable = (): { available: true } | { available: false; why: 'helper-too-old' | 'no-root' | 'no-certificate' | 'platform' | 'not-listening' } => {
      if ((opts.platform ?? process.platform) !== 'darwin') return { available: false, why: 'platform' };
      if (authority.rootKeyId === null) return { available: false, why: 'no-root' };
      if (!appHelper || !versionAtLeast(appHelper.helperVersion() ?? null, HELPER_OP_MIN['app-check'] as string)) return { available: false, why: appHelper ? 'helper-too-old' : 'no-certificate' };
      return appCert.identity() === null ? { available: false, why: 'no-certificate' } : { available: true };
    };
    appHost = await AppHost.boot(
      {
        home,
        socketPath: path.join(home, APP_SOCKET_NAME),
        logId: log.logId,
        kernelPrincipal,
        isKernelKey: (keyId: string, seq?: number) => log.isKernelKey(keyId, seq),
        root: authority,
        // the row as the log holds it (seq, key and principal), so the books can fold it at once
        append: (kind, payload) => appendRowRecorded(kind, payload),
        // the app-pair card: raised and expired through the broker, decided on its root path (pair-card.ts)
        pairCards: {
          raise: (input) => raisePairCard(broker, input).then(() => undefined),
          expire: (cardId, why) => broker.expire(cardId, why),
        },
        now: () => Date.now(),
        // the log's own clock (its newest row of any kind): a wall clock set back never brings an ended grant back
        logLastMs: () => {
          const at = Date.parse(log.lastEventAt());
          return Number.isFinite(at) ? at : undefined;
        },
        ids: { card: () => mintId('card'), app: () => mintId('app') },
        ownTeamId: HELPER_TEAM,
        gnomonVersion: GNOMON_VERSION,
        aliasKey: appAliasKey,
        certificate: appCert,
        startCheck: async (socket, signal) => {
          if (seams.appStartCheck !== undefined) return seams.appStartCheck(socket, signal);
          if (!appHelper) return { ok: false };
          const started = await AppCheck.startAsync({ pin: appHelper.helperPinNow(), helperVersion: appHelper.helperVersion(), socket, signal });
          return started.ok ? { ok: true, check: started.check } : { ok: false };
        },
        show: (grant, hsid) => showRouter.show(grant, hsid),
        passwordOpen: () => broker.presencePromptOpen(),
        view: views.source,
        onCard: () => undefined,
        available: appAvailable,
        notice: (what, detail) => emit({ kind: 'app.link.notice', what, ...(detail !== undefined ? { detail } : {}) }),
        // keepRunning: an app connected with the setting on holds the idle exit (apps/keep-running.ts)
        holdIdle: () => idle.hold('app'),
      },
      appRows,
    );
    // #app-link (2d): a session row that can change a view re-checks the connected apps (coalesced; nothing with no socket)
    log.onCommit((e) => {
      if (APP_VIEW_ROW_KINDS.has(e.kind)) appHost?.viewChanged();
    });
  } catch (err) {
    emit({ kind: 'app.link.notice', what: 'listen-failed', detail: err instanceof Error ? err.message.slice(0, 120) : 'unknown' });
    appHost = null;
  }
  let orphanSweep: { orphans: number; stopped: number };
  try {
    // §2.4 rule 4: before serving anyone, stop what a crashed daemon left running
    orphanSweep = await sweepOrphans({
      rows: fullRows(['session.spawned', 'session.exited', 'session.orphaned']),
      kernelPrincipals,
      boot,
      append: (kind, payload) => appendRow(kind, payload),
      control,
      ...(opts.childGraceMs !== undefined ? { graceMs: opts.childGraceMs } : {}),
      resuming: new Set(resumePlan.resume.map((c) => c.hsid)),
      // Aegis M-B: an orphaned Claude session's session-env/<uuid> is emptied too (uuid from its own session.open row)
      onOrphaned: async (hsid) => {
        if (!hsid) return;
        for (const r of fullRows(['session.open'])) {
          const p = (r.payload ?? {}) as Record<string, unknown>;
          if (p.hsid === hsid && typeof p.uuid === 'string') await supervisor.emptySessionEnvFor(hsid, p.uuid);
        }
      },
    });
    // #repo-room: before anyone is served, every room participant and drained holder this boot will not resume leaves
    // `orphaned` and its leases are released (a resumable session keeps its own until its resume joins or is refused)
    await room.sweep(new Set(resumePlan.resume.map((c) => c.hsid)));
    server = await listenSocket({
      socketPath: choice.path,
      handle: dispatcher.handle,
      // win32: the kernel process is shielded from sessions, then its pipe secured, before anything is served
      ...(choice.via === 'pipe' ? { securePipe: async (p: string) => (await shieldProcess(), await secureKernelPipe(p)) } : {}),
      ...(opts.maxFrameBytes !== undefined ? { maxFrameBytes: opts.maxFrameBytes } : {}),
      ...(opts.maxInFlight !== undefined ? { maxInFlight: opts.maxInFlight } : {}),
      ...(opts.preAuthMaxFrameBytes !== undefined ? { preAuthMaxFrameBytes: opts.preAuthMaxFrameBytes } : {}),
      ...(opts.writeHighWater !== undefined ? { writeHighWater: opts.writeHighWater } : {}),
      onEvent: onSocketEvent,
      onConnect: (ctx) => {
        dispatcher.onConnect(ctx);
        releases.set(ctx.connId, idle.hold('connection'));
      },
      onDisconnect: (ctx) => {
        dispatcher.onDisconnect(ctx);
        releases.get(ctx.connId)?.();
        releases.delete(ctx.connId);
      },
    });
  } catch (err) {
    clearInterval(diagTimer);
    clearInterval(tokenTimer);
    clearInterval(brokerTimer);
    await log.close().catch(() => undefined);
    releaseDaemonLock(home, pidfile);
    throw err;
  }

  emit({ kind: 'daemon.start', pid: pidfile.pid, socketPath: pidfile.socketPath, via: choice.via, idleMs });
  // §13.2: probe every configured local endpoint once at start (background; never blocks serving, never throws).
  // Fix 2026-10-31: METADATA ONLY — no generation, nothing that loads model weights (a boot that loaded a 9.7B model
  // froze a 16 GB Mac); the tool check comes from the fingerprint cache or waits for the first local session.
  if (localCfg.config?.endpoints.length) void supervisor.probeLocal().catch(() => undefined);
  await appendRow('daemon.start', {
    pid: pidfile.pid,
    socketPath: pidfile.socketPath,
    via: choice.via,
    idleMs,
    kernelKeyId: kernelSigner.keyId,
    kernelKeySource,
    kernelKeyCustody: custodyStatus().custody,
    // #kernel-custody (S2): the helper's cert of this key, on the signed log (verifiable without kernel-pub.jsonl)
    ...(certResult.cert ? { kernelCert: { ...certResult.cert } } : {}),
    kernelCustody: { cert: certResult.cert ? 'valid' : (certResult.why ?? 'none'), ...(certResult.cert ? {} : { certWhy: certResult.why ?? 'none', ...(certResult.detail ? { certDetail: certResult.detail.slice(0, 300) } : {}) }), seal: sealRead.state, anchor: logAnchor.status().state, ...(logAnchor.status().verdict ? { anchorVerdict: logAnchor.status().verdict } : {}) },
    root: authority.state,
  });
  logAnchor.startTimer();
  if (custody.mode === 'sealed' && custody.heal && custody.seal) await appendRow(KERNEL_SEAL_ROW_KIND, sealRowPayload(home, custody.seal)).catch(() => undefined);
  if (custody.mode === 'tampered') await appendRow(KERNEL_SEAL_ROW_KIND, { custody: 'tampered', reason: custody.why ?? 'unknown', certKeyId: custody.seal?.certKeyId ?? null }).catch(() => undefined);
  void offerCustodyCards().catch(() => undefined);
  try {
    // before idle.start(): a timer due inside the horizon holds the daemon from its first instant
    await scheduler.start();
  } catch (err) {
    await shutdown('error');
    throw err;
  }
  // TD-2026-10-19-063: record what this kernel LOADED (0600) for the launcher, and watch the on-disk stamp
  try {
    // T-2026-10-21-028: `pins` is how THIS process pins the helper and voice-io (the same loader pinHelper uses)
    writeKernelBuild(home, { stamp: buildStamp, pid: pidfile.pid, startedAt: pidfile.startedAt, pins: loadedReleasePins().mode });
  } catch {
    /* the launcher then sees no record and never claims a mismatch */
  }
  if (stampPath && (buildStamp || opts.update?.helper)) {
    updateWatch = new UpdateWatch({
      stampPath,
      loaded: buildStamp,
      ...(opts.update?.pollMs !== undefined ? { pollMs: opts.update.pollMs } : {}),
      ...(opts.update?.helper ? { helper: opts.update.helper } : {}),
      onKernelUpdate: async (next) => {
        const card = await stopCards.raiseUpgrade(kernelPrincipal, describeUpdate(buildStamp, next));
        emit({ kind: 'daemon.update.detected', from: buildStamp?.distHash ?? null, to: next.distHash, cardId: card?.cardId ?? null });
      },
    });
    updateWatch.start();
  }
  // the successor of an upgrade (`--prefer-port`) starts its web endpoint at once, so the reloading GUI finds it
  if ((opts.web?.preferPort !== undefined || opts.web?.inheritFd !== undefined) && typeof kernelPem === 'string') void ensureWeb(kernelPem).ensureListening().catch(() => resumeGate.drop());
  else resumeGate.drop(); // no hand-over endpoint ⇒ nothing to resume on
  // §2.4 rule 11: resume the drained sessions and retire the old kernel's pending cards (background: never blocks serving)
  const resume = resumeAfterUpgrade(resumePlan, { supervisor, broker }).catch((): ResumeReport => ({ resumed: [], refused: [], retired: [] }));
  modPickup.start(opts.modPickupMs);
  void mcpCards.scan().catch(() => undefined);
  mcpCardsTimer = setInterval(() => void mcpCards.scan().catch(() => undefined), opts.modPickupMs ?? PICKUP_SCAN_MS);
  mcpCardsTimer.unref();
  idle.start();
  return {
    pidfile,
    via: choice.via,
    log,
    kernelSigner,
    kernelPrincipal,
    flushDiagnostics,
    server: server!,
    subscriptions: () => hub.stats(),
    status,
    exited,
    shutdown,
    requestStop,
    requestWebLaunch,
    wrapperWindows: { attach: (chan: Omit<WrapperWindowChannel, 'withdraw'>) => showRouter.attach({ ...chan, withdraw: (t: string) => web?.withdrawLaunch(t) ?? false }), receive: (line: unknown) => showRouter.receive(line) },
    web: () => web,
    children,
    mods,
    modPickup,
    modKernelCall,
    voiceClient: voiceChild,
    dispatcher,
    scheduler,
    orphanSweep,
    resume,
    upgradeHandoff: () => upgradeHandoff,
    updateWatch,
    buildStamp,
    mcpOutsideOf,
  };
}
