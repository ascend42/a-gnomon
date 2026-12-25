/**
 * @symbol #supervisor
 * @symbol #session-runner
 * @symbol #claude-adapter
 * @symbol ^subscription-only
 *
 * #supervisor + #session-runner (spec §3.3, §6.1, §5 verbs 2–4, §9.1
 * session.* / turn.*, §10 laws 1 and 7; M1.7 SLICE 1, round 2). The ONE
 * place a `claude -p` process is started. Slice 1 serves ATTENDED,
 * HUMAN-started Claude Code sessions only (an agent/session/unattended open
 * is refused FORBIDDEN; the scheduler's run step still refuses, M1.9).
 *
 * open(): session.open → the child env (allowlist + scrub, HOME forced to the
 *   scanned user home) → claude resolved by explicit path / known locations
 *   (never PATH) → PINNED + PRIVATELY COPIED (runner/binary.ts, Aegis H1: the
 *   pin is logged; a different hash is claude_binary_changed; the kernel only
 *   ever executes `<home>/bin/claude-<sha>`, which sessions cannot write) →
 *   policy (M1.5 SessionPolicy + the binary's paths/links/versions dir and the
 *   user persistence paths write-denied) → policy.json + mcp.json from the
 *   generated plugin bytes verified against the kernel-held record (T-008) →
 *   preflight `--version` / `auth status` run UNDER the session profile →
 *   layersHash/gitHash → LAW 7 per spawn (T-009/Aegis C5; a hit is
 *   billing.api.refused + session.refused{api_billing_refused},
 *   BILLING_REFUSED, before any permit) → permit.reserve{session.spawn,
 *   claude-code, kernelSpawn} → assertClaudePermit → profile plan → the
 *   layers re-hashed right before spawn (a change re-runs law 7) →
 *   children.intend (intent row BEFORE the fork) → spawn detached with the
 *   exit listener attached SYNCHRONOUSLY → children.track. One catch from the
 *   permit to track releases the permit, kills a stray child, removes the
 *   session dir and logs session.refused{code}.
 * stdout: every line is a `turn.event` BEFORE anything acts on it (S2) — a
 *   line over 64 KiB is logged as {lineHash, bytes}; while the log queue is
 *   above its high-water mark stdout is PAUSED (backpressure, Aegis M3).
 *   Usage only from stream events → turn.usage/turn.result → the fuse's
 *   recordStreamUsage against the SPAWN permit (no double count);
 *   `init.apiKeySource ≠ none` kills the group (absent is logged `absent`).
 * P8-D96 permission channel (permission.ts): each `can_use_tool` request is
 *   answered EXACTLY ONCE by the kernel. The card is raised inside the stdout
 *   queue; its decision is awaited OUTSIDE it (stdout keeps draining). The
 *   pending map (per session, ≤ MAX_PENDING_PERMISSIONS) holds the
 *   kernel-held input: `updatedInput` is always it, never a client's. Only an
 *   `allow` (permission) / `approve-plan` (plan) decision allows; no broker, a
 *   failed raise, expiry, cancel, a duplicate requestId (both denied +
 *   approval.suspect), session exit — all deny or answer nothing. A response
 *   is written only while the session runs, after session.inject{origin:
 *   'kernel', hash, bytes}. AskUserQuestion is an `ask-user` card (cached
 *   class, decision `answer` only, 10 min timeout ⇒ deny "no answer") with
 *   its turn.ask-user row: the note is checked against the KERNEL-held
 *   questions before presence (parseAskAnswer), the allow carries
 *   updatedInput = {...kernel-held input, answers}, and the answer text never
 *   reaches a non-sensitive row (approval.decide: noteHash/noteBytes). The
 *   answer IS inside the decisionSig preimage and the presence binding since
 *   P8-D98 (slice A2 of T-2026-10-19-001): an `answer` signs the decisionSig
 *   v2 message ending in its answerDigest (= the row's noteHash), so an
 *   answer rewritten on the wire fails decisionSig. ExitPlanMode is a `plan` card with its
 *   turn.plan row; a write under denyWrite is denied with no card. An unknown
 *   control_request subtype gets an error response. The assistant tool_use
 *   path raises NO card (one card per request).
 * send(): a `turn` permit — the caller's (live, unexpired, subscription,
 *   claude-code, this session, never used before) or kernel-reserved — law 7
 *   re-run → session.inject{client} → turn.sent → the user line. Turn
 *   permits are FIFO: each result releases the head only.
 * stop(): `interrupt` = the control_request line only (A23-4); otherwise
 *   staged: control message → close stdin → SIGTERM → SIGKILL on the group.
 * exit (any time, also before #wire): watch cleared, every permit released,
 *   the session moves to a bounded history.
 * LOCAL (M1.8 slice 1): an open with model local|any or backend local goes to
 *   #local-runner's lane (local-session.ts) — routing, the fallback card, the
 *   local spawn; `any` routed to Claude comes back here. send/stop/status of
 *   a local hsid are the lane's.
 * #trace-capture (trace/): when the human traced the session's cwd (trace/mode.ts, read at every open and
 *   resume), every stdin line (#stdin) and every stdout line is teed, as sent and received, with kernel notes
 *   (spawn argv redacted, exit, drain interrupt) to `<home>/trace/<project key>/` (TD-2026-10-19-057: never the project); the session.sandbox row says
 *   `traced: true` (or `traced: false, traceRefused`). The tee never blocks the session (bounded queue, counted drops).
 * Model switch (8.0:model-switch; probe p-set-model, claude 2.1.304): switchModel() serves the HUMAN's
 *   request.session.model{hsid, model} (the dispatcher routes it from a first-party gui/device connection only;
 *   any other class is refused FORBIDDEN here too). Refused before any row: a local session (local-session), a
 *   running turn (turn-running), a switch in flight (model-switching), and ANY session above
 *   MODEL_SWITCH_CONTEXT_GUARD.maxTokens moving to a 200k model (a target without `[1m]`, whatever the source:
 *   context-too-large; the context is the LAST main-chain assistant message's in+cacheRead+cacheWrite+out, never
 *   result totals or a subagent's message). A resumed session's context is unknown until its first main-chain
 *   message: a 200k target is refused context-too-large ("send one message first") meanwhile (Aegis M2).
 *   Then: the request row → law 7 re-run → a NEW session.spawn permit for the new model (assertClaudePermit,
 *   subscription billing only; a refusal is session.model{permit-refused}) → session.inject{channel:'model'} →
 *   control_request{set_model} → wait for its control_response by request id (modelSwitchTimeoutMs, default
 *   MODEL_SWITCH_TIMEOUT_MS). success ⇒ the new permit replaces the spawn permit (the old one is released) and
 *   the model is on record; error ⇒ the new permit is released, nothing changed (MODEL_UNAVAILABLE{model-switch-
 *   failed}); timeout ⇒ the new permit is HELD (Aegis M1: claude may already run the new model), the old model
 *   stays on record and the session is marked modelUncertain (status) until the next main-chain assistant
 *   message's `message.model` (ground truth) RECONCILES it: session.model{outcome:'reconciled'}. Reconciled to the
 *   new model ⇒ the held permit replaces the spawn permit exactly as on success (the row cites it); to the old ⇒
 *   the held permit is released; the session exiting (or a later switch) meanwhile ⇒ released. session.send is
 *   refused model-switching while a switch is in flight. A failed permit release goes to the injected logger.
 * Mid-session watch (G-SUB-05): every `watchMs` the layers are re-hashed —
 *   ~/.claude.json only through its law-7 projection, so Claude's routine
 *   rewrites never fire — a change logs session.layers.changed{which} and a
 *   law-7 hit stops the session. The non-law-7 change's gate-class card is
 *   slice 2.
 */
import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { claudeModelProblem, hsidShort, mintHsid, ulid, MODEL_SWITCH_CONTEXT_GUARD, MODEL_SWITCH_REASON_ROUTES, refuse, RefusedError, turnId, validateKindPayload, type RefusalCode, type DrainExitReason, type ResumeRefusal, type SessionModelOutcome } from '@a-company/gnomon-contracts';
import type { DaemonChildren } from '../lifecycle/children.js';
import type { BudgetFuse, PermitV1 } from '../budget/fuse.js';
import type { ApprovalBroker } from '../broker/broker.js';
import { ALWAYS_ASK_TOOLS, MIRROR_DROPPED_LIST_MAX, SESSION_CACHE_ENV, WRITE_TEMP_PATHS, buildSessionPolicy, dropDirectoryRules, sessionGitDirs, CLAUDE_MEMORY_REL, CLAUDE_SESSION_ENV_REL, CLAUDE_TASKS_REL, CLAUDE_TRANSCRIPTS_REL, claudeProjectEnc, SESSION_UUID_RE, claudePermissions, policyHash, realpathHost, realpathLoose, ResolveSteps, type PolicyPath, type SessionPolicy } from '../manifest/policy.js';
import { releaseSession, releaseSessionGrants, sessionSidFor } from '../../platform/win32/session-sandbox.js';
import { privateToUser } from '../../platform/owner-only.js';
import { unaliasedReal } from '../manifest/path-spelling.js';
import { layersHash, gitHash, gitBranch, branchFolder, defaultClaudeJson } from '../manifest/layers.js';
import { verifiedGenerated } from '../manifest/generate.js';
import { ManifestRefusal } from '../manifest/refusal.js';
import { CC_SANDBOX_KEY } from '../runner/settings-guard.js';
import { darwinFloor, sessionLaunchPlan, sessionSandboxFidelity, sessionSipProbe } from '../sandbox/session.js';
import { SessionEgressProxy, guardedProxyEnv, WEBFETCH_WINDOW_MS } from '../sandbox/session-egress.js';
import type { EgressDial } from '../modhost/egress-proxy.js';
import { peerPids, type PeerPidSource } from '../../platform/darwin/peer-pid.js';
import { prebuiltProcSource, type ProcSource, type SpawnRecord } from '../../platform/darwin/spawn-sweep.js';
import { makeSpawnMarker, mcpHostsOf, netGuardBackend, netGuardContinueText, netGuardResumeLines, NETGUARD_FAILED_REASON, NETGUARD_RESPAWN_LINE, NETGUARD_RESPAWN_WHY, NETGUARD_VERIFY_MS, sweepSpawn, webFetchHost, withProvenance, type NetGuardFailWhy, type NetGuardState } from './net-guard.js';
import type { LocalMcpServer, McpListCache } from '../local/mcp-client.js';
import type { PoolTrust } from '../local/trust-book.js';
import type { ResultPolicyPort } from '../local/result-policy.js';
import { LifecycleRefusal } from '../lifecycle/refusal.js';
import { buildSessionEnv, win32SessionTempDir, DARWIN_SCREEN_TMP_FALLBACK, missingIdentity, planSessionPath, sessionIdentity, sessionNodeDir, sessionPathFor, type SessionIdentity } from '../runner/env.js';
import { claudeAuthOk, claudeJsonProjection, claudeVersion, law7Layers, law7Scan, managedFiles, PreflightRefusal, realLoose, resolveClaudeBinary, type ClaudeRun, type Law7Input, type SessionRefusalCode } from '../runner/preflight.js';
import { commitPin, prepareClaude, readClaudePin } from '../runner/binary.js';
import { claudeCodeAdapter, type ClaudeCodeAdapter, hookFactsOf, hookStoredLine, syntheticStoredLine, DEFAULT_SESSION_HOOKS, repoContextFor, settingSourcesFor, type SessionHooksMode, type AdapterEvent } from '../../adapters/claude-code/adapter.js';
import type { UsageMeter } from '../../adapters/backend-adapter.js';
import { LineSplitter } from '../../adapters/line-splitter.js';
import { EDIT_RULE_TOOLS as EDIT_SCOPE_TOOLS } from './rules.js';
import { claudeTasksInput, ensureTranscriptScope } from './transcript-dir.js';
import { answerFor, deniedWrite, formsUnresolved, PATH_UNRESOLVED_LINE, tooLongToOpen, writeForms, askNoteCap, ASK_USER_TIMEOUT_MS, composePermission, EDIT_SCOPE_KINDS, inputHash, withEditScopes, MAX_ATTACHED_PLAN_CHARS, MAX_PENDING_PERMISSIONS, parseAskAnswer, PLAN_FILE, type AskQuestion, type CardKindP } from './permission.js';
import { claudeCodePlatform, type ClaudeCodePlatformRow } from '../../platform/claude-code.js';
import { scrubCarvedLinks, type DarwinSessionExtras } from '../../platform/darwin/session-sbpl.js';
import { LiveViewFacts, LocalLane, SESSION_SKILL_RUN_REQUEST, SESSION_SKILLS_LIST_REQUEST, permitIssuedMs, ulidTimeMs, type LiveViewRow, type LocalLaneOptions, type LoopOpenRequest, type LoopSessionHandle, type LocalSessionAsker, type SkillRunStatus } from './local-session.js';
import { CLAUDE_SKILL_TOKEN_LIMIT, listSkills, nativeSkillText, skillArgsRefusal, skillRunTemplate, SlashSkillsProbe, stagedSkillForRun, type SlashProbeRun, type StagedSkills } from './skill-run.js';
import { sendTokens } from '../local/result-policy.js';
import type { LocalProbeSink } from '../local/config-request.js';
import { extractRepoHooks, hooksBlock, mergeHooks, MAX_PENDING_HOOK_CARDS, MAX_REFUSED_LOGGED, repoHookCard, repoKeyOf, type RepoHook } from './repo-hooks.js';
import { MarkWatch, PathLookup, claudeMemoryDirs, memoryPlace, type MarkHit, type ParadigmIdHit } from './mark-watch.js';
import type { MarkLogRow } from './file-marks.js';
import { bashReaderOperands, gitContentScope, grepContentPaths } from './read-detect.js';
import { gitSweepPaths, hashPaths, memoryDirFiles, sweepDiff, SWEEP_GIT_TIMEOUT_MS } from './git-sweep.js';
import { paradigmWriteIdOf } from './paradigm-id-scan.js';
import { buildRepoContext, memoryChainOf, REPO_CONTEXT_ENV, REPO_CONTEXT_SETTINGS, repoContextLines, repoContextRow, repoSettingsInfo, repoSettingsLines, type RepoContext } from './repo-context.js';
import type { LocalLaneConfig } from '../local/config.js';
import { openTraceStream, redactArgv, redactText, TRACE_DRAIN_FLUSH_MS, TraceRefused, type TraceOpenOptions, type TraceStream } from '../trace/capture.js';
import { traceModeOf } from '../trace/mode.js';
import { autoBashReadOnly, autoEditPass, READ_ONLY_ASK_MODE_REF, READ_ONLY_MODE_REF } from './auto-edits.js';
import { ruleRepoKeyOf, ruleRepoKeysOf } from './repo-identity.js';
import { intakePhrase, markTaint, resultTaints, taintCardLine, taintCauseOf, taintCauseSentence, taintConsequence, taintNode, upfrontIntakeLine, withTaintLine, type SessionTaint, type TaintCardChange } from './taint.js';
import { HELD_RESET_LINE, HELD_RESET_WHY, OUTSIDE_TEXT_TITLE, REWIND_WHY_WORDS, outsideTextBody, type RewindWhy } from './outside-choice.js';
import { CHECKPOINT_DENY_LINE, CHECKPOINT_PROMPT, CHECKPOINT_WAIT_MS, validateCheckpointNotes, type CheckpointNotes, type TodoInput } from './checkpoint.js';
import { CHECKPOINT_BAD_LINE, CHECKPOINT_NOT_ASKED_LINE, CHECKPOINT_SAVED_LINE, CHECKPOINT_TOOL, CHECKPOINT_TOOL_SPEC, nextTodos, tasksOfToolUse, todosOfInput, withAutoRecoveryOff, writeDraft, type CheckpointPhase, type LiveResetState, type ResetFold, type ResetLogRow, type TaskItem } from './reset-checkpoint.js';
import { autoAllowRules, FIRST_PARTY_PARADIGM_NAME, serversWithoutUserAllow, taintedAskRules } from '../desk/mcp-servers.js';
import { buildSince, findTranscript, rewindGit, verifyTranscriptPrefix, type SinceGit } from './rewind.js';
import { ChainTracker, fullOutside, latestView, ledgerAdd, newLedger, smallOutside, viewOfRow, webToolSrcOf, type FoldedOutside, type IntakeRow, type IntakeSrc, type OutsideExtras, type OutsideLedgerState, type RewindAnchor, type TaintView } from './intake.js';
import { ccToolAlwaysOffer, FIRST_PARTY_TOOL_PREFIX, FIRST_PARTY_READ_MODE_REF, firstPartyReadPass, OUTSIDE_READ_MODE_REF, outsideReadPass, recoveryReadOf } from './first-party-reads.js';
import { netClassOf, type NetClassContext } from './net-class.js';
import { bashSrcOf, causeOfSrc, editPathOf, fileSrcOf, mcpSrcOf, mcpToolParts, paradigmSteers, paradigmWriteOf, skillSrcOf, steeringPath, toolOfSrc } from './intake-sources.js';
import { REPO_CONTEXT_PLUGIN } from './repo-context.js';
import { manualHolds, MODE_RANK, passStillAllowed, type PassMode, type StillAllowed } from '../broker/run-mode.js';
import { voiceTag, type VoiceAttribution, type VoiceTurnLink } from '../voice/voice-control.js';
import type { PrincipalKind, RunMode, SessionAnomalyReason, TaintCause, VoiceSentBy } from '@a-company/gnomon-contracts';
import { pieceGuidance, VoicePieceCounter } from './voice-origin.js';
import type { LoopRunRef } from '../loops/registry.js';
import { loopClampAllows, withLoopOrigin } from './loop-clamp.js';
import { answerMessagingRequest, isMessagingTool, messagingOpenAtInit, MESSAGING_OPEN_WHY, newMessagingState, noteAgentResult, noteInitTools, ungatedDetectorCovers, writeMessagingAnomaly, type MessagingState } from './messaging-closure.js';
import { guidanceHashOf } from '../voice/table-talk.js';
import type { GitVerbs } from '../git/kernel-verbs.js';
import { GIT_VERB_TOOLS, GIT_VERBS_GUIDANCE, KERNEL_MCP_SERVER, kernelToolName, kernelWorktreeDirs } from '../git/verbs.js';
import { sessionSystemPrompt } from './host-guidance.js';
import { KERNEL_MCP_ENTRY, kernelMcpAnswer, kernelVerbs, type KernelVerbSet } from './kernel-mcp.js';
import type { RoomLive, RoomService } from '../room/service.js';
import { AUTO_WORK_PATH_MAX, ROOM_TOOLS } from '@a-company/gnomon-contracts';
import { climbsOut, commandWords } from './command-words.js';
import { NetRunVerb, NET_RUN_STEER_LINE, NET_RUN_STEER_WHY, NET_RUN_TOOL, type NetRunExec, type NetRunMarks, type NetRunSession } from './net-run-verb.js';
import { AUTO_WORK_STEER_WHY, gateClassTargets, WORK_CHECK_TOOL, type WorkCheckVerb, type WorkSession } from './work-check-verb.js';
import { ModMcpRelay } from '../modhost/mcp-relay.js';
import { liveSessionRoots, prepareRelaySpawn, removeRelayDirs } from '../modhost/mcp-relay-spawn.js';
import { relayStderrDir } from '../modhost/mcp-relay-stderr.js';
import type { RelaySpec } from '../desk/mcp-passthrough.js';
import { bridgeHeld, MOD_BRIDGE_ENTRY, MOD_BRIDGE_LIMITS, MOD_BRIDGE_SERVER, modBridgeAnswer, newBridgeRate, type BridgeRate, type BridgeSession, type ModBridge } from '../modhost/mcp-bridge.js';
import { RowFold } from '../modhost/fold.js';
import { childNodePath } from '../lifecycle/sea.js';

export const STDOUT_LINE_CAP = 4 * 1024 * 1024;
export const STDERR_CAP = 64 * 1024;
/** A turn.event carries the full line only up to this size; above it {lineHash, bytes} (Aegis M3). */
export const EVENT_LINE_CAP = 64 * 1024;
/** Backpressure: pause stdout above this many queued log writes, resume below the low mark. */
export const QUEUE_HIGH = 256;
export const QUEUE_LOW = 32;
export const HISTORY_CAP = 32;
/** the detector's per-session memory of tool_use ids (oldest forgotten first) */
export const TOOL_ID_CAP = 1024;
/**
 * The unasked-tool tripwire (Aegis gate E, defect A): `approval.suspect{why}` of an always-asked tool that Claude Code
 * refused by its own permission rules, with no can_use_tool request, in a place the kernel itself would NOT deny (the
 * kernel's Claude mirror is wider than the kernel deny it mirrors, policy.ts claudeRules). Its sibling
 * `ungated-tool-use` is the same detector's "it ran" half.
 * NEITHER half sees an unasked Bash that ran and failed: with no decision reported, "ran" is read from a result that
 * is not an error, and "refused" from Claude Code's own permission sentence. A Bash that ran and exited non-zero gives
 * an error result whose text is the command's own output, which nothing here can tell from Claude Code's input check.
 */
export const UNASKED_REFUSAL_WHY = 'unasked-tool-refusal';
export const UNGATED_RAN_WHY = 'ungated-tool-use';
/** The most rows EACH half writes one by one in a session; one closing row per half at exit carries the rest as a count. */
export const UNASKED_ROW_CAP = 8;
/** Where a session's unasked counts stop (status shows them; a broken or hostile child cannot grow them without end). */
export const UNASKED_COUNT_MAX = 9999;
/** The most characters of Claude's reported `decision` a detector row carries (child-supplied text). */
export const UNASKED_DECISION_MAX = 32;
/** The four tools whose input names the path they write (the mirror's `Edit(...)` rules judge them by it). */
const UNASKED_PATH_TOOLS: readonly string[] = Object.freeze(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
/**
 * Did Claude Code refuse this call by its own permission rules? It reports the call rejected, or the result is an
 * error whose FIRST line (Claude Code's own words; the model's text comes on later lines) speaks of permission and
 * denial (measured, Claude Code 2.1.353: "File is in a directory that is denied by your permission settings." for
 * Write and Edit, "Permission to edit <path> has been denied." for NotebookEdit, "Permission to use Bash with command
 * <command> has been denied." for Bash). An
 * error of any other wording is Claude Code's input check (a file not read yet, a string not found, a missing
 * parameter): it also comes with no request and is not a permission decision. Text is matched, never logged.
 */
export function claudeRefusedAlone(r: { isError: boolean; decision: string | null; text?: string }): boolean {
  if (r.decision === 'reject') return true;
  if (!r.isError || typeof r.text !== 'string') return false;
  const first = r.text.replace(/^\s*<tool_use_error>/, '').split('\n', 1)[0]!.slice(0, 300);
  // "Permission to …" opens Claude Code's own sentence; a command of several lines puts its "has been denied" on a later line
  return /^Permission to /.test(first) || (/\bpermission/i.test(first) && /\bdenied\b/i.test(first));
}
/** Claude's reported decision as a detector row carries it: a short string or null (never more of the child's text). */
function decisionOfRow(d: string | null): string | null {
  return typeof d === 'string' ? d.slice(0, UNASKED_DECISION_MAX) : null;
}

/** #git-sweep (8.2.4 gaps): a sweep's git call killed past its bound is session.anomaly{why} (contracts SESSION_ANOMALY_REASONS) */
const SWEEP_TIMEOUT_WHY: SessionAnomalyReason = 'sweep-timeout';
/** Aegis 824 Q1 (6): one row per process the guarded respawn's sweep killed. */
const SWEEP_KILL_WHY: SessionAnomalyReason = 'sweep-kill';
/** Aegis 824 H2: the exit scrub of the carved dirs removed links or found multi-linked files. */
const CARVE_LINK_WHY: SessionAnomalyReason = 'carve-link';
/** #git-sweep (§4a): the kernel verbs whose result runs a sweep in a tainted session (gnomon_check, gnomon_run). */
function isSweepVerb(tool: string | undefined): boolean {
  return tool === kernelToolName(WORK_CHECK_TOOL) || tool === kernelToolName(NET_RUN_TOOL);
}

/** #file-marks (F8): the kernel's line on a Bash or gnomon_check card in a repo with unreviewed code marks. */
export function unreviewedLine(n: number): string {
  return n === 1 ? '1 file written after outside text isn\'t reviewed' : `${n} files written after outside text aren't reviewed`;
}
function bounded(m: Map<string, string>, k: string, v: string): void {
  m.set(k, v);
  while (m.size > TOOL_ID_CAP) m.delete(m.keys().next().value!);
}
/**
 * Aegis 8.2.4 M2: the unresolved WebFetch/WebSearch tool_use ids live in their own map, which the toolNames FIFO never
 * evicts (web calls are rare). Its own cap is a safety bound only: an id it drops before its result arrived is
 * returned, and the caller taints the session for it (fail closed).
 */
export const WEB_USE_CAP = 256;
/** #intake: a tool_use's source waits for its result in a map bounded like webUses; the dropped entries are returned */
function boundedSrc(m: Map<string, IntakeSrc>, k: string, v: IntakeSrc): Array<[string, IntakeSrc]> {
  m.delete(k);
  m.set(k, v);
  const dropped: Array<[string, IntakeSrc]> = [];
  while (m.size > WEB_USE_CAP) {
    const first = m.entries().next().value as [string, IntakeSrc];
    m.delete(first[0]);
    dropped.push(first);
  }
  return dropped;
}
/** #intake-sources (bash-network): a root's remotes, name → fetch URL (`git remote -v`, 2 s cap; none or unreadable ⇒ {}) */
function gitRemotes(cwd: string): Promise<Record<string, string>> {
  return new Promise((resolve) => {
    execFile('git', ['-C', cwd, 'remote', '-v'], { timeout: 2000, windowsHide: true, maxBuffer: 256 * 1024 }, (err, out) => {
      if (err) return resolve({});
      const r: Record<string, string> = {};
      for (const line of String(out).split('\n')) {
        const m = /^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line.trim());
        if (m && !Object.hasOwn(r, m[1]!)) r[m[1]!] = m[2]!;
      }
      resolve(r);
    });
  });
}
/** #intake (§3b): `git rev-parse HEAD` in `cwd` (2 s cap; no repo or no commit ⇒ null) */
function gitHead(cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', ['-C', cwd, 'rev-parse', '--verify', '-q', 'HEAD'], { timeout: 2000, windowsHide: true }, (err, out) => resolve(err ? null : String(out).trim() || null));
  });
}
function boundedWeb(m: Map<string, string>, k: string, v: string): Array<[string, string]> {
  m.set(k, v);
  const dropped: Array<[string, string]> = [];
  while (m.size > WEB_USE_CAP) {
    const first = m.entries().next().value!;
    m.delete(first[0]);
    dropped.push(first);
  }
  return dropped;
}
function boundedSet(m: Set<string>, k: string): void {
  m.add(k);
  while (m.size > TOOL_ID_CAP) m.delete(m.values().next().value!);
}

/**
 * §2.4 rule 11 (TD-2026-10-19-908, T-2026-10-19-014 B1): how long a drain waits for every in-flight turn to reach
 * its boundary before it interrupts the ones still running. No root-signed config value names a drain deadline
 * yet, so this built-in default is used; a drain that interrupts on it says so on the interrupt's
 * session.inject{channel:'drain', deadlineMs, deadlineSource:'default'} row.
 */
export const DRAIN_DEADLINE_MS = 30_000;
/** After the deadline's interrupt, how long the drain waits for the interrupted turn's result line before it stops the child. */
export const DRAIN_INTERRUPT_GRACE_MS = 1_000;
/**
 * After a drained child is stopped, how long the drain waits for that session's exit path (session-env emptied,
 * permits released, history written; `#onExit` runs off the child's `close`, queued behind its stdout lines) before
 * it reports the session. Bounded so a child whose pipes never close cannot hold the upgrade.
 */
export const DRAIN_EXIT_SETTLE_MS = 2_000;
/**
 * The `session.exited{reason}` a drained Claude session's stop writes (the record slice B2 reads; session.drained's
 * payload is closed to {uuid, reason}). `drain-clean`: the session was at a turn boundary, so B2 resumes it
 * normally. `drain-interrupted`: a turn was still running at the deadline and was interrupted, so B2 resumes it
 * IDLE with a visible "turn interrupted by update" note and never continues it (TD-2026-10-19-814 item 2;
 * probes/results/p-resume.darwin.json: a turn killed mid-tool re-issues the tool call on resume + continue).
 */
export const DRAIN_EXIT_REASONS = Object.freeze({ clean: 'drain-clean', interrupted: 'drain-interrupted' } as const satisfies Record<string, DrainExitReason>);
export type DrainOutcome = keyof typeof DRAIN_EXIT_REASONS;

export interface DrainOptions {
  /** default DRAIN_DEADLINE_MS (no root-signed config value exists for it) */
  deadlineMs?: number;
}
export interface DrainRecord {
  hsid: string;
  /** the backend session uuid session.drained carries (`--resume <uuid>`) */
  uuid: string;
  outcome: DrainOutcome;
}
export interface DrainReport {
  deadlineMs: number;
  deadlineSource: 'default' | 'caller';
  /** every live Claude session, each with a session.drained row before its session.exited{reason: DRAIN_EXIT_REASONS[outcome]} */
  sessions: DrainRecord[];
}

/** How long a model switch waits for claude's set_model control_response before it records `timeout` (8.0:model-switch). */
export const MODEL_SWITCH_TIMEOUT_MS = 15_000;

/** The note row a drain-interrupted session resumes with (TD-2026-10-19-814 item 2): it is idle and never continued. */
export const INTERRUPTED_NOTE = 'turn interrupted by update';

/**
 * §2.4 rule 11 (T-2026-10-19-014 B2): what the new kernel resumes a drained session from, read back from the
 * old kernel's kernel-signed rows (resume.ts planResume): its session.open, its last session.sandbox (layersHash,
 * gitHash, permitId), the permit.grant of that permit, and the session.drained row (its `ev:` id) whose
 * session.exited reason gave the outcome.
 */
export interface ResumeInput {
  hsid: string;
  uuid: string;
  drainedEventId: string;
  /** the session.drained row's chain time: the carry-over ruling resumes a permit only if it was live then */
  drainedAt: string;
  outcome: DrainOutcome;
  principal: string;
  /** the opener's class from the drained session's session.open row (Aegis L4: never assumed) */
  principalClass: string;
  cwd: string;
  worktree?: string;
  model?: string;
  layersHash: string;
  gitHash: string | null;
  permit: PermitV1 | null;
  /** the highest turn number the drained run sent (its turn.sent rows): the resumed run continues after it */
  lastTurn?: number;
}

export type SupervisorLog = (kind: string, payload: Record<string, unknown>, ids?: { session?: string }) => Promise<void>;

export interface SupervisorOptions {
  log: SupervisorLog;
  /**
   * slice C6'a2-2 (brief item 6): runs the slash-skill canary under a Claude binary (SlashSkillsProbe stages it in a
   * kernel scratch dir and caches the answer by the binary's sha256). Absent: no probe, so a Claude session's "/" skill
   * runs as the kernel's template.
   */
  slashProbe?: SlashProbeRun;
  children: Pick<DaemonChildren, 'intend' | 'track' | 'stop'>;
  fuse: Pick<BudgetFuse, 'reserve' | 'release' | 'recordStreamUsage' | 'quotaError' | 'permit'> & Partial<Pick<BudgetFuse, 'reattribute'>>;
  /** P8-D96: decisionOf/expire/noteOf/suspect answer the permission channel; absent (or raise-only) ⇒ every request is denied */
  broker?: Pick<ApprovalBroker, 'raise'> & Partial<Pick<ApprovalBroker, 'decisionOf' | 'expire' | 'noteOf' | 'suspect' | 'auto' | 'expireSessionBound' | 'cards'>>;
  /** the Gnomon home (session dirs, the claude pin and its private copy) */
  home: string;
  /** the user's home (the ~/.claude layers); the child's HOME is forced to it */
  userHome?: string;
  /** the kernel principal `p:<ns>/kernel` (session principals are `p:<ns>/s-<hsid-short>`) */
  kernelPrincipal: string;
  /** the kernel socket path handed to the child as GNOMON_SOCK */
  sock: string;
  /** the root-signed config's claude path; else the platform's known locations (never PATH) */
  claudePath?: string;
  /** the env the child's allowlist is read from (default process.env); never the source of USER/LOGNAME/SHELL/TMPDIR on POSIX */
  env?: () => Readonly<Record<string, string | undefined>>;
  /** the OS identity the child's USER/LOGNAME/SHELL/TMPDIR come from (default sessionIdentity(), resolved once in the constructor) */
  identity?: () => SessionIdentity | null;
  /** TD-2026-10-21-077: the root-signed `config.sessions.path` (null/absent ⇒ runner/env.ts defaultSessionPath); never the daemon's PATH */
  sessionPath?: readonly string[] | null;
  /** test seam: the node whose dir heads the default session PATH (default process.execPath) */
  nodeExecPath?: string;
  endpointPort?: () => number | null;
  linkedFolders?: () => string[];
  platform?: string;
  /** whose hooks run (T-2026-10-18-010 L4, P8-D94): the root-signed `config.sessions.hooks` mode; default `audited` */
  hooksMode?: SessionHooksMode;
  /**
   * #mcp-passthrough (TD-2026-10-20-812): the session's mcp servers = the repo's VERIFIED GENERATED distro servers
   * (`.gnomon/generated/.mcp.json`, kernel output checked against the kernel-held record; passed through, never
   * subject to the reserved-prefix drop) + installed, granted mods' provides.mcp as gm_<pub>_<name>. Absent ⇒ the
   * distro servers only.
   */
  deskMcp?: (distroServers: Record<string, unknown>, ctx: { hsid: string; cwd: string; worktree?: string }) => Record<string, unknown>;
  /**
   * #mcp-servers (T-2026-10-23-003): extra write-denies for every session profile: the first-party Paradigm MCP's
   * package dir and the node that runs it, so no session can swap what the next session's server runs.
   */
  mcpDenyWrite?: (ctx: { cwd: string; worktree?: string }) => readonly PolicyPath[];
  /**
   * TD-2026-10-27-833 slice C2' (#local-mcp-client): the MCP servers an attended LOCAL session may reach (the daemon:
   * McpServers.composeLocal, the same set a Claude session gets in that repo). Absent ⇒ local sessions get none.
   */
  localMcp?: (ctx: { hsid: string; cwd: string; worktree?: string }) => readonly LocalMcpServer[];
  /** slice C5'a1: the daemon's tools/list cache and TrustBook, shared with request.mcp.trust (#mcp-servers) */
  localMcpCache?: McpListCache;
  localMcpTrust?: PoolTrust & { subscribe?: (fn: (id: string) => void) => () => void };
  /** slice C6'a2-1 (#local-result-policy): the human's "/" result policy (kernel-signed tool.result.policy rows) */
  localResultPolicy?: ResultPolicyPort;
  /** slice C6'a2-1 (Aegis L1): the last day's rule passes (approval.auto{modeRef:'rule:<id>'}) */
  localRulePasses?: () => Iterable<{ ruleId: string; at: number }>;
  /** slice C6'a1 (Aegis L1): McpServers.enabledAt — a third-party server is still on at its open-time launch hash */
  localMcpEnabled?: (id: string, launchHash: string) => boolean;
  /** P8-D94: the human's per-hook decisions for (repoKey, setHash), read back from KERNEL-signed gate-class.decided rows; absent ⇒ none (no repo hook runs) */
  repoHookDecisions?: (repoKey: string, setHash: string) => ReadonlyMap<string, 'allow' | 'deny'>;
  /** S-L1: the standing `always` rule an exact (repoKey, tool, inputHash) matches, DERIVED from kernel-signed rows only (rules.ts RuleBook); absent ⇒ none */
  alwaysRule?: (repoKey: string | readonly string[], tool: string, inputHash: string, toolInput?: unknown, ctx?: { prefixRules: boolean; roots: readonly string[]; editPath?: string | null; repoEdits?: boolean; bindHash?: string | null; toolClass?: 'mutate' | 'destructive'; ccMcpTrusted?: boolean; tainted?: boolean }) => { ruleId: string } | null;
  /**
   * TD-2026-11-29-483 (#first-party-reads): is THIS session's `paradigm` MCP server the kernel's own first-party entry
   * (#mcp-servers)? Absent or false ⇒ no first-party read passes and no per-tool Always is offered (a lookalike).
   */
  firstPartyMcp?: (hsid: string) => boolean;
  /**
   * #mcp-outside (taint arc §1b): does THIS session's server `sessionName` bring outside text in (the daemon's
   * mcpOutsidePort)? yes and unknown taint on a tool result. Absent ⇒ the kernel's own names and a first-party Paradigm
   * server are 'no', anything else 'unknown'. A throw ⇒ unknown.
   */
  mcpOutsideOf?: (hsid: string, sessionName: string) => 'yes' | 'no' | 'unknown';
  /** #intake-sources (bash-network): `git remote -v` of a session root (test seam; default: git, 2 s cap; unreadable ⇒ {}) */
  remotesOf?: (cwd: string) => Promise<Record<string, string>>;
  /**
   * #session-taint (8.2.4): does this conversation uuid already carry a session.tainted row (the daemon folds the kernel
   * log)? A resume of it is tainted `inherited`. Absent ⇒ only this process's own taint rows are known. A throw ⇒ tainted.
   */
  priorTaint?: (uuid: string) => boolean;
  /**
   * #intake (8.2.4 taint arc §5): the intake rows and rewind anchor the log already holds for a resumed conversation uuid
   * (the daemon folds session.intake / rewind.anchor), so a resumed session's ledger survives a kernel restart. Absent
   * or a throw ⇒ an empty ledger (the taint itself is priorTaint's).
   */
  priorOutside?: (uuid: string) => FoldedOutside | null;
  /**
   * #outside-text-choice (C7 fills it from probe p-rewind-at): the rewind mode the kernel can run. Absent, 'off' or a
   * throw ⇒ rewind is unavailable (rewindWhy 'off') and the outside-text card leaves its Rewind key out.
   */
  rewindMode?: () => 'cli' | 'sdk-fork' | 'replay' | 'off';
  /**
   * #net-guard (8.2.4 D3, spec §3.4.6): the guard backend. The daemon passes it on darwin; absent (or `available:false`,
   * or a host below the darwin floor) every tainted session is `unavailable` and keeps the 8.2.4 clamps. The fields are
   * seams: `procSource` the sweep's native source (default: the PREBUILT helper; none = the guard fails closed), `peer`
   * the proxy's peer-pid source (default lsof), `dial` the proxy's resolve+connect, `verifyMs` the respawn's verify bound.
   */
  netGuard?: { available?: boolean; procSource?: ProcSource | null; peer?: PeerPidSource; dial?: EgressDial; verifyMs?: number; sweepMs?: number; windowMs?: number; /** TEST SEAM: overrides ORPHAN_KILLS_ENABLED */ orphanKills?: boolean };
  /** #session-rewind (§3d): the kernel rows the since list is built from (REWIND_SINCE_KINDS; kernel-signed only). Absent ⇒ none. */
  rewindRows?: () => Iterable<ResetLogRow>;
  /**
   * #file-marks (8.2.4 D5): the kernel-signed MARK_WATCH_KINDS rows (file.*, paradigm.*, rewind.anchor, session.open),
   * folded once on the first lookup into the live marks. Absent ⇒ only the rows this process writes.
   */
  markRows?: () => Iterable<MarkLogRow>;
  /** #file-marks: seam for the retirement check's anchor blob (tests); absent ⇒ `git cat-file` (bounded, the kernel's child) */
  markAnchorBlob?: (root: string, head: string, rel: string) => string | null;
  /** #session-rewind (§3d): git numstat, untracked and commits since the anchor HEAD. Absent ⇒ rewind.ts rewindGit. */
  rewindGit?: (root: string, base: string | null) => Promise<SinceGit>;
  /** #session-rewind / #session-reset (founder ruling): the new session keeps the old one's title. Absent ⇒ nothing carried. */
  carryName?: (principal: string, fromHsid: string, toHsid: string) => Promise<void>;
  /** #intake (§3b): the HEAD sha of `cwd`, read once at the first intake for rewind.anchor{head}. Absent ⇒ git rev-parse. */
  headOf?: (cwd: string) => Promise<string | null>;
  /** #reset-checkpoint (§4a): how long gnomon_checkpoint is waited for (default CHECKPOINT_WAIT_MS; tests shorten it) */
  checkpointWaitMs?: number;
  /** TD-2026-11-29-483 (#first-party-reads): other Gnomon repo roots an outside Read/Glob/Grep may pass under (absent ⇒ the live sessions' roots) */
  repoRoots?: () => readonly string[];
  /**
   * P8-D87 run modes (broker/run-mode.ts RunModeControl.view): the session's EFFECTIVE mode (stricter of the chosen
   * mode and the strictness ceiling), read at every permission request. Absent ⇒ `ask` (Move 1's behaviour).
   */
  runMode?: (hsid: string, repoKey: string) => { effective: RunMode; source?: string; ceiling?: RunMode; chosen?: RunMode; repoMode?: RunMode } | null;
  watchMs?: number;
  /** TEST RIG ONLY (the fake claude is a #! wrapper): accept a script binary. The daemon never sets it. */
  allowScripts?: boolean;
  /**
   * TD-2026-10-19-063: an open refused claude_binary_changed pre-stages the re-pin card (runner/repin-card.ts);
   * resolves its cardId (null: none raised), which the refusal names for the GUI's [Re-pin]. A failure is ignored.
   */
  onClaudeBinaryChanged?: (sourceReal: string, found: string | null) => Promise<{ cardId: string | null; next?: string }>;
  /** TEST RIG ONLY: the OS version probe (default: the platform's sw_vers). Tests pass a LOWER version to exercise the floor refusal. */
  macosMajor?: () => number | null;
  /** TEST RIG ONLY: the SIP probe (default: the platform's csrutil). Tests pass false to exercise the SIP refusal, true to run the rig on a SIP-off host. */
  sipEnabled?: () => boolean | null;
  /**
   * TEST SEAM ONLY (S1.4 P5, the CI e2e job; Aegis ruling 1(a)): stub the `sip` answer of the SESSION profile's floor,
   * honoured only with `claudePath` set (the fake claude). The daemon passes it only from `DaemonSeams.supervisor`
   * (src/kernel/testing.ts); no env, CLI or config reads it. The session.sandbox row then carries `sipStub: true`.
   */
  sessionSipStub?: boolean;
  /**
   * TEST SEAM ONLY (S1.4 P5, Aegis ruling 2): the loop origin a Claude session gets on its real `Session` at open
   * (by the request's cwd). The daemon passes it only from `DaemonSeams.supervisor` (src/kernel/testing.ts). No
   * production path sets a loop origin in 8.0 (loop act sessions are local, loop-clamp.ts), so the bridge's loop
   * refusal is proven through this seam: the stamp and the permission pass both read `Session.loopOrigin`.
   * No client verb or session.open field reaches it.
   */
  loopOriginFor?: (req: { cwd: string }) => { loopId: string; runId: string; authoredBy: string } | undefined;
  /** #local-runner (M1.8): the local lane's endpoints + runner; absent ⇒ model:local raises a fallback card */
  local?: LocalLaneConfig;
  /** TEST RIG ONLY: the local probe's fetch */
  localProbeFetch?: LocalLaneOptions['probeFetch'];
  /** #trace-capture: is this cwd traced? default: the human's toggle in the Gnomon home (trace/mode.ts traceModeOf), read at every open and resume */
  traceMode?: (cwd: string) => boolean;
  /** TEST RIG ONLY: #trace-capture writer bounds and a stub sink (a slow disk) */
  traceOptions?: TraceOpenOptions;
  /** 8.0:model-switch: how long a switch waits for set_model's answer (default MODEL_SWITCH_TIMEOUT_MS) */
  modelSwitchTimeoutMs?: number;
  /**
   * A Paradigm-logger-shaped port (`logger.component('#session-runner').warn(…)`) for failures the kernel log has no
   * row for (e.g. a permit release that failed). The kernel takes no logger dependency (G-SEC-01); omitted ⇒ silent.
   */
  logger?: SupervisorLogger;
  /**
   * #git-verbs / #kernel-mcp (T-2026-10-23-002): the kernel-run git verbs. Present ⇒ every Claude session gets the
   * kernel's own SDK MCP server `gnomon` (gnomon_git_init, gnomon_git_push, gnomon_repo_create) in its mcp.json, the
   * GIT_VERBS_GUIDANCE line in its appended system prompt, and its mcp_message control requests answered here.
   */
  gitVerbs?: GitVerbs;
  /**
   * #auto-work (8.2.4, ^auto-work-gate): the kernel verb gnomon_check. Present ⇒ the kernel SDK server `gnomon` also
   * lists gnomon_check (when the work-check profile is available), the Bash steer applies in auto-work, and a card for
   * an edit or command on a gate-class path suspends auto-work for the session.
   */
  workCheck?: WorkCheckVerb;
  /**
   * #repo-room (spec §3.10, 8.3:linked-sessions slice 10): the room's membership port. Present ⇒ a session joins the
   * room of its roots once it is live, leaves it at exit (`drained` keeps its leases), and a refused resume releases
   * what a drain kept. Each event is ONE call; the calls never throw.
   */
  room?: Pick<RoomService, 'joined' | 'left' | 'resumeRefused' | 'hasRoomAt'> & Partial<Pick<RoomService, 'gate' | 'wrote'>>;
  /**
   * #repo-room: the four room tools (room/verbs.ts). Present ⇒ they are listed on the kernel's SDK server `gnomon` for
   * every session that is not a loop session, and a session with a room carries ROOM_GUIDANCE in its system prompt.
   */
  roomVerbs?: KernelVerbSet;
  /** TEST SEAM (#net-run-verb): gnomon_run's runner (default execContained under the un-guarded session profile) */
  netRunExec?: NetRunExec;
  /**
   * #mod-tool-bridge (S1.4-P2): the mod tool bridge's ports. Present AND listing at least one tool at spawn ⇒ the
   * Claude session's mcp.json gets the SDK server `gnomon-mods`, written last. Its mcp_message control requests are
   * answered here whether or not the git verbs exist (win32 has none). The production allowlist is empty until P5,
   * so a real kernel writes no entry in this pass.
   */
  modBridge?: ModBridge;
  /**
   * #mod-mcp-relay (T-2026-11-28-004): the mod servers THIS session reaches through the SDK relay (deskMcp's
   * mergeDeskMcp().relayed for its hsid, read right after deskMcp), their events, and the setup card a refused pin
   * re-raises. Only names in that list are dispatched to the relay; any other SDK name keeps the control error.
   */
  modRelay?: {
    specs(hsid: string): readonly RelaySpec[];
    event(name: string, data: Record<string, unknown>): void;
    reapprove?(spec: RelaySpec, why: string, cause?: 'needs-approval'): void;
    /** TEST RIG ONLY: the spawn seam (default prepareRelaySpawn's own node spawn) */
    spawn?: Parameters<typeof prepareRelaySpawn>[1]['spawn'];
  };
  /** TEST RIG ONLY: the clock of the bridge detector's suspect fold (default performance.now) */
  bridgeNow?: () => number;
  /** TEST RIG ONLY: the session scratch base (default the identity's DARWIN_USER_TEMP_DIR) */
  scratchBase?: string;
  /** TEST RIG ONLY: awaited at the start of a session's exit path (#onExit), so a test can hold it past a daemon stop */
  exitHold?: () => Promise<void>;
}

/** Paradigm-logger shaped (the kernel injects it; it never imports the logger package, G-SEC-01). */
export interface SupervisorLogger {
  component(id: string): { warn(message: string, data?: Record<string, unknown>): void; info?(message: string, data?: Record<string, unknown>): void };
}

/**
 * #net-guard: a respawn of a live hsid through #spawnClaudeAt. `from` is the session it replaces (its taint, ledger,
 * anchor and choice are carried); `open` is the §2h open-profile resume after a failed guard (un-guarded, still
 * tainted, netGuard stays `failed`: no lifts). `failWhy` is set by the spawn path for the guard's failure row.
 */
interface GuardSpawn {
  from: Session;
  open?: boolean;
  failWhy?: NetGuardFailWhy;
}

/** #net-guard: what a respawned process keeps of the session it replaces (same hsid and uuid: not re-marked inherited). */
function carryGuarded(from: Session, to: Session): void {
  to.taint = from.taint;
  to.outside = from.outside;
  to.chain = from.chain;
  to.rewindAnchor = from.rewindAnchor;
  to.cardsChanged = from.cardsChanged;
  to.taintChoice = from.taintChoice === 'pending' ? 'continue' : from.taintChoice ?? null;
  if (from.writtenAfter !== undefined) to.writtenAfter = from.writtenAfter;
  if (from.steersAfter !== undefined) to.steersAfter = from.steersAfter;
  if (from.rewindRefused !== undefined) to.rewindRefused = from.rewindRefused;
  if (from.loopOrigin !== undefined) to.loopOrigin = from.loopOrigin;
  to.planApproved = from.planApproved;
}

export interface OpenRequest {
  principal: string;
  principalClass: string;
  attended: boolean;
  cwd: string;
  worktree?: string;
  backend?: 'claude-code' | 'local';
  model?: string;
  systemPrompt?: string;
  /** P8-D86 session.open{runMode}: the mode set for this session at open (written on the session.open row); a looser one is never passed here (it takes a card) */
  runMode?: RunMode;
  /** #session-reset (§4d): the session this one replaces (session.open{resetFrom}); its Paradigm server gets PARADIGM_AUTO_RECOVERY=0 */
  resetFrom?: { hsid: string; via: 'rewind' | 'checkpoint' };
}

interface Session {
  hsid: string;
  /** TD-2026-11-29-483: the repo keys a rule for this session is stored and matched under (repo-identity.ts), read once */
  ruleKeys?: string[];
  /** the backend session uuid (`--session-id`; session.drained{uuid} for `--resume`) */
  uuid: string;
  principalId: string;
  owner: string;
  cwd: string;
  worktree?: string;
  child: ChildProcess;
  exited: Promise<void>;
  spawnPermit: PermitV1;
  /** FIFO: the head is the turn the next result closes */
  turnPermits: string[];
  /** review M2: the outstanding turns' ids, parallel to turnPermits (turn.result{turn} names the latest one it closes) */
  turnIds: string[];
  /**
   * review M2: how many outstanding turns Claude Code has CONSUMED (their user message came back as a replay line,
   * isReplay). A queued message folded into the running turn is replayed before that turn's result, so the result
   * closes every consumed turn; with no replay seen it closes the head only (FIFO). Re-review M-1: probe
   * p-replay-order shows the echo is written on consumption, never on receipt.
   */
  consumedTurns: number;
  /**
   * re-review L-2: replay lines count only once the stream is live (the first system.init after spawn, or the first
   * turn sent): a replay before it (a resumed session's history) never marks an outstanding turn consumed
   */
  replayLive: boolean;
  /**
   * kernel clock (ms) when the last model reply ended, for the #gnomon-voice busy guard (V2a): the main-chain
   * message_stop after an end_turn stop_reason, or the turn's result when that end was not seen
   */
  lastTurnEndAt?: number;
  /**
   * #gnomon-voice busy guard (voice drops fix, 2026-10-20): the main-chain reply of the turn in flight has ENDED
   * (message_stop after an end_turn delta, or an assistant line carrying end_turn). Claude Code can write the turn's
   * result ~30 s later (a Stop hook), so the model is not "streaming" between the two. Cleared by a new main-chain
   * message_start (a Stop-hook continuation streams again), a turn sent, and a result.
   */
  replyDone?: boolean;
  /** the current main-chain message's message_delta said end_turn; its message_stop ends the reply */
  replyEnding?: boolean;
  watchHash: string;
  gitHash: string;
  layerInput: Law7Input;
  env: Record<string, string>;
  state: 'running' | 'stopping' | 'exited';
  turns: number;
  seq: number;
  meter: UsageMeter<AdapterEvent>;
  stderrBytes: number;
  watch: NodeJS.Timeout | null;
  /** P8-D96: unanswered can_use_tool requests by requestId (bounded: MAX_PENDING_PERMISSIONS) */
  pending: Map<string, PendingPermission>;
  /** Aegis detector: tool names by tool_use id (assistant messages) and the ids a can_use_tool request named — both bounded */
  toolNames: Map<string, string>;
  /** Aegis 8.2.4 M2: unresolved web tool_use ids (never evicted by the toolNames FIFO; dropped past WEB_USE_CAP ⇒ taint) */
  webUses: Map<string, string>;
  requested: Set<string>;
  /** #messaging-closure: the agent ids read from this session's own Agent/Task results, and its refusal-anomaly turn */
  messaging: MessagingState;
  /** item 3: ExitPlanMode tool_use input.plan by tool_use id (bounded TOOL_ID_CAP) and the last plan-file Write content (display only) */
  planUses: Map<string, string>;
  lastPlanFile: string | null;
  /** slice C6'a2-2: the repo skills staged for this session (its kernel-staged plugin; absent: no repo context) */
  skills?: StagedSkills;
  /** slice C6'a2-2: the private claude copy this session execs and its sha256 hex (the slash probe's cache key) */
  binary?: { exec: string; sha256: string };
  /** #mod-mcp-relay: this session's relayed mod servers and the per-session dirs their spawns made */
  relay?: { r: ModMcpRelay; dirs: string[] };
  policy: SessionPolicy;
  /** #auto-work: the session's Gnomon-made tool cache (darwin), for gnomon_check */
  sessionCache?: string;
  /** §2.4 rule 11: set when the drain wrote this session's session.drained row */
  drained?: DrainOutcome;
  /** #trace-capture: the raw stream tee when the cwd is traced */
  trace: TraceStream | null;
  /** P8-D87 manual: the effective mode seen at the last permission request, and whether a plan was approved since manual began */
  lastMode: RunMode | null;
  planApproved: boolean;
  /** model picker: the Claude model this session runs now ('claude' = Claude Code's default); a switch updates it */
  model: string;
  /**
   * 8.0:model-switch: the context in use — the LAST main-chain assistant message's in+cacheRead+cacheWrite+out; null
   * while unknown (a resumed session before its first main-chain message: the guard refuses until one arrives)
   */
  contextTokens: number | null;
  /** the model the stream last said ran (system.init, then each main-chain assistant message's message.model) */
  seenModel: string | null;
  /** a switch in flight (send and a second switch are refused model-switching) */
  switching: { requestId: string; from: string; to: string } | null;
  /** control_response waiters by request id (resolved in #onLine; null on exit) */
  controlWaiters: Map<string, (r: { subtype: string | null; error: string | null; errorCode: string | null } | null) => void>;
  /**
   * after a timeout: which model runs is unknown until the next main-chain message.model reconciles it. `permit` is the
   * switch's fresh spawn permit, HELD meanwhile (Aegis M1): reconcile-to-new swaps it in, reconcile-to-old or the
   * session's exit releases it
   */
  modelUncertain: { from: string; to: string; baseline: string | null; permit: PermitV1 } | null;
  /** #voice-origin: the piece counter (created at the first send). A voice turn's permissions are a typed turn's (TD-2026-10-23-939) */
  voicePieces?: VoicePieceCounter;
  /**
   * ^loop-origin-clamp (loops step 8): set for a session a loop opened (origin 'loop'). No supervisor (Claude) session
   * is a loop session in 8.0 (loop judge/summarize sessions are LocalLane's, surface none); step 10's act sessions set
   * it. While set, only the loop's own trust-card modeRefs auto-pass and every card carries the loop origin.
   */
  loopOrigin?: { loopId: string; runId: string; authoredBy: string; trustCard?: string };
  /**
   * #session-taint (8.2.4, ^session-taint-clamp): the session took in outside text (a web result, a loop
   * origin, an inherited taint). Session-long, never cleared (F7); set synchronously before its row is written.
   */
  taint: SessionTaint | null;
  /** #session-taint: the causes that already have their one session.tainted row */
  taintRows?: Set<TaintCause>;
  /** #intake (8.2.4 taint arc §5): every intake of outside text, in order (session.intake rows) and the cards it changed */
  outside: OutsideLedgerState;
  /** #intake (§3b): the main chain's uuids and rolling chainDigest; tool_use id → its clean point */
  chain: ChainTracker;
  /**
   * #intake: a tool_use's source held until its result: web (host + url hash, or the query), bash-network (the class, at
   * can_use_tool) and plugin-skill (at the tool_use). Bounded like webUses; an evicted bash or skill id taints at once.
   */
  intakeSrcs: Map<string, IntakeSrc>;
  /** #intake-sources (bash-network): the repo's origins and remotes, read once per session at its first Bash request */
  netCtx?: Promise<NetClassContext>;
  /** #intake-sources (plugin-skill, probe p-taint-sources a): a skill result whose body (the next synthetic user line) is due */
  skillBody?: { src: IntakeSrc; toolUseId: string } | null;
  /** #intake-sources (C4): the editing tool_uses (path) and first-party Paradigm write tool_uses waiting on their result (bounded) */
  writeUses?: Map<string, { tool: string; path?: string; op?: string; id?: string }>;
  /** #intake-sources (C4): file.written / paradigm.written rows after the first intake, and the steering ones among them */
  writtenAfter?: number;
  steersAfter?: number;
  /** #intake (§3b): the clean point frozen at the first intake (rewind.anchor); null before it */
  rewindAnchor: RewindAnchor | null;
  /**
   * #intake (§5 card counter): the cards the taint line said taint changed (`so this read asks first`). Every card in a
   * tainted session carries the line (Aegis requirement 2); only a changed one is counted.
   */
  cardsChanged: number;
  /**
   * #outside-text-choice (C5, arky-plan §2): the session's one choice on outside text. null: never asked; pending: the
   * outside-text card waits and every can_use_tool is held; continue: the session goes on under the stricter rules;
   * reset: the human chose Rewind or Checkpoint (C6 / C7 run it; requests are denied held-reset meanwhile).
   */
  taintChoice?: 'pending' | 'continue' | 'reset' | null;
  /** #outside-text-choice (§2c): can_use_tool requests held while the choice is pending, in arrival order */
  held?: Array<Extract<AdapterEvent, { kind: 'permission-request' }>>;
  /** #outside-text-choice: set at Continue until the release task runs, so requests queued before it are held too */
  heldRelease?: boolean;
  /** #outside-text-choice: the outside-text card (cardId null while its raise is in flight) */
  taintCard?: { cardId: string | null; at: string; intakeId: string } | null;
  /** #outside-text-choice (§2a): up-front intake cards the human allowed, tool_use id → card id (the first Allow wins) */
  upfrontAllowed?: Map<string, string>;
  /** #outside-text-choice: the reset the human chose (C6 / C7 read it) */
  resetVia?: 'rewind' | 'checkpoint';
  /** #session-rewind: the transcript prefix no longer hashed to the anchor; Rewind stays off for this session (rewindWhy) */
  rewindRefused?: 'transcript-changed';
  /** #session-rewind (§3d): the since note, sent once as a second text block on the human's next turn */
  sinceNote?: string;
  /** #outside-text-choice (A1 Back): the intake row the outside-text card was raised for (re-raised on Back) */
  choiceRow?: IntakeRow;
  /** #reset-checkpoint (§4a): the reset:checkpoint progress, the one-shot verb's use, the wait timer and the Back card */
  ckpt?: { phase: CheckpointPhase; startedAt: string; used: boolean; notes: CheckpointNotes | null; timer: ReturnType<typeof setTimeout> | null; backCardId: string | null };
  /** #reset-checkpoint (§4b): the latest TodoWrite list the kernel saw (tool_use inputs), each item's changedAt kept */
  todos?: TodoInput[];
  /** #reset-checkpoint: the TaskCreate / TaskUpdate list (Claude Code 2.1.333 replaced TodoWrite); it feeds `todos` */
  tasks?: TaskItem[];
  /** #file-marks (§4b): read-class tool_uses waiting on their result (Read, Grep, Bash, first-party Paradigm reads; bounded) */
  readUses?: Map<string, { tool: string; input: unknown }>;
  /** #file-marks (§4b, F12): the live marks on the staged context this session spawned with (the open's Review banner) */
  contextMarks?: MarkHit[];
  /** Aegis 8.2.4 B1 (c): spawned untainted while the human's user layer auto-allows one of its MCP servers */
  allowBypass?: boolean;
  /** #wire's stdout queue: a release of held requests runs in line order */
  enqueue?: (f: () => Promise<void>) => void;
  /** #net-guard (§2a): off | arming (every can_use_tool held) | on | failed | unavailable */
  netGuard: NetGuardState;
  /** #net-guard: this spawn's record for the sweep (darwin: the marker its profile read-denies); null elsewhere */
  spawnRec: SpawnRecord | null;
  /** #net-guard: the session egress proxy of a guarded spawn (closed at exit) */
  proxy: SessionEgressProxy | null;
  /** #net-guard: the open request this session was spawned from (the respawn re-runs it) and its spawn-time hashes (rule 11) */
  openReq: OpenRequest;
  spawnLayersHash: string;
  spawnGitHash: string | null;
  /** #net-guard: init arrived from this process (§2c step 7) */
  initSeen?: boolean;
  /** #net-guard: the respawn is running (one at a time) */
  guardTask?: Promise<void>;
  /** #net-guard: this process is being replaced by its guarded respawn: #onExit keeps the spawn permit and the hsid */
  guardRespawn?: boolean;
  /** #net-guard (§2g): live WebFetch windows, tool_use id → host and the 120 s timer */
  windows?: Map<string, { host: string; timer: ReturnType<typeof setTimeout> }>;
  /** #net-guard: the guarded launch's profile hash (session.netguard{on, profileHash}) */
  guardProfileHash?: string;
  /** #net-run-verb (§2f): this spawn's un-guarded launch extras (no spawn marker): gnomon_run renders its run with them */
  launchExtras?: DarwinSessionExtras;
  /** #net-run-verb (§2f): hosts this spawn's egress proxy refused (net.refused), shown on every gnomon_run card */
  refusedHosts?: string[];
  /**
   * #mod-tool-bridge: each outstanding turn's kernel-stamped origin, kept in LOCKSTEP with turnIds (pushed, spliced and
   * cleared with it), so a bridge call is stamped `voice` or `bridge` from the turn it runs in.
   */
  turnOrigins: TurnOrigin[];
  /** #mod-tool-bridge: this session's call-rate state (it dies with the session) */
  bridgeRate: BridgeRate;
  /** #mod-tool-bridge detector: tool_use ids of bridge-tool can_use_tool requests the kernel ALLOWED (bounded; matching only) */
  bridgeAllowed: Set<string>;
  /** Aegis 8.2.4 M4: tool_use ids of gnomon_check permission requests the kernel ALLOWED (bounded; spent on the call) */
  checkAllowed: Set<string>;
  /** #mod-tool-bridge detector: the fold of this session's suspect rows (one row per window, with a count) */
  bridgeSuspect?: RowFold;
  /** #mod-tool-bridge detector: suspect appends in flight (awaited, bounded, when the fold is closed) */
  bridgeSuspectPending?: Set<Promise<unknown>>;
  /**
   * The unasked-tool tripwire: always-asked tool results that came with no can_use_tool request in this session, by
   * what happened (`ran`: Claude ran it; `refused`: Claude refused it by its own rules), each stopped at
   * UNASKED_COUNT_MAX, and how many refusal rows were written (at most UNASKED_ROW_CAP). Absent: none seen.
   */
  unasked?: { ran: number; refused: number; rows: number; ranRows: number };
  /** F1 (Aegis gate E): the session roots' git dirs under any name (policy.ts sessionGitDirs), read once at spawn for the auto-edits pass */
  gitDirs?: readonly string[];
}

/** A turn's origin as `turn.sent` records it. */
export type TurnOrigin = 'hand' | 'voice' | 'voice-unverified';
/** #mod-tool-bridge: the host-known agent label of a Claude Code session (the backend is the only label the host knows). */
export const BRIDGE_AGENT_LABEL = 'claude';
/** The model-visible name prefix of a bridge tool. */
export const BRIDGE_TOOL_PREFIX = `mcp__${MOD_BRIDGE_SERVER}__`;
/**
 * #mod-tool-bridge detector (Aegis, probe ruling): the ONE message field read outside `params.name` and
 * `params.arguments`. An own key, a string of at most 128 characters matching this pattern, used ONLY to match an
 * allowed can_use_tool request. It never reaches a stamp, a gate, a receipt or a row.
 */
export const BRIDGE_TOOL_USE_ID_KEY = 'claudecode/toolUseId';
export const BRIDGE_TOOL_USE_ID = /^[A-Za-z0-9_-]{1,128}$/;
export const BRIDGE_SUSPECT_WINDOW_MS = 10_000;

/**
 * Aegis round 2 (H, M2): the session's Gnomon-made dirs under the kernel's own temp dir (realpath'd): a 0700 TMPDIR per
 * session (`gnomon-tmp/<hsid-short>`) and a 0700 tool cache per repo key (`gnomon-cache/<16 hex>`). Each level must be
 * a real directory owned by this uid with no group/other bits (a link or a foreign dir is replaced only if absent; else thrown).
 */
export function sessionScratchDirs(hsid: string, repoKey: string, base: string = fs.realpathSync.native(os.tmpdir()), owned?: ScratchOwnership): { tmp: string; cache: string } {
  const real = (() => {
    try {
      return fs.realpathSync.native(base);
    } catch {
      return path.resolve(base);
    }
  })();
  // Aegis round 3 M: the base is never under a shared temp dir every session may write (/private/tmp, /private/var/tmp)
  if (WRITE_TEMP_PATHS.some((t) => real === t || real.startsWith(`${t}/`)) || real === '/tmp' || real.startsWith('/tmp/')) throw new Error(`#session-runner: the scratch base ${real} is a shared temp dir`);
  const mk = (p: string, fresh: boolean): string => {
    let made = false;
    try {
      fs.mkdirSync(p, { mode: 0o700 });
      made = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink() || !st.isDirectory() || (typeof process.getuid === 'function' && st.uid !== process.getuid()) || (st.mode & 0o077) !== 0) throw new Error(`#session-runner: ${p} is not a private directory of this user`);
    // Aegis round 3 M: a session's own dir (its TMPDIR, its cache) must be one this kernel made: made now, or in the
    // kernel-held record with the same inode (a resumed session's TMPDIR, a repo's cache from an earlier session)
    if (fresh && !made && (!owned || !owned.has(p, st.ino))) throw new Error(`#session-runner: ${p} already exists and was not made by this kernel`);
    if (made) owned?.add(p, st.ino);
    return p;
  };
  const tmp = mk(path.join(mk(path.join(real, 'gnomon-tmp'), false), hsidShort(hsid)), true);
  const cache = mk(path.join(mk(path.join(real, 'gnomon-cache'), false), repoKey.replace(/^sha256:/, '').slice(0, 16)), true);
  return { tmp, cache };
}

/**
 * Aegis round 3 M: make /private/tmp/claude-<uid>/<encoded cwd>/<uuid> (and its parents) before the spawn, so the session
 * never creates them under the write-denied tree. Each level must be a real directory of this uid (a link or a foreign
 * dir ⇒ false: no carve-back, the whole tree stays denied — Claude Code's background task output then fails closed).
 */
export function claudeTmpDirs(uid: number, uuid: string, cwds: readonly string[]): boolean {
  if (!SESSION_UUID_RE.test(uuid)) return false;
  const ok = (p: string): boolean => {
    try {
      fs.mkdirSync(p, { mode: 0o700 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return false;
    }
    try {
      const st = fs.lstatSync(p);
      return st.isDirectory() && !st.isSymbolicLink() && st.uid === uid;
    } catch {
      return false;
    }
  };
  const base = `/private/tmp/claude-${uid}`;
  if (!ok(base)) return false;
  for (const c of new Set(cwds)) {
    const enc = path.join(base, c.replace(/[^A-Za-z0-9]/g, '-'));
    if (!ok(enc) || !ok(path.join(enc, uuid))) return false;
  }
  return true;
}

/** Aegis round 3 M: the kernel-held record of the session scratch dirs it made (path → inode), under the Gnomon home. */
export interface ScratchOwnership {
  has(p: string, ino: number): boolean;
  add(p: string, ino: number): void;
}

/** The record as a 0600 JSON file the kernel alone writes (the Gnomon home is session read- and write-denied). */
export function scratchOwnershipFile(file: string): ScratchOwnership {
  const read = (): Record<string, number> => {
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, number>) : {};
    } catch {
      return {};
    }
  };
  return {
    has: (p, ino) => read()[p] === ino,
    add: (p, ino) => {
      const m = read();
      m[p] = ino;
      const keys = Object.keys(m);
      for (const k of keys.slice(0, Math.max(0, keys.length - 4096))) delete m[k];
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(m), { mode: 0o600 });
      fs.renameSync(tmp, file);
    },
  };
}

/** Env names whose VALUES the trace asserts never appear in a record (#trace-capture). */
const SECRET_ENV = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i;

interface PendingPermission {
  cardId: string | null;
  cardKind: CardKindP | null;
  /** ask-user: the validated questions the answer is checked against (kernel-held, from the request) */
  questions?: AskQuestion[];
  input: Record<string, unknown>;
  inputHash: string;
  toolName: string;
  toolUseId: string | null;
  /** why the entry was closed before its card existed (a cancel / duplicate / exit during the raise): the expire `why` */
  closedWhy?: string;
  /** #outside-text-choice (§2a): this card carried the up-front line; its Allow is Continue when its result taints */
  upfront?: true;
}

/** #outside-text-choice (§2a): the most up-front Allows remembered until one's result taints */
const UPFRONT_ALLOWED_CAP = 64;

const WIRE: Record<SessionRefusalCode, RefusalCode> = {
  claude_version: 'UNSUPPORTED',
  not_subscription_auth: 'UNSUPPORTED',
  spawn_failed: 'UNSUPPORTED',
  claude_binary_changed: 'UNSUPPORTED',
  bad_message: 'BAD_REQUEST',
  session_busy: 'UNSUPPORTED',
  api_billing_refused: 'BILLING_REFUSED',
  claude_binary_unsupported: 'UNSUPPORTED',
  // #net-guard (G-TNT-41, D3): a settings layer turning Claude Code's own sandbox on is its own refusal, not billing
  cc_sandbox_refused: 'UNSUPPORTED',
};

/**
 * #net-guard (G-TNT-41, Addendum 2 ruling): law7Scan's hits split into the API-billing ones (law 7, BILLING_REFUSED) and
 * the `sandbox.enabled` ones (settings-guard.ts), which get their own refusal code. Billing wins when both are present.
 */
function splitScanHits<T extends { key: string }>(hits: readonly T[]): { billing: T[]; sandbox: T[] } {
  return { billing: hits.filter((h) => h.key !== CC_SANDBOX_KEY), sandbox: hits.filter((h) => h.key === CC_SANDBOX_KEY) };
}
const CC_SANDBOX_MESSAGE = "a settings layer this session would read turns on Claude Code's own sandbox (sandbox.enabled), which runs commands unsandboxed under Gnomon";

/** #net-guard: SIGKILL one pid the sweep attributed to this session's spawn (never anything else); gone is fine */
function killPid(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
}

function refused(code: RefusalCode, message: string, data: Record<string, unknown> = {}): RefusedError {
  return new RefusedError(refuse({ code, data }), `#supervisor: ${message}`);
}

/** #backend-adapter: this lane's wire codec (argv, parse, meter, turn / interrupt lines, permission / control / SDK MCP channels). */
const drv: ClaudeCodeAdapter = claudeCodeAdapter;
const sha = (s: string | Buffer): string => `sha256:${createHash('sha256').update(s).digest('hex')}`;

/** The `turn.sent` / client `session.inject` contentHash of a turn's text (the exact bytes written to claude's stdin as the user message text). `gnomon trace` (#gnomon-trace) reuses it to check a transcript prompt against the log. */
export function turnContentHash(text: string): string {
  return sha(text);
}

/**
 * Aegis M1 (TD-2026-10-19-814): create `<userClaudeDir>/projects` (owner-only) when NOTHING is at that path. An
 * existing entry — a dir, or a link the policy then refuses to carve back — is left exactly as found.
 */
export function ensureTranscriptDir(userClaudeDir: string): void {
  ensureClaudeDir(userClaudeDir, CLAUDE_TRANSCRIPTS_REL);
}

/**
 * Aegis H1/M1: pre-create THIS session's `session-env/<uuid>` (0700) before the spawn, so both literal re-denies name
 * real dirs and the session never has to create (or can remove/swap) them. lstat first: a link, or a non-directory, at
 * `session-env` or `session-env/<uuid>` is refused and left alone (the policy then withholds the carve-back, fail
 * closed). Returns the refusal reason, or null.
 */
export function ensureSessionEnvDir(userClaudeDir: string, uuid: string): string | null {
  if (!SESSION_UUID_RE.test(uuid)) return 'malformed session uuid';
  const root = path.join(userClaudeDir, CLAUDE_SESSION_ENV_REL);
  for (const dir of [root, path.join(root, uuid)]) {
    let st: fs.Stats | null = null;
    try {
      st = fs.lstatSync(dir);
    } catch {
      st = null;
    }
    if (st && (st.isSymbolicLink() || !st.isDirectory())) return `${dir} is ${st.isSymbolicLink() ? 'a symlink' : 'not a directory'}`;
    // Aegis L-2: an existing dir must be ours and not group/world-writable, else another user could plant an env file
    // (win32: mode bits mean nothing there; the dir's owner and DACL are read instead, privateToUser)
    const uid = process.getuid?.();
    if (st && uid !== undefined && st.uid !== uid) return `${dir} is owned by uid ${st.uid}, not ${uid}`;
    if (st && !privateToUser(dir, st)) return process.platform === 'win32' ? `${dir} is not private to this user (owner or DACL)` : `${dir} is group- or world-writable (mode ${(st.mode & 0o777).toString(8)})`;
    if (!st) {
      try {
        fs.mkdirSync(dir, { mode: 0o700 });
      } catch (e) {
        return `cannot create ${dir}: ${(e as NodeJS.ErrnoException).code ?? 'error'}`;
      }
    }
  }
  return null;
}

/**
 * Aegis M-B: empty THIS session's `session-env/<uuid>` when the session ends (exited, drained, killed, orphaned), so a
 * leftover CLAUDE_ENV_FILE can never be sourced by a later process that reuses the id (a `--resume` outside Gnomon, or
 * without the carve). Never follows a link: every entry is lstat'd; files and symlinks are unlinked (unlinking a link
 * removes the link, never its target); a real sub-directory is emptied the same way and removed; nothing is traversed
 * through a link. The `<uuid>` dir itself stays (it is literal-denied while a session runs; the next spawn reuses it).
 * Refuses (does nothing) when `session-env` or `session-env/<uuid>` is a link or not a directory. Never throws.
 */
export function emptySessionEnvDir(userClaudeDir: string, uuid: string): { removed: number; refused?: string } {
  if (!SESSION_UUID_RE.test(uuid)) return { removed: 0, refused: 'malformed session uuid' };
  const root = path.join(userClaudeDir, CLAUDE_SESSION_ENV_REL);
  const dir = path.join(root, uuid);
  for (const d of [root, dir]) {
    try {
      const st = fs.lstatSync(d);
      if (st.isSymbolicLink() || !st.isDirectory()) return { removed: 0, refused: `${d} is ${st.isSymbolicLink() ? 'a symlink' : 'not a directory'}` };
    } catch {
      return { removed: 0 }; // nothing to empty
    }
  }
  let removed = 0;
  const empty = (d: string, depth: number): void => {
    let names: string[];
    try {
      names = fs.readdirSync(d);
    } catch {
      return;
    }
    for (const name of names) {
      const p = path.join(d, name);
      let st: fs.Stats;
      try {
        st = fs.lstatSync(p);
      } catch {
        continue;
      }
      try {
        if (st.isDirectory() && !st.isSymbolicLink()) {
          if (depth < 8) empty(p, depth + 1);
          fs.rmdirSync(p);
        } else {
          fs.unlinkSync(p);
        }
        removed++;
      } catch {
        // best effort: a file we cannot remove stays; the next spawn's policy still scopes the carve to the new run
      }
    }
  };
  empty(dir, 0);
  return { removed };
}

function ensureClaudeDir(userClaudeDir: string, rel: string): void {
  const dir = path.join(userClaudeDir, rel);
  try {
    fs.lstatSync(dir);
    return;
  } catch {
    /* absent: create it */
  }
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    /* a race or a read-only home: the policy resolves whatever is there and fails closed on a link */
  }
}

/** Aegis H1: every path a session could use to swap the binary the kernel runs next — write-denied. */
export function binaryDenies(row: ClaudeCodePlatformRow, userHome: string, sourceReal: string, explicit?: string): PolicyPath[] {
  const expand = (p: string): string => (p.startsWith('~/') ? path.join(userHome, p.slice(2)) : p);
  const linkLiteral = (p: string): string => path.join(realpathHost(path.dirname(p)), path.basename(p)); // the link itself, parent resolved
  const out: PolicyPath[] = [
    { path: realpathHost(sourceReal), match: 'literal', class: 'binary' },
    { path: realpathHost(path.dirname(sourceReal)), match: 'subpath', class: 'binary' },
  ];
  for (const c of [...row.knownBinaries.map(expand), ...(explicit ? [explicit] : [])]) {
    if (!path.isAbsolute(c)) continue;
    out.push({ path: linkLiteral(c), match: 'literal', class: 'binary' }, { path: realpathHost(c), match: 'literal', class: 'binary' });
  }
  return out;
}

/**
 * Aegis 824 H2: the carved dirs of one darwin session (exported for the test): per cwd encoding, the transcript
 * `<uuid>.jsonl`, `<uuid>/` and the project `memory/`; then `tasks/<uuid>` and `session-env/<uuid>`.
 */
export function sessionCarvePaths(userClaudeDir: string, uuid: string, cwds: readonly string[]): string[] {
  const projects = path.join(userClaudeDir, CLAUDE_TRANSCRIPTS_REL);
  const encs = [...new Set(cwds.filter((c) => path.isAbsolute(c)).map(claudeProjectEnc))];
  return [
    ...encs.flatMap((e) => [path.join(projects, e, `${uuid}.jsonl`), path.join(projects, e, uuid), path.join(projects, e, CLAUDE_MEMORY_REL)]),
    path.join(userClaudeDir, CLAUDE_TASKS_REL, uuid),
    path.join(userClaudeDir, CLAUDE_SESSION_ENV_REL, uuid),
  ];
}

export class SessionSupervisor {
  readonly #o: SupervisorOptions;
  readonly #sessions = new Map<string, Session>();
  /**
   * 8.2:session-hide (Aegis I-1): hsids between their session.open row and their registration (or refusal), each with
   * the roots it claimed (T-2026-11-29-002: liveRoots counts a starting session's cwd and worktree too). Bounded by the
   * opens in flight; an entry leaves when its open settles.
   */
  readonly #starting = new Map<string, { cwd: string; worktree?: string }>();
  readonly #history: Array<Record<string, unknown>> = [];
  /** #app-link (2d): the per-run memory of the app view's rows (see viewRows) */
  readonly #viewFacts = new LiveViewFacts();
  /** #session-taint: conversation uuids this process wrote a session.tainted row for (a drain → resume inherits it) */
  readonly #taintedUuids = new Set<string>();
  readonly #usedTurnPermits = new Set<string>();
  /** P8-D94: raised, undecided repo-hook cards by repoKey|setHash|hookId (bounded: MAX_PENDING_HOOK_CARDS) */
  readonly #pendingHookCards = new Map<string, string>();
  readonly #platform: string;
  /** the SESSION profile's SIP probe (sessionSipProbe: the CI stub only with a `claudePath` seam (tests pass the fake); never the local lane's floors) */
  readonly #sessionSip: (() => boolean | null) | undefined;
  /** #net-guard: the guard backend's floor check, made once */
  #guardFloor: boolean | undefined;
  /** #net-guard (§2h): failed-guard sessions the resume-with-network card may resume (bounded) */
  readonly #guardFailedSessions = new Map<string, Session>();
  /** Aegis M2: the kernel git verbs, never on win32 (its session profile has no .git / kernel-worktree denies yet) */
  readonly #gitVerbs: GitVerbs | undefined;
  readonly #workCheck: WorkCheckVerb | undefined;
  /** #repo-room: the room tools; like the other kernel verbs, never on win32 */
  readonly #roomVerbs: KernelVerbSet | undefined;
  readonly #netRun: NetRunVerb | undefined;
  /** #file-marks (8.2.4 D5): the live marks on what tainted sessions wrote, and the read checks */
  readonly #marks: MarkWatch;
  /** #git-sweep (§4a): per tainted session, the baseline (root → path → hash) and the sweep chain; kept across a guarded respawn */
  readonly #sweeps = new Map<string, { base: Map<string, Map<string, string | null>>; mem: Map<string, Map<string, string | null>>; ready: Promise<void>; chain: Promise<void> }>();
  readonly #identity: SessionIdentity | null;
  readonly #sessionPath: string | null;
  /** Aegis M: the in-home node dir on the session PATH is write-denied in every session profile */
  readonly #pathDenies: PolicyPath[];
  readonly #local: LocalLane;
  /** slice C6'a2-2: whether a Claude binary runs a plugin skill typed into a turn (cached by its sha256) */
  readonly #slash: SlashSkillsProbe;
  /** §2.4 rule 11: set once a drain begins; session.open and session.send are refused ENGINE{draining} from then on */
  #drain: Promise<DrainReport> | null = null;
  /** §2.4 rule 11 (B2): hsids this kernel resumed after an upgrade */
  readonly #resumed = new Set<string>();
  /**
   * T-2026-11-28-007: hsids claimed by a resume, from its already-resumed check until it settles. #starting and #resumed
   * are set only later (spawn), so a second resume of the same hsid would pass the check and share #starting.
   */
  readonly #resuming = new Set<string>();
  /** Claude opens past the draining check and not yet settled: the drain waits for them before it collects sessions */
  #opening = 0;
  /** woken at every turn boundary (a result line), session exit and settled open */
  readonly #boundaryWaiters = new Set<() => void>();

  /**
   * The per-turn guidance for an hsid, late-bound: table talk (TD-2026-10-20-294) and the Desk (TD-2026-10-20-812)
   * composed into ONE block by desk-guidance.ts composeGuidance (trace-cli extrasAgree admits exactly one extra block).
   */
  #turnGuidance: (hsid: string) => string | null = () => null;

  /** Wire the composite per-turn guidance source (the daemon builds VoiceControl and the offer router after the supervisor). */
  setTurnGuidance(f: (hsid: string) => string | null): void {
    this.#turnGuidance = f;
  }

  /** The voice-only form (table talk before the Desk): the same single-block source. */
  setVoiceGuidance(f: (hsid: string) => string | null): void {
    this.setTurnGuidance(f);
  }

  constructor(o: SupervisorOptions) {
    this.#o = o;
    this.#platform = o.platform ?? process.platform;
    this.#sessionSip = sessionSipProbe(o);
    this.#gitVerbs = this.#platform === 'win32' ? undefined : o.gitVerbs;
    this.#workCheck = this.#platform === 'win32' ? undefined : o.workCheck;
    this.#roomVerbs = this.#platform === 'win32' ? undefined : o.roomVerbs;
    // #net-run-verb (§2f): gnomon_run, served only to guarded spawns (darwin: the only guard backend)
    this.#netRun = this.#platform === 'darwin' ? new NetRunVerb({ log: o.log, ...(o.broker ? { broker: o.broker } : {}), children: o.children, ...(o.logger ? { logger: o.logger as never } : {}), ...(o.netRunExec ? { exec: o.netRunExec } : {}), marksFor: (cwd, command) => this.#markedOperands(cwd, command), sweep: { source: () => (o.netGuard?.procSource !== undefined ? o.netGuard.procSource : prebuiltProcSource({ roots: () => this.liveRoots() })), ...(o.netGuard?.orphanKills !== undefined ? { orphanKills: o.netGuard.orphanKills } : {}) } }) : undefined;
    this.#marks = new MarkWatch({ ...(o.markRows ? { rows: o.markRows } : {}), ...(o.markAnchorBlob ? { anchorBlob: o.markAnchorBlob } : {}), onRetire: (r) => void this.#markLog('file.mark.retired', { repo: r.repo, path: r.path, postHash: r.postHash, why: r.why }) });
    // the session identity is resolved ONCE, at daemon start, from the OS (runner/env.ts), never from the daemon's env
    this.#identity = (o.identity ?? sessionIdentity)();
    // TD-2026-10-21-077: the session PATH, once: config, else the per-platform default (the running node's dir, an OS fact)
    // TD-2026-10-21-077/-162: the session PATH (config, else the default headed by the node dir's realpath), then every
    // user-writable dir on it is write-denied in every session profile (planSessionPath); win32 keeps the allowlist
    const nodeDir = sessionNodeDir(o.nodeExecPath ?? childNodePath());
    const joined = sessionPathFor(o.sessionPath, { ...(nodeDir ? { nodeDir } : {}), home: this.#userHome() });
    if (joined === null || process.platform === 'win32') {
      this.#sessionPath = joined;
      this.#pathDenies = [];
    } else {
      const plan = planSessionPath(joined.split(':'), { home: this.#userHome() });
      this.#sessionPath = plan.dirs.join(':');
      this.#pathDenies = plan.denies.map((p) => ({ path: realpathHost(p), match: 'subpath', class: 'persistence' }));
    }
    // Aegis ruling 3: one row at daemon start when the OS identity is incomplete (names only, no error text)
    const missing = missingIdentity(this.#identity);
    if (missing.length) void Promise.resolve().then(() => o.log('session.sandbox', { phase: 'identity', missing })).catch(() => undefined);
    this.#slash = new SlashSkillsProbe({ home: o.home, ...(o.slashProbe ? { run: o.slashProbe } : {}) });
    this.#local = new LocalLane({
      log: o.log, children: o.children, fuse: o.fuse, ...(o.broker ? { broker: o.broker } : {}), ...(this.#gitVerbs ? { gitVerbs: this.#gitVerbs } : {}), ...(this.#roomVerbs ? { roomVerbs: this.#roomVerbs } : {}), ...(o.room ? { room: o.room } : {}), ...(o.runMode ? { runMode: o.runMode } : {}), home: o.home, ...(o.userHome ? { userHome: o.userHome } : {}), identity: this.#identity, sessionPath: this.#sessionPath, pathDenies: this.#pathDenies,
      kernelPrincipal: o.kernelPrincipal, sock: o.sock, ...(o.env ? { env: o.env } : {}), ...(o.endpointPort ? { endpointPort: o.endpointPort } : {}),
      ...(o.linkedFolders ? { linkedFolders: o.linkedFolders } : {}), platform: this.#platform, ...(o.macosMajor ? { macosMajor: o.macosMajor } : {}),
      ...(o.sipEnabled ? { sipEnabled: o.sipEnabled } : {}), ...(o.local ? { config: o.local } : {}), ...(o.localProbeFetch ? { probeFetch: o.localProbeFetch } : {}),
      ...(o.localMcp ? { localMcp: o.localMcp } : {}), ...(o.mcpDenyWrite ? { mcpDenyWrite: o.mcpDenyWrite } : {}),
      ...(o.localMcpCache ? { mcpCache: o.localMcpCache } : {}), ...(o.localMcpTrust ? { mcpTrust: o.localMcpTrust } : {}), ...(o.localResultPolicy ? { resultPolicy: o.localResultPolicy } : {}), ...(o.localRulePasses ? { rulePasses: o.localRulePasses } : {}), ...(o.localMcpEnabled ? { mcpEnabled: o.localMcpEnabled } : {}),
      // slice C5'a2 (^local-tool-grant): brokered tool rules from the same RuleBook
      ...(o.alwaysRule ? { alwaysRule: o.alwaysRule } : {}),
    });
  }

  /** Aegis L2: the user home is the OS one (passwd), never $HOME; the userHome seam still wins (tests, the daemon's own) */
  /**
   * Aegis M-B: empty a session's `session-env/<uuid>` (see emptySessionEnvDir). Public for the daemon's orphan sweep,
   * which ends sessions a crashed kernel left behind. Logged; never throws.
   */
  async emptySessionEnvFor(hsid: string | null, uuid: string): Promise<void> {
    await this.#emptySessionEnv(hsid, uuid);
  }

  /**
   * Aegis 824 H2 (the kernel part): the darwin session's carve-backs (its transcript `<uuid>.jsonl` and `<uuid>/`, the
   * project memory dir, `tasks/<uuid>` and `session-env/<uuid>`), under every cwd encoding the spawn carved. The
   * profile denies link creation there (v15); this catches what got in anyway, so a later `claude --resume` outside
   * Gnomon cannot write through a planted link. Symlinks are removed; multi-linked regular files are reported, never
   * removed. Records session.anomaly{why:'carve-link', removed, multiLinked} (counts) and logs the paths. Never throws.
   */
  async #scrubCarves(s: Session): Promise<void> {
    if (this.#platform !== 'darwin' || !SESSION_UUID_RE.test(s.uuid)) return;
    const row = claudeCodePlatform(this.#platform);
    if (!row) return;
    const claudeDir = path.join(this.#userHome(), row.userClaudeDir);
    const paths = sessionCarvePaths(claudeDir, s.uuid, [s.cwd, realLoose(s.cwd)]);
    let r: ReturnType<typeof scrubCarvedLinks>;
    try {
      r = scrubCarvedLinks(paths);
    } catch (err) {
      this.#o.logger?.component('#session-sbpl').warn('carve link scrub threw', { hsid: s.hsid, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    if (!r.removed.length && !r.multiLinked.length && !r.errors.length) return;
    this.#o.logger?.component('#session-sbpl').warn('carve link scrub', { hsid: s.hsid, removed: r.removed, multiLinked: r.multiLinked, errors: r.errors });
    if (r.removed.length || r.multiLinked.length) await this.#o.log('session.anomaly', { hsid: s.hsid, why: CARVE_LINK_WHY, removed: r.removed.length, multiLinked: r.multiLinked.length }, { session: s.hsid }).catch(() => undefined);
  }

  async #emptySessionEnv(hsid: string | null, uuid: string): Promise<void> {
    const row = claudeCodePlatform(this.#platform);
    if (!row) return;
    const r = emptySessionEnvDir(path.join(this.#userHome(), row.userClaudeDir), uuid);
    if (r.removed > 0 || r.refused) await this.#o.log('session.sandbox', { hsid, phase: 'session-env-emptied', uuid, removed: r.removed, ...(r.refused ? { refused: r.refused } : {}) }, hsid ? { session: hsid } : {}).catch(() => undefined);
    if (this.#platform === 'win32' && SESSION_UUID_RE.test(uuid)) {
      // W5: the dir's own-SID allow-write-keep (platform/win32/session-sandbox.ts) ends with the session
      try {
        releaseSessionGrants([path.join(this.#userHome(), row.userClaudeDir, CLAUDE_SESSION_ENV_REL, uuid)]);
      } catch (err) {
        await this.#o.log('session.sandbox', { hsid, phase: 'session-env-grant-kept', uuid, error: err instanceof Error ? err.message : String(err) }, hsid ? { session: hsid } : {}).catch(() => undefined);
      }
    }
  }

  /** W5: undo this session's win32 labels and grants (platform/win32/session-sandbox.ts releaseSession); logged, never throws. */
  #releaseWin32(hsid: string): void {
    try {
      releaseSession(sessionSidFor(hsid));
    } catch (err) {
      void this.#o.log('session.sandbox', { hsid, phase: 'release-failed', error: err instanceof Error ? err.message : String(err) }, { session: hsid }).catch(() => undefined);
    }
  }

  #userHome(): string {
    return this.#o.userHome ?? this.#identity?.home ?? os.homedir();
  }

  #principalFor(hsid: string): string {
    const ns = this.#o.kernelPrincipal.replace(/\/kernel$/, '');
    return `${ns}/s-${hsidShort(hsid)}`;
  }

  async #refuse(hsid: string | null, code: SessionRefusalCode, message: string, data: Record<string, unknown> = {}): Promise<never> {
    await this.#o.log('session.refused', { hsid, code, ...data }, hsid ? { session: hsid } : {}).catch(() => undefined);
    throw refused(WIRE[code], message, { session: code, ...data });
  }

  /** Aegis (M1.7): claude never starts without a live, law-7-scanned claude-code session.spawn permit for this hsid. */
  assertClaudePermit(permit: PermitV1, hsid: string): void {
    const live = this.#o.fuse.permit(permit.permitId);
    if (live !== permit && JSON.stringify(live) !== JSON.stringify(permit)) throw refused('PERMIT_REQUIRED', 'the permit is not one the fuse granted', {});
    if (permit.kind !== 'session.spawn' || permit.backend !== 'claude-code' || permit.hsid !== hsid) {
      throw refused('PERMIT_REQUIRED', 'claude runs only under a claude-code session.spawn permit for this session (S8)', { kind: permit.kind, backend: permit.backend });
    }
    if (Date.parse(permit.expiresAt) <= Date.now()) throw refused('PERMIT_REQUIRED', 'the spawn permit expired', {});
  }

  #watchHashOf(inp: Law7Input): string {
    const roots = [inp.cwd, ...(inp.worktree ? [inp.worktree] : [])];
    const l = layersHash({ cwd: inp.cwd, ...(inp.worktree ? { worktree: inp.worktree } : {}), userClaudeDir: inp.userClaudeDir, managedPaths: managedFiles(inp.row), excludeClaudeJson: true });
    const cj = claudeJsonProjection(inp.userClaudeJson, roots.flatMap((r) => [path.resolve(r), realLoose(r)]));
    return `${l}|${cj}`;
  }

  async open(req: OpenRequest): Promise<{ hsid: string; principalId: string; backend: 'claude-code' | 'local'; state: string; binaryPin?: string; model?: string }> {
    this.#refuseIfDraining('session.open');
    this.#opening++;
    try {
      return await this.#open(req);
    } finally {
      this.#opening--;
      this.#wake();
    }
  }

  /**
   * Loops step 8 (docs/specs/gnomon-loops.md §3.4, §3.6): the ONE unattended open, and only through here. A trusted
   * loop run's judge/summarize step opens a local session (origin 'loop') with the run reference the runner got from
   * the registry; LocalLane.openLoop refuses anything else (FORBIDDEN) and never falls back to Claude. open() keeps
   * its blanket refusal of every other unattended open (law 5).
   */
  async openLoop(ref: LoopRunRef, req: LoopOpenRequest): Promise<LoopSessionHandle> {
    this.#refuseIfDraining('session.open');
    this.#opening++;
    try {
      return await this.#local.openLoop(ref, req);
    } finally {
      this.#opening--;
      this.#wake();
    }
  }

  /** Is this a loop session (origin 'loop', LL5)? */
  /** Step 10: every loop session of a run has exited (LocalLane.loopSessionsSettled). */
  loopSessionsSettled(runId: string): Promise<void> {
    return this.#local.loopSessionsSettled(runId);
  }

  isLoopSession(hsid: unknown): boolean {
    return this.#local.isLoopSession(hsid);
  }

  async #open(req: OpenRequest): Promise<{ hsid: string; principalId: string; backend: 'claude-code' | 'local'; state: string; binaryPin?: string; model?: string }> {
    // law 5: no unattended or non-human open here; a loop step's unattended local session is openLoop() alone
    if (req.principalClass !== 'human' || req.attended !== true) {
      throw refused('FORBIDDEN', 'M1.7 slice 1 opens attended, human-started sessions only (agent/session/unattended opens wait for the broker decision, law 5)', { principalClass: req.principalClass });
    }
    this.#refuseIfDraining('session.open');
    // an explicit backend pins the route: claude-code never spawns gnomon-local (model local + claude-code ⇒ BAD_REQUEST in the lane)
    if (req.backend === 'local' || req.model === 'local' || (req.model === 'any' && req.backend !== 'claude-code')) {
      // §13.3: local ⇒ capable local or a fallback card; any ⇒ local if capable, else (null) Claude below
      const local = await this.#local.open(req, (r) => this.open(r));
      if (local) return local;
    }
    if (typeof req.cwd !== 'string' || !path.isAbsolute(req.cwd) || !fs.existsSync(req.cwd) || !fs.statSync(req.cwd).isDirectory()) {
      throw refused('BAD_REQUEST', 'cwd must be an existing absolute directory', { reason: 'bad-params' });
    }
    // model picker (Aegis): a Claude model is an allow-listed alias or a strict id; refused before any row or spawn
    if (req.model !== undefined && req.model !== 'claude' && req.model !== 'any') {
      const why = claudeModelProblem(req.model);
      if (why !== null) throw refused('BAD_REQUEST', `session.open: ${why}`, { reason: 'bad-params', field: 'model' });
    }
    return this.#spawnClaude(req);
  }

  /**
   * §2.4 rule 11 (TD-2026-10-19-908; T-2026-10-19-014 B2): respawn a drained session with `--resume <uuid>`
   * through the ordinary spawn path, same hsid and uuid. Everything re-runs as for any spawn: the sandboxed
   * preflight (version, auth), law 7, the binary pin, layersHash and gitHash — which must EQUAL the drained
   * session's (a change refuses `layers-changed` / `git-changed`) — and the permit, which is re-attributed by
   * the fuse (permit.reattributed citing the drained row), never minted. Any failure leaves the session
   * stopped with its session.refused{code, resume} row. Nothing is sent to the child: a clean session is idle
   * until the human sends; an interrupted one also gets the INTERRUPTED_NOTE row and is never continued.
   * Cached unlocks and voice arms belong to the old process: this kernel's broker starts with none.
   */
  async resume(r: ResumeInput): Promise<{ hsid: string; principalId: string; backend: 'claude-code' | 'local'; state: string; binaryPin?: string }> {
    this.#refuseIfDraining('session.open');
    if (this.#sessions.has(r.hsid) || this.#resumed.has(r.hsid) || this.#resuming.has(r.hsid)) throw refused('BAD_REQUEST', `session ${r.hsid} is already resumed`, { reason: 'bad-params' });
    // T-2026-11-28-007: claimed at the check, in the same tick, and held until this resume settles
    this.#resuming.add(r.hsid);
    try {
      return await this.#resumeClaimed(r);
    } catch (err) {
      // #repo-room: a refused resume releases the leases the drain kept
      await this.#o.room?.resumeRefused(r.hsid);
      throw err;
    } finally {
      this.#resuming.delete(r.hsid);
    }
  }

  async #resumeClaimed(r: ResumeInput): Promise<{ hsid: string; principalId: string; backend: 'claude-code' | 'local'; state: string; binaryPin?: string }> {
    if (typeof r.cwd !== 'string' || !path.isAbsolute(r.cwd) || !fs.existsSync(r.cwd) || !fs.statSync(r.cwd).isDirectory()) {
      return this.#refuse(r.hsid, 'spawn_failed', 'the drained session\'s cwd is gone', { resume: 'cwd-gone' });
    }
    // Aegis L4: the class is carried from the session.open row; open() admits human-started sessions only, so must a resume
    if (r.principalClass !== 'human') return this.#refuse(r.hsid, 'spawn_failed', 'only a human-started session is resumed', { resume: 'not-human', principalClass: r.principalClass });
    this.#opening++;
    try {
      return await this.#spawnClaude({ principal: r.principal, principalClass: r.principalClass, attended: true, cwd: r.cwd, ...(r.worktree ? { worktree: r.worktree } : {}), ...(r.model ? { model: r.model } : {}) }, r);
    } finally {
      this.#opening--;
      this.#wake();
    }
  }

  /**
   * #mod-mcp-relay (T-2026-11-29-002): every registered AND starting session's roots (cwd, worktree), deduped, after
   * `own`. A session still in #starting has its roots recorded when its hsid is claimed, so it is never missed.
   */
  liveRoots(own: readonly string[] = []): string[] {
    return liveSessionRoots([...this.#sessions.values(), ...this.#starting.values()], own);
  }

  /** Whether `hsid` is a session this kernel resumed after an upgrade (the `session.resume` hello feature gates it). */
  resumed(hsid: string): boolean {
    return this.#resumed.has(hsid);
  }

  /**
   * 8.2:session-hide (Aegis I-1): an hsid is `starting` from before its session.open is logged until it is registered
   * (#sessions.set) or refused, so an open or a resume in preflight is never taken for an ended session.
   */
  async #spawnClaude(req: OpenRequest, r?: ResumeInput, g?: GuardSpawn): Promise<{ hsid: string; principalId: string; backend: 'claude-code' | 'local'; state: string; binaryPin?: string; model?: string }> {
    const hsid = r?.hsid ?? mintHsid();
    this.#starting.set(hsid, { cwd: req.cwd, ...(req.worktree ? { worktree: req.worktree } : {}) });
    try {
      return await this.#spawnClaudeAt(hsid, req, r, g);
    } finally {
      this.#starting.delete(hsid);
    }
  }

  async #spawnClaudeAt(hsid: string, req: OpenRequest, r?: ResumeInput, g?: GuardSpawn): Promise<{ hsid: string; principalId: string; backend: 'claude-code' | 'local'; state: string; binaryPin?: string; model?: string }> {
    // Aegis N5: a resumed hsid closed earlier in this process (drain → resume) gets its kernel verbs back
    if (r) this.#gitVerbs?.openSession(hsid);
    const principalId = this.#principalFor(hsid);
    const uuid = r?.uuid ?? randomUUID();
    const userHome = this.#userHome();
    // 8.2:session-panel (K1): the branch its folder is on at spawn (read from the same git dir gitHash reads); left out when none
    // Aegis I-1: only a validated folder, bounded reads, and any error is no branch (never a failed open)
    const folder = branchFolder(req);
    const branch = folder ? gitBranch(folder) : null;
    // #net-guard: a respawn of a live hsid (guarded, or the open-profile resume after a failed guard) is not a new open
    if (!g) await this.#o.log('session.open', { hsid, principalId, by: req.principal, cwd: req.cwd, worktree: req.worktree ?? null, ...(branch ? { branch } : {}), backend: 'claude-code', model: req.model ?? 'claude', attended: true, uuid, principalClass: req.principalClass, ...(req.runMode ? { runMode: req.runMode } : {}), ...(req.resetFrom ? { resetFrom: { hsid: req.resetFrom.hsid, via: req.resetFrom.via } } : {}), ...(r ? { resume: { drainedEventId: r.drainedEventId, outcome: r.outcome } } : {}) }, { session: hsid });
    const row = claudeCodePlatform(this.#platform);
    if (!row) return this.#refuse(hsid, 'spawn_failed', `no Claude Code platform row for ${this.#platform}`);
    const dir = path.join(this.#o.home, 'sessions', hsidShort(hsid));
    // reviewer 9: the child's HOME IS the user home whose layers were scanned
    const { env, envKeys } = buildSessionEnv({ from: { ...(this.#o.env?.() ?? process.env), HOME: userHome }, hsid, sock: this.#o.sock, sessionKeyPath: path.join(dir, 'session.key'), identity: this.#identity, path: this.#sessionPath, ...(this.#platform === 'win32' ? { tempDir: win32SessionTempDir(hsid) } : {}), ...(repoContextFor(this.#o.hooksMode ?? DEFAULT_SESSION_HOOKS) ? { inject: REPO_CONTEXT_ENV } : {}) });
    // Aegis round 2 (H, M1, M2, M6): a darwin Claude session gets a Gnomon-made 0700 TMPDIR of its own and a Gnomon-made
    // tool cache per repo (never the human's ~/.npm, ~/.cache…), and Claude Code's non-essential traffic is off. The OS
    // TMPDIR is kept for the screen-socket deny (osTmp).
    const osTmp = env.TMPDIR;
    // Aegis round 3 M: the base is the per-user DARWIN_USER_TEMP_DIR the identity resolved (never os.tmpdir()'s /tmp fallback)
    const scratch = this.#platform === 'darwin' ? sessionScratchDirs(hsid, repoKeyOf([req.cwd, ...(req.worktree ? [req.worktree] : [])]), this.#o.scratchBase ?? this.#identity?.tmpdir ?? os.tmpdir(), scratchOwnershipFile(path.join(this.#o.home, 'scratch-owned.json'))) : null;
    if (scratch) {
      env.TMPDIR = scratch.tmp;
      for (const [k, sub] of Object.entries(SESSION_CACHE_ENV)) env[k] = path.join(scratch.cache, sub);
    }
    if (this.#platform !== 'win32') env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
    // #net-guard (§2b): a session tainted AT SPAWN (loop-origin, inherited) spawns guarded directly; a respawn carries
    // its session's taint (never re-marked inherited: the hsid is the same) and is guarded unless it is the open resume
    const seamLoop = g ? undefined : this.#o.loopOriginFor?.({ cwd: req.cwd });
    const inherited = !!r && !g && this.#inheritsTaint(uuid);
    // #file-marks (§4b, F12): a live mark on the staged context (CLAUDE*.md, .claude/**, the cwd's Claude memory dir)
    // makes the session spawn guarded and tainted inherited-file (a spawn cause: no prompt; the open shows the banner)
    const spawnRoots = [req.cwd, ...(req.worktree ? [req.worktree] : [])];
    const ctxHits = g ? [] : this.#spawnContextHits(spawnRoots, req.cwd, userHome);
    // §4b auto-recovery: a live tainted checkpoint or handoff write in this repo ⇒ the Paradigm server skips recovery
    const recoveryOff = !g && this.#recoveryLive(ruleRepoKeyOf(spawnRoots));
    const wantGuard = this.#guardAvailable() && (g ? g.open !== true : !!seamLoop || inherited || ctxHits.length > 0);
    let proxy: SessionEgressProxy | null = null;
    const refusedHosts: string[] = [];
    let permit: PermitV1 | null = null;
    let child: ChildProcess | null = null;
    let tracked = false;
    let live: Session | null = null;
    let trace: TraceStream | null = null;
    let traceRefused: string | null = null;
    try {
      const bin = resolveClaudeBinary({ ...(this.#o.claudePath ? { explicit: this.#o.claudePath } : {}), row, home: userHome });
      const priv = await prepareClaude(this.#o.home, bin.real, { allowScripts: this.#o.allowScripts === true }).catch(async (e: unknown) => {
        if (!(e instanceof PreflightRefusal) || e.code !== 'claude_binary_changed' || !this.#o.onClaudeBinaryChanged) throw e;
        const found = typeof e.data.found === 'string' ? e.data.found : null;
        const r = await this.#o.onClaudeBinaryChanged(bin.real, found).catch(() => ({ cardId: null }) as { cardId: string | null; next?: string });
        const message = r.next ? `the claude binary differs from the pinned sha256 — ${r.next}` : e.message.replace(/^#session-runner: /, '');
        throw new PreflightRefusal(e.code, message, { ...e.data, ...(r.cardId ? { cardId: r.cardId } : {}), ...(r.next ? { next: r.next } : {}) });
      });
      const userClaudeDir = path.join(userHome, row.userClaudeDir);
      const userClaudeJson = defaultClaudeJson(userClaudeDir);
      const managed = managedFiles(row);
      const generated = verifiedGenerated(req.cwd, { home: this.#o.home });
      // P8-D97: the repo's context is staged BEFORE the policy (F3: its import targets are write-denied); the repo's CLAUDE.md dirs and a kernel-staged plugin of its skills/agents/commands (hooks stripped)
      let repoCtx: RepoContext | null = null;
      if (repoContextFor(this.#o.hooksMode ?? DEFAULT_SESSION_HOOKS)) {
        repoCtx = buildRepoContext({ cwd: req.cwd, userHome, outDir: path.join(dir, 'context') });
        await this.#o.log('gate-class.detected', repoContextRow(hsid, repoCtx, repoSettingsInfo([req.cwd, ...(req.worktree ? [req.worktree] : [])])), { session: hsid });
      }
      // Aegis M1 (TD-2026-10-19-814): the transcript dir exists BEFORE the spawn, so the profile's literal re-deny of it
      // names a real dir (the session can then neither remove, rename nor replace it). Never over an existing entry:
      // a link there is the policy's fail-closed case, not ours to repair.
      ensureTranscriptDir(userClaudeDir);
      const sessionEnvPrep = ensureSessionEnvDir(userClaudeDir, uuid);
      // T-2026-10-21-013 (darwin, profile v13): the transcript carve is THIS spawn's uuid (a fork's N) under the cwd's
      // projects/<enc> only; its dirs are made here (lstat-checked), and a refusal withholds the whole carve
      const transcriptCwds = [...new Set([req.cwd, realLoose(req.cwd)])];
      const transcriptPrep = this.#platform === 'darwin' ? ensureTranscriptScope(userClaudeDir, uuid, transcriptCwds) : null;
      const policyInput: Parameters<typeof buildSessionPolicy>[0] = {
        home: this.#o.home,
        cwd: req.cwd,
        ...(req.worktree ? { worktree: req.worktree } : {}),
        userClaudeDir,
        userClaudeJson,
        userHome,
        managedSettingsPaths: managed,
        linkedFolders: this.#o.linkedFolders?.() ?? [],
        endpointPort: this.#o.endpointPort?.() ?? null,
        extraDenyWrite: [...binaryDenies(row, userHome, bin.real, this.#o.claudePath), ...this.#pathDenies, ...(this.#o.mcpDenyWrite?.({ cwd: req.cwd, ...(req.worktree ? { worktree: req.worktree } : {}) }) ?? [])],
        // round 3 (Aegis H1): a Claude session can no more swap the local runner's node or source than a local one
        ...((r) => (r ? { localRunner: { node: r.node, dir: r.dir } } : {}))(this.#local.config()?.runner),
        // T-2026-10-18-010: the home is read-denied; only this session's dir and the private copy it execs are readable
        homeReadable: [{ path: dir, match: 'subpath' }, { path: priv.exec, match: 'literal' }],
        // #git-verbs: kernel worktrees under the roots (darwin; the win32 backend has no regex deny yet)
        ...(this.#gitVerbs && this.#platform === 'darwin' ? { kernelWorktrees: true } : {}),
        ...((m) => ({ memoryDirs: m.chain, memorySubtree: m.top }))(memoryChainOf(req.cwd, userHome)), // P8-D97 (M1, R1): no session plants steering a later one loads
        memoryImports: repoCtx?.importTargets ?? [], // P8-D97 (F3)
        claudeTranscripts: transcriptPrep === null, // TD-2026-10-19-814 item 1: Claude Code saves transcripts under ~/.claude/projects (--resume)
        ...(this.#platform === 'darwin' ? { claudeTranscriptScope: { uuid, cwds: transcriptCwds } } : {}), // T-2026-10-21-013
        ...claudeTasksInput(this.#platform, userClaudeDir, uuid, (reason) => this.#o.log('session.sandbox', { hsid, phase: 'tasks-withheld', reason }, { session: hsid })), // v14 (p-tasks-writes): only THIS spawn's ~/.claude/tasks/<uuid> (TaskCreate/TaskUpdate/TaskList)
        claudeSessionEnv: uuid, // Aegis H1: only THIS session's ~/.claude/session-env/<uuid> (Claude Code mkdirs it before any command hook)
        // T-2026-10-23-004: deny-by-default writes — the session's own TMPDIR (its per-user /private/var/folders dir) is writable
        ...(this.#platform !== 'win32' && env.TMPDIR ? { tmpdir: env.TMPDIR } : {}),
        ...(scratch ? { sessionCache: scratch.cache } : {}),
        // Aegis round 3 M: only this session's subtree of /private/tmp/claude-<uid> (its parents made here, never by the session)
        ...((): { claudeTmp?: { uid: number; uuid: string; cwds: string[] } } => {
          const uid = process.getuid?.();
          if (this.#platform !== 'darwin' || uid === undefined) return {};
          const cwds = [...new Set([req.cwd, realLoose(req.cwd)])];
          return claudeTmpDirs(uid, uuid, cwds) ? { claudeTmp: { uid, uuid, cwds } } : {};
        })(),
        // TEST RIG ONLY (allowScripts; the daemon never sets it): the fake claude writes its trace one level above its bin dir
        ...(this.#o.allowScripts && this.#o.claudePath ? { testWriteAllow: [path.dirname(path.dirname(this.#o.claudePath))] } : {}),
      };
      const policy: SessionPolicy = buildSessionPolicy(policyInput);
      // fail closed, reported: no transcript carve-back means this session cannot be resumed
      const transcriptsWithheld = transcriptPrep ?? policy.allowWriteRefused;
      if (transcriptsWithheld) await this.#o.log('session.sandbox', { hsid, phase: 'transcripts-withheld', reason: transcriptsWithheld }, { session: hsid });
      // fail closed, reported: no session-env carve-back means Claude Code's command hooks cannot run in this session
      if (policy.sessionEnvRefused || sessionEnvPrep) await this.#o.log('session.sandbox', { hsid, phase: 'session-env-withheld', reason: policy.sessionEnvRefused ?? sessionEnvPrep }, { session: hsid });
      if (r && transcriptsWithheld) throw new PreflightRefusal('spawn_failed', 'a resume needs its transcript dir writable', { resume: 'transcripts-withheld' });
      const parse = (rel: string): Record<string, unknown> => {
        const b = generated?.get(rel);
        if (!b) return {};
        try {
          return JSON.parse(b.toString('utf8')) as Record<string, unknown>;
        } catch {
          return {};
        }
      };
      const hooksJson = parse('.gnomon/generated/hooks.json');
      const mcpJson = parse('.gnomon/generated/.mcp.json');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const policyPath = path.join(dir, 'policy.json');
      const mcpConfigPath = path.join(dir, 'mcp.json');
      const hooksMode = this.#o.hooksMode ?? DEFAULT_SESSION_HOOKS;
      // P8-D94: in `audited` mode only the repo hooks the human approved reach Claude, through policy.json
      const approved = hooksMode === 'audited' ? await this.#auditRepoHooks(hsid, req, repoCtx ? repoContextLines(repoCtx) : []) : [];
      const hooks = approved.length ? mergeHooks(hooksJson.hooks, hooksBlock(approved)) : hooksJson.hooks;
      // Aegis round 2 H: the session cache vars also ride the settings env block Claude Code applies to every tool process,
      // so a tool sees them even where Claude Code does not pass its own env through (belt and braces; p10m-write-allow)
      const perms0 = claudePermissions(policy, this.#platform);
      // F3 (Aegis gate E), a guard: a rule with no glob whose path is a directory on disk now is not handed to Claude
      // Code (it would deny everything inside, alone); what was dropped rides the session.sandbox row below
      const mirror = dropDirectoryRules(perms0.permissions.deny);
      const perms = { ...perms0, permissions: { ...perms0.permissions, deny: mirror.deny } };
      const cacheEnv = scratch ? Object.fromEntries(Object.keys(SESSION_CACHE_ENV).map((k) => [k, env[k]!])) : {};
      const distroServers = (mcpJson.mcpServers as Record<string, unknown> | undefined) ?? {}; // verified generated (kernel output)
      const desk0 = this.#o.deskMcp ? this.#o.deskMcp(distroServers, { hsid, cwd: req.cwd, ...(req.worktree ? { worktree: req.worktree } : {}) }) : distroServers;
      // #session-reset (§4d): a reset session's first-party Paradigm server never recovers the tainted session's state
      const desk1 = req.resetFrom || recoveryOff ? withAutoRecoveryOff(desk0, FIRST_PARTY_PARADIGM_NAME) : desk0;
      // #net-guard (§2c step 6, D8): a guarded (or open-resumed tainted) session's Paradigm server stamps what it writes
      const desk = wantGuard || g?.open === true ? withProvenance(desk1, FIRST_PARTY_PARADIGM_NAME) : desk1;
      // #kernel-mcp: the kernel's own SDK server, last, so no distro or mod server can take its name. It also serves
      // gnomon_checkpoint (#reset-checkpoint); the daemon always builds the git verbs and the check verb
      // #net-run-verb (§2f): a guarded spawn's kernel server also serves gnomon_run (the tool list is fixed at spawn)
      const withKernel = this.#gitVerbs || this.#workCheck || this.#roomVerbs || (wantGuard && this.#netRun) ? { ...desk, [KERNEL_MCP_SERVER]: { ...KERNEL_MCP_ENTRY } } : desk;
      // #mod-tool-bridge: the bridge's SDK entry, AFTER the desk merge and last, so no repo, distro or mod server can
      // take the name; only when the list rule yields a tool NOW (never in production before P5). This is the Claude
      // Code spawn path: a local session never comes here. The entry is the constant: no env, no path, no token.
      let bridged = false;
      try {
        bridged = (this.#o.modBridge?.tools().length ?? 0) > 0;
      } catch {
        bridged = false; // an unreadable list never adds a server
      }
      const mcpServers = bridged ? { ...withKernel, [MOD_BRIDGE_SERVER]: { ...MOD_BRIDGE_ENTRY } } : withKernel;
      fs.writeFileSync(mcpConfigPath, `${JSON.stringify({ mcpServers }, null, 2)}\n`, { mode: 0o600 });
      // Aegis 8.2.4 B1 (a): a spawn that is tainted (a guarded respawn, the open resume, or a spawn-time cause) asks
      // for Bash, WebFetch and every non-kernel MCP server, so the human's user-layer allow rules can't skip the
      // can_use_tool the hold, the clamp and the per-call MCP card read (p-ask-beats-allow: ask from --settings wins)
      const taintedSpawn = !!g || !!seamLoop || inherited || ctxHits.length > 0;
      const ask = taintedSpawn ? [...new Set([...perms.permissions.ask, ...taintedAskRules(mcpServers, [KERNEL_MCP_SERVER])])].sort() : perms.permissions.ask;
      fs.writeFileSync(policyPath, `${JSON.stringify({ ...perms, permissions: { ...perms.permissions, ask }, env: { ...perms.env, ...cacheEnv }, ...(repoCtx ? REPO_CONTEXT_SETTINGS : {}), ...(hooks ? { hooks } : {}) }, null, 2)}\n`, { mode: 0o600 });
      // B1 (c): an untainted spawn whose human auto-allows one of its MCP servers (user layer) is interrupted at its
      // first intake while the choice is pending: an auto-allowed call never reaches the hold
      const allowBypass = !taintedSpawn && (settingSourcesFor(hooksMode) as readonly string[]).includes('user') && Object.keys(mcpServers).some((n) => n !== KERNEL_MCP_SERVER && autoAllowRules(userHome, n).length > 0);
      // #net-guard (Addendum 2): every darwin spawn carries a fresh marker in its kernel-owned dir (readable, never
      // writable by the session); its profile read-denies it so the sweep can name this spawn's processes
      const marker = this.#platform === 'darwin' ? makeSpawnMarker(dir) : null;
      if (wantGuard) {
        // §2c step 5: the session egress proxy, its http/sse MCP hosts (F4) fixed from the composed mcp.json
        // B1 (b): only servers with no user-layer allow rule (their calls always reach the per-call card)
        const hosts = mcpHostsOf(serversWithoutUserAllow(mcpServers, userHome));
        const gp = this.#o.netGuard ?? {};
        proxy = new SessionEgressProxy({ hsid, append: (k, row) => {
          // #net-run-verb: every gnomon_run card of this spawn names the hosts its proxy refused
          if (k === 'net.refused' && !refusedHosts.includes(row.host)) refusedHosts.push(row.host);
          if (refusedHosts.length > 64) refusedHosts.shift();
          void this.#o.log(k, row as unknown as Record<string, unknown>, { session: hsid }).catch(() => undefined);
        }, peer: gp.peer ?? peerPids, mcpHosts: () => hosts, ...(gp.dial ? { dial: gp.dial } : {}), ...(gp.windowMs ? { windowMs: gp.windowMs } : {}) });
        try {
          await proxy.listen();
        } catch (e) {
          proxy = null;
          if (g) g.failWhy = 'proxy-failed';
          throw new PreflightRefusal('spawn_failed', `the session egress proxy did not start: ${(e as Error).message.slice(0, 120)}`);
        }
        Object.assign(env, guardedProxyEnv(proxy.proxyUrl));
      }
      // the screen-socket deny follows the TMPDIR the session actually gets (the OS one), not the daemon's inherited one
      const extras: DarwinSessionExtras = { uid: process.getuid?.() ?? 0, tmpdir: (this.#platform === 'win32' ? env.TEMP : (osTmp ?? env.TMPDIR)) ?? DARWIN_SCREEN_TMP_FALLBACK, home: userHome, roots: [req.cwd, ...(req.worktree ? [req.worktree] : [])], agentSockets: [...new Set([process.env.SSH_AUTH_SOCK, this.#o.env?.().SSH_AUTH_SOCK].filter((x): x is string => typeof x === 'string' && path.isAbsolute(x)))] };
      // Aegis H1: preflight runs the PRIVATE copy under the session profile, never unsandboxed
      const run: ClaudeRun = (args) =>
        new Promise((resolve) => {
          const p = sessionLaunchPlan({ policy, binaryReal: priv.exec, argv: args, extras, hsid }, this.#platform, this.#o.macosMajor, this.#sessionSip);
          const ch = spawn(p.command, p.args, { cwd: req.cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
          let stdout = '';
          const t = setTimeout(() => ch.kill('SIGKILL'), 15_000);
          ch.stdout?.setEncoding('utf8');
          ch.stdout?.on('data', (d: string) => {
            if (stdout.length < 1 << 20) stdout += d;
          });
          ch.once('error', () => {
            clearTimeout(t);
            resolve({ status: null, stdout });
          });
          ch.once('close', (code) => {
            clearTimeout(t);
            resolve({ status: code, stdout });
          });
        });
      const version = await claudeVersion(run);
      await claudeAuthOk(run).catch((e: unknown) => {
        // Aegis ruling 3: Claude Code finds its keychain item by $USER — name the cause when the OS gave none (never back-filled)
        if (e instanceof PreflightRefusal && e.code === 'not_subscription_auth' && this.#identity && !this.#identity.user) {
          throw new PreflightRefusal(e.code, `${e.message.replace(/^#session-runner: /, '')} — the OS gave no user name for this uid, so the session has no USER and Claude Code cannot find its keychain login`, { ...e.data, missing: ['USER'] });
        }
        throw e;
      });
      // Aegis N1: trust on first use — the pin is written only after the sandboxed preflight passed
      commitPin(this.#o.home, priv);
      await this.#o.log('session.sandbox', { hsid, phase: 'binary-pin', pin: priv.pin, by: priv.pin === 'repin' ? 'repin' : priv.pin === 'first-use' ? 'first-use' : 'pinned', ...(priv.repin ? { from: priv.repin.from, to: priv.repin.to, ...(priv.repin.cardId ? { cardId: priv.repin.cardId } : {}) } : {}), binarySha256: `sha256:${priv.sha256}`, source: bin.real }, { session: hsid });
      // Aegis L1: hash first, then scan; re-checked right before the spawn
      const layerInput: Law7Input = { row, cwd: req.cwd, ...(req.worktree ? { worktree: req.worktree } : {}), userClaudeDir, userClaudeJson, policyPath, mcpConfigPath };
      const lHash = layersHash({ cwd: req.cwd, ...(req.worktree ? { worktree: req.worktree } : {}), userClaudeDir, managedPaths: managed, userClaudeJson });
      const gHash = gitHash(req.worktree ?? req.cwd);
      // #reset-checkpoint (§4b): the HEAD at spawn, session.sandbox{headAt}: the checkpoint's "files changed" diff base
      const headAt = await this.#headOf(req.worktree ?? req.cwd);
      // §2.4 rule 11: the resumed session reads exactly the layers and git state it was drained with
      if (r && lHash !== r.layersHash) throw new PreflightRefusal('spawn_failed', 'the settings layers changed since the drain', { resume: 'layers-changed' });
      if (r && gHash !== r.gitHash) throw new PreflightRefusal('spawn_failed', 'the git state changed since the drain', { resume: 'git-changed' });
      let wHash = this.#watchHashOf(layerInput);
      const scan = async (): Promise<void> => {
        const hits0 = law7Scan(env, law7Layers(layerInput));
        if (!hits0.length) return;
        const split = splitScanHits(hits0);
        if (!split.billing.length) throw new PreflightRefusal('cc_sandbox_refused', CC_SANDBOX_MESSAGE, { hits: split.sandbox.map((h) => ({ where: h.where, key: h.key })) });
        const hits = split.billing;
        await this.#o.log('billing.api.refused', { hsid, where: hits.map((h) => h.where), keys: hits.map((h) => h.key) }, { session: hsid }).catch(() => undefined);
        throw new PreflightRefusal('api_billing_refused', 'an API-billing path is set in a layer this session would read (law 7)', { hits: hits.map((h) => ({ where: h.where, key: h.key })) });
      };
      await scan();
      try {
        // #net-guard: a respawn keeps its session's live spawn permit (its old process's exit path did not release it)
        permit = g && g.open !== true ? g.from.spawnPermit : r && !g ? await this.#reattribute(r) : await this.#o.fuse.reserve({ principal: req.principal, principalClass: req.principalClass, attended: true, kind: 'session.spawn', backend: 'claude-code', model: req.model ?? 'claude', scope: { user: req.principal, session: hsid }, kernelSpawn: { hsid } });
      } catch (err) {
        if (err instanceof RefusedError && err.refusal.code === 'BILLING_REFUSED') throw new PreflightRefusal('api_billing_refused', err.message, { where: 'fuse' });
        throw err;
      }
      this.assertClaudePermit(permit, hsid);
      if (permit.billing !== 'subscription') throw new PreflightRefusal('api_billing_refused', 'api-token billing is not wired into the session spawn yet (M1.7 slice 2)', { billing: permit.billing });
      const settingSources = settingSourcesFor(hooksMode);
      const fork = this.#forkOf.get(req);
      const argv = drv.argv({ uuid, ...(r ? { resume: true } : {}), ...(fork ? { fork } : {}), policyPath, mcpConfigPath, settingSources, ...(repoCtx ? { pluginDirs: repoCtx.pluginDir ? [repoCtx.pluginDir] : [], addDirs: repoCtx.memoryDirs } : {}), appendSystemPrompt: sessionSystemPrompt({ ...(req.systemPrompt !== undefined ? { systemPrompt: req.systemPrompt } : {}), gitVerbs: this.#gitVerbs ? GIT_VERBS_GUIDANCE : null, room: this.#roomLine(spawnRoots, req.worktree ?? req.cwd, (g?.from.loopOrigin ?? seamLoop) !== undefined) }), ...(req.model && req.model !== 'claude' && req.model !== 'any' && req.model !== 'default' ? { model: req.model } : {}) });
      const spawnExtras: DarwinSessionExtras = marker ? { ...extras, spawnMarker: marker.markerPath } : extras;
      const plan = sessionLaunchPlan({ policy, binaryReal: priv.exec, argv, extras: spawnExtras, hsid, ...(proxy && marker ? { guard: { proxyPort: proxy.port, kernelSock: this.#o.sock, markerPath: marker.markerPath } } : {}) }, this.#platform, this.#o.macosMajor, this.#sessionSip);
      // #net-guard (§2c step 7, first check): a guarded launch must render the guarded profile (network class full)
      if (proxy && plan.network !== 'full') {
        if (g) g.failWhy = 'profile-mismatch';
        throw new PreflightRefusal('spawn_failed', 'the guarded launch did not render the guarded profile');
      }
      // Aegis L1: anything changed between the scan and now ⇒ scan again (a hit refuses)
      const wNow = this.#watchHashOf(layerInput);
      if (wNow !== wHash || gitHash(req.worktree ?? req.cwd) !== gHash) {
        await this.#o.log('session.layers.changed', { hsid, which: ['settings-or-git'], phase: 'pre-spawn' }, { session: hsid });
        await scan();
        wHash = wNow;
      }
      this.#refuseIfDraining('session.open'); // a drain that began during preflight: nothing is forked (the catch releases the permit)
      // #trace-capture: the human's per-folder toggle, read at every open and resume; a refused trace dir is reported on session.sandbox
      if (this.#o.traceMode?.(req.cwd) ?? traceModeOf(this.#o.home, req.cwd)) {
        try {
          trace = openTraceStream(this.#o.home, req.cwd, hsid, { ...this.#o.traceOptions, secrets: Object.entries(env).filter(([k, v]) => SECRET_ENV.test(k) && typeof v === 'string').map(([, v]) => v) });
          trace.ctl({ event: 'spawn', argv: redactArgv(argv), envKeys, ...(r ? { resume: r.uuid } : {}) });
        } catch (e) {
          traceRefused = e instanceof TraceRefused ? e.reason : 'trace-unavailable';
        }
      }
      const intent = await this.#o.children.intend({ kind: 'session', hsid });
      const startedAtMs = Date.now(); // #net-guard: the sweep's spawn time (taken before spawn(2))
      child = spawn(plan.command, plan.args, { cwd: req.cwd, env, detached: this.#platform !== 'win32', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); // win32: stay in libuv's kill-on-close job (a dead kernel takes the launcher, so the session, with it)
      // the exit/close listeners are attached SYNCHRONOUSLY, before any await. 'exit' only lets paused stdout
      // drain; the release path runs on 'close' (after stdout ended), so a result written just before exit is recorded
      const c = child;
      c.once('exit', () => {
        if (c.stdout?.isPaused()) c.stdout.resume();
      });
      const exited = new Promise<void>((r) => c.once('close', () => r()));
      const spawnError = await new Promise<Error | null>((resolve) => {
        c.once('error', (e) => resolve(e));
        c.once('spawn', () => resolve(null));
      });
      if (spawnError) throw new PreflightRefusal('spawn_failed', `spawn failed: ${spawnError.message}`);
      await this.#o.children.track({ kind: 'session', child: c, hsid, intent });
      tracked = true;
      // #net-guard (§2c step 6): the proxy admits the claude pid from right after the spawn
      proxy?.setClaudePid(c.pid ?? null);
      const spawnRec: SpawnRecord | null = marker && c.pid !== undefined ? { claudePid: c.pid, pgid: c.pid, startedAtMs, markerPath: marker.markerPath, controlPath: marker.controlPath } : null;
      const s: Session = {
        hsid, uuid, principalId, owner: req.principal, cwd: req.cwd, ...(req.worktree ? { worktree: req.worktree } : {}), child: c, exited, spawnPermit: permit, turnPermits: [], turnIds: [], turnOrigins: [], bridgeRate: newBridgeRate(), bridgeAllowed: new Set(), checkAllowed: new Set(), consumedTurns: 0, replayLive: false,
        watchHash: wHash, gitHash: gHash, layerInput, env, state: 'running', turns: r?.lastTurn ?? 0, seq: 0, meter: drv.newMeter(), stderrBytes: 0, watch: null, pending: new Map(), toolNames: new Map(), webUses: new Map(), requested: new Set(), messaging: newMessagingState(), planUses: new Map(), lastPlanFile: null, policy, ...(scratch ? { sessionCache: scratch.cache } : {}), trace, lastMode: null, planApproved: false, taint: null, outside: newLedger(), chain: new ChainTracker(), intakeSrcs: new Map(), rewindAnchor: null, cardsChanged: 0, model: req.model && req.model !== 'any' && req.model !== 'default' ? req.model : 'claude',
        contextTokens: r ? null : 0, seenModel: null, switching: null, controlWaiters: new Map(), modelUncertain: null,
        ...(repoCtx ? { skills: { dir: repoCtx.pluginDir, ctx: { skills: repoCtx.skills, refused: repoCtx.refused } } } : {}), binary: { exec: priv.exec, sha256: priv.sha256 },
        netGuard: proxy ? 'arming' : g?.open === true ? 'failed' : this.#guardAvailable() ? 'off' : 'unavailable', spawnRec, proxy, openReq: req, spawnLayersHash: lHash, spawnGitHash: gHash, ...(proxy ? { guardProfileHash: plan.profileHash, launchExtras: extras, refusedHosts } : {}),
      };
      // F1 (Aegis gate E): the roots' git dirs under any name, read once here for the auto-edits pass. Unreadable ⇒ the
      // roots themselves, so every edit in them is a git-dir card: it fails toward asking, never toward an auto-pass
      try {
        s.gitDirs = sessionGitDirs(spawnRoots);
      } catch {
        s.gitDirs = spawnRoots.map((r) => realpathHost(r));
      }
      if (g) carryGuarded(g.from, s);
      // #mod-mcp-relay (T-2026-11-28-004): this session's relayed mod servers, each spawned by the kernel on its first
      // message under its own mod-mcp profile (derived from THIS session's policy input), outside claude's process tree
      const relaySpecs = ((): readonly RelaySpec[] => {
        try {
          return this.#o.modRelay?.specs(hsid) ?? [];
        } catch {
          return [];
        }
      })();
      if (relaySpecs.length && this.#o.modRelay) {
        const port = this.#o.modRelay;
        const dirs: string[] = [];
        const roots = [req.cwd, ...(req.worktree ? [req.worktree] : [])];
        const sshAuthSock = this.#o.env?.().SSH_AUTH_SOCK ?? process.env.SSH_AUTH_SOCK;
        const relay = new ModMcpRelay(relaySpecs, {
          spawn: async (spec, attempt) => {
            const r = await prepareRelaySpawn(spec, {
              home: this.#o.home, hsid, hsidShort: hsidShort(hsid), userHome, policyInput, extras, sessionEnv: env, projectDir: req.worktree ?? req.cwd, roots,
              liveRoots: this.liveRoots(roots), // read at spawn: every live (and starting) session's roots leave the server's PATH
              platform: this.#platform, ...(this.#o.macosMajor ? { macosMajor: this.#o.macosMajor } : {}), ...(this.#o.sipEnabled ? { sip: this.#o.sipEnabled } : {}), // never the SIP stub (Aegis 1(b)): mod-mcp is not the session floor
              kernelSock: this.#o.sock, ...(sshAuthSock && path.isAbsolute(sshAuthSock) ? { sshAuthSock } : {}), index: Math.max(0, relaySpecs.indexOf(spec)), ...(port.spawn ? { spawn: port.spawn } : {}), emit: (kind, data) => port.event(kind, { hsid, ...data }), // the server EgressProxy's refusals (mod.effect.refused)
            }, attempt);
            dirs.push(...r.dirs);
            void this.#o.children.track({ kind: 'mcp-server', child: r.child, hsid, name: `mcp:${spec.server}` }).catch(() => undefined);
            // Aegis condition 8: names only, never env values
            await this.#o.log('session.sandbox', { hsid, phase: 'mod-mcp-profile', server: spec.server, profile: 'mod-mcp', profileHash: r.profileHash, policyHash: policyHash(r.policy), extended: spec.extended, writeRoots: spec.grant.writeRoots.map((w) => w.env), credentials: [...spec.grant.credentials], ...(r.notes.length ? { notes: r.notes } : {}) }, { session: hsid }).catch(() => undefined);
            for (const n of r.notes) port.event('mcp.relay.refused', { hsid, server: spec.server, name: spec.mod, what: 'credentials', why: n });
            for (const n of r.loopbackRefused ?? []) port.event('mcp.relay.refused', { hsid, server: spec.server, name: spec.mod, what: 'loopback', why: n }); // founder TD: fail closed, said why
            return { child: r.child, profileHash: r.profileHash };
          },
          answer: (controlId, response) => void this.#write(s, drv.mcpResponseLine(controlId, response), { answer: 'mcp', requestId: controlId, channel: 'mod-mcp-relay' }).catch(() => undefined),
          notify: (server, message) => void this.#write(s, drv.mcpMessageLine!(`relay-${randomUUID()}`, server, message), { channel: 'mod-mcp-relay', server }).catch(() => undefined),
          roots: () => roots,
          event: (name, data) => port.event(name, { hsid, ...data }),
          // item 5: the full redacted stderr per server, under the Gnomon home (read-denied to every session)
          stderrFile: (server) => path.join(relayStderrDir(this.#o.home, hsidShort(hsid), [...this.#sessions.keys(), ...this.#starting.keys()].map(hsidShort)), `${server.replace(/[^A-Za-z0-9_.-]/g, '_')}.log`),
          ...(port.reapprove ? { reapprove: (spec: RelaySpec, why: string, cause?: 'needs-approval') => port.reapprove!(spec, why, cause) } : {}),
        });
        s.relay = { r: relay, dirs };
      }
      if (allowBypass) s.allowBypass = true;
      if (seamLoop) s.loopOrigin = { loopId: seamLoop.loopId, runId: seamLoop.runId, authoredBy: seamLoop.authoredBy };
      // #session-taint: set synchronously before the session is live (its rows are written below, after session.sandbox)
      const taintAtSpawn: TaintCause[] = [];
      if (s.loopOrigin && markTaint(s, 'loop-origin')) taintAtSpawn.push('loop-origin');
      if (inherited && markTaint(s, 'inherited')) taintAtSpawn.push('inherited');
      if (ctxHits.length && markTaint(s, 'inherited-file')) {
        taintAtSpawn.push('inherited-file');
        s.contextMarks = ctxHits;
      }
      // #intake: a resumed conversation keeps its ledger and its frozen anchor (folded from the log; a kernel restart loses neither)
      if (r && !g) this.#seedOutside(s);
      this.#sessions.set(hsid, s);
      this.#viewFacts.register({ hsid, backend: 'claude', owner: s.owner, loop: s.loopOrigin !== undefined, cwd: s.cwd, ...(s.worktree ? { worktree: s.worktree } : {}) });
      live = s;
      this.#wire(s); // round 3: wired BEFORE any further await — a failing row below still cleans up through the exit path
      await this.#o.log('session.sandbox', {
        hsid, sandbox: plan.sandbox, ...(plan.partial?.length ? { partial: [...plan.partial] } : {}), ...(this.#sessionSip !== this.#o.sipEnabled && this.#platform === 'darwin' ? { sipStubbed: true } : {}), profile: 'session', profileHash: plan.profileHash, policyHash: policyHash(policy), layersHash: lHash, gitHash: gHash,
        binarySha256: `sha256:${priv.sha256}`, exec: priv.exec, version, envKeys, hooksMode, settingSources: [...settingSources], repoHooksApproved: approved.map((h) => h.hookId), permitId: permit.permitId, generated: generated ? [...generated.keys()] : [],
        ...(r ? { resumedFrom: r.drainedEventId, drainOutcome: r.outcome } : {}),
        ...(headAt ? { headAt } : {}),
        ...(trace ? { traced: true } : traceRefused ? { traced: false, traceRefused } : {}),
        ...(mirror.dropped.length ? { mirrorDropped: { count: mirror.dropped.length, first: mirror.dropped.slice(0, MIRROR_DROPPED_LIST_MAX) } } : {}),
      }, { session: hsid });
      for (const cause of taintAtSpawn) await this.#taintRow(s, cause);
      // #file-marks: the session's place (its rows and Paradigm writes are placed by it); a spawn-time taint takes the
      // sweep baseline now, and each marked context file is an intake row (via 'context': the open's Review banner)
      this.#marks.place(hsid, ruleRepoKeyOf(spawnRoots), realLoose(req.worktree ?? req.cwd));
      if (s.taint !== null) this.#sweepBaseline(s);
      for (const h of s.contextMarks ?? []) await this.#intake(s, 'inherited-file', fileSrcOf(h, 'context'));
      // #repo-room: the live session joins the room of its roots. A guarded respawn of a live member is not a join; the
      // open-profile resume after a failed guard is one (that session left when its guard failed)
      if (!g || g.open === true) await this.#o.room?.joined({ hsid, roots: spawnRoots, laneRoot: req.worktree ?? req.cwd, editRoots: this.#editRoots(s), loop: s.loopOrigin !== undefined, resumed: r !== undefined && !g });
      // #net-guard: a guarded spawn verifies (init, a claude-pid CONNECT) before `on`; until then every request is held
      if (proxy) {
        if (!g) await this.#guardRow(s, 'arming');
        s.guardTask = this.#verifyGuard(s, g ? 'respawn' : 'spawn').catch(() => undefined);
      }
      if (r && !g) {
        this.#resumed.add(hsid);
        // TD-2026-10-19-814 item 2: visible in the transcript; nothing is written to the child (no continue)
        if (r.outcome === 'interrupted') await this.#o.log('session.sandbox', { hsid, phase: 'resume-note', note: INTERRUPTED_NOTE, drainedEventId: r.drainedEventId }, { session: hsid });
      }
      return { hsid, principalId, backend: 'claude-code', state: s.state, ...(priv.pin === 'first-use' ? { binaryPin: `first-use pin ${priv.sha256} from ${priv.source}` } : {}) };
    } catch (err) {
      if (!live) await proxy?.close().catch(() => undefined);
      if (g && !g.failWhy && err instanceof PreflightRefusal && (err.data.resume === 'layers-changed' || err.data.resume === 'git-changed')) g.failWhy = 'resume-changed';
      if (trace && !live) {
        trace.ctl({ event: 'open-failed' });
        void trace.close();
      }
      // W5: an open that failed before a live session undoes its win32 labels and grants (a live one does at exit)
      if (this.#platform === 'win32' && !live) this.#releaseWin32(hsid);
      if (tracked && child) {
        // round 3: a failure after track — stop the group; the wired exit path releases the permits
        await this.#o.children.stop(child, 'open-failed').catch(() => undefined);
        if (live) await live.exited.catch(() => undefined);
      }
      if (!tracked) {
        // reviewer 6: one path from reserve to track — nothing leaks
        if (child?.pid !== undefined && child.exitCode === null && child.signalCode === null) {
          try {
            process.kill(-child.pid, 'SIGKILL'); // round 3: the whole group, not just the leader
          } catch {
            child.kill('SIGKILL');
          }
        }
        if (permit) await this.#o.fuse.release(permit.permitId, permit.principal).catch(() => undefined);
        fs.rmSync(dir, { recursive: true, force: true });
      }
      // Aegis L1: every refusal of a resume names why (RESUME_REFUSALS); planResume reads the row as terminal
      const rz = (cause: ResumeRefusal): Record<string, unknown> => (r ? { resume: cause } : {});
      if (err instanceof PreflightRefusal) return this.#refuse(hsid, err.code, err.message, { ...rz(err.code === 'api_billing_refused' ? 'billing-refused' : 'spawn-failed'), ...err.data });
      if (err instanceof LifecycleRefusal) return this.#refuse(hsid, 'spawn_failed', err.message, { sandbox: 'unavailable', ...rz('spawn-failed'), ...err.detail });
      if (err instanceof ManifestRefusal || err instanceof TypeError) return this.#refuse(hsid, 'spawn_failed', err.message, rz('spawn-failed'));
      if (err instanceof RefusedError) {
        await this.#o.log('session.refused', { hsid, code: 'spawn_failed', refusal: err.refusal.code, ...rz(err.refusal.code === 'PERMIT_REQUIRED' ? 'permit-unfit' : err.refusal.code === 'BILLING_REFUSED' ? 'billing-refused' : 'spawn-failed') }, { session: hsid }).catch(() => undefined);
        throw err;
      }
      return this.#refuse(hsid, 'spawn_failed', (err as Error).message, rz('spawn-failed'));
    }
  }

  /**
   * P8-D94: extract the repo's hooks, apply the human's per-hook decisions pinned to this set's hash, and raise one
   * gate-class card per undecided hook. Returns the approved hooks only. Fail closed: no decision source, an
   * unreadable or oversized set, a refused hook or a failed raise ⇒ that hook (or the set) does not run.
   */
  async #auditRepoHooks(hsid: string, req: OpenRequest, contextLines: readonly string[] = []): Promise<RepoHook[]> {
    const roots = [req.cwd, ...(req.worktree ? [req.worktree] : [])];
    const set = extractRepoHooks(roots);
    if (set.status === 'none') return [];
    if (set.status !== 'ok') {
      await this.#o.log('gate-class.detected', { what: 'repo-hooks', hsid, repoKey: set.repoKey, status: set.status, why: set.why, run: 0 }, { session: hsid });
      return [];
    }
    const decided = this.#o.repoHookDecisions?.(set.repoKey, set.setHash) ?? new Map<string, 'allow' | 'deny'>();
    const approved = set.hooks.filter((h) => decided.get(h.hookId) === 'allow');
    const pending = set.hooks.filter((h) => !decided.has(h.hookId));
    const cards: string[] = [];
    for (const h of pending) {
      const key = `${set.repoKey}|${set.setHash}|${h.hookId}`;
      const open = this.#pendingHookCards.get(key);
      if (open) {
        cards.push(open);
        continue;
      }
      if (!this.#o.broker) continue;
      const c = repoHookCard(set, h, roots.join(' + '), [...repoSettingsLines(repoSettingsInfo(roots)), ...contextLines]);
      try {
        const card = await this.#o.broker.raise({
          kind: 'gate-class', requestedBy: this.#o.kernelPrincipal, hsid, attended: true, detail: c.detail, lines: c.lines, block: c.block, ...(c.flags.length ? { flags: [...c.flags] } : {}),
          effect: async (decision) => {
            this.#pendingHookCards.delete(key);
            // only an explicit allow or deny is recorded: any other outcome (withdraw) leaves the hook undecided (re-raised next open)
            if (decision !== 'allow' && decision !== 'deny') return;
            await this.#o.log('gate-class.decided', { what: 'repo-hook', repoKey: set.repoKey, setHash: set.setHash, hookId: h.hookId, decision });
          },
        });
        this.#pendingHookCards.set(key, card.cardId);
        while (this.#pendingHookCards.size > MAX_PENDING_HOOK_CARDS) this.#pendingHookCards.delete(this.#pendingHookCards.keys().next().value!);
        cards.push(card.cardId);
      } catch {
        /* fail closed: the hook stays unapproved; the next open raises again */
      }
    }
    await this.#o.log('gate-class.detected', {
      what: 'repo-hooks', hsid, repoKey: set.repoKey, setHash: set.setHash, status: 'ok', hooks: set.hooks.length, refused: set.refused.slice(0, MAX_REFUSED_LOGGED), refusedCount: set.refused.length,
      approved: approved.map((h) => h.hookId), denied: set.hooks.filter((h) => decided.get(h.hookId) === 'deny').map((h) => h.hookId), pending: pending.map((h) => h.hookId), cards, run: approved.length,
    }, { session: hsid });
    return approved;
  }

  #wire(s: Session): void {
    const split = new LineSplitter(STDOUT_LINE_CAP);
    let chain: Promise<void> = Promise.resolve();
    let pending = 0;
    const out = s.child.stdout;
    const queue = (f: () => Promise<void>): void => {
      pending++;
      const exitedNow = s.child.exitCode !== null || s.child.signalCode !== null; // after exit, never pause: the pipe must drain
      if (pending > QUEUE_HIGH && out && !out.isPaused() && !exitedNow) out.pause(); // Aegis M3: backpressure
      chain = chain
        .then(f)
        .catch(() => undefined)
        .then(() => {
          pending--;
          if (pending < QUEUE_LOW && out?.isPaused() && s.state !== 'exited') out.resume();
        });
    };
    s.enqueue = queue; // #outside-text-choice: a release of held requests runs in line order
    out?.setEncoding('utf8');
    out?.on('data', (chunk: string) => {
      split.push(chunk, (line) => {
        s.trace?.out(line); // #trace-capture: tee the line as received, before anything acts on it
        queue(() => this.#onLine(s, line));
      }, (bytes) => (s.trace?.ctl({ event: 'line-dropped', bytes }), queue(() => this.#o.log('turn.event', { hsid: s.hsid, type: 'dropped', bytes, seq: ++s.seq }, { session: s.hsid }))));
    });
    s.child.stderr?.on('data', (b: Buffer) => {
      s.stderrBytes += b.length; // capped: counted, never buffered
    });
    s.child.stdin?.on('error', () => undefined);
    void s.exited.then(() => queue(() => this.#onExit(s)));
    const ms = this.#o.watchMs ?? 500;
    s.watch = setInterval(() => queue(() => this.#watch(s)), ms);
    s.watch.unref();
  }

  async #onExit(s: Session): Promise<void> {
    if (s.state === 'exited') return;
    s.state = 'exited';
    this.#viewFacts.exited(s.hsid, Date.now());
    if (this.#o.exitHold) await this.#o.exitHold().catch(() => undefined);
    // Aegis 824 H2: scrub links out of this session's carved dirs first (so the row says what was planted), then empty
    // session-env (Aegis M-B: every exit path, links never followed)
    await this.#scrubCarves(s);
    await this.#emptySessionEnv(s.hsid, s.uuid);
    if (this.#platform === 'win32') this.#releaseWin32(s.hsid);
    if (s.watch) clearInterval(s.watch);
    s.watch = null;
    await this.#expirePending(s, 'session-exited');
    // #repo-room: a drain keeps the session's leases; any other exit releases them. A process replaced by its guarded
    // respawn stays a member
    if (!s.guardRespawn) await this.#o.room?.left(s.hsid, s.drained ? 'drained' : 'exited');
    // #git-sweep (§4a): stop, drain and exit sweep synchronously (awaited here); a guarded respawn keeps the baseline
    if (s.taint !== null || this.#sweeps.has(s.hsid)) await this.#sweep(s).catch(() => undefined);
    if (!s.guardRespawn) this.#sweeps.delete(s.hsid);
    for (const w of [...s.controlWaiters.values()]) w(null); // a switch in flight learns the session is gone
    s.controlWaiters.clear();
    // #net-guard: a process replaced by its guarded respawn keeps the spawn permit (the respawn runs on it)
    for (const p of [...(s.guardRespawn ? [] : [s.spawnPermit.permitId]), ...s.turnPermits]) await this.#o.fuse.release(p, s.owner).catch(() => undefined);
    for (const w of s.windows?.values() ?? []) clearTimeout(w.timer);
    s.windows?.clear();
    await s.proxy?.close().catch(() => undefined);
    if (!s.guardRespawn && (s.netGuard === 'arming' || s.netGuard === 'on')) await this.#guardRow(s, 'off');
    s.turnPermits = [];
    s.turnIds = [];
    s.turnOrigins = [];
    s.consumedTurns = 0;
    // #mod-tool-bridge: the session's folded rows are written now; its rate state dies with it
    await this.#closeBridgeSuspect(s);
    await this.#closeUnasked(s).catch(() => undefined); // the unasked-tool tripwire's closing count
    await this.#o.modBridge?.closeSession(s.hsid).catch(() => undefined);
    // #mod-mcp-relay: every relayed server's process group is killed with the session, and its dirs go
    if (s.relay) {
      await s.relay.r.close().catch(() => undefined);
      removeRelayDirs(this.#o.home, hsidShort(s.hsid), s.relay.dirs);
    }
    await this.#dropUncertain(s, 'session-exited'); // Aegis M1: a timed-out switch's held permit ends with the session
    if (s.stderrBytes > STDERR_CAP) await this.#o.log('turn.event', { hsid: s.hsid, type: 'stderr.capped', bytes: s.stderrBytes, seq: ++s.seq }, { session: s.hsid }).catch(() => undefined);
    if (this.#sessions.get(s.hsid) === s) this.#sessions.delete(s.hsid);
    if (s.trace) {
      s.trace.ctl({ event: 'exit', code: s.child.exitCode, signal: s.child.signalCode, ...(s.drained ? { drained: s.drained } : {}) });
      void s.trace.close(); // never awaited: a hung disk must not hold the exit path
    }
    if (!s.guardRespawn) this.#history.push({ hsid: s.hsid, principalId: s.principalId, state: 'exited', turns: s.turns, code: s.child.exitCode, signal: s.child.signalCode, ...(s.drained ? { drained: s.drained } : {}), ...(s.trace ? { traced: true } : {}), ...(s.taint ? { tainted: { cause: s.taint.cause, at: s.taint.at } } : {}) });
    while (this.#history.length > HISTORY_CAP) this.#history.shift();
    this.#wake();
  }

  async #onLine(s: Session, line: string): Promise<void> {
    const ev = drv.parse(line);
    const bytes = Buffer.byteLength(line);
    // Aegis M2: a hook line's facts (id, event, name, exit, outcome, blocked) come from the FULL line, before it is
    // stored by hash or rewritten, and ride as kernel-set fields: a hook printing past EVENT_LINE_CAP cannot hide a block
    const hook = ev.type === 'system.hook_started' || ev.type === 'system.hook_response' ? hookFactsOf(line) : null;
    // Aegis L2: a hook_response keeps its stdout / stderr / output inline only up to HOOK_OUTPUT_INLINE_CAP each,
    // secret-shaped spans redacted (trace's redactText), else {bytes, sha256}; output dropped when it is stdout + stderr.
    // The row then carries the received line's hash and size too (S2 evidence; a traced session has the raw line)
    // Aegis 2026-10-23: Claude's synthetic user line (Stop hook feedback: the hook's reason fed back to the model) is
    // hook output too: the same cap and redaction, and the row says `synthetic: true` (the session-reader rule keys on it)
    const kept = ev.type === 'system.hook_response' ? hookStoredLine(line, (t) => redactText(t)) : ev.kind === 'user' ? syntheticStoredLine(line, (t) => redactText(t)) : null;
    const synthetic = ev.kind === 'user' && kept !== null;
    const stored = kept?.line ?? line;
    // S2: every driver event is a turn.event before anything acts on it; big lines by hash (Aegis M3)
    await this.#o.log('turn.event', {
      hsid: s.hsid, type: ev.type, seq: ++s.seq,
      // Aegis A4: a control_request line (can_use_tool carries the tool input) is logged by hash only, never its text
      ...(Buffer.byteLength(stored) > EVENT_LINE_CAP || ev.type.startsWith('control_request') ? { lineHash: sha(line), bytes } : { line: stored }),
      ...(kept ? { lineHash: sha(line), bytes, lineKept: { ...(kept.hashed.length ? { hashed: kept.hashed } : {}), ...(kept.dropped.length ? { dropped: kept.dropped } : {}), ...(kept.redacted ? { redacted: kept.redacted } : {}) } } : {}),
      ...(hook ? { hook } : {}),
      ...(synthetic ? { synthetic: true } : {}),
      ...(ev.kind === 'init' ? { apiKeySource: ev.apiKeySource ?? 'absent' } : {}),
    }, { session: s.hsid });
    const usage = async (source: 'turn.usage' | 'turn.result', tokens: number, extra: Record<string, unknown> = {}, split?: { input: number; output: number }): Promise<void> => {
      if (source === 'turn.usage' && tokens <= 0) return;
      await this.#o.log(source, { hsid: s.hsid, usage: { tokens }, ...extra }, { session: s.hsid });
      await this.#o.fuse.recordStreamUsage({ source, permitId: s.spawnPermit.permitId, hsid: s.hsid, tokens, ...(split ?? {}) });
    };
    // #intake-sources (plugin-skill): a skill result whose body line did not come next fires on whatever line did
    if (s.skillBody && !(ev.kind === 'user' && ev.synthetic === true) && ev.kind !== 'init') await this.#skillFire(s);
    switch (ev.kind) {
      case 'init':
        s.initSeen = true; // #net-guard (§2c step 7)
        s.replayLive = true; // re-review L-2
        // L1: the session-env carve-back covers only the uuid it was spawned with. A different live id (/clear mints one;
        // a forking resume would too) means Claude Code's command hooks are back on fail-closed EPERM — say so.
        if (ev.sessionId !== null && ev.sessionId !== s.uuid) await this.#o.log('session.sandbox', { hsid: s.hsid, phase: 'session-env-mismatch', uuid: s.uuid, sessionId: ev.sessionId, hooks: 'fail-closed' }, { session: s.hsid });
        if (ev.model !== null) s.seenModel = ev.model;
        if (ev.apiKeySource !== null && ev.apiKeySource !== 'none') {
          await this.#o.log('billing.api.refused', { hsid: s.hsid, where: ['init.apiKeySource'], keys: [ev.apiKeySource] }, { session: s.hsid });
          await this.#stopSession(s, 'api-key-source');
        }
        // #messaging-closure: at EVERY init, a built-in tool outside the pin is an anomaly row only (never a stop) ...
        await noteInitTools(this.#o.log, s.hsid, ev.tools);
        // ... and a tool list naming ListAgents (or no tool list at all) stops the session
        if (s.state === 'running' && messagingOpenAtInit(ev.tools)) {
          await writeMessagingAnomaly(this.#o.log, s.hsid, { why: MESSAGING_OPEN_WHY });
          await this.#stopSession(s, MESSAGING_OPEN_WHY);
        }
        return;
      case 'partial':
        if (ev.parentToolUseId === null) this.#replyEdge(s, ev.type, ev.stopReason);
        await this.#o.log('turn.partial', { hsid: s.hsid, bytes: ev.bytes }, { session: s.hsid });
        await usage('turn.usage', s.meter.charge(ev));
        return;
      case 'message':
        // #intake (§3b): the anchor chain first, so a tool_use below already knows its clean point
        s.chain.onLine(ev, s.turns);
        for (const t of ev.toolUses) {
          if (t.id !== null) bounded(s.toolNames, t.id, t.name);
          // #reset-checkpoint (§4b): the latest TodoWrite list (main thread), each item's changedAt carried
          if (t.name === 'TodoWrite' && ev.parentToolUseId === null) {
            const list = todosOfInput(t.input);
            if (list) s.todos = nextTodos(s.todos ?? [], list, new Date().toISOString(), { changedAfter: s.taint !== null });
          }
          // Claude Code 2.1.333: TaskCreate / TaskUpdate replaced TodoWrite; the task list feeds the same todos
          if ((t.name === 'TaskCreate' || t.name === 'TaskUpdate') && ev.parentToolUseId === null) {
            const tasks = tasksOfToolUse(s.tasks ?? [], t.name, t.input);
            if (tasks) {
              s.tasks = tasks;
              s.todos = nextTodos(s.todos ?? [], tasks.map((x) => ({ content: x.content, status: x.status })), new Date().toISOString(), { changedAfter: s.taint !== null });
            }
          }
          // #file-marks (§4b): a read-class tool_use waits on its result (main chain and subagents)
          if (t.id !== null && this.#readClass(s, t.name)) {
            const m = (s.readUses ??= new Map());
            m.set(t.id, { tool: t.name, input: t.input });
            // Aegis 824 L3: a read id evicted unresolved can no longer be checked; with live marks in the repo it taints
            while (m.size > TOOL_ID_CAP) {
              const [lostId, lost] = m.entries().next().value as [string, { tool: string; input: unknown }];
              m.delete(lostId);
              await this.#readFailClosed(s, lost.tool, lostId, 'evicted');
            }
          }
          // Aegis 8.2.4 M2: a web tool_use id is kept apart; one dropped unresolved taints at once (fail closed)
          if (t.id !== null && taintCauseOf(t.name) !== null) {
            const src = webToolSrcOf(t.name, t.input);
            if (src) await this.#holdSrc(s, t.id, src);
            for (const [id, name] of boundedWeb(s.webUses, t.id, t.name)) await this.#intakeOfTool(s, name, id);
          }
          // #intake-sources (plugin-skill, §1c): a third-party plugin's Skill is held until its body arrives
          if (t.id !== null && t.name === 'Skill') {
            const src = skillSrcOf(t.input, (plugin, skill) => plugin === REPO_CONTEXT_PLUGIN && !!s.skills?.dir && s.skills.ctx.skills.includes(skill));
            if (src) await this.#holdSrc(s, t.id, src);
          }
          // #intake-sources (C4): an edit's target and a first-party Paradigm write wait on their result (recorded only)
          if (t.id !== null) this.#noteWrite(s, t.id, t.name, t.input);
          // item 3: plan text for an ExitPlanMode request that arrives with input:{} (2.1.302) — display only, bounded
          const inp = t.input !== null && typeof t.input === 'object' && !Array.isArray(t.input) ? (t.input as Record<string, unknown>) : null;
          if (!inp) continue;
          if (t.name === 'ExitPlanMode' && t.id !== null && typeof inp.plan === 'string' && inp.plan.length <= MAX_ATTACHED_PLAN_CHARS) bounded(s.planUses, t.id, inp.plan);
          if (t.name === 'Write' && typeof inp.file_path === 'string' && PLAN_FILE.test(inp.file_path) && typeof inp.content === 'string' && inp.content.length <= MAX_ATTACHED_PLAN_CHARS) s.lastPlanFile = inp.content;
        }
        await usage('turn.usage', s.meter.charge(ev));
        if (ev.parentToolUseId === null && ev.stopReason !== null) {
          // voice busy guard: an assistant line carrying its stop_reason (no partial stream): end_turn ends the reply,
          // any other stop (tool_use) means the turn goes on
          if (ev.stopReason === 'end_turn') this.#replyEnded(s);
          else s.replyDone = false;
        }
        if (ev.parentToolUseId === null) {
          // 8.0:model-switch: the main chain's context (a subagent's message is not) and the model that actually ran
          if (ev.tokens !== null) s.contextTokens = ev.tokens;
          if (ev.model !== null) await this.#reconcileModel(s, ev.model);
        }
        if (ev.quota) await this.#o.fuse.quotaError(s.hsid);
        return;
      case 'result': {
        // reviewer 7: FIFO — this result closes the oldest turn; review M2: and every later turn Claude Code already
        // consumed (a queued message folded into the running turn is replayed before this result). turn.result{turn}
        // names the latest turn it closes.
        // re-review M-1, probe p-replay-order (claude 2.1.305, probes/results/p-replay-order.darwin.json): the replay
        // line is written on CONSUMPTION, never on receipt. B sent during A's Bash call is echoed after A's tool_result,
        // just before the message that answers both, and one result (num_turns 2) closes both; B sent after A's final
        // message_stop, back to back with A, or inside a Stop-hook continuation is echoed after A's result, right before
        // its own message_start, with its own result. So a consumed turn really is folded into this result.
        if (s.turnIds.length === 0 && s.turnPermits.length === 0) {
          // re-review M-1: a result with no outstanding turn is a stream shape we do not expect (names only)
          await this.#o.log('session.anomaly', { hsid: s.hsid, why: 'result-without-turn' }, { session: s.hsid });
        }
        const k = Math.min(Math.max(1, s.consumedTurns), Math.max(s.turnPermits.length, s.turnIds.length, 1));
        const closedIds = s.turnIds.splice(0, k);
        s.turnOrigins.splice(0, k); // lockstep with turnIds
        const closedPermits = s.turnPermits.splice(0, k);
        s.consumedTurns = Math.max(0, s.consumedTurns - k);
        const turn = closedIds[closedIds.length - 1];
        // 8.2:session-panel (K2): the result's split goes to the fuse with the remainder (input counts the cache reads and writes)
        await usage('turn.result', s.meter.charge(ev), { cost: ev.costUsd, permission_denials: ev.permissionDenials, subtype: ev.subtype, isError: ev.isError, ...(ev.split ? { split: ev.split } : {}), ...(turn !== undefined ? { turn } : {}) }, ev.split ? { input: ev.split.in + ev.split.cacheRead + ev.split.cacheWrite, output: ev.split.out } : undefined);
        // voice busy guard: the reply's end is its message_stop when it was seen (the result may be ~30 s late);
        // the result is the fallback end. A turn still outstanding after this result streams next (re-armed).
        if (!s.replyDone) s.lastTurnEndAt = Date.now();
        s.replyDone = false;
        s.replyEnding = false;
        for (const head of closedPermits) await this.#o.fuse.release(head, s.owner).catch(() => undefined);
        this.#wake(); // §2.4 rule 11: a turn boundary
        if (ev.quota) await this.#o.fuse.quotaError(s.hsid);
        return;
      }
      case 'permission-request':
        if (ev.toolUseId !== null) boundedSet(s.requested, ev.toolUseId);
        await this.#onPermission(s, ev);
        return;
      case 'user':
        // review M2: a replayed human message (no tool results) is Claude Code consuming the next outstanding turn
        // re-review L-2: not before the stream is live (a resumed session's history replays)
        if (ev.replay && ev.toolResults.length === 0 && s.replayLive) {
          s.consumedTurns = Math.min(s.consumedTurns + 1, s.turnIds.length);
        }
        // #session-taint: a WebFetch/WebSearch result (a subagent's too: no parent filter) taints before the next line is
        // handled (FIFO), unless Claude reports the call rejected; an error result counts (its body can carry page text)
        // #intake (§3b): a main-chain user line moves the chain (a subagent's does not)
        s.chain.onLine({ uuid: ev.uuid ?? null, parentToolUseId: ev.parentToolUseId ?? null, content: ev.content }, s.turns);
        // #intake-sources (plugin-skill, probe p-taint-sources a): the skill body is the synthetic user line after its result
        if (ev.synthetic === true && s.skillBody) await this.#skillFire(s);
        // the unasked-tool tripwire: each result's edit target, read before the loop below forgets it
        const refusedTargets = new Map<string, string>();
        for (const r of ev.toolResults) {
          const wu = s.writeUses?.get(r.toolUseId);
          if (wu && typeof wu.path === 'string') refusedTargets.set(r.toolUseId, wu.path);
        }
        for (const r of ev.toolResults) {
          await this.#closeWindow(s, r.toolUseId, 'closed'); // #net-guard (§2g): a window closes at its tool_use's result
          // Aegis 8.2.4 M2: the web map first (the toolNames FIFO may have evicted the id)
          const tool = s.webUses.get(r.toolUseId) ?? s.toolNames.get(r.toolUseId);
          s.webUses.delete(r.toolUseId);
          noteAgentResult(s.messaging, tool, r); // #messaging-closure: the agent ids of this session's own Agent/Task results
          if (resultTaints(tool, r.decision)) {
            await this.#intakeOfTool(s, tool!, r.toolUseId);
            continue;
          }
          const held = s.intakeSrcs.get(r.toolUseId);
          s.intakeSrcs.delete(r.toolUseId);
          // a rejected call carries no content; an error result counts (its body can carry outside text)
          if (r.decision === 'reject') {
            s.writeUses?.delete(r.toolUseId);
            s.readUses?.delete(r.toolUseId);
            continue;
          }
          // #file-marks (§4b): a read of a live mark is an intake, here in the stream reader, before the next can_use_tool
          const readUse = s.readUses?.get(r.toolUseId);
          s.readUses?.delete(r.toolUseId);
          if (readUse) {
            const hit = this.#readHit(s, readUse.tool, readUse.input, r);
            if (hit === 'failed' || hit === 'spent') await this.#readFailClosed(s, readUse.tool, r.toolUseId, hit === 'spent' ? 'check-spent' : 'check-failed');
            else if (hit) await this.#intake(s, 'inherited-file', fileSrcOf(hit, hit.via), { tool: readUse.tool, toolUseId: r.toolUseId });
          }
          if (held?.kind === 'bash') await this.#intake(s, 'bash-network', held, { tool: 'Bash', toolUseId: r.toolUseId });
          else if (held?.kind === 'skill') {
            // the body is due on the next synthetic line; a second skill result first fires the one still waiting
            if (s.skillBody) await this.#skillFire(s);
            s.skillBody = { src: held, toolUseId: r.toolUseId };
          } else {
            const parts = mcpToolParts(tool);
            if (parts && this.#mcpOutside(s, parts.server) !== 'no') await this.#intake(s, 'mcp-outside', mcpSrcOf(parts), { tool: tool!, toolUseId: r.toolUseId });
          }
          const pw = s.writeUses?.get(r.toolUseId);
          if (!r.isError) await this.#recordWrite(s, r.toolUseId, r.text ?? '');
          else s.writeUses?.delete(r.toolUseId);
          // #git-sweep (§4a): after each Bash, gnomon_check or gnomon_run result (and a Paradigm `.purpose` write) in a
          // tainted session, the worktree's new content is recorded as file.written{tool:'sweep'}
          if (s.taint !== null && (tool === 'Bash' || isSweepVerb(tool) || (pw?.op !== undefined && /^paradigm_purpose([._]|$)/.test(pw.op)))) await this.#sweep(s);
        }
        // Aegis detector: a gated tool that ran (Claude accepted it, or it did not error) with no can_use_tool request
        for (const r of ev.toolResults) {
          const tool = s.toolNames.get(r.toolUseId);
          if (!tool || !ungatedDetectorCovers(tool) || s.requested.has(r.toolUseId)) continue; // #messaging-closure: names SendMessage and ListAgents
          if (r.decision === 'accept' || (r.decision === null && !r.isError)) {
            // F5: capped like the other half (UNASKED_ROW_CAP rows, then one count at exit)
            const u = this.#noteUnasked(s, 'ran');
            if (u.ranRows < UNASKED_ROW_CAP) {
              u.ranRows++;
              await this.#o.broker?.suspect?.(UNGATED_RAN_WHY, { hsid: s.hsid, tool, toolUseId: r.toolUseId.slice(0, 128), decision: decisionOfRow(r.decision) }, s.hsid).catch(() => undefined);
            }
          } else if (!ev.replay && s.replayLive) {
            // the tripwire's other half: Claude refused an always-asked tool by its own rules (a history replay is not judged)
            await this.#unaskedRefusal(s, tool, r, refusedTargets.get(r.toolUseId) ?? null);
          }
        }
        return;
      case 'permission-malformed': {
        // Aegis A5: a good id with a bad body is denied, never left hanging; one pending under that id is denied with it
        const dup = s.pending.get(ev.requestId);
        if (dup) {
          s.pending.delete(ev.requestId);
          dup.closedWhy = 'duplicate-request-id';
          await this.#o.broker?.suspect?.('duplicate-request-id', { hsid: s.hsid, requestId: ev.requestId, cardId: dup.cardId }, s.hsid).catch(() => undefined);
          if (dup.cardId) await this.#o.broker?.expire?.(dup.cardId, 'duplicate-request-id').catch(() => false);
        }
        await this.#write(s, drv.denyLine(ev.requestId, 'Denied: the permission request was malformed.'), { answer: 'deny', requestId: ev.requestId, why: 'malformed' });
        return;
      }
      case 'malformed':
        // Aegis A5: a can_use_tool line whose id cannot be answered
        if (ev.type === 'control_request.can_use_tool') await this.#o.broker?.suspect?.('malformed-permission-request', { hsid: s.hsid, bytes: ev.bytes }, s.hsid).catch(() => undefined);
        return;
      case 'control-cancel': {
        const e = s.pending.get(ev.requestId);
        if (!e) return; // an unknown requestId is never answered
        s.pending.delete(ev.requestId);
        e.closedWhy = 'cancelled';
        if (e.cardId) await this.#o.broker?.expire?.(e.cardId, 'cancelled').catch(() => false);
        return;
      }
      case 'control': {
        // 8.0:model-switch: the set_model answer, matched by request id (any other control_response is only logged)
        const w = ev.requestId !== null ? s.controlWaiters.get(ev.requestId) : undefined;
        if (w) {
          s.controlWaiters.delete(ev.requestId!);
          w({ subtype: ev.subtype, error: ev.error, errorCode: ev.errorCode });
        }
        return;
      }
      case 'mcp-message':
        // #kernel-mcp: answered OUTSIDE the stdout queue (a push waits on its card); exactly one answer per request
        void this.#onMcp(s, ev).catch(() => undefined);
        return;
      case 'control-request-unknown':
        if (ev.requestId !== null) await this.#write(s, drv.errorLine(ev.requestId, `unsupported control request: ${ev.subtype.slice(0, 64)}`), { answer: 'error', requestId: ev.requestId });
        return;
      default:
        return; // user replays, control responses, unknown types and malformed lines: logged above, never acted on
    }
  }

  /** #kernel-mcp: one JSON-RPC message to the kernel's own `gnomon` SDK server (any other server name: a control error). */
  async #onMcp(s: Session, ev: Extract<AdapterEvent, { kind: 'mcp-message' }>): Promise<void> {
    // #mod-tool-bridge: dispatched by server name FIRST, independent of the git verbs (win32 has none)
    const bridge = this.#o.modBridge;
    if (bridge && ev.serverName === MOD_BRIDGE_SERVER) {
      let line: string;
      try {
        // the caller, captured NOW: synchronously, before the first await, from the Session object ONLY. A `result`
        // line may splice turnIds while the call waits; nothing in ev.message ever reaches the stamp.
        // Only a tools/call has a caller: initialize, tools/list and the rest read nothing of the session.
        const m = ev.message as { method?: unknown } | null;
        const caller = m !== null && typeof m === 'object' && m.method === 'tools/call' ? this.#bridgeSession(s) : null;
        this.#bridgeDetect(s, ev.message);
        line = drv.mcpResponseLine(ev.requestId, await modBridgeAnswer(ev.message, bridge, () => (s.state === 'running' ? caller : null)));
      } catch {
        line = drv.errorLine(ev.requestId, 'the mod tool bridge could not answer'); // still exactly one answer
      }
      await this.#write(s, line, { answer: 'mcp', requestId: ev.requestId, channel: 'mods-mcp' });
      return;
    }
    // #mod-mcp-relay: only THIS session's relayed names (mergeDeskMcp().added ∩ relayed); exactly one answer each
    if (s.relay?.r.has(ev.serverName)) {
      s.relay.r.onMessage(ev.serverName, ev.requestId, ev.message);
      return;
    }
    // gnomon_checkpoint (#reset-checkpoint) rides the kernel server, which exists where the git verbs or the check verb do
    // #net-run-verb (§2f): gnomon_run is composed in ONLY for a guarded spawn (its proxy exists); others never list it
    const netRun = s.proxy !== null ? this.#netRun : undefined;
    // #repo-room: the four room tools, never for a loop session
    const room = s.loopOrigin ? undefined : this.#roomVerbs; // a loop session gets no room tools (spec 3.10)
    const verbs = this.#gitVerbs || this.#workCheck || netRun || room ? kernelVerbs(this.#gitVerbs, this.#workCheck, this.#checkpointVerb as never, netRun as never, room) : undefined;
    if (!verbs || ev.serverName !== KERNEL_MCP_SERVER) {
      await this.#write(s, drv.errorLine(ev.requestId, `no sdk mcp server named ${ev.serverName.slice(0, 64)}`), { answer: 'error', requestId: ev.requestId, channel: 'kernel-mcp' });
      return;
    }
    // Aegis 8.2.4 M4: a gnomon_check call is "permitted" only when its own can_use_tool request was allowed here (its
    // tool_use id spent from checkAllowed); the verb gives no auto pass otherwise
    const permitted = this.#checkPermitted(s, ev.message);
    const answer = await kernelMcpAnswer(ev.message, verbs, () => {
      if (s.state !== 'running') return null;
      const vs0 = this.#verbSession(s);
      const vs = netRun ? { ...vs0, run: this.#netRunExtra(s) } : vs0;
      return vs.work ? { ...vs, work: { ...vs.work, permitted } } : vs;
    });
    await this.#write(s, drv.mcpResponseLine(ev.requestId, answer), { answer: 'mcp', requestId: ev.requestId, channel: 'kernel-mcp' });
  }

  /**
   * #mod-tool-bridge: who is calling, read from the Session NOW. `turn` is the newest consumed outstanding turn (the
   * offer router's rule); none ⇒ null, and the call is refused `no-turn` (a background sub-agent's late call lands
   * there). `held` is Aegis M2: the EFFECTIVE mode, through the same function #onPermission uses (the stricter of the
   * chosen mode and the strictness ceiling), and the loop origin. The bridge refuses on it itself, because a settings
   * allow rule or a hook can let a tool run with no can_use_tool request at all.
   */
  #bridgeSession(s: Session): BridgeSession {
    const heldNow = (): BridgeSession['held'] => bridgeHeld({ loop: s.loopOrigin !== undefined, mode: this.#modeTransition(s, repoKeyOf([s.cwd, ...(s.worktree ? [s.worktree] : [])])), planApproved: s.planApproved });
    const i = Math.max(1, s.consumedTurns) - 1;
    const origin = s.turnOrigins[i];
    return {
      hsid: s.hsid,
      principal: s.principalId,
      agent: BRIDGE_AGENT_LABEL,
      turn: s.turnIds[i] ?? null,
      surface: origin === 'voice' || origin === 'voice-unverified' ? 'voice' : 'bridge',
      held: heldNow(),
      heldNow,
      rate: s.bridgeRate,
      running: () => s.state === 'running',
    };
  }

  /** The unasked-tool tripwire: one more unasked result of this kind (stops at UNASKED_COUNT_MAX). */
  #noteUnasked(s: Session, what: 'ran' | 'refused'): { ran: number; refused: number; rows: number; ranRows: number } {
    const u = (s.unasked ??= { ran: 0, refused: 0, rows: 0, ranRows: 0 });
    if (u[what] < UNASKED_COUNT_MAX) u[what]++;
    return u;
  }

  /**
   * The unasked-tool tripwire (Aegis gate E, defect A). A tool_result for an always-asked tool (ALWAYS_ASK_TOOLS) whose
   * tool_use id had NO can_use_tool request in this session, and which Claude Code refused by its own permission rules
   * (claudeRefusedAlone): Claude decided alone. That is RIGHT where the mirror is exact (a subpath, a file literal, a
   * steering glob: `<root>/.claude/**`, `~/.claude/**`): the rules exist so that Claude refuses those itself. So for
   * the four path tools the call's own path (`target`, from its tool_use input, as #noteWrite kept it: resolved
   * against the cwd the claude child runs in, and short enough to open) is judged by the kernel gate, deniedWrite
   * over the session's denyWrite. The kernel would deny it too ⇒ an expected mirror refusal: no row, no count. The
   * kernel would NOT deny it ⇒ the mirror is wider than the kernel deny: approval.suspect{why:'unasked-tool-refusal',
   * hsid, tool, toolUseId, decision, kernelDeny:'no'} and a count for status (unaskedOf). Bash names no path, and a
   * path tool whose input was not kept, or whose path spends the step budget, is not known either: the row is written
   * with kernelDeny:'unknown'. At most
   * UNASKED_ROW_CAP rows a session. Not judged: a call the kernel answered in any way (auto-pass, card or deny: its
   * request is in Session.requested); a tool_use this stream never showed (a call from before a restart); a tool the
   * policy removes by bare name (Bash on win32); Claude Code's own input errors. Never throws.
   */
  async #unaskedRefusal(s: Session, tool: string, r: { toolUseId: string; isError: boolean; decision: string | null; text?: string }, target: string | null): Promise<void> {
    try {
      if (!(ALWAYS_ASK_TOOLS as readonly string[]).includes(tool) || (this.#platform === 'win32' && tool === 'Bash') || !claudeRefusedAlone(r)) return;
      let kernelDeny: 'no' | 'unknown' = 'unknown';
      if (UNASKED_PATH_TOOLS.includes(tool) && target !== null && target !== '' && !target.includes('\u0000')) {
        const steps = new ResolveSteps();
        const denied = deniedWrite(target, s.policy.denyWrite, this.#platform, steps) !== null;
        if (!steps.spent) {
          if (denied) return; // the mirror did its job (another spelling of a denied file included: the kernel denies it as well)
          kernelDeny = 'no';
        }
      }
      const u = this.#noteUnasked(s, 'refused');
      if (u.rows >= UNASKED_ROW_CAP) return;
      u.rows++;
      await this.#o.broker?.suspect?.(UNASKED_REFUSAL_WHY, { hsid: s.hsid, tool, toolUseId: r.toolUseId.slice(0, 128), decision: decisionOfRow(r.decision), kernelDeny }, s.hsid).catch(() => undefined);
    } catch {
      /* a tripwire never breaks the stream it watches */
    }
  }

  /** Both halves at session exit: what each saw past UNASKED_ROW_CAP, as ONE row per half with the count. */
  async #closeUnasked(s: Session): Promise<void> {
    const u = s.unasked;
    if (!u) return;
    for (const [why, seen, rows] of [[UNASKED_REFUSAL_WHY, u.refused, u.rows], [UNGATED_RAN_WHY, u.ran, u.ranRows]] as const) {
      if (seen <= rows) continue;
      await this.#o.broker?.suspect?.(why, { hsid: s.hsid, coalesced: true, count: seen - rows, ...(seen >= UNASKED_COUNT_MAX ? { atLeast: true } : {}) }, s.hsid).catch(() => undefined);
    }
    u.rows = u.refused;
    u.ranRows = u.ran;
  }

  /** status.runModes.sessions[].unasked: a live session's unasked always-asked tool results (null: none seen). */
  unaskedOf(hsid: string): { ran: number; refused: number } | null {
    const u = this.#sessions.get(hsid)?.unasked;
    return u ? { ran: u.ran, refused: u.refused } : null;
  }

  /** #mod-tool-bridge: write this session's suspect row now and wait (bounded) for it to be in the log. */
  async #closeBridgeSuspect(s: Session): Promise<void> {
    s.bridgeSuspect?.flush();
    const set = s.bridgeSuspectPending;
    if (!set || set.size === 0) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all([...set]), new Promise((res) => (timer = setTimeout(res, MOD_BRIDGE_LIMITS.receiptWaitMs)))]);
    clearTimeout(timer);
  }

  /**
   * #mod-tool-bridge: at daemon stop, BEFORE the children are stopped and the log closes: every live session's
   * suspect row and the bridge's counter rows are written and awaited (bounded), so a shutdown loses none.
   */
  async flushBridge(): Promise<void> {
    for (const s of this.#sessions.values()) await this.#closeBridgeSuspect(s).catch(() => undefined);
    await this.#o.modBridge?.flush().catch(() => undefined);
  }

  /**
   * #mod-tool-bridge detector (the ungated-tool detector, extended): a bridge `tools/call` whose
   * `_meta["claudecode/toolUseId"]` matches no can_use_tool request the kernel allowed is SUSPECT (an allow rule in a
   * settings layer, a hook, or a forged line skipped the request). It never blocks: the call is served or refused by
   * the bridge's own gates alone. A matched id is spent. Folded to one approval.suspect row per session per 10 s
   * window, with a count; the row names no message field.
   */
  #bridgeDetect(s: Session, message: unknown): void {
    const obj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
    if (s.state !== 'running' || !obj(message) || message.method !== 'tools/call') return; // a dead session gets no fold
    const params = Object.hasOwn(message, 'params') && obj(message.params) ? message.params : {};
    const meta = Object.hasOwn(params, '_meta') && obj(params._meta) ? params._meta : null;
    const raw: unknown = meta !== null && Object.hasOwn(meta, BRIDGE_TOOL_USE_ID_KEY) ? meta[BRIDGE_TOOL_USE_ID_KEY] : undefined;
    const id = typeof raw === 'string' && BRIDGE_TOOL_USE_ID.test(raw) ? raw : null;
    if (id !== null && s.bridgeAllowed.delete(id)) return;
    const suspect = this.#o.broker?.suspect;
    if (typeof suspect !== 'function') return;
    s.bridgeSuspect ??= new RowFold({
      perWindow: 0, // never an individual row: one counted row per window
      windowMs: BRIDGE_SUSPECT_WINDOW_MS,
      now: this.#o.bridgeNow ?? (() => performance.now()),
      field: 'byWhy',
      base: { hsid: s.hsid, server: MOD_BRIDGE_SERVER },
      write: (payload) => {
        const p = (this.#o.broker?.suspect?.('ungated-tool-use', payload, s.hsid) ?? Promise.resolve()).catch(() => undefined);
        const set = (s.bridgeSuspectPending ??= new Set());
        set.add(p);
        void p.finally(() => set.delete(p));
      },
    });
    s.bridgeSuspect.hit(id !== null ? 'unmatched' : raw === undefined ? 'missing' : 'malformed', {});
  }

  /**
   * The roots an edit is judged against (auto-edits, scoped edit rules): each kernel worktree under the session roots
   * FIRST (so a path inside `.gnomon/worktrees/<name>` is relative to that worktree, its own gate-class files still
   * cards), then the cwd and the worktree root. Worktrees are listed only when this session can have them (#git-verbs).
   */
  #editRoots(s: Session): string[] {
    const roots = [s.cwd, ...(s.worktree ? [s.worktree] : [])];
    return this.#gitVerbs ? [...roots.flatMap((r) => kernelWorktreeDirs(r)), ...roots] : roots;
  }

  /** Aegis M2 (round 1): are the kernel git verbs served to this platform's sessions? Never on win32 (the constructor drops them). */
  kernelVerbsServed(): boolean {
    return this.#gitVerbs !== undefined;
  }

  /** #git-verbs: what a verb needs to know about the session, read now (the effective mode at this call). */
  /** #intake-sources: hold a tool_use's source until its result; an evicted bash or skill id taints at once (fail closed) */
  async #holdSrc(s: Session, toolUseId: string, src: IntakeSrc): Promise<void> {
    for (const [id, dropped] of boundedSrc(s.intakeSrcs, toolUseId, src)) {
      // web ids are covered by the webUses bound (its eviction taints); bash and skill ids have only this map
      if (dropped.kind === 'bash' || dropped.kind === 'skill') await this.#intake(s, causeOfSrc(dropped), dropped, { tool: toolOfSrc(dropped), toolUseId: id });
    }
  }

  /** #intake-sources (plugin-skill): the skill's body arrived (or its line was passed by another): one intake */
  #skillFire(s: Session): Promise<void> {
    const b = s.skillBody;
    s.skillBody = null;
    return b ? this.#intake(s, 'plugin-skill', b.src, { tool: 'Skill', toolUseId: b.toolUseId }) : Promise.resolve();
  }

  /** #mcp-outside: the daemon port's answer for this session's server name (absent: the kernel's own and first-party are no) */
  /** Aegis 8.2.4 M7: does this Claude Code MCP tool's server have egress (outside `yes` or `unknown`; unparseable ⇒ yes)? */
  #mcpEgress(s: Session, toolName: string): boolean {
    const m = /^mcp__([A-Za-z0-9][A-Za-z0-9_-]{0,63})__/.exec(toolName);
    return m ? this.#mcpOutside(s, m[1]!) !== 'no' : true;
  }

  #mcpOutside(s: Session, server: string): 'yes' | 'no' | 'unknown' {
    // the kernel's own verb server and the mod bridge are exempt by construction (their names are reserved)
    if (server === KERNEL_MCP_SERVER || server === MOD_BRIDGE_SERVER) return 'no';
    try {
      if (this.#o.mcpOutsideOf) return this.#o.mcpOutsideOf(s.hsid, server);
      if (server === 'paradigm' && this.#o.firstPartyMcp?.(s.hsid) === true) return 'no';
      return 'unknown';
    } catch {
      return 'unknown';
    }
  }

  /** #intake-sources (bash-network): the repo's origins and remotes, read once per session (the first Bash request) */
  #netCtx(s: Session): Promise<NetClassContext> {
    s.netCtx ??= (async () => {
      let remotes: Record<string, string> = {};
      try {
        remotes = await (this.#o.remotesOf ?? gitRemotes)(s.worktree ?? s.cwd);
      } catch {
        remotes = {};
      }
      const origin = Object.hasOwn(remotes, 'origin') ? remotes.origin : undefined;
      return { repoOrigins: origin ? [origin] : [], remotes };
    })();
    return s.netCtx;
  }

  /**
   * #intake-sources (C4): note an editing tool_use's target or a first-party Paradigm write until its result (bounded).
   * The target is resolved against the session's cwd (where the claude child runs), then capped: a relative path and one
   * padded with `./` are recorded as the file they name; a path too long to open names no file.
   */
  #noteWrite(s: Session, toolUseId: string, tool: string, input: unknown): void {
    const raw = editPathOf(tool, input);
    const abs = raw !== null ? path.resolve(s.cwd, raw) : null;
    const target = abs !== null && !tooLongToOpen(abs) ? abs : null;
    const pw = target === null && this.#o.firstPartyMcp?.(s.hsid) === true ? paradigmWriteOf(tool, input) : null;
    if (target === null && pw === null) return;
    const m = (s.writeUses ??= new Map());
    m.set(toolUseId, target !== null ? { tool, path: target } : { tool, op: pw!.op, ...(pw!.id ? { id: pw!.id } : {}) });
    while (m.size > TOOL_ID_CAP) m.delete(m.keys().next().value as string);
  }

  /**
   * #intake-sources (C4, recorded only): an accepted edit result writes file.written{hsid, path (repo-relative), tool,
   * postHash, tainted} (the kernel hashes the file NOW, after the result line); an accepted first-party Paradigm write
   * writes paradigm.written{hsid, op, id?, tainted}. A path outside the session roots or unreadable is not recorded.
   * #repo-room: an accepted edit whose file.written row did not land (its path is one the row's closed check refuses, or
   * one `#repoRel` does not place) is told to the room by a call, so its footprint and overlap do not depend on the name.
   */
  async #recordWrite(s: Session, toolUseId: string, resultText = ''): Promise<void> {
    const w = s.writeUses?.get(toolUseId);
    if (!w) return;
    s.writeUses!.delete(toolUseId);
    const tainted = s.taint !== null;
    if (w.path !== undefined) {
      // #file-marks (D5): the row names its repo (repoKeyOf) and root (the realpath it was written under); a write into
      // the cwd's Claude memory dir (outside the roots) is its own repo, memory:<dir>
      const rel = this.#repoRel(s, w.path);
      const place = rel ? { repo: this.#repoKey(s), root: rel.root, rel: rel.rel, abs: rel.abs } : ((m) => (m ? { ...m, abs: path.join(m.root, m.rel) } : null))(memoryPlace(w.path, claudeMemoryDirs(s.cwd, this.#userHome())));
      if (place === null) return this.#roomWrote(s, w.path);
      let postHash: string;
      try {
        postHash = `sha256:${createHash('sha256').update(await fs.promises.readFile(place.abs)).digest('hex')}`;
      } catch {
        // gone or unreadable by now: there is no hash to record, and the write still happened
        if (rel !== null) this.#roomWrote(s, place.abs);
        return;
      }
      if (tainted) {
        s.writtenAfter = (s.writtenAfter ?? 0) + 1;
        if (rel === null || steeringPath(place.rel)) s.steersAfter = (s.steersAfter ?? 0) + 1;
      }
      const landed = await this.#markLog('file.written', { hsid: s.hsid, path: place.rel, tool: w.tool, postHash, tainted, repo: place.repo, root: place.root }, { session: s.hsid });
      // the Claude memory folder (rel null) is in no checkout
      if (!landed && rel !== null) this.#roomWrote(s, place.abs);
      return;
    }
    if (w.op === undefined) return;
    if (tainted) {
      s.writtenAfter = (s.writtenAfter ?? 0) + 1;
      if (paradigmSteers(w.op)) s.steersAfter = (s.steersAfter ?? 0) + 1;
    }
    // #paradigm-id-scan (D5): the id a create minted, parsed from its result; none ⇒ the row has no id (id-unknown for
    // the content families only; reindex and `.purpose` writes are not: the sweep marks the `.purpose` path)
    const id = paradigmWriteIdOf(w.op, resultText, w.id);
    await this.#markLog('paradigm.written', { hsid: s.hsid, op: w.op, ...(id ? { id } : {}), tainted }, { session: s.hsid });
  }

  /**
   * #repo-room: an accepted edit that left no file.written row, by the realpath of its file; for one gone by now, of the
   * folder it was in. A macOS alias is taken off first where the SAME file is there without it (`unaliasedReal`: no
   * realpath call collapses one). The agent chose the path: one that spends the step budget goes as written. The room
   * places it under the roots it tracks and drops anything outside them, and a file named by inode with it. Never
   * throws into the result path.
   */
  #roomWrote(s: Session, file: string): void {
    try {
      let at = unaliasedReal(file, this.#platform);
      try {
        at = realpathLoose(at);
      } catch {
        /* UnresolvablePath: as written */
      }
      this.#o.room?.wrote?.(s.hsid, at);
    } catch {
      /* the room could not take it */
    }
  }

  /** #file-marks: write a mark row and fold it into the live marks (a row that fails to append is not folded) */
  async #markLog(kind: string, payload: Record<string, unknown>, ids: { session?: string } = {}): Promise<boolean> {
    try {
      await this.#o.log(kind, payload, ids);
    } catch {
      return false;
    }
    this.#marks.apply(kind, payload);
    return true;
  }

  /**
   * #file-marks: the session's repo key, #always-rules' ruleRepoKeyOf (the git common dir, domain-separated and
   * re-clone-discriminated; the root-set key when that cannot be resolved), so every worktree of a repo shares its marks.
   * Cached with the session's rule keys (the first of ruleRepoKeysOf).
   */
  #repoKey(s: Session): string {
    return (s.ruleKeys ??= ruleRepoKeysOf([s.cwd, ...(s.worktree ? [s.worktree] : [])]))[0]!;
  }

  /** #file-marks (§4b): the live mark store (the daemon's review RPCs read and write through it) */
  get marks(): MarkWatch {
    return this.#marks;
  }

  /** #file-marks (§4b, F12): the live marks on what a new session in these roots stages or loads (never throws) */
  #spawnContextHits(roots: readonly string[], cwd: string, userHome: string): MarkHit[] {
    try {
      return this.#marks.contextHits(roots, claudeMemoryDirs(cwd, userHome));
    } catch {
      return [];
    }
  }

  /** §4b auto-recovery (never throws: a failed fold leaves recovery on, as today) */
  #recoveryLive(repo: string): boolean {
    try {
      return this.#marks.recoveryLive(repo);
    } catch {
      return false;
    }
  }

  /**
   * Aegis 824 H7: the files a gnomon_run command names (#command-words) that carry a mark: a marked file (by path or by
   * content), or a directory holding one. Returned relative to `cwd`, at most 16. One PathLookup for the command.
   * `unchecked` (Aegis S1): the words do not settle every file the shell would open, a
   * `../` path is not there from this folder, a check threw (its steps were spent,
   * or a lookup failed), or names were left when 16 were found. The names found stay, so an operand that spends the
   * budget cannot take a marked file's name off the card. With no file mark anywhere there is nothing to say.
   */
  #markedOperands(cwd: string, command: string): NetRunMarks {
    if (!this.#marks.anyFile()) return { marked: [], unchecked: false };
    const look = new PathLookup();
    const out: string[] = [];
    const words = commandWords(command);
    let unchecked = words.unsettled;
    for (const op of words.names) {
      // resolved first (string work only), then measured: an operand padded with `./` is a plain path once resolved
      const abs = path.resolve(cwd, op);
      if (tooLongToOpen(abs)) {
        unchecked ||= climbsOut(op);
        continue;
      }
      const rel = path.relative(cwd, abs) || '.';
      if (out.includes(rel)) continue;
      if (out.length >= 16) {
        unchecked = true;
        break;
      }
      let hit: unknown;
      try {
        const real = look.real(abs);
        let dir = false;
        try {
          dir = fs.statSync(real).isDirectory();
        } catch {
          unchecked ||= climbsOut(op); // not there from this folder: the command may read it from another
        }
        hit = dir ? this.#marks.scopeHit(abs, look) : this.#marks.readHit(abs, null, look);
      } catch {
        unchecked = true;
        continue;
      }
      if (hit) out.push(rel);
    }
    return { marked: out, unchecked };
  }

  /** #file-marks (F8): the repo's live marks on non-doc files (never throws) */
  #unreviewed(s: Session): number {
    try {
      return this.#marks.codeMarks(this.#repoKey(s));
    } catch {
      return 0;
    }
  }

  /** #file-marks (§4b): is this tool_use one whose result may carry a file's text (or a Paradigm entry's)? */
  #readClass(s: Session, tool: string): boolean {
    if (tool === 'Read' || tool === 'Grep' || tool === 'Bash') return true;
    return tool.startsWith(FIRST_PARTY_TOOL_PREFIX) && this.#o.firstPartyMcp?.(s.hsid) === true;
  }

  /**
   * Aegis 824 L3: the read check fails closed. A read whose check threw, or whose id was evicted unresolved, taints a
   * clean session (inherited-file) when its repo has a live mark, or the mark of a deleted file (a copy may still hold
   * its text); that mark is the named source. Neither in the repo: nothing the read could have brought back, nothing to
   * do. A check that spent its steps on a path the session chose may have been led into another repo, so there any live
   * or deleted file's mark at all taints.
   */
  async #readFailClosed(s: Session, tool: string, toolUseId: string, why: 'check-failed' | 'check-spent' | 'evicted'): Promise<void> {
    if (s.taint !== null) return;
    let hit: MarkHit | ParadigmIdHit | null;
    try {
      hit = this.#marks.liveHit(this.#repoKey(s)) ?? (why === 'check-spent' ? this.#marks.anyFileHit() : null);
    } catch (err) {
      this.#o.logger?.component('#file-marks').warn('read fail-closed lookup failed', { tool, why, err: String(err).slice(0, 200) });
      return;
    }
    if (!hit) return;
    this.#o.logger?.component('#file-marks').warn('read check lost; tainting (fail closed)', { tool, why, toolUseId });
    const via = tool === 'Read' || tool === 'Grep' || tool === 'Bash' ? tool : 'paradigm';
    await this.#intake(s, 'inherited-file', fileSrcOf(hit, 'op' in hit ? 'paradigm' : via), { tool, toolUseId });
  }

  /**
   * #file-marks (§4b, F7): the live mark a read-class result brings back into a CLEAN session, or null. Synchronous
   * (the stream reader runs it before the next line). A tainted session's reads add nothing (it is tainted already).
   * A check that throws returns 'failed', or 'spent' when its paths took more steps than one result gets (PathLookup;
   * Aegis 824 L3: the caller fails closed, #readFailClosed).
   */
  #readHit(s: Session, tool: string, input: unknown, r: { isError: boolean; text?: string }): ((MarkHit | ParadigmIdHit) & { via: 'Read' | 'Grep' | 'Bash' | 'paradigm' }) | 'failed' | 'spent' | null {
    if (s.taint !== null) return null;
    const look = new PathLookup(); // one for the whole result, however many paths it names
    try {
      if (!this.#marks.any()) return null;
      const inp = input !== null && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
      const cwd = s.cwd;
      const repo = this.#repoKey(s);
      const abs = (p: string, base = cwd): string => path.resolve(base, p);
      const fileOrScope = (p: string): MarkHit | null => {
        const real = look.real(p);
        try {
          if (fs.statSync(real).isDirectory()) return this.#marks.scopeHit(p, look);
        } catch (err) {
          if (look.steps.spent) throw err;
          return this.#marks.scopeHit(p, look);
        }
        return this.#marks.readHit(p, repo, look);
      };
      if (tool === 'Read') {
        if (r.isError || typeof inp.file_path !== 'string') return null;
        const h = this.#marks.readHit(abs(inp.file_path), repo, look);
        return h ? { ...h, via: 'Read' } : null;
      }
      if (tool === 'Grep') {
        if (r.isError) return null;
        const g = grepContentPaths(r.text ?? '', input);
        if (g.kind === 'none') return null;
        for (const c of g.candidates) {
          const h = this.#marks.readHit(abs(c), repo, look);
          if (h) return { ...h, via: 'Grep' };
        }
        if (g.scope !== null) {
          const h = this.#marks.scopeHit(abs(g.scope || '.'), look);
          if (h) return { ...h, via: 'Grep' };
        }
        return null;
      }
      if (tool === 'Bash') {
        const command = typeof inp.command === 'string' ? inp.command : '';
        const home = this.#userHome();
        const rd = bashReaderOperands(command, { home });
        for (const p of rd.paths) {
          const h = fileOrScope(abs(p));
          if (h) return { ...h, via: 'Bash' };
        }
        const gc = gitContentScope(command, {
          home,
          isPath: (c, a) => {
            const real = look.real(path.resolve(cwd, c ?? '', a));
            try {
              fs.statSync(real);
              return true;
            } catch {
              return false;
            }
          },
        });
        const roots = [s.cwd, ...(s.worktree ? [s.worktree] : [])];
        for (const hit of gc.hits) {
          const scopes = hit.cwd === null || hit.repoWide ? roots : [...hit.paths.map((p) => abs(p, abs(hit.cwd!))), ...hit.topPaths.map((p) => abs(p, s.worktree ?? s.cwd))];
          for (const sc of scopes) {
            const h = this.#marks.scopeHit(sc, look);
            if (h) return { ...h, via: 'Bash' };
          }
        }
        if (rd.opaque || gc.opaque) {
          const h = this.#marks.scopeHit(cwd, look);
          if (h) return { ...h, via: 'Bash' };
        }
        return null;
      }
      // a first-party Paradigm read (a write's result is a write, recorded above; never a read check)
      if (paradigmWriteOf(tool, input)) return null;
      // Aegis 8.2.4 H3(b): an explicit recover / handoff read with a live tainted recovery write in this repo
      if (recoveryReadOf(tool, input)) {
        const rh = this.#marks.recoveryHit(repo);
        if (rh) return { ...rh, via: 'paradigm' };
      }
      const h = this.#marks.paradigmHit(r.text ?? '', repo);
      return h ? { ...h, via: 'paradigm' } : null;
    } catch (err) {
      this.#o.logger?.component('#file-marks').warn('read check failed', { tool, err: String(err).slice(0, 200) });
      return look.steps.spent ? 'spent' : 'failed';
    }
  }

  /** #git-sweep (§4a): take the baseline at first taint (the worktree's dirty files then are pre-taint content) */
  #sweepBaseline(s: Session): void {
    if (this.#sweeps.has(s.hsid)) return;
    const st = { base: new Map<string, Map<string, string | null>>(), mem: new Map<string, Map<string, string | null>>(), ready: Promise.resolve(), chain: Promise.resolve() };
    this.#sweeps.set(s.hsid, st);
    const roots = [...new Set([s.cwd, ...(s.worktree ? [s.worktree] : [])].map(realLoose))];
    st.ready = (async () => {
      // Aegis 8.2.4 H1: the cwd's Claude memory dirs (shared by every session in this cwd) are hashed too: a Bash write
      // there leaves a mark like an Edit does (repo memory:<dir>)
      for (const m of [...new Set(claudeMemoryDirs(s.cwd, this.#userHome()).map(realLoose))]) st.mem.set(m, await hashPaths(m, await memoryDirFiles(m)));
      for (const root of roots) {
        const paths = await gitSweepPaths(root, { timeoutMs: SWEEP_GIT_TIMEOUT_MS });
        if (paths === 'timeout') await this.#o.log('session.anomaly', { hsid: s.hsid, why: SWEEP_TIMEOUT_WHY }, { session: s.hsid }).catch(() => undefined);
        st.base.set(root, Array.isArray(paths) ? await hashPaths(root, paths) : new Map());
      }
    })().catch(() => undefined);
  }

  /**
   * #git-sweep (§4a): diff the worktree against the baseline and write file.written{tool:'sweep', tainted:true} for each
   * file whose content is new. Serialised per session; awaited by the caller (the stream reader, and the exit path).
   * A git call past SWEEP_GIT_TIMEOUT_MS is killed (the kernel's own git child only): no rows, sweep-timeout recorded.
   */
  #sweep(s: Session): Promise<void> {
    this.#sweepBaseline(s);
    const st = this.#sweeps.get(s.hsid)!;
    const head = s.rewindAnchor?.head ?? null;
    st.chain = st.chain.then(async () => {
      await st.ready;
      for (const [root, base] of st.base) {
        const paths = await gitSweepPaths(root, { anchorHead: head, timeoutMs: SWEEP_GIT_TIMEOUT_MS });
        if (paths === 'timeout') {
          await this.#o.log('session.anomaly', { hsid: s.hsid, why: SWEEP_TIMEOUT_WHY }, { session: s.hsid }).catch(() => undefined);
          continue;
        }
        if (paths === null) continue;
        const { changed, next } = sweepDiff(base, await hashPaths(root, paths));
        st.base.set(root, next);
        for (const c of changed) {
          s.writtenAfter = (s.writtenAfter ?? 0) + 1;
          if (steeringPath(c.path)) s.steersAfter = (s.steersAfter ?? 0) + 1;
          await this.#markLog('file.written', { hsid: s.hsid, path: c.path, tool: 'sweep', postHash: c.postHash, tainted: true, repo: this.#repoKey(s), root }, { session: s.hsid });
        }
      }
      // Aegis 8.2.4 H1: a memory dir is its own repo, memory:<dir>; every new file there steers a later session
      for (const [root, base] of st.mem) {
        const { changed, next } = sweepDiff(base, await hashPaths(root, await memoryDirFiles(root)));
        st.mem.set(root, next);
        for (const c of changed) {
          s.writtenAfter = (s.writtenAfter ?? 0) + 1;
          s.steersAfter = (s.steersAfter ?? 0) + 1;
          await this.#markLog('file.written', { hsid: s.hsid, path: c.path, tool: 'sweep', postHash: c.postHash, tainted: true, repo: `memory:${root}`, root }, { session: s.hsid });
        }
      }
    }).catch(() => undefined);
    return st.chain;
  }

  /** #intake-sources (C4): a path relative to the first session root (kernel worktree first) that holds it, '/'-separated */
  #repoRel(s: Session, p: string): { rel: string; abs: string; root: string } | null {
    if (!path.isAbsolute(p)) return null;
    const real = (x: string): string => {
      try {
        return fs.realpathSync(x);
      } catch {
        return x;
      }
    };
    const abs = real(p);
    for (const root of this.#editRoots(s).map(real)) {
      const rel = path.relative(root, abs);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
      const out = rel.split(path.sep).join('/');
      if (out.length > AUTO_WORK_PATH_MAX || out.split('/').some((x) => x === '' || x === '.' || x === '..')) return null;
      return { rel: out, abs, root };
    }
    return null;
  }

  /** #intake: a built-in web tool's result (or its evicted id): its source from the tool_use input, else a bare host */
  #intakeOfTool(s: Session, tool: string, toolUseId: string): Promise<void> {
    const cause = taintCauseOf(tool)!;
    const src = s.intakeSrcs.get(toolUseId) ?? webToolSrcOf(tool, null)!;
    s.intakeSrcs.delete(toolUseId);
    return this.#intake(s, cause, src, { tool, toolUseId });
  }

  /**
   * #intake (8.2.4 taint arc §1, §3b, §5): the ONE entry point every source of outside text calls (web here and in C3's
   * sources). Its synchronous prefix (run before the caller's first await) marks the taint (markTaint),
   * notes the intake in the session's ledger, freezes the rewind anchor at the first intake and runs the choice hook
   * (C5). Then it writes the cause's one session.tainted row, this intake's session.intake row and, at the first intake,
   * rewind.anchor (with the HEAD sha, read once). A row that fails to append keeps the flag and the ledger entry.
   *
   * `src` is closed by kind (never page text, never a full URL); `at` names the tool_use the outside text came back on.
   * Spawn causes (loop-origin, inherited) are not intakes (no src kind exists for them) and keep markTaint at spawn.
   */
  #intake(s: Session, cause: TaintCause, src: IntakeSrc, at?: { tool: string; toolUseId: string }): Promise<void> {
    const now = new Date().toISOString();
    const first = markTaint(s, cause, now);
    if (first) this.#sweepBaseline(s); // #git-sweep (§4a): the baseline is the worktree at first taint
    const place = s.chain.placeOf(at?.toolUseId);
    const row: IntakeRow = {
      hsid: s.hsid, uuid: s.uuid, intakeId: `intake:${ulid()}`, cause, ...(at ? { tool: at.tool, toolUseId: at.toolUseId } : {}), at: now, via: place.via,
      ...(place.subagentType ? { subagentType: place.subagentType } : {}), src,
    };
    ledgerAdd(s.outside, row);
    const anchor: RewindAnchor | null = s.rewindAnchor === null ? (s.rewindAnchor = { ...place.point, at: now }) : null;
    // #net-guard (§2b): the first intake arms the guard in this same tick: from here every can_use_tool is held
    const arm = s.netGuard === 'off' && this.#guardAvailable();
    if (arm) s.netGuard = 'arming';
    const ask = this.#intakeChoice(s, row);
    // Aegis 8.2.4 B1 (c): the human's user layer auto-allows an MCP server of this (untainted-at-spawn) session, so a
    // call could run without the can_use_tool the hold waits on: stop the turn now, while the choice is pending
    if (ask && s.allowBypass && s.state === 'running') this.#stdin(s, drv.interruptLine());
    return (async () => {
      if (first) await this.#taintRow(s, cause, at);
      if (arm) await this.#guardRow(s, 'arming');
      await this.#o.log('session.intake', row as unknown as Record<string, unknown>, { session: s.hsid }).catch(() => undefined);
      if (anchor) {
        const head = await this.#headOf(s.worktree ?? s.cwd);
        if (head) anchor.head = head;
        await this.#o.log('rewind.anchor', { hsid: s.hsid, uuid: s.uuid, ...(anchor.messageUuid ? { messageUuid: anchor.messageUuid } : {}), chainDigest: anchor.chainDigest, ...(head ? { head } : {}) }, { session: s.hsid }).catch(() => undefined);
      }
      // #outside-text-choice: the card follows its intake's rows (the hold began synchronously, above)
      if (ask) await this.#raiseOutsideText(s, row).catch(() => undefined);
      // #net-guard (F2): an up-front Allow whose result tainted is Continue: respawn now
      else if (s.netGuard === 'arming' && s.taintChoice === 'continue') this.#startGuard(s);
    })();
  }

  /**
   * #outside-text-choice (arky-plan §2a, §2b): called SYNCHRONOUSLY inside #intake, in the same tick as the flag, so the
   * choice state is set before the next queued line. At most once per session:
   *   - loop sessions and sessions tainted at spawn (loop-origin, inherited) are never asked;
   *   - an intake whose tool_use came from an up-front card the human allowed is Continue (via card, the first Allow's
   *     card id): taint.choice{continue, via:'card', cardId}, and no prompt follows (G-TNT-15);
   *   - otherwise taintChoice = 'pending' NOW (requests from here on are held) and true is returned: #intake raises the
   *     outside-text card right after this intake's rows.
   */
  #intakeChoice(s: Session, row: IntakeRow): boolean {
    if ((s.taintChoice ?? null) !== null || s.loopOrigin !== undefined) return false;
    if (s.taint && (s.taint.cause === 'loop-origin' || s.taint.cause === 'inherited')) return false;
    if (s.contextMarks?.length) return false; // F12: a spawn-time marked context is a spawn cause (guarded, banner, no prompt)
    const up = s.upfrontAllowed;
    if (up && row.toolUseId !== undefined && up.has(row.toolUseId)) {
      const cardId = up.values().next().value as string;
      s.taintChoice = 'continue';
      s.upfrontAllowed = undefined;
      void this.#o.log('taint.choice', { hsid: s.hsid, choice: 'continue', via: 'card', cardId }, { session: s.hsid }).catch(() => undefined);
      return false;
    }
    s.taintChoice = 'pending';
    s.upfrontAllowed = undefined;
    s.taintCard = { cardId: null, at: row.at, intakeId: row.intakeId };
    s.choiceRow = row;
    return true;
  }

  /** #outside-text-choice (§2a): the source an intake-class request would bring in, or null (not intake-class) */
  #upfrontSrc(s: Session, ev: Extract<AdapterEvent, { kind: 'permission-request' }>): { cause: TaintCause; src: IntakeSrc } | null {
    const web = taintCauseOf(ev.toolName);
    if (web) {
      const src = (ev.toolUseId !== null ? s.intakeSrcs.get(ev.toolUseId) : undefined) ?? webToolSrcOf(ev.toolName, ev.input);
      return src ? { cause: web, src } : null;
    }
    const held = ev.toolUseId !== null ? s.intakeSrcs.get(ev.toolUseId) : undefined;
    if (ev.toolName === 'Bash' && held?.kind === 'bash') return { cause: 'bash-network', src: held };
    if (held?.kind === 'skill') return { cause: 'plugin-skill', src: held };
    const parts = mcpToolParts(ev.toolName);
    if (parts && this.#mcpOutside(s, parts.server) !== 'no') return { cause: 'mcp-outside', src: mcpSrcOf(parts) };
    return null;
  }

  /** #outside-text-choice: rewind's state for the card and status (C7 owns the probe; no anchor ⇒ no-anchor, else off) */
  #rewindState(s: Session): { rewind: 'available' } | { rewind: 'unavailable'; why: RewindWhy } {
    if (s.rewindAnchor === null) return { rewind: 'unavailable', why: 'no-anchor' };
    if (s.rewindRefused) return { rewind: 'unavailable', why: s.rewindRefused };
    let mode: string = 'off';
    try {
      mode = this.#o.rewindMode?.() ?? 'off';
    } catch {
      mode = 'off';
    }
    return mode === 'off' ? { rewind: 'unavailable', why: 'off' } : { rewind: 'available' };
  }

  /**
   * #outside-text-choice (§2b, Luna §2): raise the outside-text card. Kernel-owned (requested by the session, detail
   * by:'gnomon'), session-bound, never expires (broker NEVER_EXPIRE). Rewind is left out when unavailable, with rewindWhy.
   * A raise that fails (no broker) leaves no prompt: the choice goes back to null and the held requests are released,
   * so the next intake asks again (the taint clamp stays on either way).
   */
  async #raiseOutsideText(s: Session, row: IntakeRow): Promise<void> {
    const b = this.#o.broker;
    const rw = this.#rewindState(s);
    const decisions = rw.rewind === 'available' ? (['continue', 'rewind', 'checkpoint'] as const) : (['continue', 'checkpoint'] as const);
    const repoKey = repoKeyOf([s.cwd, ...(s.worktree ? [s.worktree] : [])]);
    const mode = this.#modeTransition(s, repoKey);
    const lines = [OUTSIDE_TEXT_TITLE, `${taintCauseSentence(viewOfRow(row))}.`, ...outsideTextBody(taintConsequence(mode)), ...(rw.rewind === 'unavailable' ? [`Rewind isn't available here: ${REWIND_WHY_WORDS[rw.why]}.`] : [])];
    const detail = { op: 'outside-text', hsid: s.hsid, intakeId: row.intakeId, cause: row.cause, at: row.at, by: 'gnomon', rewind: rw.rewind, ...(rw.rewind === 'unavailable' ? { rewindWhy: rw.why } : {}), voice: 'continue-only' };
    let cardId: string | null = null;
    try {
      if (b && typeof b.decisionOf === 'function') cardId = (await b.raise({ kind: 'outside-text', requestedBy: s.principalId, hsid: s.hsid, attended: true, detail, lines, decisions: decisions as never })).cardId;
    } catch {
      cardId = null;
    }
    if (s.taintChoice !== 'pending' || s.taintCard?.intakeId !== row.intakeId) {
      if (cardId) await b?.expire?.(cardId, 'answered').catch(() => false);
      return;
    }
    if (!cardId || !b) {
      s.taintChoice = null;
      s.taintCard = null;
      // #net-guard: no prompt could be raised, so nothing waits on a choice: the guard respawns (it denies the held)
      if (s.netGuard === 'arming') this.#startGuard(s);
      else this.#releaseHeld(s);
      return;
    }
    s.taintCard.cardId = cardId;
    const id = cardId;
    void b.decisionOf!(id).then(
      (d) => this.#decideOutsideText(s, id, d),
      () => undefined,
    ).catch(() => undefined);
  }

  /**
   * #outside-text-choice (§2b–2d): the human's (or voice's Continue) decision on the outside-text card. Continue writes
   * taint.choice{continue, via:'prompt'} and releases the held requests in order through #onPermission. Rewind or
   * Checkpoint writes taint.choice{rewind|checkpoint, via:'prompt'}, denies the held requests (HELD_RESET_LINE, why
   * held-reset) and hands the session to the C6 / C7 hooks; the session stays held. Anything else (expired with the
   * session) changes nothing.
   */
  async #decideOutsideText(s: Session, cardId: string, d: string): Promise<void> {
    if (s.taintChoice !== 'pending' || s.taintCard?.cardId !== cardId) return;
    if (d === 'continue') {
      s.taintChoice = 'continue';
      s.taintCard = null;
      await this.#o.log('taint.choice', { hsid: s.hsid, choice: 'continue', via: 'prompt', cardId }, { session: s.hsid }).catch(() => undefined);
      // #net-guard (F2): Continue is the respawn; the held requests are denied there, never released unguarded
      if (s.netGuard === 'arming') this.#startGuard(s);
      else this.#releaseHeld(s);
      return;
    }
    if (d === 'rewind' || d === 'checkpoint') {
      s.taintChoice = 'reset';
      s.taintCard = null;
      s.resetVia = d;
      await this.#o.log('taint.choice', { hsid: s.hsid, choice: d, via: 'prompt', cardId }, { session: s.hsid }).catch(() => undefined);
      const held = (s.held ?? []).splice(0);
      for (const ev of held) await this.#write(s, drv.denyLine(ev.requestId, HELD_RESET_LINE), { answer: 'deny', requestId: ev.requestId, why: HELD_RESET_WHY, ...(ev.toolUseId !== null ? { toolUseId: ev.toolUseId } : {}) });
      if (d === 'rewind') await this.#resetRewind(s);
      else await this.#resetCheckpoint(s);
    }
  }

  /** #outside-text-choice (§2c): release the held requests in order, through the normal #onPermission, in line order */
  #releaseHeld(s: Session): void {
    s.heldRelease = true;
    const run = async (): Promise<void> => {
      s.heldRelease = false;
      const held = (s.held ?? []).splice(0);
      for (const ev of held) await this.#onPermission(s, ev);
    };
    if (s.enqueue) s.enqueue(run);
    else void run().catch(() => undefined);
  }

  /**
   * #session-rewind (arky-plan §3c–3d, C7): the human chose `Rewind to before it came in`. The session stays held while
   * the kernel reads the old transcript up to the anchor and recomputes chainDigest (a mismatch writes
   * rewind.refused{transcript-changed}, turns Rewind off for this session and raises the outside-text card again with
   * Continue and Checkpoint). Then rewindSpawn forks the conversation into a new session; a spawn that fails leaves this
   * session held and shows the card again.
   */
  async #resetRewind(s: Session): Promise<void> {
    const a = s.rewindAnchor;
    const root = s.worktree ?? s.cwd;
    if (a === null) return this.#reoffer(s);
    if (a.messageUuid) {
      const v = verifyTranscriptPrefix(findTranscript(this.#claudeProjectsDir(), s.uuid), { messageUuid: a.messageUuid, chainDigest: a.chainDigest });
      if (!v.ok) {
        s.rewindRefused = v.why;
        await this.#o.log('rewind.refused', { hsid: s.hsid, why: v.why }, { session: s.hsid }).catch(() => undefined);
        return this.#reoffer(s);
      }
    }
    try {
      await this.rewindSpawn(s.owner, { fromHsid: s.hsid, oldUuid: s.uuid, open: { cwd: s.cwd, worktree: s.worktree ?? null, model: s.model === 'claude' ? null : s.model }, anchor: a, root });
    } catch (err) {
      this.#o.logger?.component('#session-rewind').warn('rewind spawn failed; the session stays held', { hsid: s.hsid, error: err instanceof Error ? err.message : String(err) });
      if (this.#sessions.get(s.hsid) === s && s.state === 'running') await this.#reoffer(s);
    }
  }

  /** #session-rewind: back to the choice (pending, held) with the outside-text card raised again; Rewind follows #rewindState */
  async #reoffer(s: Session): Promise<void> {
    s.taintChoice = 'pending';
    s.resetVia = undefined;
    const row = s.choiceRow;
    if (!row) return;
    s.taintCard = { cardId: null, at: row.at, intakeId: row.intakeId };
    await this.#raiseOutsideText(s, row).catch(() => undefined);
  }

  /** ~/.claude/projects of the user home sessions run under (Claude Code's transcripts) */
  #claudeProjectsDir(): string {
    return path.join(this.#userHome(), '.claude', 'projects');
  }

  /** #session-rewind: which conversation a fork-open forks (private to rewindSpawn; never from a client request) */
  readonly #forkOf = new WeakMap<OpenRequest, { from: string; at: string }>();

  /**
   * #session-rewind (§3c, live or ended): build the since list (kernel rows after the anchor, git against the anchor HEAD),
   * then open the new session: a new hsid, the kernel-minted uuid N, `--resume <old> --fork-session --session-id N
   * --resume-session-at <anchor>` (no messageUuid: the anchor is the session start, so a plain new session), resetFrom
   * {via:'rewind'} (PARADIGM_AUTO_RECOVERY=0), no taint and no inherited row (#inheritsTaint is never asked: no resume).
   * Then rewind.since on the new session, the old session stops (reason reset) if it is live here, session.reset links
   * the two, and the title is carried. A spawn that fails throws and leaves the old session as it was.
   */
  async rewindSpawn(principal: string, r: { fromHsid: string; oldUuid: string; open: { cwd: string; worktree: string | null; model: string | null }; anchor: { messageUuid?: string; chainDigest: string; at: string; head?: string }; root: string; since?: ReturnType<typeof buildSince> }): Promise<{ hsid: string; sinceHash: string }> {
    const since = r.since ?? (await this.rewindSince(r.fromHsid, r.anchor, r.root));
    const model = r.open.model && r.open.model !== 'claude' ? r.open.model : undefined;
    const req: OpenRequest = { principal, principalClass: 'human', attended: true, cwd: r.open.cwd, ...(r.open.worktree ? { worktree: r.open.worktree } : {}), ...(model ? { model } : {}), ...this.#carriedMode(r.fromHsid, r.open), resetFrom: { hsid: r.fromHsid, via: 'rewind' } };
    if (r.anchor.messageUuid) this.#forkOf.set(req, { from: r.oldUuid, at: r.anchor.messageUuid });
    const to = await this.open(req);
    const ns = this.#sessions.get(to.hsid);
    if (ns) {
      ns.sinceNote = since.text;
      if (r.anchor.messageUuid) ns.chain.seed({ messageUuid: r.anchor.messageUuid, chainDigest: r.anchor.chainDigest, turn: 0 });
    }
    await this.#o.log('rewind.since', { hsid: to.hsid, fromHsid: r.fromHsid, ...(r.anchor.messageUuid ? { anchor: r.anchor.messageUuid } : {}), anchorAt: r.anchor.at, note: since.note, flagged: since.flagged, sinceHash: since.sinceHash }, { session: to.hsid });
    const old = this.#sessions.get(r.fromHsid);
    if (old) await this.#stopSession(old, 'reset').catch(() => undefined);
    await this.#o.log('session.reset', { fromHsid: r.fromHsid, toHsid: to.hsid, via: 'rewind', ...(r.anchor.messageUuid ? { anchor: r.anchor.messageUuid } : {}) }, { session: to.hsid });
    await this.#o.carryName?.(principal, r.fromHsid, to.hsid).catch(() => undefined);
    return { hsid: to.hsid, sinceHash: since.sinceHash };
  }

  /**
   * S1 (T-2026-12-23-003): the run mode a reset or rewound session is opened with: the old session's own mode (live or
   * ended) when it counts and is no looser than its repo's; a looser one is never carried. An EQUAL one is: an ended
   * session's repo mode is read with no folder, so a root-signed default looser than it may not show here.
   */
  #carriedMode(fromHsid: string, open: { cwd: string; worktree?: string | null }): { runMode?: RunMode } {
    try {
      const v = this.#o.runMode?.(fromHsid, repoKeyOf([open.cwd, ...(open.worktree ? [open.worktree] : [])]));
      return v?.source === 'session' && v.chosen && v.repoMode && MODE_RANK[v.chosen] <= MODE_RANK[v.repoMode] ? { runMode: v.chosen } : {};
    } catch {
      return { runMode: 'manual' }; // an unreadable mode never loosens anything (#modeTransition)
    }
  }

  /** #session-rewind (§3d): the since list of `fromHsid` after its anchor (kernel rows and git only) */
  async rewindSince(fromHsid: string, anchor: { at: string; head?: string }, root: string): Promise<ReturnType<typeof buildSince>> {
    let rows: Iterable<ResetLogRow> = [];
    try {
      rows = this.#o.rewindRows?.() ?? [];
    } catch {
      rows = [];
    }
    const git = await (this.#o.rewindGit ?? rewindGit)(root, anchor.head ?? null).catch((): SinceGit => ({ facts: { base: 'HEAD', gitDiff: [], untracked: [], diffs: new Map() }, commits: [] }));
    return buildSince({ fromHsid, anchorAt: anchor.at, rows, git, repoRoot: root });
  }

  /**
   * #session-reset (Luna A1, request.session.back): Back from the reset review. A live session in reset:checkpoint goes
   * back to `pending` (still held) with the outside-text card raised again; the pile card is expired. It narrows only.
   */
  async sessionBack(principal: string, hsid: string): Promise<{ hsid: string; choice: 'pending' }> {
    const s = this.#sessions.get(hsid);
    if (!s || s.owner !== principal) throw refused('NOT_FOUND', 'no such live session for this principal', { reason: 'not-found' });
    const ck = s.ckpt;
    if (!ck || s.taintChoice !== 'reset' || s.resetVia !== 'checkpoint' || s.state !== 'running') throw refused('BAD_REQUEST', 'this session is not restarting from a checkpoint', { reason: 'bad-params', why: 'not-resetting' });
    const cardId = ck.backCardId;
    await this.#backToChoice(s, cardId);
    if (cardId) await this.#o.broker?.expire?.(cardId, 'answered').catch(() => false);
    return { hsid, choice: 'pending' };
  }

  /**
   * #reset-checkpoint (arky-plan §4a; ^checkpoint-verb): the human chose `Restart from a checkpoint`. The session stays
   * in reset:checkpoint: the kernel sends the kernel-origin CHECKPOINT_PROMPT turn and serves gnomon_checkpoint once;
   * every other can_use_tool is denied CHECKPOINT_DENY_LINE. The notes arrive (ready), or after the wait (timeout) the
   * facts go forward with empty notes. The review view's pile card (session-reset, `deny` = Back, Luna A1) is raised
   * now; Restart itself is request.session.reset (reset-checkpoint.ts sessionResetRequest).
   */
  async #resetCheckpoint(s: Session): Promise<void> {
    const startedAt = new Date().toISOString();
    const ck: NonNullable<Session['ckpt']> = { phase: 'writing', startedAt, used: false, notes: null, timer: null, backCardId: null };
    s.ckpt = ck;
    ck.timer = setTimeout(() => {
      if (s.ckpt === ck && ck.phase === 'writing') ck.phase = 'timeout';
    }, this.#o.checkpointWaitMs ?? CHECKPOINT_WAIT_MS);
    ck.timer.unref?.();
    // the pile card: Back (deny) returns to the choice; it leaves with the session (never expires on its own)
    const b = this.#o.broker;
    if (b && typeof b.decisionOf === 'function') {
      try {
        const card = await b.raise({ kind: 'session-reset', requestedBy: s.principalId, hsid: s.hsid, attended: true, handOnly: true, detail: { op: 'checkpoint-review', hsid: s.hsid, via: 'checkpoint', by: 'gnomon', startedAt }, lines: ['Restart this session from a checkpoint', 'ready to review once Claude writes its notes'], decisions: ['deny'] as never });
        if (s.ckpt !== ck) await b.expire?.(card.cardId, 'answered').catch(() => false);
        else {
          ck.backCardId = card.cardId;
          const id = card.cardId;
          void b.decisionOf(id).then((d) => (d === 'deny' ? this.#backToChoice(s, id) : undefined), () => undefined).catch(() => undefined);
        }
      } catch {
        ck.backCardId = null;
      }
    }
    if (s.state !== 'running') return;
    try {
      await this.send(s.owner, { hsid: s.hsid, text: CHECKPOINT_PROMPT, origin: 'kernel' });
    } catch {
      // no turn could be sent: the human writes the notes
      if (s.ckpt === ck && ck.phase === 'writing') ck.phase = 'timeout';
    }
  }

  /**
   * #reset-checkpoint (Luna A1, Back): the session-reset pile card was denied. taintChoice returns to `pending` (the
   * session stays held), the checkpoint state is dropped and the outside-text card is raised again with its keys.
   */
  async #backToChoice(s: Session, cardId: string | null): Promise<void> {
    const ck = s.ckpt;
    if (!ck || ck.backCardId !== cardId || s.taintChoice !== 'reset' || s.resetVia !== 'checkpoint' || s.state !== 'running') return;
    if (ck.timer) clearTimeout(ck.timer);
    s.ckpt = undefined;
    s.resetVia = undefined;
    s.taintChoice = 'pending';
    const row = s.choiceRow;
    // no taint.choice row for Back (TAINT_CHOICES is closed): the broker's decide row on the pile card records it, and the
    // next choice writes its own row
    if (!row) return;
    s.taintCard = { cardId: null, at: row.at, intakeId: row.intakeId };
    await this.#raiseOutsideText(s, row).catch(() => undefined);
  }

  /** #reset-checkpoint (^checkpoint-verb): one gnomon_checkpoint tools/call. Allowed in reset:checkpoint, once. */
  async #onCheckpointCall(hsid: string, args: unknown): Promise<{ ok: boolean; text: string }> {
    const s = this.#sessions.get(hsid);
    const ck = s?.ckpt;
    if (!s || !ck || s.taintChoice !== 'reset' || s.resetVia !== 'checkpoint' || ck.phase !== 'writing' || ck.used) return { ok: false, text: CHECKPOINT_NOT_ASKED_LINE };
    ck.used = true;
    if (ck.timer) clearTimeout(ck.timer);
    const v = validateCheckpointNotes(args);
    if (!v.ok) {
      ck.phase = 'bad-input';
      return { ok: false, text: CHECKPOINT_BAD_LINE };
    }
    try {
      const w = writeDraft(path.join(this.#o.home, 'sessions', hsidShort(hsid)), v.notes);
      await this.#o.log('checkpoint.written', { hsid, hash: w.hash, bytes: w.bytes }, { session: hsid });
    } catch {
      ck.phase = 'bad-input';
      return { ok: false, text: CHECKPOINT_BAD_LINE };
    }
    ck.notes = v.notes;
    ck.phase = 'ready';
    return { ok: true, text: CHECKPOINT_SAVED_LINE };
  }

  /** #reset-checkpoint: the gnomon_checkpoint verb set kernel-mcp serves for every session (the gate is in the call) */
  readonly #checkpointVerb = {
    tools: () => [CHECKPOINT_TOOL_SPEC] as never,
    call: async (_name: string, args: unknown, vs: { hsid: string }) => this.#onCheckpointCall(vs.hsid, args),
  };

  /** #session-reset (request.session.reset): a live session's reset:checkpoint state; undefined when not live here */
  resetStateOf(hsid: string): LiveResetState | undefined {
    const s = this.#sessions.get(hsid);
    if (!s) return undefined;
    const ck = s.ckpt;
    return { choice: s.taintChoice ?? null, via: s.resetVia ?? null, phase: ck ? ck.phase : null, startedAt: ck?.startedAt ?? null, draft: ck?.notes ?? null, todos: s.todos ? s.todos.map((t) => ({ ...t })) : null };
  }

  /**
   * #session-reset (§4d): start the reset session. A new hsid and a fresh --session-id through the ordinary spawn path
   * (session.open{resetFrom}, PARADIGM_AUTO_RECOVERY=0 on its Paradigm server); the reviewed seed is its first HUMAN
   * turn (the human approved it). Then the old session stops (reason `reset`) if it is live here, and session.reset
   * links the two. A spawn that fails throws and leaves the old session as it was.
   */
  async resetSpawn(principal: string, r: { fromHsid: string; fold: ResetFold; seed: string; seedHash: string }): Promise<{ hsid: string }> {
    const open = r.fold.open;
    if (!open) throw refused('NOT_FOUND', 'no such session', { reason: 'not-found' });
    const model = open.model && open.model !== 'claude' ? open.model : undefined;
    const to = await this.open({ principal, principalClass: 'human', attended: true, cwd: open.cwd, ...(open.worktree ? { worktree: open.worktree } : {}), ...(model ? { model } : {}), ...this.#carriedMode(r.fromHsid, open), resetFrom: { hsid: r.fromHsid, via: 'checkpoint' } });
    await this.send(principal, { hsid: to.hsid, text: r.seed });
    const old = this.#sessions.get(r.fromHsid);
    if (old) {
      if (old.ckpt?.timer) clearTimeout(old.ckpt.timer);
      if (old.ckpt?.backCardId) await this.#o.broker?.expire?.(old.ckpt.backCardId, 'answered').catch(() => false);
      await this.#stopSession(old, 'reset').catch(() => undefined);
    }
    await this.#o.log('session.reset', { fromHsid: r.fromHsid, toHsid: to.hsid, via: 'checkpoint', seedHash: r.seedHash }, { session: to.hsid });
    return { hsid: to.hsid };
  }

  /** #intake (§3b): the HEAD sha, read once per first intake; unreadable ⇒ null (the anchor row leaves head out) */
  async #headOf(cwd: string): Promise<string | null> {
    try {
      const h = this.#o.headOf ? await this.#o.headOf(cwd) : await gitHead(cwd);
      return h !== null && /^[0-9a-f]{40}$/.test(h) ? h : null;
    } catch {
      return null;
    }
  }

  // ── #net-guard (8.2.4 D3; arky-d4-plan §2a–2c, §2g, §2h; spec §3.4.6) ──────────────────────────────────────────────

  /** §2a: whether this kernel has a guard backend (the daemon's port, on darwin at or above the sandbox floor) */
  #guardAvailable(): boolean {
    const g = this.#o.netGuard;
    if (!g || g.available === false) return false;
    this.#guardFloor ??= netGuardBackend(this.#platform, this.#platform === 'darwin' && darwinFloor(this.#o.macosMajor ?? undefined, this.#sessionSip ?? undefined).ok);
    return this.#guardFloor;
  }

  /** session.netguard{hsid, state, …}: off carries why `ended`; failed its why; on its profile hash and proxy port */
  async #guardRow(s: Session, state: 'arming' | 'on' | 'failed' | 'off', x: { why?: NetGuardFailWhy; profileHash?: string; proxyPort?: number } = {}): Promise<void> {
    const payload = { hsid: s.hsid, state, ...(state === 'off' ? { why: 'ended' } : x.why ? { why: x.why } : {}), ...(state === 'on' ? { profileHash: x.profileHash, proxyPort: x.proxyPort } : {}) };
    await this.#o.log('session.netguard', payload, { session: s.hsid }).catch(() => undefined);
  }

  /** §2c: start the guarded respawn once (Continue, an up-front Allow that tainted, or no prompt possible) */
  #startGuard(s: Session): void {
    if (s.guardTask || s.netGuard !== 'arming' || s.state !== 'running') return;
    s.guardTask = this.#guardRespawn(s).catch((err) => {
      this.#o.logger?.component('#net-guard').warn('guarded respawn threw', { hsid: s.hsid, error: err instanceof Error ? err.message : String(err) });
    });
  }

  /**
   * §2c steps 2–6. End the turn (the first held request denied with interrupt, the rest plainly, NETGUARD_RESPAWN_LINE,
   * why netguard-respawn; none held: the interrupt line), expire the old process's cards, stop it (its group), wait for
   * its exit path, sweep the spawn (ONLY attributed pids are killed; any unattributed marked process fails the guard
   * and is left alone), then respawn the same hsid and uuid guarded (`--resume`). Steps 7–8 run in #verifyGuard.
   */
  async #guardRespawn(s: Session): Promise<void> {
    const hsid = s.hsid;
    const held = (s.held ?? []).splice(0);
    if (held.length) for (const [i, ev] of held.entries()) await this.#write(s, drv.denyLine(ev.requestId, NETGUARD_RESPAWN_LINE, i === 0), { answer: 'deny', requestId: ev.requestId, why: NETGUARD_RESPAWN_WHY });
    else await this.#write(s, drv.interruptLine(), { why: NETGUARD_RESPAWN_WHY });
    s.guardRespawn = true;
    await this.#stopSession(s, NETGUARD_RESPAWN_WHY);
    if (!(await this.#until(() => this.#sessions.get(hsid) !== s, 15_000))) return this.#guardFailed(s, null, 'sweep-not-empty');
    const gp = this.#o.netGuard ?? {};
    const sw = s.spawnRec
      ? await sweepSpawn(s.spawnRec, { source: gp.procSource !== undefined ? gp.procSource : prebuiltProcSource({ roots: () => this.liveRoots() }), kill: (pid) => killPid(pid), ...(gp.sweepMs ? { ms: gp.sweepMs } : {}), ...(gp.orphanKills !== undefined ? { orphanKills: gp.orphanKills } : {}) })
      : ({ ok: false, killed: [], kills: [], unattributed: 0, reason: 'no spawn record' } as const);
    // Aegis 824 Q1 (6): a ledger row per kill, attributed or orphan, ok or not
    for (const k of 'kills' in sw ? sw.kills : []) await this.#o.log('session.anomaly', { hsid, why: SWEEP_KILL_WHY, pid: k.pid, startUs: k.startUs, killKind: k.kind }, { session: hsid }).catch(() => undefined);
    if (!sw.ok) {
      this.#o.logger?.component('#net-guard').warn('sweep not empty: nothing unattributed was signalled', { hsid, unattributed: sw.unattributed, reason: sw.reason, killed: sw.killed.length });
      return this.#guardFailed(s, null, 'sweep-not-empty');
    }
    const req = s.openReq;
    const r: ResumeInput = { hsid, uuid: s.uuid, drainedEventId: '', drainedAt: '', outcome: 'clean', principal: s.owner, principalClass: req.principalClass, cwd: s.cwd, ...(s.worktree ? { worktree: s.worktree } : {}), ...(req.model ? { model: req.model } : {}), layersHash: s.spawnLayersHash, gitHash: s.spawnGitHash, permit: s.spawnPermit, lastTurn: s.turns };
    const g: GuardSpawn = { from: s };
    try {
      await this.#spawnClaude(req, r, g);
    } catch {
      /* session.refused is written; g.failWhy names the step */
    }
    const n = this.#sessions.get(hsid);
    if (!n || n === s) return this.#guardFailed(s, null, g.failWhy ?? 'spawn-failed');
  }

  /**
   * §2c steps 7–8 for a guarded process. A respawn sends the kernel-origin continue turn first (Claude Code sends init
   * and makes its first API call only on a turn); a spawn-time guard waits for the human's first turn. `on` needs init
   * from this process AND a CONNECT through the proxy whose every peer pid was the claude pid, within the bound; the
   * launch already rendered the guarded profile (checked at spawn). Until `on` every request stays held; at `on` they
   * are released in order through the normal path. Otherwise the guard fails (§2h).
   */
  async #verifyGuard(n: Session, kind: 'respawn' | 'spawn'): Promise<void> {
    const pollGap = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    if (kind === 'respawn') {
      try {
        await this.send(n.owner, { hsid: n.hsid, text: netGuardContinueText(((v) => (v ? intakePhrase(v) : null))(this.#taintView(n))), origin: 'kernel' });
      } catch {
        return this.#guardFailed(n, n, 'no-init');
      }
    } else {
      while (n.state === 'running' && n.turns === 0) await pollGap(50);
    }
    const end = Date.now() + (this.#o.netGuard?.verifyMs ?? NETGUARD_VERIFY_MS);
    while (n.state === 'running' && Date.now() < end && !(n.initSeen === true && n.proxy?.claudeConnectSeen === true)) await pollGap(25);
    if (n.state !== 'running') return;
    if (n.initSeen !== true) return this.#guardFailed(n, n, 'no-init');
    if (n.proxy?.claudeConnectSeen !== true) return this.#guardFailed(n, n, 'no-connect');
    n.netGuard = 'on';
    await this.#guardRow(n, 'on', { profileHash: n.guardProfileHash!, proxyPort: n.proxy.port });
    this.#releaseHeld(n);
  }

  /**
   * §2h: the guard failed. The session ends `netguard-failed` (a live guarded process is stopped; its held requests die
   * with it), no lift ever applies, and the human gets the resume-with-network card (session-reset kind: cached
   * presence, hand-only, never standing, never voice). Rewind and Checkpoint stay where they are (ended-session rewind).
   */
  async #guardFailed(s: Session, live: Session | null, why: NetGuardFailWhy): Promise<void> {
    s.netGuard = 'failed';
    await this.#guardRow(s, 'failed', { why });
    if (live) {
      live.guardRespawn = false;
      await this.#stopSession(live, NETGUARD_FAILED_REASON);
    } else {
      // the old process's exit path kept the permit and the hsid for the respawn that did not come: give both up now
      await this.#o.fuse.release(s.spawnPermit.permitId, s.owner).catch(() => undefined);
      await this.#o.room?.left(s.hsid, 'exited'); // #repo-room: its exit path kept it a member for that respawn too
      this.#history.push({ hsid: s.hsid, principalId: s.principalId, state: 'exited', turns: s.turns, code: s.child.exitCode, signal: s.child.signalCode, ...(s.taint ? { tainted: { cause: s.taint.cause, at: s.taint.at } } : {}) });
      while (this.#history.length > HISTORY_CAP) this.#history.shift();
      this.#wake();
    }
    this.#guardFailedSessions.set(s.hsid, s);
    while (this.#guardFailedSessions.size > 64) this.#guardFailedSessions.delete(this.#guardFailedSessions.keys().next().value!);
    await this.#raiseGuardResume(s, why).catch(() => undefined);
  }

  /**
   * §2h (founder ruling, 8.2.4 gaps): the netguard-resume card for a failed guard's session. `allow` = Resume with network
   * under the stricter rules (the main key); `rewind` (only when available) and `checkpoint` = the clean ways back (the
   * GUI then runs the reset review: request.session.reset on the ended session); `deny` = Leave it stopped (quiet).
   */
  async #raiseGuardResume(s: Session, why: NetGuardFailWhy): Promise<void> {
    const b = this.#o.broker;
    if (!b || typeof b.decisionOf !== 'function') return;
    const rw = this.#rewindState(s);
    const decisions = rw.rewind === 'available' ? ['allow', 'rewind', 'checkpoint', 'deny'] : ['allow', 'checkpoint', 'deny'];
    const card = await b.raise({ kind: 'netguard-resume', requestedBy: s.principalId, hsid: s.hsid, attended: true, handOnly: true, detail: { op: 'netguard-resume', hsid: s.hsid, by: 'gnomon', why, rewind: rw.rewind, ...(rw.rewind === 'unavailable' ? { rewindWhy: rw.why } : {}), main: 'allow' }, lines: netGuardResumeLines(why, { at: new Date().toISOString() }), decisions: decisions as never });
    void b.decisionOf(card.cardId).then(
      (d) => (d === 'allow' ? this.#resumeOpen(s.hsid) : undefined),
      () => undefined,
    ).catch(() => undefined);
  }

  /**
   * §2h (decision F9): the human allowed the resume with network. The same hsid and uuid `--resume` under the session's
   * ORIGINAL un-guarded profile, still tainted (the ledger, anchor and choice carried), netGuard `failed` for good (the
   * 8.2.4 clamps, no lifts), on a fresh spawn permit. Nothing is sent: the human sends next.
   */
  async #resumeOpen(hsid: string): Promise<void> {
    const s = this.#guardFailedSessions.get(hsid);
    if (!s || this.#sessions.has(hsid) || this.#starting.has(hsid)) return;
    this.#guardFailedSessions.delete(hsid);
    const req = s.openReq;
    const r: ResumeInput = { hsid, uuid: s.uuid, drainedEventId: '', drainedAt: '', outcome: 'clean', principal: s.owner, principalClass: req.principalClass, cwd: s.cwd, ...(s.worktree ? { worktree: s.worktree } : {}), ...(req.model ? { model: req.model } : {}), layersHash: s.spawnLayersHash, gitHash: s.spawnGitHash, permit: null, lastTurn: s.turns };
    await this.#spawnClaude(req, r, { from: s, open: true }).catch((err: unknown) => {
      this.#o.logger?.component('#net-guard').warn('resume with network did not start', { hsid, error: err instanceof Error ? err.message : String(err) });
    });
  }

  /** §2g: an allowed WebFetch in a guarded (`on`) session opens a window for its URL's host until its result or the bound */
  async #openWindow(s: Session, toolUseId: string, input: Record<string, unknown>): Promise<void> {
    if (s.netGuard !== 'on' || !s.proxy) return;
    const host = webFetchHost(input);
    if (!host || !s.proxy.openWindow(toolUseId, host)) return;
    const timer = setTimeout(() => void this.#closeWindow(s, toolUseId, 'expired'), this.#o.netGuard?.windowMs ?? WEBFETCH_WINDOW_MS);
    timer.unref();
    (s.windows ??= new Map()).set(toolUseId, { host, timer });
    await this.#o.log('net.window', { hsid: s.hsid, toolUseId, host, phase: 'opened' }, { session: s.hsid }).catch(() => undefined);
  }

  /** §2g: close a window (its result: closed; the bound: expired); its tunnels are destroyed */
  async #closeWindow(s: Session, toolUseId: string, phase: 'closed' | 'expired'): Promise<void> {
    const w = s.windows?.get(toolUseId);
    if (!w) return;
    clearTimeout(w.timer);
    s.windows!.delete(toolUseId);
    s.proxy?.closeWindow(toolUseId);
    await this.#o.log('net.window', { hsid: s.hsid, toolUseId, host: w.host, phase }, { session: s.hsid }).catch(() => undefined);
  }

  /** #intake: a resumed conversation's ledger and anchor, folded from the log (a fold that throws ⇒ nothing carried) */
  #seedOutside(s: Session): void {
    let f: FoldedOutside | null = null;
    try {
      f = this.#o.priorOutside?.(s.uuid) ?? null;
    } catch {
      f = null;
    }
    if (!f) return;
    for (const r of f.ledger.rows) ledgerAdd(s.outside, r);
    s.outside.count = Math.max(s.outside.count, f.ledger.count);
    if (f.anchor) s.rewindAnchor = { ...f.anchor };
  }

  /** #intake: the latest source a card line names (Aegis requirement 2) */
  #taintView(s: Session): TaintView | null {
    return latestView(s.outside, s.taint);
  }

  /** #session-taint: the one row for `cause` (names and ids only, never page text); this process remembers the uuid */
  async #taintRow(s: Session, cause: TaintCause, at?: { tool: string; toolUseId: string }): Promise<void> {
    this.#taintedUuids.add(s.uuid);
    await this.#o.log('session.tainted', { hsid: s.hsid, uuid: s.uuid, cause, ...(at ? { tool: at.tool, toolUseId: at.toolUseId } : {}) }, { session: s.hsid }).catch(() => undefined);
  }

  /** #session-taint (`inherited`): a resumed conversation uuid that already carries a taint row; an unreadable fold taints */
  #inheritsTaint(uuid: string): boolean {
    if (this.#taintedUuids.has(uuid)) return true;
    try {
      return this.#o.priorTaint?.(uuid) === true;
    } catch {
      return true;
    }
  }

  /** Aegis 8.2.4 M4: a tools/call of gnomon_check whose _meta tool_use id the kernel allowed (spent here), else false. */
  #checkPermitted(s: Session, message: unknown): boolean {
    const obj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
    if (!obj(message) || message.method !== 'tools/call') return false;
    const params = Object.hasOwn(message, 'params') && obj(message.params) ? message.params : {};
    if (params.name !== WORK_CHECK_TOOL) return false;
    const meta = Object.hasOwn(params, '_meta') && obj(params._meta) ? params._meta : null;
    const raw: unknown = meta !== null && Object.hasOwn(meta, BRIDGE_TOOL_USE_ID_KEY) ? meta[BRIDGE_TOOL_USE_ID_KEY] : undefined;
    return typeof raw === 'string' && BRIDGE_TOOL_USE_ID.test(raw) && s.checkAllowed.delete(raw);
  }

  /**
   * #net-run-verb (§2f): what gnomon_run needs from this guarded session: its env (the verb drops the proxy vars), the
   * #net-class hit, the proxy's refused hosts, the un-guarded launch (the SAME SessionPolicy and extras, rendered
   * without `guard` and without the spawn marker) and the intake its result is.
   */
  #netRunExtra(s: Session): NetRunSession['run'] {
    return {
      env: s.env,
      hitOf: async (command) => netClassOf(command, await this.#netCtx(s)),
      refusedHosts: () => [...(s.refusedHosts ?? [])],
      ...(s.spawnRec ? { markerDir: path.join(path.dirname(path.dirname(s.spawnRec.markerPath)), 'net-run') } : {}), // Aegis 824 M6: the run's own spawn marker
      launch: (argv, marker) => {
        if (!s.launchExtras) throw new Error('no launch extras for this session');
        const p = sessionLaunchPlan({ policy: s.policy, binaryReal: argv[0]!, argv: argv.slice(1), extras: marker ? { ...s.launchExtras, spawnMarker: marker } : s.launchExtras, hsid: s.hsid }, this.#platform, this.#o.macosMajor, this.#sessionSip);
        return { command: p.command, args: p.args };
      },
      onRan: (hit) => (s.state === 'running' ? this.#intake(s, 'bash-network', hit ? bashSrcOf(hit) : { kind: 'bash', class: 'http-client' }) : Promise.resolve()),
    };
  }

  #verbSession(s: Session): WorkSession {
    const repoKey = repoKeyOf([s.cwd, ...(s.worktree ? [s.worktree] : [])]);
    // #auto-work: gnomon_check also needs the session PATH, its tool cache and its policy's denyWrite
    const work = { pathDirs: (s.env.PATH ?? '').split(path.delimiter).filter(Boolean), ...(s.sessionCache ? { sessionCache: s.sessionCache } : {}), denyWrite: s.policy.denyWrite };
    const was = this.#passMode(s, repoKey);
    return { hsid: s.hsid, principalId: s.principalId, cwd: s.cwd, ...(s.worktree ? { worktree: s.worktree } : {}), repoKey, mode: was.mode, stillAllowed: () => this.#stillAllowed(s, repoKey, 'Bash', was), planApproved: s.planApproved, loop: s.loopOrigin !== undefined, tainted: s.taint !== null, taint: this.#taintView(s), netGuard: s.netGuard, unreviewed: this.#unreviewed(s), worktreesGuarded: this.#platform === 'darwin', work };
  }

  /** P8-D96: one can_use_tool request (inside the stdout queue; the decision is awaited OUTSIDE it). */
  async #onPermission(s: Session, ev: Extract<AdapterEvent, { kind: 'permission-request' }>): Promise<void> {
    const { requestId } = ev;
    const dup = s.pending.get(requestId);
    if (dup) {
      // a requestId reused while pending: deny both, never pick one
      s.pending.delete(requestId);
      dup.closedWhy = 'duplicate-request-id';
      await this.#o.broker?.suspect?.('duplicate-request-id', { hsid: s.hsid, requestId, cardId: dup.cardId }, s.hsid).catch(() => undefined);
      if (dup.cardId) await this.#o.broker?.expire?.(dup.cardId, 'duplicate-request-id').catch(() => false);
      await this.#write(s, drv.denyLine(requestId, 'Denied: the permission request id was reused.'), { answer: 'deny', requestId, why: 'duplicate-request-id' });
      return;
    }
    // #outside-text-choice (§2c, ^outside-text-choice): while the choice waits, EVERY request is held in order: no pass is
    // evaluated, no card raised (auto-edits, read-only Bash, rules, kernel verbs and gnomon_check included)
    const heldIdx = s.held?.findIndex((h) => h.requestId === requestId) ?? -1;
    if (heldIdx >= 0) {
      // a requestId reused while held: deny both, never pick one
      s.held!.splice(heldIdx, 1);
      await this.#write(s, drv.denyLine(requestId, 'Denied: the permission request id was reused.'), { answer: 'deny', requestId, why: 'duplicate-request-id' });
      return;
    }
    // #net-guard (§2b): an arming guard holds every request too (whatever the choice), until `on` releases or a failure ends them
    if (s.taintChoice === 'pending' || s.heldRelease === true || (s.netGuard === 'arming' && s.taintChoice !== 'reset')) {
      if ((s.held?.length ?? 0) >= MAX_PENDING_PERMISSIONS) {
        await this.#write(s, drv.denyLine(requestId, 'Denied: no approval surface could take this request.'), { answer: 'deny', requestId, why: 'pending-cap' });
        return;
      }
      (s.held ??= []).push(ev);
      return;
    }
    if (s.taintChoice === 'reset') {
      // ^checkpoint-verb (§4a): while the session writes its checkpoint, gnomon_checkpoint once, every other tool denied
      if (s.resetVia === 'checkpoint' && s.ckpt) {
        const ck = s.ckpt;
        if (ev.toolName === kernelToolName(CHECKPOINT_TOOL) && ck.phase === 'writing' && !ck.used) {
          let logged = false;
          const ab = this.#o.broker;
          try {
            if (ab && typeof ab.auto === 'function') {
              await ab.auto({ hsid: s.hsid, tool: ev.toolName, inputHash: sha(JSON.stringify(ev.input ?? null)), modeRef: 'kernel-verb' });
              logged = true;
            }
          } catch {
            logged = false;
          }
          await this.#write(s, logged ? drv.allowLine(requestId, structuredClone(ev.input)) : drv.denyLine(requestId, CHECKPOINT_DENY_LINE), { answer: logged ? 'allow' : 'deny', requestId, why: 'kernel-verb' });
          return;
        }
        await this.#write(s, drv.denyLine(requestId, CHECKPOINT_DENY_LINE), { answer: 'deny', requestId, why: HELD_RESET_WHY, ...(ev.toolUseId !== null ? { toolUseId: ev.toolUseId } : {}) });
        return;
      }
      await this.#write(s, drv.denyLine(requestId, HELD_RESET_LINE), { answer: 'deny', requestId, why: HELD_RESET_WHY, ...(ev.toolUseId !== null ? { toolUseId: ev.toolUseId } : {}) });
      return;
    }
    // ^checkpoint-verb: gnomon_checkpoint outside reset:checkpoint is never allowed
    if (ev.toolName === kernelToolName(CHECKPOINT_TOOL)) {
      await this.#write(s, drv.denyLine(requestId, CHECKPOINT_NOT_ASKED_LINE), { answer: 'deny', requestId, why: 'kernel-verb' });
      return;
    }
    // #messaging-closure: SendMessage and ListAgents are decided by the kernel's rule, after the held denies above and
    // behind the loop clamp (the same loopClampAllows mayAuto asks): approval.auto{subagent-message} or the fixed deny
    // line; never a card, never an Always rule
    if (isMessagingTool(ev.toolName)) {
      const b0 = this.#o.broker;
      const m = await answerMessagingRequest({ hsid: s.hsid, toolName: ev.toolName, input: ev.input, inputHash: inputHash(ev.input), turn: s.turns, turnOutstanding: s.state === 'running' && s.turnPermits.length > 0, state: s.messaging, loop: s.loopOrigin ?? null, auto: b0 && typeof b0.auto === 'function' ? (row) => b0.auto!(row) : null, log: this.#o.log });
      await this.#write(s, m.answer === 'allow' ? drv.allowLine(requestId, structuredClone(ev.input)) : drv.denyLine(requestId, m.line), { answer: m.answer, requestId, why: m.why });
      return;
    }
    // #intake-sources (bash-network, §1a): classified at every Bash request, before any pass; it taints on the result
    // #net-run-verb (§2f steer): in a guarded session a network Bash command is denied before any pass, naming gnomon_run
    if (ev.toolName === 'Bash' && s.netGuard === 'on' && s.proxy !== null && this.#netRun) {
      const cmd = typeof ev.input.command === 'string' ? ev.input.command : '';
      if (netClassOf(cmd, await this.#netCtx(s)) !== null) {
        await this.#write(s, drv.denyLine(requestId, NET_RUN_STEER_LINE(cmd)), { answer: 'deny', requestId, why: NET_RUN_STEER_WHY });
        return;
      }
    }
    if (ev.toolName === 'Bash' && ev.toolUseId !== null) {
      const hit = netClassOf(typeof ev.input.command === 'string' ? ev.input.command : '', await this.#netCtx(s));
      if (hit) await this.#holdSrc(s, ev.toolUseId, bashSrcOf(hit));
    }
    const repo = s.worktree ?? s.cwd;
    const fromUse = ev.toolName === 'ExitPlanMode' && ev.toolUseId !== null ? s.planUses.get(ev.toolUseId) : undefined;
    const planText = ev.toolName !== 'ExitPlanMode' ? undefined : fromUse !== undefined ? { text: fromUse, source: 'tool_use' as const } : s.lastPlanFile !== null ? { text: s.lastPlanFile, source: 'plan-file' as const } : undefined;
    const steps = new ResolveSteps(); // one budget for all this request's path work: the policy deny here, the room's forms below
    const plan = composePermission(ev, { repo, cwd: s.cwd, denyWrite: s.policy.denyWrite, steps, ...(planText ? { planText } : {}) });
    if (plan.kind === 'auto-deny') {
      if (ev.toolName === 'AskUserQuestion') await this.#o.log('turn.ask-user', { hsid: s.hsid, toolUseId: ev.toolUseId, inputHash: plan.inputHash, cardId: null, requestId, answer: 'deny', why: plan.why }, { session: s.hsid });
      await this.#write(s, drv.denyLine(requestId, plan.message), { answer: 'deny', requestId, why: plan.why, ...(plan.denyClass ? { denyClass: plan.denyClass } : {}) });
      return;
    }
    const b = this.#o.broker;
    const repoKey = repoKeyOf([s.cwd, ...(s.worktree ? [s.worktree] : [])]);
    // P8-D87 run modes: the EFFECTIVE mode, read now (a change takes effect at the next request)
    const was = this.#passMode(s, repoKey);
    const mode = was.mode;
    // T-2026-12-23-003: the mode is read AGAIN after each automatic pass's approval.auto row (#writePass). Stricter by
    // then: nothing was sent, and the request is judged afresh at the mode now (its card, a deny in manual)
    const again = (): Promise<void> => this.#onPermission(s, ev);
    const pass = (line: string, meta: Record<string, unknown>, before?: () => void): Promise<boolean> => this.#writePass(s, line, { answer: 'allow', requestId, ...meta }, { tool: ev.toolName, repoKey, was }, before);
    // TD-2026-10-23-939 (#voice-origin): a voice-sent turn gets a typed turn's mode, rules and grants; no voice override.
    // ^loop-origin-clamp: a loop session's mode, read-only, rule and always passes go through loopClampAllows (default deny)
    const loopBy = s.loopOrigin ?? null;
    const mayAuto = (modeRef: string): boolean => (loopBy !== null ? loopClampAllows(modeRef, loopBy.trustCard) : true);
    if (mode === 'manual' && manualHolds(ev.toolName) && !s.planApproved) {
      // manual: writes and exec wait on an approved plan — no card for them until one is approved (§3.4)
      await this.#write(s, drv.denyLine(requestId, 'Denied: this session is in manual mode. Writes and commands wait on an approved plan: propose one with ExitPlanMode and the human approves it.'), { answer: 'deny', requestId, why: 'mode-manual' });
      return;
    }
    // #mod-tool-bridge: an allowlisted mod tool passes like a kernel verb: approval.auto{modeRef:'mod-tool'} BEFORE the
    // allow (no row ⇒ deny), never a card, never an Always rule, never `updatedPermissions` (allowLine carries none).
    // The row is the audit record, NOT the gate: the bridge refuses manual mode and loop sessions itself (Aegis M2).
    // Any other name under the bridge's prefix is denied with no card. Manual mode was already denied above.
    // D7 gap (^session-taint-clamp, arky-d4-plan §5): on a tainted session a listed tool whose MOD holds network (a
    // tool of it declares `network`, or it requires egress hosts) never auto-passes: it falls through to a card (no rule)
    // the same derivation the bridge's own gate uses (bridgeHeld): a held session never gets the audit row or the allow
    const bridgeHeldNow = ev.toolName.startsWith(BRIDGE_TOOL_PREFIX) ? bridgeHeld({ loop: s.loopOrigin !== undefined, mode, planApproved: s.planApproved }) : null;
    let bridgeCard = false;
    if (ev.toolName.startsWith(BRIDGE_TOOL_PREFIX) && s.taint !== null && bridgeHeldNow === null) {
      try {
        const name = ev.toolName.slice(BRIDGE_TOOL_PREFIX.length);
        bridgeCard = this.#o.modBridge?.tools().find((x) => x.name === name)?.network === true;
      } catch {
        bridgeCard = false; // an unreadable list: the bridge branch below denies
      }
    }
    if (ev.toolName.startsWith(BRIDGE_TOOL_PREFIX) && !bridgeCard) {
      const name = ev.toolName.slice(BRIDGE_TOOL_PREFIX.length);
      let listed = false;
      try {
        listed = this.#o.modBridge?.tools().some((t) => t.name === name) ?? false;
      } catch {
        listed = false;
      }
      const held = bridgeHeldNow;
      let logged = false;
      if (listed && held === null && mayAuto('mod-tool') && b && typeof b.auto === 'function') {
        try {
          await b.auto({ hsid: s.hsid, tool: ev.toolName, inputHash: plan.inputHash, modeRef: 'mod-tool' });
          logged = true;
        } catch {
          logged = false;
        }
      }
      if (logged) {
        const id = ev.toolUseId;
        const sent = await pass(drv.allowLine(requestId, structuredClone(ev.input)), { why: 'mod-tool' }, () => {
          if (id !== null && BRIDGE_TOOL_USE_ID.test(id)) boundedSet(s.bridgeAllowed, id);
        });
        return sent ? undefined : again();
      }
      await this.#write(s, drv.denyLine(requestId, !listed ? 'Denied: this mod tool is not available.' : held === 'loop' ? 'Denied: loop sessions never call mod tools.' : 'Denied: no approval surface could take this request.'), { answer: 'deny', requestId, why: 'mod-tool' });
      return;
    }
    // #kernel-mcp: the kernel's own verb tools carry their own gate (^git-init-gate / ^git-push-gate: run mode, card,
    // Always rules), so their tool permission passes with an approval.auto row (log before effect) and never a second card
    // #auto-work: gnomon_check carries its own gate (^auto-work-gate), like the git verbs
    // #net-run-verb (^net-run-gate): gnomon_run's permission passes as a kernel verb only in a guarded spawn; the verb then
    // ALWAYS raises its own card (F3)
    // #repo-room (^room-member): the four room tools pass the same way (they raise no card and make nothing pass); a loop
    // session is denied here like every kernel verb
    const kernelTool = (this.#gitVerbs ? Object.keys(GIT_VERB_TOOLS).find((t) => kernelToolName(t) === ev.toolName) : undefined) ?? (this.#workCheck && ev.toolName === kernelToolName(WORK_CHECK_TOOL) ? WORK_CHECK_TOOL : undefined) ?? (this.#netRun && s.proxy !== null && ev.toolName === kernelToolName(NET_RUN_TOOL) ? NET_RUN_TOOL : undefined) ?? (this.#roomVerbs ? ROOM_TOOLS.find((t) => kernelToolName(t) === ev.toolName) : undefined);
    if (kernelTool !== undefined) {
      let logged = false;
      if (mayAuto('kernel-verb') && b && typeof b.auto === 'function') {
        try {
          await b.auto({ hsid: s.hsid, tool: ev.toolName, inputHash: plan.inputHash, modeRef: 'kernel-verb' });
          logged = true;
        } catch {
          logged = false;
        }
      }
      if (logged) {
        const id = ev.toolUseId;
        const sent = await pass(drv.allowLine(requestId, structuredClone(ev.input)), { why: 'kernel-verb' }, () => {
          if (kernelTool === WORK_CHECK_TOOL && id !== null && BRIDGE_TOOL_USE_ID.test(id)) boundedSet(s.checkAllowed, id);
        });
        return sent ? undefined : again();
      }
      await this.#write(s, drv.denyLine(requestId, loopBy !== null ? 'Denied: loop sessions never run kernel verbs.' : 'Denied: no approval surface could take this request.'), { answer: 'deny', requestId, why: 'kernel-verb' });
      return;
    }
    // the auto-edits pass for an edit request, outside manual mode: auto-edits uses it, and (TD-2026-10-23-939 follow-up,
    // Aegis) it is the ONLY way a scoped edit rule (file / repo-edits) matches or is offered on the card
    // Aegis H1: "edits in this repo" is auto-edits by another name, so it is offered and matched only where the
    // strictness ceiling allows auto-edits (never at L2/L3) and never in manual mode; file rules need only mode ≠ manual
    const repoEdits = mode !== 'manual' && was.edits;
    const editPass0 = mode !== 'manual' && plan.cardKind === 'permission' && EDIT_SCOPE_TOOLS.includes(ev.toolName) ? autoEditPass(ev.toolName, ev.input, this.#editRoots(s), plan.lines, this.#o.platform ?? process.platform, this.#userHome(), s.gitDirs ?? []) : null;
    // Aegis 3g (G-TNT-25): on a tainted session an edit to a path that steers later sessions (.purpose, README*,
    // docs/**/*.md, skill dirs …) never passes auto-edits or a scoped edit rule: it is a card that says so
    const steerEdit = (p: { ok: boolean; path?: string; root?: string } | null): boolean => s.taint !== null && p !== null && p.ok && p.path !== undefined && p.root !== undefined && steeringPath(path.relative(p.root, p.path).split(path.sep).join('/'));
    const steerHeld = steerEdit(editPass0);
    const editPass = steerHeld ? null : editPass0;
    // #repo-room (^lease-holder, spec §3.10): the ONE room call of a permission request, ahead of every allow route
    // below (auto-edits, a standing rule, a card). Synchronous; it never throws. A path lease of another session that
    // the HUMAN enforced denies the edit with the kernel line and no card; anything else changes no pass
    // the paths are resolved HERE, in every mode (a relative path against the cwd; the lexical and the real form)
    const forms = writeForms(ev.toolName, ev.input, s.cwd, editPass0?.ok ? editPass0.path : null, steps);
    const roomSays = this.#o.room?.gate?.({ hsid: s.hsid, tool: ev.toolName, input: ev.input, paths: forms }) ?? null;
    if (roomSays?.deny !== undefined) {
      // a deny given because the check itself failed is told apart from a lease that covers the file
      await this.#write(s, drv.denyLine(requestId, roomSays.deny), { answer: 'deny', requestId, why: roomSays.failed ? 'room-lease-check-failed' : 'room-lease' });
      return;
    }
    // the step budget ran out before every form was known: a deny with or without a room, ahead of every allow route
    if (formsUnresolved(forms)) {
      await this.#write(s, drv.denyLine(requestId, PATH_UNRESOLVED_LINE), { answer: 'deny', requestId, why: 'path-unresolved' });
      return;
    }
    // 8.2.4: auto-work ranks above auto-edits and keeps every auto-edits pass (still modeRef mode:auto-edits)
    const autoEdits = MODE_RANK[mode] >= MODE_RANK['auto-edits'];
    // F1 steer (#auto-work): in auto-work, untainted and not a loop, a Bash check the classifier accepts is denied with a
    // kernel line naming gnomon_check (the check then runs contained, with no card)
    if (mode === 'auto-work' && loopBy === null && (s.taint === null || s.netGuard === 'on') && ev.toolName === 'Bash' && this.#workCheck) {
      let line: string | null = null;
      try {
        line = this.#workCheck.steerLine(ev.input.command, this.#verbSession(s));
      } catch {
        line = null;
      }
      if (line !== null) {
        await this.#write(s, drv.denyLine(requestId, line), { answer: 'deny', requestId, why: AUTO_WORK_STEER_WHY });
        return;
      }
    }
    if (autoEdits && mayAuto('mode:auto-edits') && plan.cardKind === 'permission' && b && typeof b.auto === 'function') {
      const edit = editPass ?? autoEditPass(ev.toolName, ev.input, this.#editRoots(s), plan.lines, this.#o.platform ?? process.platform, this.#userHome(), s.gitDirs ?? []);
      if (edit.ok && !steerHeld && !steerEdit(edit)) {
        // log-before-effect: no approval.auto row ⇒ no auto-allow; the request falls through to the card (never unanswered)
        let logged = false;
        try {
          await b.auto({ hsid: s.hsid, tool: ev.toolName, path: edit.path, inputHash: plan.inputHash, modeRef: 'mode:auto-edits' });
          logged = true;
        } catch {
          logged = false;
        }
        if (logged) {
          return (await pass(drv.allowLine(requestId, structuredClone(ev.input)), { why: 'mode', modeRef: 'mode:auto-edits' })) ? undefined : again();
        }
      }
    }
    if ((autoEdits || mode === 'ask') && mayAuto(mode === 'ask' ? READ_ONLY_ASK_MODE_REF : READ_ONLY_MODE_REF) && plan.cardKind === 'permission' && ev.toolName === 'Bash' && b && typeof b.auto === 'function') {
      // TD-2026-10-20-294 part 1: a PROVABLY read-only command (#shell-readonly; fails closed) passes with no card.
      // F1 (TD-2026-10-20-086): in `ask` too (modeRef mode:ask:read-only); never in `manual`
      const roRef = mode === 'ask' ? READ_ONLY_ASK_MODE_REF : READ_ONLY_MODE_REF;
      // K1: anchored in the claude child's cwd (its realpath): the allow sends the anchored command, which runs there
      const ro = autoBashReadOnly(ev.toolName, ev.input, [s.cwd, ...(s.worktree ? [s.worktree] : [])], plan.lines, this.#o.home, this.#o.platform ?? process.platform, this.#userHome(), { root: s.cwd, ...(s.env.SHELL !== undefined ? { shell: s.env.SHELL } : {}), ...(s.env.PATH !== undefined ? { path: s.env.PATH } : {}) });
      if (ro.ok) {
        // log-before-effect: no approval.auto row ⇒ no auto-allow; the request falls through to the card (never unanswered).
        // inputHash is the REQUEST's (the card's, the rules'); path is where it runs (the anchored root)
        const updated = { ...structuredClone(ev.input), command: ro.command };
        let logged = false;
        try {
          await b.auto({ hsid: s.hsid, tool: ev.toolName, ...(ro.root !== null ? { path: ro.root } : {}), inputHash: plan.inputHash, modeRef: roRef });
          logged = true;
        } catch {
          logged = false;
        }
        if (logged) {
          // both hashes: the request's (as on approval.auto) and the anchored input actually sent (sensitive inject row)
          return (await pass(drv.allowLine(requestId, updated), { why: 'mode', modeRef: roRef, inputHash: plan.inputHash, anchoredInputHash: inputHash(updated) })) ? undefined : again();
        }
      }
    }
    // TD-2026-11-29-483 (#first-party-reads): first-party Paradigm MCP reads and allowlisted outside reads pass with an
    // approval.auto row first; never in manual mode, never on a loop session, never on a tainted one (^session-taint-clamp)
    const firstParty = (): boolean => {
      try {
        return this.#o.firstPartyMcp?.(s.hsid) === true;
      } catch {
        return false;
      }
    };
    let ref: string | null = null;
    // Luna 1b: on a tainted session the passes are still evaluated, only so the card can say "this read asks first"
    if (mode !== 'manual' && loopBy === null && plan.cardKind === 'permission') {
      if (firstPartyReadPass(ev.toolName, ev.input, firstParty())) ref = FIRST_PARTY_READ_MODE_REF;
      else if (['Read', 'Glob', 'Grep'].includes(ev.toolName)) {
        let roots: readonly string[] = [];
        try {
          roots = this.#o.repoRoots?.() ?? this.liveScopes().map((x) => x.cwd);
        } catch {
          roots = [];
        }
        if (outsideReadPass(ev.toolName, ev.input, { home: this.#userHome(), repoRoots: roots, ...(s.env.PATH !== undefined ? { pathEnv: s.env.PATH } : {}) })) ref = OUTSIDE_READ_MODE_REF;
      }
    }
    // ^session-taint-clamp: a tainted session gets neither pass; the card says the read asks first (Luna 1b)
    // D7 (§5.1): the first-party Paradigm read pass comes back ONLY when the net guard is `on` (the Paradigm stdio
    // server then has no network); outside reads and every other guard state keep the clamp. Its row says
    // approval.auto{guarded:true} (8.2.4 gaps)
    const guardedRead = s.taint !== null && ref === FIRST_PARTY_READ_MODE_REF && s.netGuard === 'on';
    const taintRead = s.taint !== null && ref !== null && !guardedRead;
    if (s.taint !== null && !guardedRead) ref = null;
    // ^loop-origin-clamp: behind mayAuto like every other pass (loopBy is already null here; the clamp stays the gate)
    if (ref !== null && mayAuto(ref) && b && typeof b.auto === 'function') {
      let logged = false;
      try {
        await b.auto({ hsid: s.hsid, tool: ev.toolName, inputHash: plan.inputHash, modeRef: ref, ...(guardedRead ? { guarded: true as const } : {}) });
        logged = true;
      } catch {
        logged = false;
      }
      if (logged) {
        return (await pass(drv.allowLine(requestId, structuredClone(ev.input)), { why: 'mode', modeRef: ref })) ? undefined : again();
      }
    }
    // TD-2026-11-29-483: rules key on the repo (git common dir), and pre-8.2.3 rules on the root set still match
    const ruleKeys = (s.ruleKeys ??= ruleRepoKeysOf([s.cwd, ...(s.worktree ? [s.worktree] : [])]));
    // Aegis 8.2.4 H3: a tool-scope rule that would have passed this call untainted (only so the card can say so)
    let taintTool = false;
    if (plan.cardKind === 'permission' && !bridgeCard && mayAuto('rule:') && b && typeof b.auto === 'function') {
      // S-L1: an exact (repo, tool, inputHash) match of a kernel-derived `always` rule ⇒ allow with no card, approval.auto first
      let rule: { ruleId: string } | null = null;
      // Aegis M2: prefix rules never apply in manual mode (exact rules do); M3: the match is bound to the session roots;
      // Aegis 8.2.4 H3 (F6 carve-out): tool-scope rules never match on a tainted session
      const ruleCtx = { prefixRules: mode !== 'manual', roots: [s.cwd, ...(s.worktree ? [s.worktree] : [])], editPath: editPass?.ok ? editPass.path : null, repoEdits, tainted: s.taint !== null, ...(ev.toolName.startsWith('mcp__') ? { ccMcpTrusted: firstParty(), egressTool: this.#mcpEgress(s, ev.toolName) } : {}) };
      try {
        rule = this.#o.alwaysRule?.(ruleKeys, ev.toolName, plan.inputHash, ev.input, ruleCtx) ?? null;
      } catch {
        rule = null; // an unreadable rule source never allows
      }
      if (!rule && s.taint !== null && ev.toolName.startsWith('mcp__')) {
        try {
          taintTool = (this.#o.alwaysRule?.(ruleKeys, ev.toolName, plan.inputHash, ev.input, { ...ruleCtx, tainted: false }) ?? null) !== null;
        } catch {
          taintTool = false;
        }
      }
      if (rule) {
        // log-before-effect: no approval.auto row ⇒ no auto-allow; the request falls through to the card (never unanswered)
        let logged = false;
        try {
          await b.auto({ hsid: s.hsid, tool: ev.toolName, inputHash: plan.inputHash, modeRef: `rule:${rule.ruleId}` });
          logged = true;
        } catch {
          logged = false;
        }
        if (logged) {
          return (await pass(drv.allowLine(requestId, structuredClone(ev.input)), { why: 'rule', modeRef: `rule:${rule.ruleId}` })) ? undefined : again();
        }
      }
    }
    if (!b || typeof b.decisionOf !== 'function' || s.pending.size >= MAX_PENDING_PERMISSIONS) {
      await this.#write(s, drv.denyLine(requestId, 'Denied: no approval surface could take this request.'), { answer: 'deny', requestId, why: !b || typeof b.decisionOf !== 'function' ? 'no-broker' : 'pending-cap' });
      return;
    }
    const entry: PendingPermission = { cardId: null, cardKind: plan.cardKind, ...(plan.questions ? { questions: plan.questions } : {}), input: structuredClone(ev.input), inputHash: plan.inputHash, toolName: ev.toolName, toolUseId: ev.toolUseId };
    // scoped edits (TD-2026-10-23-939 follow-up): an edit the auto-edits pass would allow offers "Always: this file" and
    // "Always: edits in this repo" (detail.editScopes + editPath inside contentHash); never in a loop session or manual mode
    const offered = editPass?.ok && loopBy === null ? withEditScopes(plan, editPass.path, repoEdits ? EDIT_SCOPE_KINDS : EDIT_SCOPE_KINDS.filter((k) => k !== 'repo-edits')) : plan;
    // ^loop-origin-clamp: a loop session's card carries detail.origin 'loop' and "Raised by loop X (authored by Y)"
    // TD-2026-11-29-483 (Aegis floor §3/§6): a verified first-party Paradigm MCP call with a non-destructive op offers a
    // per-tool Always (detail.ccTool + toolScopes inside contentHash); never in a loop session or manual mode
    const cc = plan.cardKind === 'permission' && loopBy === null && mode !== 'manual' ? ccToolAlwaysOffer(ev.toolName, ev.input, firstParty()) : null;
    const shown = loopBy !== null ? withLoopOrigin(offered, loopBy) : offered;
    // cc is null on a loop session, so the tool offer is added after the loop origin and never meets it;
    // like the brokered card: a {type:'tool-scope', detail} node carries the FULL detail so the GUI can verify the offer
    const ccDetail = cc ? { ...shown.detail, ccTool: cc, toolScopes: ['tool'] } : null;
    const raised = ccDetail ? { ...shown, detail: ccDetail, block: { ...shown.block, children: [...((shown.block.children as unknown[]) ?? []), { type: 'tool-scope', detail: structuredClone(ccDetail) }] } } : shown;
    // #auto-work suspension (8.2.4 plan §B): a card for an edit or command on a gate-class path suspends auto-work at
    // once (where auto-edits refuses gate-class paths); the Resume card re-snapshots
    if (mode === 'auto-work' && plan.cardKind === 'permission' && this.#workCheck) {
      try {
        const targets = gateClassTargets(ev.toolName, ev.input, [s.cwd, ...(s.worktree ? [s.worktree] : [])]);
        if (targets.length) await this.#workCheck.suspendForGateClass(this.#verbSession(s), targets);
      } catch {
        /* a failed suspension never blocks the card */
      }
    }
    // Luna 1b: the kernel's taint line, only on a card taint changed (an outside or Paradigm read that would have
    // passed, or an Always offer that is now fresh); a loop session's Always was fresh anyway
    const taintChanges: TaintCardChange[] = [...(steerHeld && autoEdits ? (['edit'] as const) : []), ...(taintRead ? (['read'] as const) : []), ...(taintTool ? (['tool'] as const) : []), ...(s.taint !== null && loopBy === null && plan.cardKind === 'permission' && (plan.decisions as readonly string[]).includes('always') ? (['always'] as const) : [])];
    // Aegis requirement 2 (8.2.4 taint arc): EVERY card in a tainted session carries the line, naming the latest source;
    // the "so this read asks first" words stay where taint changed the card, and only those cards are counted
    const editFile = steerHeld && editPass0?.ok && editPass0.path !== undefined && editPass0.root !== undefined ? path.relative(editPass0.root, editPass0.path).split(path.sep).join('/') : null;
    const taintLine = taintCardLine(this.#taintView(s), taintChanges, { editFile });
    if (taintLine && taintChanges.length) {
      s.cardsChanged++;
      s.outside.cardsChanged[plan.cardKind] = (s.outside.cardsChanged[plan.cardKind] ?? 0) + 1;
    }
    // #outside-text-choice (§2a, Luna §1): an intake-class card on a clean, attended, non-loop session with no choice yet
    // carries the up-front line; its Allow is Continue (written when its result taints, in #intakeChoice)
    const upSrc = taintLine === null && loopBy === null && s.taint === null && (s.taintChoice ?? null) === null && plan.cardKind === 'permission' ? this.#upfrontSrc(s, ev) : null;
    const kLine = taintLine ?? (upSrc ? upfrontIntakeLine(viewOfRow({ cause: upSrc.cause, at: new Date().toISOString(), src: upSrc.src }), mode) : null);
    if (upSrc) entry.upfront = true;
    const carded0 = kLine ? { ...raised, lines: [raised.lines[0] ?? '', kLine, ...raised.lines.slice(1)], block: withTaintLine(raised.block, taintLine ? taintNode(taintLine, taintChanges) : kLine) } : raised;
    // #file-marks (F8): a Bash card in a repo with unreviewed code marks carries the kernel's line (prefix rules still pass)
    const unrev = ev.toolName === 'Bash' && plan.cardKind === 'permission' ? this.#unreviewed(s) : 0;
    const carded1 = unrev > 0 ? { ...carded0, lines: [carded0.lines[0] ?? '', unreviewedLine(unrev), ...carded0.lines.slice(1)], block: withTaintLine(carded0.block, unreviewedLine(unrev)) } : carded0;
    // #repo-room: the room's one line on a card that exists anyway (another session leased or changed the same file, or holds the matching resource)
    const roomLine = roomSays?.cardLine;
    const carded = roomLine !== undefined ? { ...carded1, lines: [carded1.lines[0] ?? '', roomLine, ...carded1.lines.slice(1)], block: withTaintLine(carded1.block, roomLine) } : carded1;
    s.pending.set(requestId, entry);
    let cardId: string;
    // ask-user: the answer is checked against the KERNEL-held questions before presence and before approval.decide,
    // and its text never reaches a non-sensitive row (approval.decide carries noteHash/noteBytes only)
    const qs = plan.questions;
    const ask = plan.cardKind === 'ask-user' && qs
      ? {
          timeoutMs: ASK_USER_TIMEOUT_MS,
          privateNote: true,
          // Aegis L2: the note cap fits the longest answer these questions admit (never an unfixable refusal)
          maxNoteChars: askNoteCap(qs),
          checkNote: (decision: string, note: string | undefined): string | null => {
            if (decision !== 'answer') return null;
            const a = parseAskAnswer(qs, note);
            return 'error' in a ? a.error : null;
          },
        }
      : {};
    try {
      const card = await b.raise({ kind: plan.cardKind, requestedBy: s.principalId, hsid: s.hsid, attended: true, detail: carded.detail, lines: carded.lines, block: carded.block, toolInput: ev.input, tool: ev.toolName, decisions: plan.decisions as never, ...(plan.flags.length ? { flags: [...plan.flags] } : {}), ...ask, ...(plan.cardKind === 'permission' ? { ruleScope: { repoKey: ruleKeys[0]! } } : {}), ...(plan.cardKind === 'permission' && (loopBy !== null || s.taint !== null) ? { alwaysFresh: true } : {}) });
      cardId = card.cardId;
    } catch {
      await this.#respond(s, requestId, 'deny'); // a raise that throws ⇒ deny
      return;
    }
    if (s.pending.get(requestId) !== entry) {
      // answered (duplicate, exit) while the raise was in flight: the card must not stay decidable
      await b.expire?.(cardId, entry.closedWhy ?? 'answered').catch(() => false);
      return;
    }
    entry.cardId = cardId;
    if (plan.cardKind === 'ask-user') await this.#o.log('turn.ask-user', { hsid: s.hsid, toolUseId: ev.toolUseId, inputHash: plan.inputHash, cardId, requestId, questions: qs?.length ?? 0 }, { session: s.hsid });
    if (plan.cardKind === 'plan') await this.#o.log('turn.plan',{ hsid: s.hsid, toolUseId: ev.toolUseId, inputHash: plan.inputHash, cardId, requestId }, { session: s.hsid });
    void b.decisionOf(cardId).then(
      (d) => this.#respond(s, requestId, d, entry),
      () => this.#respond(s, requestId, 'deny', entry),
    ).catch(() => undefined);
  }

  /** Answer a pending request exactly once: the entry is deleted FIRST; written only while the session runs. */
  async #respond(s: Session, requestId: string, decision: string, expect?: PendingPermission): Promise<void> {
    const e = s.pending.get(requestId);
    if (!e || (expect && e !== expect)) return;
    s.pending.delete(requestId);
    const note = e.cardId ? this.#o.broker?.noteOf?.(e.cardId) : undefined;
    if (e.cardKind === 'ask-user' && decision === 'answer' && e.questions) {
      // updatedInput = the KERNEL-held input + the answers validated against the kernel-held questions (re-checked here)
      const parsed = parseAskAnswer(e.questions, note);
      if (!('error' in parsed)) {
        const line = drv.allowLine(requestId, { ...e.input, answers: parsed.answers });
        await this.#write(s, line, { answer: 'allow', requestId, cardId: e.cardId, decision, answers: Object.keys(parsed.answers).length });
        return;
      }
    }
    if (e.cardKind === 'plan' && decision === 'approve-plan') s.planApproved = true; // manual: writes and exec may now raise cards
    // #outside-text-choice (§2a): an up-front card's Allow is Continue once its result taints (the first Allow wins)
    if (e.upfront && e.cardId && e.toolUseId !== null && (decision === 'allow' || decision === 'always') && (s.taintChoice ?? null) === null) {
      const m = (s.upfrontAllowed ??= new Map());
      if (m.size < UPFRONT_ALLOWED_CAP) m.set(e.toolUseId, e.cardId);
    }
    const a = e.cardKind ? answerFor(e.cardKind, decision, note) : { behavior: 'deny' as const, message: 'Denied.' };
    // #net-guard (§2g): an allowed WebFetch in a guarded session opens its window BEFORE the allow is written
    if (a.behavior === 'allow' && e.toolName === 'WebFetch' && e.toolUseId !== null) await this.#openWindow(s, e.toolUseId, e.input);
    // D7 gap: a carded mod-bridge call (a network mod on a tainted session) the human allowed is a kernel-allowed call
    if (a.behavior === 'allow' && e.toolName.startsWith(BRIDGE_TOOL_PREFIX) && e.toolUseId !== null && BRIDGE_TOOL_USE_ID.test(e.toolUseId)) boundedSet(s.bridgeAllowed, e.toolUseId);
    const line = a.behavior === 'allow' ? drv.allowLine(requestId, e.input) : drv.denyLine(requestId, a.message);
    await this.#write(s, line, { answer: a.behavior, requestId, cardId: e.cardId, decision });
  }

  /** session.inject{origin:'kernel'} (a byte COUNT and a hash, never the text), then the line — only while running. False: `last` stopped it. */
  async #write(s: Session, line: string, meta: Record<string, unknown>, last?: () => boolean): Promise<boolean> {
    if (s.state !== 'running') return true;
    await this.#o.log('session.inject', { hsid: s.hsid, origin: 'kernel', hash: sha(line), bytes: Buffer.byteLength(line, 'utf8'), channel: 'permission', ...meta }, { session: s.hsid });
    if (s.state !== 'running' || s.child.exitCode !== null || s.child.signalCode !== null) return true;
    if (last && !last()) return false;
    this.#stdin(s, line);
    return true;
  }

  /**
   * T-2026-12-23-003 (part 4): the answer of an automatic pass. The mode is read again before its session.inject row and
   * once more after it, with nothing awaited between that last read and the send (`before` runs there too). False: the
   * pass no longer holds and nothing was sent; the caller judges the request again. A pass stopped by the last read
   * leaves its session.inject row: the row says what was about to be written. The request's real answer follows it, unless
   * the session exits while its card waits: then nothing more is written for it.
   */
  async #writePass(s: Session, line: string, meta: Record<string, unknown>, p: { tool: string; repoKey: string; was: PassMode }, before?: () => void): Promise<boolean> {
    const holds = (): boolean => this.#stillAllowed(s, p.repoKey, p.tool, p.was) === 'ok';
    if (!holds()) return false;
    return this.#write(s, line, meta, () => {
      if (!holds()) return false;
      before?.();
      return true;
    });
  }

  /** Every stdin line goes through here: #trace-capture tees it exactly as written. */
  #stdin(s: Session, line: string): void {
    s.trace?.in(line);
    s.child.stdin?.write(line);
  }

  /** Session exit or stop: every pending card expires into deny; nothing is written. */
  async #expirePending(s: Session, why: string): Promise<void> {
    await this.#gitVerbs?.closeSession(s.hsid).catch(() => undefined);
    await this.#workCheck?.closeSession(s.hsid).catch(() => undefined);
    this.#netRun?.closeSession(s.hsid);
    const all = [...s.pending.values()];
    s.pending.clear();
    for (const e of all) e.closedWhy = why;
    for (const e of all) if (e.cardId) await this.#o.broker?.expire?.(e.cardId, why).catch(() => false);
    // #outside-text-choice: the outside-text card is session-bound; held requests die with the session (nothing written)
    const oc = s.taintCard?.cardId ?? null;
    s.taintCard = null;
    s.held = [];
    if (oc) await this.#o.broker?.expire?.(oc, why).catch(() => false);
  }

  async #watch(s: Session): Promise<void> {
    if (s.state !== 'running') return;
    const w = this.#watchHashOf(s.layerInput);
    const g = gitHash(s.worktree ?? s.cwd);
    const which = [...(w !== s.watchHash ? ['settings'] : []), ...(g !== s.gitHash ? ['git'] : [])];
    if (!which.length) return;
    s.watchHash = w;
    s.gitHash = g;
    await this.#o.log('session.layers.changed', { hsid: s.hsid, which }, { session: s.hsid });
    const { billing: hits, sandbox: sbHits } = splitScanHits(law7Scan(s.env, law7Layers(s.layerInput)));
    if (!hits.length && sbHits.length) {
      await this.#stopSession(s, 'cc-sandbox-layer-changed');
      return;
    }
    if (hits.length) {
      await this.#o.log('billing.api.refused', { hsid: s.hsid, where: hits.map((h) => h.where), keys: hits.map((h) => h.key), midSession: true }, { session: s.hsid });
      await this.#stopSession(s, 'law-7-layer-changed');
    }
  }

  #get(principal: string, hsid: unknown): Session {
    const s = typeof hsid === 'string' ? this.#sessions.get(hsid) : undefined;
    if (!s || s.owner !== principal) throw refused('NOT_FOUND', 'no such session for this principal', { reason: 'not-found' });
    return s;
  }

  /**
   * #gnomon-voice V2a kernel-side busy (TD-2026-10-19-298): is the session's model turn streaming now, and when (kernel
   * clock) did the last reply end. Streaming runs from turn.sent until the main-chain reply ENDS (message_stop after an
   * end_turn stop_reason), re-armed by every new main-chain message_start (a Stop-hook continuation); the turn's result
   * ends it only when that end was not seen (voice drops fix 2026-10-20: Claude Code's result can come ~30 s after the
   * reply, which refused every utterance in between as voice-playback). The supervisor's own state, never a client claim.
   */
  turnBusy(hsid: string): { streaming: boolean; endedAt: number | null } {
    const s = this.#sessions.get(hsid);
    if (s) return { streaming: s.state === 'running' && s.turnPermits.length > 0 && s.replyDone !== true, endedAt: s.lastTurnEndAt ?? null };
    return this.#local.turnBusy(hsid);
  }

  /** Voice busy guard: one main-chain stream_event edge (message_start re-arms; end_turn delta + message_stop ends). */
  #replyEdge(s: Session, type: string, stopReason: string | null): void {
    if (type === 'stream_event.message_start') {
      s.replyDone = false;
      s.replyEnding = false;
    } else if (type === 'stream_event.message_delta' && stopReason !== null) {
      s.replyEnding = stopReason === 'end_turn';
    } else if (type === 'stream_event.message_stop' && s.replyEnding) {
      this.#replyEnded(s);
    }
  }

  #replyEnded(s: Session): void {
    s.replyEnding = false;
    if (s.turnPermits.length === 0) return; // no turn in flight (a resumed history line): nothing ends
    s.replyDone = true;
    s.lastTurnEndAt = Date.now();
  }

  /** The owner principal of a live session (Claude or local), or undefined (#gnomon-voice attachment, V1). */
  ownerOf(hsid: string): string | undefined {
    const s = this.#sessions.get(hsid);
    if (s) return s.state === 'running' ? s.owner : undefined;
    return this.#local.ownerOf(hsid);
  }

  /** 8.0:model-switch: a refusal on its MODEL_SWITCH_REASON_ROUTES code. */
  #switchRefusal(reason: keyof typeof MODEL_SWITCH_REASON_ROUTES & string, message: string, data: Record<string, unknown> = {}): RefusedError {
    return refused(MODEL_SWITCH_REASON_ROUTES[reason]!.code, message, { reason, ...data });
  }

  async #modelRow(s: Session, from: string, to: string, permitId: string | null, outcome: SessionModelOutcome): Promise<void> {
    const payload = { hsid: s.hsid, from, to, permitId, outcome };
    const errors = validateKindPayload('session.model', payload);
    if (errors.length) throw new Error(`#supervisor: session.model payload: ${errors.join('; ')}`);
    await this.#o.log('session.model', payload, { session: s.hsid });
  }

  /**
   * 8.0:model-switch, the human's request.session.model{hsid, model}: switch a live Claude session's model in the
   * same process (the conversation continues; the prompt cache restarts). See the header for the order and outcomes.
   */
  async switchModel(principal: string, p: { hsid: string; model: string }, principalClass: string): Promise<{ hsid: string; from: string; to: string; outcome: 'switched'; permitId: string }> {
    if (principalClass !== 'human') throw refused('FORBIDDEN', 'only the human switches a session\'s model', { principalClass });
    if (typeof p?.hsid !== 'string') throw refused('BAD_REQUEST', 'request.session.model needs an hsid', { reason: 'bad-params' });
    const why = claudeModelProblem(p.model);
    if (why !== null) throw refused('BAD_REQUEST', `request.session.model: ${why}`, { reason: 'bad-params', field: 'model' });
    this.#refuseIfDraining('request.session.model');
    if (this.#local.has(p.hsid)) throw this.#switchRefusal('local-session', 'a gnomon-local session has no Claude model to switch');
    const s = this.#get(principal, p.hsid);
    if (s.state !== 'running' || s.child.exitCode !== null || s.child.signalCode !== null) throw refused('NOT_FOUND', 'the session is not running', { reason: 'not-found' });
    if (s.switching) throw this.#switchRefusal('model-switching', 'a model switch of this session is already in flight');
    if (s.turnPermits.length > 0) throw this.#switchRefusal('turn-running', 'a turn is running: switch the model at a turn boundary');
    // Aegis M2: toward ANY 200k target (no `[1m]`), whatever the source model ('opus' may itself run 1M by default)
    const g = MODEL_SWITCH_CONTEXT_GUARD;
    if (!p.model.endsWith(g.fromSuffix)) {
      if (s.contextTokens === null) {
        throw this.#switchRefusal('context-too-large', 'the session\'s context size is not known yet (it was resumed): send one message first, then switch', { contextTokens: null, maxTokens: g.maxTokens });
      }
      if (s.contextTokens > g.maxTokens) {
        throw this.#switchRefusal('context-too-large', `the session uses ${s.contextTokens} tokens of context, more than a 200k model takes (${g.maxTokens}); checkpoint and compact first`, { contextTokens: s.contextTokens, maxTokens: g.maxTokens });
      }
    }
    const from = s.model;
    const to = p.model;
    const requestId = `set-model-${randomUUID()}`;
    s.switching = { requestId, from, to }; // synchronously, before any await: a concurrent switch or send is refused
    let fresh: PermitV1 | null = null;
    try {
      const req = { hsid: s.hsid, model: to };
      const errs = validateKindPayload('request.session.model', req);
      if (errs.length) throw refused('BAD_REQUEST', `request.session.model: ${errs.join('; ')}`, { reason: 'bad-params' });
      await this.#o.log('request.session.model', req, { session: s.hsid });
      // budget re-check: law 7 over the session's layers, then a new spawn permit for the new model (subscription only)
      const hits0 = law7Scan(s.env, law7Layers(s.layerInput));
      const { billing: hits, sandbox: sbHits } = splitScanHits(hits0);
      if (!hits.length && sbHits.length) {
        await this.#modelRow(s, from, to, null, 'permit-refused');
        throw refused('UNSUPPORTED', CC_SANDBOX_MESSAGE, { session: 'cc_sandbox_refused' });
      }
      if (hits.length) {
        await this.#o.log('billing.api.refused', { hsid: s.hsid, where: hits.map((h) => h.where), keys: hits.map((h) => h.key) }, { session: s.hsid });
        await this.#modelRow(s, from, to, null, 'permit-refused');
        throw refused('BILLING_REFUSED', 'an API-billing path appeared in a layer this session reads (law 7)', { session: 'api_billing_refused' });
      }
      try {
        fresh = await this.#o.fuse.reserve({ principal: s.owner, principalClass: 'human', attended: true, kind: 'session.spawn', backend: 'claude-code', model: to, scope: { user: s.owner, session: s.hsid }, kernelSpawn: { hsid: s.hsid } });
        this.assertClaudePermit(fresh, s.hsid);
        if (fresh.billing !== 'subscription') throw refused('BILLING_REFUSED', 'a model switch runs on the subscription only (law 7)', { billing: fresh.billing });
      } catch (err) {
        if (fresh) await this.#release(fresh.permitId, s, 'permit-refused');
        fresh = null;
        await this.#modelRow(s, from, to, null, 'permit-refused');
        throw err;
      }
      const permitId = fresh.permitId;
      const line = drv.setModelLine(requestId, to);
      const answer = new Promise<{ subtype: string | null; error: string | null; errorCode: string | null } | null | 'timeout'>((resolve) => {
        const t = setTimeout(() => {
          s.controlWaiters.delete(requestId);
          resolve('timeout');
        }, this.#o.modelSwitchTimeoutMs ?? MODEL_SWITCH_TIMEOUT_MS);
        s.controlWaiters.set(requestId, (r) => {
          clearTimeout(t);
          resolve(r);
        });
      });
      await this.#o.log('session.inject', { hsid: s.hsid, origin: 'kernel', hash: sha(line), bytes: Buffer.byteLength(line, 'utf8'), channel: 'model', requestId, to }, { session: s.hsid });
      if (s.state === 'running' && s.child.exitCode === null && s.child.signalCode === null) this.#stdin(s, line);
      const r = await answer;
      if (r !== null && r !== 'timeout' && r.subtype === 'success') {
        const old = s.spawnPermit;
        s.spawnPermit = fresh;
        s.model = to;
        fresh = null;
        await this.#dropUncertain(s, 'superseded'); // an earlier timed-out switch's held permit is moot now
        await this.#release(old.permitId, s, 'switched');
        await this.#modelRow(s, from, to, permitId, 'switched');
        return { hsid: s.hsid, from, to, outcome: 'switched', permitId };
      }
      if (r !== null && r !== 'timeout') {
        await this.#release(permitId, s, 'backend-refused');
        fresh = null;
        await this.#modelRow(s, from, to, permitId, 'backend-refused');
        throw this.#switchRefusal('model-switch-failed', `claude refused the model${r.error ? `: ${r.error}` : ''}`, { ...(r.errorCode ? { errorCode: r.errorCode } : {}) });
      }
      // timeout: the old model stays on record and the fresh permit is HELD until ground truth reconciles (Aegis M1:
      // claude may already run `to`, so its usage must not land on a released permit). The session exited first ⇒ released.
      if (r === 'timeout' && s.state === 'running') {
        await this.#dropUncertain(s, 'superseded');
        s.modelUncertain = { from, to, baseline: s.seenModel, permit: fresh };
        fresh = null;
      } else {
        await this.#release(permitId, s, 'session-exited');
        fresh = null;
      }
      await this.#modelRow(s, from, to, permitId, 'timeout');
      throw this.#switchRefusal('model-switch-timeout', r === null ? 'the session exited before claude answered the switch' : 'claude did not answer the switch in time; the next reply will show which model runs', { uncertain: r === 'timeout' });
    } finally {
      if (fresh) await this.#release(fresh.permitId, s, 'switch-aborted');
      s.controlWaiters.delete(requestId);
      s.switching = null;
    }
  }

  /**
   * 8.0:model-switch timeout reconcile: a main-chain assistant message's `message.model` is what actually ran. After a
   * timed-out switch it decides the model on record — switched when it differs from the model the stream showed
   * before the switch (with no baseline: when it names the target's family) — and writes session.model{reconciled}.
   */
  async #reconcileModel(s: Session, seen: string): Promise<void> {
    const u = s.modelUncertain;
    s.seenModel = seen;
    if (!u) return;
    s.modelUncertain = null;
    const family = u.to.replace(/\[1m\]$/, '').replace(/^claude-/, '');
    const took = u.baseline !== null ? seen !== u.baseline : seen === u.to || (family !== 'default' && seen.includes(family));
    if (took) {
      // Aegis M1: exactly the success path — the held permit becomes the spawn permit, the old one is released
      const old = s.spawnPermit;
      s.spawnPermit = u.permit;
      s.model = u.to;
      await this.#release(old.permitId, s, 'reconciled');
    } else {
      s.model = u.from;
      await this.#release(u.permit.permitId, s, 'reconciled-old');
    }
    await this.#modelRow(s, u.from, s.model, s.spawnPermit.permitId, 'reconciled');
  }

  /** Release a permit; a failure is logged (Aegis L4), never thrown and never silently swallowed. */
  async #release(permitId: string, s: Session, why: string): Promise<void> {
    try {
      await this.#o.fuse.release(permitId, s.owner);
    } catch (err) {
      this.#o.logger?.component('#session-runner').warn('permit release failed', { hsid: s.hsid, permitId, why, error: err instanceof Error ? err.message : String(err) });
    }
  }

  /** Release a timed-out switch's held permit and clear the uncertainty (exit, or a later switch supersedes it). */
  async #dropUncertain(s: Session, why: string): Promise<void> {
    const u = s.modelUncertain;
    if (!u) return;
    s.modelUncertain = null;
    await this.#release(u.permit.permitId, s, `uncertain-${why}`);
  }

  async send(principal: string, p: { hsid: string; text: string; permitId?: string; steer?: boolean; source?: 'voice'; voice?: VoiceTurnLink; voiceAttribution?: VoiceAttribution; origin?: 'kernel' | 'peer'; principalKind?: PrincipalKind; voiceOrigin?: { sentBy: VoiceSentBy } }): Promise<{ turn: string; steered?: boolean }> {
    this.#refuseIfDraining('session.send'); // §2.4 rule 11: no new turn starts once a drain began (Claude and gnomon-local)
    // T-2026-12-23-022: a peer's text never becomes a turn: raw, the model could take it for the human's words, and
    // sessions share context, never commands (TD-2026-12-23-792). Refused before any row or permit, in both lanes.
    if (p.origin === 'peer' || p.principalKind === 'peer') throw refused('UNSUPPORTED', 'session.send from a peer is not served: sessions share context, never turns', { reason: 'unavailable' });
    if (this.#local.has(p.hsid)) {
      const { origin, principalKind: _k, ...rest } = p;
      return this.#local.send(principal, { ...rest, ...(origin === 'kernel' ? { origin } : {}) });
    }
    const s = this.#get(principal, p.hsid);
    // M1.8 slice 2 serves steer on local sessions only; Claude's mid-turn steer is not built (refused, never ignored)
    if (p.steer === true) throw refused('BAD_REQUEST', 'session.send{steer} is served for local sessions only', { reason: 'bad-params' });
    if (s.state !== 'running' || s.child.exitCode !== null || s.child.signalCode !== null) throw refused('NOT_FOUND', 'the session is not running', { reason: 'not-found' });
    if (typeof p.text !== 'string' || p.text.length === 0) throw refused('BAD_REQUEST', 'send takes non-empty text', { reason: 'bad-params' });
    if (s.switching) throw this.#switchRefusal('model-switching', 'the session\'s model is switching: send once the switch answers');
    const { billing: hits, sandbox: sbHits } = splitScanHits(law7Scan(s.env, law7Layers(s.layerInput)));
    if (!hits.length && sbHits.length) throw refused('UNSUPPORTED', CC_SANDBOX_MESSAGE, { session: 'cc_sandbox_refused' });
    if (hits.length) {
      await this.#o.log('billing.api.refused', { hsid: s.hsid, where: hits.map((h) => h.where), keys: hits.map((h) => h.key) }, { session: s.hsid });
      throw refused('BILLING_REFUSED', 'an API-billing path appeared in a layer this session reads (law 7)', { session: 'api_billing_refused' });
    }
    // round 3: prune used ids whose permits have expired (an expired permit is refused by the checks below anyway)
    for (const id of this.#usedTurnPermits) {
      const u = this.#o.fuse.permit(id);
      if (!u || Date.parse(u.expiresAt) <= Date.now()) this.#usedTurnPermits.delete(id);
    }
    let permit: PermitV1 | undefined;
    if (p.permitId !== undefined) {
      permit = this.#o.fuse.permit(p.permitId);
      // reviewer 9: live, unexpired, subscription, claude-code, this session, never used before
      if (
        !permit || permit.kind !== 'turn' || permit.backend !== 'claude-code' || permit.principal !== principal || (permit.hsid !== null && permit.hsid !== s.hsid) ||
        permit.billing !== 'subscription' || Date.parse(permit.expiresAt) <= Date.now() || this.#usedTurnPermits.has(permit.permitId)
      ) {
        throw refused('PERMIT_REQUIRED', 'session.send needs a live, unused claude-code subscription turn permit of yours for this session', {});
      }
    } else {
      permit = await this.#o.fuse.reserve({ principal, principalClass: 'human', attended: true, kind: 'turn', backend: 'claude-code', scope: { user: principal, session: s.hsid } });
    }
    this.#usedTurnPermits.add(permit.permitId);
    const inFlight = s.turnPermits.length > 0; // #backend-adapter TurnInput (claude-code's turnLine ignores it)
    s.turnPermits.push(permit.permitId);
    s.replyDone = false; // voice busy guard: a turn sent streams until its reply ends
    s.replyEnding = false;
    const n = ++s.turns;
    s.turnIds.push(turnId(s.hsid, n));
    // lockstep with turnIds; the same value turn.sent records below
    s.turnOrigins.push(p.voiceOrigin?.sentBy === 'unverified' ? 'voice-unverified' : (p.voiceOrigin?.sentBy ?? null) !== null ? 'voice' : 'hand');
    s.replayLive = true; // re-review L-2: the first turn sent makes the stream live too
    const contentHash = turnContentHash(p.text);
    // origin kernel: a KERNEL-templated turn (#offer-router's open text), never model or client text
    await this.#o.log('session.inject', { hsid: s.hsid, origin: p.origin === 'kernel' ? 'kernel' : 'client', hash: contentHash, bytes: Buffer.byteLength(p.text, 'utf8'), ...voiceTag(p) }, { session: s.hsid });
    // table talk: while voice is attached to this session, EVERY turn carries the guidance as a second text block;
    // contentHash stays the human's text alone (replay binds to it), turn.sent names the guidance by an opaque hash
    // #voice-origin: every turn carries a kernel-stamped origin, for the record only (TD-2026-10-23-939: a voice turn's
    // permissions are a typed turn's); a piece reaches the agent with the piece note on the per-turn guidance block
    // (argv never changes per turn)
    const sentBy = p.voiceOrigin?.sentBy ?? null;
    const book = (s.voicePieces ??= new VoicePieceCounter());
    // #session-rewind (§3d): the since note rides once, as the second text block of the human's next turn (never a kernel turn)
    const since = p.origin !== 'kernel' && s.sinceNote ? s.sinceNote : null;
    if (since !== null) s.sinceNote = undefined;
    const base0 = this.#turnGuidance(s.hsid);
    const base = since !== null ? [since, base0].filter((x): x is string => x !== null).join('\n\n') : base0;
    const guidance = sentBy === 'piece' ? [base, pieceGuidance(book.nextPiece())].filter((x): x is string => x !== null).join('\n\n') : base;
    await this.#o.log('turn.sent', { hsid: s.hsid, turn: turnId(s.hsid, n), permitId: permit.permitId, contentHash, ...voiceTag(p), origin: sentBy === 'unverified' ? 'voice-unverified' : sentBy !== null ? 'voice' : 'hand', ...(sentBy !== null ? { sentBy } : {}), ...(guidance !== null ? { guidanceHash: guidanceHashOf(guidance) } : {}) }, { session: s.hsid });
    book.sent(sentBy);
    this.#stdin(s, drv.turnLine({ text: p.text, inFlight, guidance }));
    return { turn: turnId(s.hsid, n) };
  }

  async stop(principal: string, p: { hsid: string; interrupt?: boolean }): Promise<{ signals: string[]; exited: boolean }> {
    if (this.#local.has(p.hsid)) return this.#local.stop(principal, p);
    const s = this.#get(principal, p.hsid);
    if (p.interrupt) {
      if (s.state === 'running') this.#stdin(s, drv.interruptLine());
      return { signals: ['control_request:interrupt'], exited: false };
    }
    return this.#stopSession(s, 'session.stop');
  }

  async #stopSession(s: Session, reason: string, expireWhy = 'session-exited'): Promise<{ signals: string[]; exited: boolean }> {
    if (s.state === 'exited') return { signals: [], exited: true };
    s.state = 'stopping';
    if (s.watch) clearInterval(s.watch);
    await this.#expirePending(s, expireWhy);
    const signals = ['control_request:interrupt', 'stdin:close'];
    try {
      this.#stdin(s, drv.interruptLine());
      s.trace?.ctl({ event: 'stdin-close', reason });
      s.child.stdin?.end();
    } catch {
      /* the pipe may already be gone */
    }
    const survivors = await this.#o.children.stop(s.child, reason);
    signals.push('group:staged');
    return { signals, exited: !survivors };
  }

  async #reattribute(r: ResumeInput): Promise<PermitV1> {
    if (!r.permit) throw new PreflightRefusal('spawn_failed', 'the drained session\'s permit is not on the chain', { resume: 'permit-missing' });
    if (!this.#o.fuse.reattribute) throw new PreflightRefusal('spawn_failed', 'this fuse cannot re-attribute a permit', { resume: 'permit-missing' });
    return this.#o.fuse.reattribute(r.permit, { hsid: r.hsid, principal: r.principal, drainedEventId: r.drainedEventId, drainedAt: r.drainedAt });
  }

  #refuseIfDraining(verb: string): void {
    if (this.#drain) throw refused('ENGINE', `the kernel is draining for an upgrade (§2.4 rule 11): ${verb} starts nothing new`, { reason: 'draining', verb });
  }

  #wake(): void {
    for (const w of [...this.#boundaryWaiters]) w();
  }

  /** Resolve true once `done()` holds (re-checked at every boundary), false when `ms` runs out first. */
  async #until(done: () => boolean, ms: number): Promise<boolean> {
    if (done()) return true;
    return new Promise<boolean>((resolve) => {
      const finish = (v: boolean): void => {
        clearTimeout(t);
        this.#boundaryWaiters.delete(check);
        resolve(v);
      };
      const check = (): void => {
        if (done()) finish(true);
      };
      const t = setTimeout(() => finish(done()), Math.max(0, ms));
      this.#boundaryWaiters.add(check);
    });
  }

  /** Whether a drain began (session.open / session.send refuse ENGINE{draining}). */
  draining(): boolean {
    return this.#drain !== null;
  }

  /**
   * §2.4 rule 11 (TD-2026-10-19-908; T-2026-10-19-014 B1): drain before an upgrade stop. Idempotent (a second
   * call gets the first drain). From the first call on, session.open and session.send are refused
   * ENGINE{draining}. The drain waits for the opens already past that check, then for every Claude session's
   * in-flight turns to reach their boundary (a result line), up to the deadline; a session still mid-turn then
   * gets the backend's interrupt control message (logged as session.inject{channel:'drain'}). For EVERY live
   * Claude session it then expires the session's pending cards with why `session-drained` (F4), writes
   * session.drained{uuid, reason:'upgrade'} (chain write before side effect) and stops the child, whose
   * session.exited row carries reason DRAIN_EXIT_REASONS[outcome] — the clean/interrupted record of slice B2.
   * Last, every other pending card bound to a session expires `session-drained`; a card bound to no session
   * (install, api-token, fallback) is left pending for the new kernel to raise again. gnomon-local sessions get
   * no session.drained (they cannot resume until slice B3, rule 11 "Order"): their turns are refused like
   * Claude's and the daemon's shutdown stops them (session.exited{reason:'upgrade'}).
   */
  drain(opts: DrainOptions = {}): Promise<DrainReport> {
    this.#drain ??= this.#runDrain(opts);
    return this.#drain;
  }

  async #runDrain(opts: DrainOptions): Promise<DrainReport> {
    const deadlineSource: DrainReport['deadlineSource'] = opts.deadlineMs === undefined ? 'default' : 'caller';
    const deadlineMs = opts.deadlineMs ?? DRAIN_DEADLINE_MS;
    const until = Date.now() + deadlineMs;
    const inTurn = (s: Session): boolean => s.state === 'running' && s.turnPermits.length > 0;
    await this.#until(() => this.#opening === 0, until - Date.now());
    await this.#until(() => [...this.#sessions.values()].every((s) => !inTurn(s)), until - Date.now());
    const live = [...this.#sessions.values()].filter((s) => s.state === 'running');
    const records = await Promise.all(live.map((s) => this.#drainSession(s, inTurn(s) ? 'interrupted' : 'clean', deadlineMs, deadlineSource)));
    await this.#o.broker?.expireSessionBound?.('session-drained').catch(() => []);
    return { deadlineMs, deadlineSource, sessions: records.filter((r): r is DrainRecord => r !== null) };
  }

  async #drainSession(s: Session, outcome: DrainOutcome, deadlineMs: number, deadlineSource: DrainReport['deadlineSource']): Promise<DrainRecord | null> {
    if (outcome === 'interrupted') {
      s.trace?.ctl({ event: 'drain-interrupt', deadlineMs, deadlineSource });
      // Aegis L5: a failed interrupt write is recorded, never swallowed (the drain still proceeds: the stop below ends the turn)
      await this.#write(s, drv.interruptLine(), { channel: 'drain', deadlineMs, deadlineSource }).catch(() =>
        this.#o.log('session.inject', { hsid: s.hsid, origin: 'kernel', channel: 'drain', deadlineMs, deadlineSource, failed: true }, { session: s.hsid }).catch(() => undefined),
      );
      await this.#until(() => s.state !== 'running' || s.turnPermits.length === 0, DRAIN_INTERRUPT_GRACE_MS);
    }
    if (s.state === 'exited') return null; // it ended by itself: its exit row is already written, there is nothing to resume
    await this.#expirePending(s, 'session-drained');
    const payload = { uuid: s.uuid, reason: 'upgrade' as const };
    const errors = validateKindPayload('session.drained', payload);
    if (errors.length) throw new Error(`#supervisor: session.drained payload: ${errors.join('; ')}`);
    await this.#o.log('session.drained', payload, { session: s.hsid });
    s.drained = outcome;
    const stop = await this.#stopSession(s, DRAIN_EXIT_REASONS[outcome], 'session-drained'); // F4 also for a request that arrived after the expiry above
    // the drain resolves only after the session's exit path ran (its permit.release rows are on the chain before the
    // daemon shuts down or a successor reads the rows); #onExit drops the session from #sessions and wakes the waiters
    if (stop.exited) await this.#until(() => this.#sessions.get(s.hsid) !== s, DRAIN_EXIT_SETTLE_MS);
    await s.trace?.flush(TRACE_DRAIN_FLUSH_MS); // #trace-capture (Aegis L3): the kernel is about to go away; a hung disk bounds the wait
    return { hsid: s.hsid, uuid: s.uuid, outcome };
  }

  /**
   * #local-runner's probe of every configured local endpoint (model.probe / model.capabilities rows). Daemon start
   * calls it bare: metadata only, never a generation (nothing that loads model weights). `generate:true` is for a
   * config the human just applied (an unknown model's tool check runs then).
   */
  probeLocal(o: { generate?: boolean } = {}): Promise<Array<{ endpoint: string; ok: boolean }>> {
    return this.#local.probeAll(o);
  }

  /**
   * TD-2026-10-22-769 (#local-config-request hot apply): the daemon reloaded local.signed.json; new opens (attended and
   * loop steps) use `config` at once, live local sessions keep their spawn-time config. Undefined = no local lane.
   */
  setLocalConfig(config: LocalLaneConfig | undefined): void {
    this.#local.setConfig(config);
  }

  /** status.local's health rows: the last probe, the probe in flight and the last fallback card (Mika's Settings section). */
  localHealth(): { lastProbe: unknown; probing: { endpoint: string; since: string } | null; lastFallback: unknown } {
    return { lastProbe: this.#local.lastProbe(), probing: this.#local.probing(), lastFallback: this.#local.lastFallback() };
  }

  /** The lane's probe state for request.local.probe (a Check again of a configured endpoint refreshes it). */
  localProbeSink(): LocalProbeSink {
    return this.#local;
  }

  /**
   * Slice B2 (#local-working-memory): the human-only local-session requests (request.session.compact | .context |
   * .memory.delete), dispatcher-only; LocalLane.humanRequest re-checks the asker and the owner.
   */
  localSessionRequest(asker: LocalSessionAsker, kind: string, payload: unknown): Promise<Record<string, unknown>> {
    // slice C6'a2-2: "/" skills of a CLAUDE session are served here; a local session's by the lane
    const hsid = payload !== null && typeof payload === 'object' ? (payload as { hsid?: unknown }).hsid : undefined;
    if ((kind === SESSION_SKILLS_LIST_REQUEST || kind === SESSION_SKILL_RUN_REQUEST) && typeof hsid === 'string' && this.#sessions.has(hsid)) return this.#claudeSkillRequest(asker, kind, payload as Record<string, unknown>);
    return this.#local.humanRequest(asker, kind, payload);
  }

  /**
   * Slice C6'a2-2: request.session.skills.list{hsid} / request.session.skill.run{hsid, name, args} for a Claude session
   * (the human owner on a gui or device connection; dispatcher-only, no request row). The skills are the session's
   * kernel-staged plugin (P8-D97 sanitized copy). A run goes natively (`/project:<name> <args>`, Claude expands the
   * STAGED copy) when the slash probe says this binary does so, else as the kernel's template (staged body, $ARGUMENTS
   * once, the kernel's first line). Either way it is the human's next turn and every tool call in it is the model's
   * (P8-D96 cards as normal). One hash-only skill.run row per listed skill run or refused.
   */
  async #claudeSkillRequest(asker: LocalSessionAsker, kind: string, p: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (asker.principalClass !== 'human' || (asker.credential !== 'gui' && asker.credential !== 'device') || !asker.principal) {
      throw refused('FORBIDDEN', `${kind.slice(0, 40)} is the human's, on a gui or device connection`, { reason: 'matrix' });
    }
    const keys = kind === SESSION_SKILL_RUN_REQUEST ? ['hsid', 'name', 'args'] : ['hsid'];
    if (Object.keys(p).some((k) => !keys.includes(k))) throw refused('BAD_REQUEST', `${kind} takes {${keys.join(', ')}}`, { reason: 'bad-params' });
    const s = this.#sessions.get(p.hsid as string);
    if (!s || s.owner !== asker.principal || s.state !== 'running') throw refused('NOT_FOUND', 'no such running session for this principal', { reason: 'not-found' });
    const listed = s.skills ? listSkills(s.skills) : [];
    if (kind === SESSION_SKILLS_LIST_REQUEST) return { hsid: s.hsid, skills: listed };
    if (typeof p.name !== 'string' || p.name.length === 0 || p.name.length > 64) throw refused('BAD_REQUEST', `${kind}: name must be a listed skill name`, { reason: 'bad-params', field: 'name' });
    const name = p.name;
    const args = p.args === undefined ? '' : p.args;
    // Aegis L2: ONE read of the staged copy, the listing checks re-made on that text
    const staged = stagedSkillForRun(s.skills, name);
    if (!staged) return { hsid: s.hsid, status: 'refused' satisfies SkillRunStatus, why: 'not-listed', content: `No runnable skill ${name.slice(0, 64)} in this session.` };
    const skillHash = `sha256:${staged.sha}`;
    const argsHash = `sha256:${createHash('sha256').update(typeof args === 'string' ? args : (JSON.stringify(args) ?? '')).digest('hex')}`;
    const row = (via: 'native' | 'template', decision: 'ran' | 'refused', tokens?: number) => this.#o.log('skill.run', { hsid: s.hsid, name, skillHash, argsHash, via, decision, ...(tokens !== undefined ? { tokens } : {}) }, { session: s.hsid }).catch(() => undefined);
    const bad = skillArgsRefusal(args);
    if (bad !== null) {
      await row('template', 'refused');
      return { hsid: s.hsid, status: 'refused' satisfies SkillRunStatus, why: 'bad-args', content: `${bad}.` };
    }
    // Aegis L1: the substituted template is re-checked for shell preprocessing, before either path
    const { template, refusal } = skillRunTemplate({ name, staged, args: args as string });
    if (refusal !== null) {
      await row('template', 'refused');
      return { hsid: s.hsid, status: 'refused' satisfies SkillRunStatus, why: 'bad-args', content: `${refusal}.` };
    }
    // Aegis L3: capped like the local lane (the native expansion is the same body)
    const tokens = sendTokens(template);
    const limit = CLAUDE_SKILL_TOKEN_LIMIT;
    if (tokens > limit) {
      await this.#o.log('skill.run', { hsid: s.hsid, name, skillHash, argsHash, via: 'template', decision: 'over-budget', tokens }, { session: s.hsid }).catch(() => undefined);
      return { hsid: s.hsid, status: 'refused' satisfies SkillRunStatus, why: 'over-budget', tokens, limit, content: `${name} is about ${tokens} tokens, over the skill limit of ${limit}.` };
    }
    const native = s.binary ? await this.#slash.native(s.binary) : false;
    const text = native ? nativeSkillText(name, args as string) : template;
    const via = native ? 'native' : 'template';
    // a repo skill the human runs is not outside text (the repo is the trust root): no intake (#intake-sources)
    const sent = await this.send(asker.principal, { hsid: s.hsid, text, origin: 'kernel' });
    await row(via, 'ran', native ? undefined : tokens);
    return { hsid: s.hsid, status: 'ran' satisfies SkillRunStatus, via, turn: sent.turn, skillHash, tokens, limit };
  }

  /** The local lane config new opens use (undefined = none). */
  /** #mcp-outside (mark needs a listing): list one stdio server under the local lane's server profile (throws on failure) */
  listForMark(srv: LocalMcpServer): Promise<void> {
    return this.#local.listForMark(srv);
  }

  localConfig(): LocalLaneConfig | undefined {
    return this.#local.config();
  }

  /** status.sessionSandbox: the session profile's fidelity here (`unavailable` below the macOS floor or with SIP off, with the reason) */
  sandboxStatus(): Record<string, unknown> {
    return sessionSandboxFidelity(this.#platform, this.#o.macosMajor, this.#o.sipEnabled);
  }

  /** status.claudePin: the trust-on-first-use pin (spec §3.3) */
  pinStatus(): Record<string, unknown> | null {
    const p = readClaudePin(this.#o.home);
    return p ? { sha256: p.sha256, source: p.source, by: p.by, pinnedAt: p.pinnedAt, line: `${p.by} pin ${p.sha256} from ${p.source}` } : null;
  }

  /** status.sessions: live sessions + a bounded history of exited ones */
  status(): Array<Record<string, unknown>> {
    return [
      ...[...this.#sessions.values()].map((s) => ({ hsid: s.hsid, principalId: s.principalId, state: s.state, turns: s.turns, permitId: s.spawnPermit.permitId, model: s.model, ...(s.switching ? { modelSwitching: s.switching.to } : {}), ...(s.modelUncertain ? { modelUncertain: true, modelTarget: s.modelUncertain.to } : {}), ...(s.drained ? { drained: s.drained } : {}), ...(s.trace ? { traced: true } : {}), ...(s.taint ? { tainted: { cause: s.taint.cause, at: s.taint.at } } : {}) })),
      ...this.#history,
      ...this.#local.status(),
    ];
  }

  /** Aegis H1: does the strictness ceiling allow auto-edits for this session? An unreadable view never does. */
  #ceilingAllowsAutoEdits(s: Session, repoKey: string): boolean {
    try {
      const c = this.#o.runMode?.(s.hsid, repoKey)?.ceiling;
      return c !== undefined && MODE_RANK[c] >= MODE_RANK['auto-edits'];
    } catch {
      return false;
    }
  }

  /** What an automatic pass is judged under: the effective mode, and whether the ceiling allows auto-edits. */
  #passMode(s: Session, repoKey: string): PassMode {
    return { mode: this.#modeTransition(s, repoKey), edits: this.#ceilingAllowsAutoEdits(s, repoKey) };
  }

  /**
   * T-2026-12-23-003 (part 4): the ONE "still allowed now?" check of an automatic pass (in memory, no row, no await).
   * The kernel verbs ask it through VerbSession.stillAllowed.
   */
  #stillAllowed(s: Session, repoKey: string, tool: string, was: PassMode): StillAllowed {
    const now = this.#passMode(s, repoKey); // read first: entering manual drops the approved plan
    return passStillAllowed(tool, was, { ...now, planApproved: s.planApproved });
  }

  /**
   * P8-D87 (Aegis L2): read a session's effective mode and record the transition. Entering `manual` from any other
   * mode drops the approved plan: manual is plan-first from the moment it applies, however briefly the session left it.
   */
  #modeTransition(s: Session, repoKey: string): RunMode {
    let mode: RunMode = 'ask';
    try {
      mode = this.#o.runMode?.(s.hsid, repoKey)?.effective ?? 'ask';
    } catch {
      mode = 'manual'; // an unreadable mode never loosens anything
    }
    if (mode !== s.lastMode) {
      if (mode === 'manual') s.planApproved = false;
      s.lastMode = mode;
    }
    return mode;
  }

  /**
   * P8-D87 (Aegis L2): a run mode changed (RunModeControl calls this after every applied change). Each live session
   * records its transition NOW, not at its next permission request — so manual → ask → manual between two requests
   * still re-requires a plan.
   */
  noteModeChange(): void {
    for (const s of this.#sessions.values()) {
      if (s.state === 'exited') continue;
      this.#modeTransition(s, repoKeyOf([s.cwd, ...(s.worktree ? [s.worktree] : [])]));
    }
  }

  /** P8-D87: a LIVE Claude session's mode scope (repo key over its roots, cwd); null when unknown or exited. */
  scopeOf(hsid: string): { hsid: string; repoKey: string; cwd: string } | null {
    const s = this.#sessions.get(hsid);
    if (!s || s.state === 'exited') return null;
    return { hsid: s.hsid, repoKey: repoKeyOf([s.cwd, ...(s.worktree ? [s.worktree] : [])]), cwd: s.cwd };
  }

  /** Aegis M1 (#paradigm-context-mod K3): the session principal of a LIVE session, or null. */
  principalOf(hsid: string): string | null {
    const s = this.#sessions.get(hsid);
    return s && s.state !== 'exited' ? s.principalId : null;
  }

  /**
   * #loop-land (step 11, Aegis L7): every live human session, Claude and local attended (loop sessions excluded), its
   * cwd and whether a turn is in flight now (the supervisor's own streaming state, never a client claim).
   */
  humanTurns(): Array<{ cwd: string; busy: boolean }> {
    return [...this.liveScopes().map((x) => ({ cwd: x.cwd, busy: this.turnBusy(x.hsid).streaming })), ...this.#local.humanTurns().map((x) => ({ cwd: x.cwd, busy: x.busy }))];
  }

  /** P8-D87: every live Claude session's mode scope (status.runModes). */
  liveScopes(): Array<{ hsid: string; repoKey: string; cwd: string }> {
    return [...this.#sessions.keys()].map((h) => this.scopeOf(h)).filter((x): x is { hsid: string; repoKey: string; cwd: string } => x !== null);
  }

  /** model picker: the Claude model a live Claude session runs now ('claude' = Claude Code's default), or null. */
  modelOf(hsid: string): string | null {
    return this.#sessions.get(hsid)?.model ?? null;
  }

  /** One session's state (tests, status): running | stopping | exited | null. */
  stateOf(hsid: string): string | null {
    return this.#sessions.get(hsid)?.state ?? (this.#history.some((h) => h.hsid === hsid) ? 'exited' : this.#local.stateOf(hsid));
  }

  /** Mika S6 (#session-taint): a live session's taint for status.runModes.sessions[].tainted (the GUI's chip reads it). */
  /** #intake (8.2.4 taint arc §5): a live session's small ledger for status.runModes.sessions[].outside (null: clean) */
  outsideOf(hsid: string): Record<string, unknown> | null {
    const s = this.#sessions.get(hsid);
    return s ? smallOutside(s.outside, s.taint, this.#outsideExtras(s)) : null;
  }

  /** #intake: a live session's full ledger (request.session.outside); undefined when the session is not live here */
  outsideLedgerOf(hsid: string): Record<string, unknown> | undefined {
    const s = this.#sessions.get(hsid);
    return s ? fullOutside(hsid, s.outside, s.taint, s.rewindAnchor, this.#outsideExtras(s)) : undefined;
  }

  /** #outside-text-choice: the ledger's choice facts (status shows `waiting for your choice` from choice + held) */
  #outsideExtras(s: Session): OutsideExtras {
    const rw = this.#rewindState(s);
    return { choice: s.taintChoice ?? null, written: s.writtenAfter ?? 0, steers: s.steersAfter ?? 0, rewind: rw.rewind, ...(rw.rewind === 'unavailable' ? { rewindWhy: rw.why } : {}), ...(s.taintChoice === 'pending' || s.netGuard === 'arming' ? { held: s.held?.length ?? 0 } : {}), netGuard: s.netGuard, ...(s.contextMarks?.length ? { contextMarks: { n: s.contextMarks.length } } : {}) };
  }

  /**
   * #repo-room: one session's live inputs, read only (room/service.ts pulls them at each room operation): is a turn
   * permit outstanding, how many of its cards wait on the human (the broker's own count, which includes the kernel
   * verbs' cards; a broker that cannot list cards: the session's pending requests), is it tainted. Null: not a
   * session this supervisor holds (the room then reads it as tainted).
   */
  roomLive(hsid: string): RoomLive | null {
    const s = this.#sessions.get(hsid);
    if (!s) return this.#local.roomLive(hsid);
    const cards = this.#o.broker?.cards?.().filter((c) => c.state === 'pending' && c.hsid === hsid).length;
    return { working: s.turnPermits.length > 0, pendingCards: cards ?? s.pending.size, tainted: s.taint !== null, manual: this.#manualNow(s) };
  }

  /** #repo-room: is the session's effective run mode `manual` now? A read with no transition; an unreadable mode reads as manual. */
  #manualNow(s: Session): boolean {
    try {
      return this.#o.runMode?.(s.hsid, repoKeyOf([s.cwd, ...(s.worktree ? [s.worktree] : [])]))?.effective === 'manual';
    } catch {
      return true;
    }
  }

  /** #repo-room: does this spawn carry ROOM_GUIDANCE? Only a session that is served the room tools and has a room. */
  #roomLine(roots: readonly string[], laneRoot: string, loop: boolean): boolean {
    return !loop && this.#roomVerbs !== undefined && this.#o.room?.hasRoomAt(roots, laneRoot) === true;
  }

  taintOf(hsid: string): { cause: string; at: string } | null {
    const s = this.#sessions.get(hsid);
    return s?.taint ? { cause: s.taint.cause, at: s.taint.at } : null;
  }

  /**
   * 8.2:session-hide: whether a process may run for this hsid, for the hide's live check only. stateOf is unchanged
   * ('exited' there means the exit path is DONE: permits released, verbs closed; callers wait on it). Here:
   *   - Aegis I-1: 'starting' from before an open's or a resume's session.open row until it is registered or refused;
   *   - Aegis I-2: 'exited' once the child process is gone, even before the queued exit path ran (DaemonChildren commits
   *     session.exited off that same exit).
   */
  liveStateOf(hsid: string): string | null {
    const s = this.#sessions.get(hsid);
    if (s) return s.child.exitCode !== null || s.child.signalCode !== null ? 'exited' : s.state;
    if (this.#starting.has(hsid)) return 'starting';
    return this.#history.some((h) => h.hsid === hsid) ? 'exited' : this.#local.liveStateOf(hsid);
  }

  /**
   * #app-link (2d): the live Claude sessions and this run's ended ones, read only, for the app view (kernel/apps/view.ts).
   * Never on the permission path. A session still starting (not yet registered) is not listed until it is.
   */
  /** #app-link (2d): the local lane's live and ended rows for the app view (LocalLane.viewRows); read only, never on the permission path. */
  localViewRows(now: number): { gen: number; rows: LiveViewRow[] } {
    return this.#local.viewRows(now);
  }

  viewRows(now: number): { gen: number; rows: LiveViewRow[] } {
    const cards = this.#o.broker?.cards?.();
    const waiting = new Map<string, number>();
    const oldest = new Map<string, number>();
    for (const c of cards ?? []) {
      if (c.state !== 'pending' || !c.hsid) continue;
      waiting.set(c.hsid, (waiting.get(c.hsid) ?? 0) + 1);
      const t = c.cardId ? ulidTimeMs(c.cardId) : null;
      if (t !== null) oldest.set(c.hsid, Math.min(oldest.get(c.hsid) ?? t, t));
    }
    return this.#viewFacts.rows(
      [...this.#sessions.values()].map((s) => ({
        hsid: s.hsid,
        state: s.state,
        turnInFlight: s.turnPermits.length > 0,
        pendingCards: cards ? (waiting.get(s.hsid) ?? 0) : s.pending.size,
        turnStartedAt: s.turnPermits[0] !== undefined ? permitIssuedMs(this.#o.fuse, s.turnPermits[0]) : null,
        lastTurnEndAt: s.lastTurnEndAt ?? null,
        oldestCardAt: oldest.get(s.hsid) ?? null,
      })),
      now,
    );
  }
}
