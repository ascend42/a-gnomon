/**
 * Client API identity (spec §12.3, §12.8): `kitId` and `clientApiId`.
 *
 * HOW THE IDS ARE COMPUTED (stable, documented, tested):
 *
 *   kitId       = "sha256:" + hex(sha256(canonicalJson(KIT_V1_DESCRIPTOR)))
 *   clientApiId = "sha256:" + hex(sha256(canonicalJson(CLIENT_API_DESCRIPTOR) + "\n" + kitId))
 *
 * `canonicalJson` = sorted keys, no whitespace (internal.ts). The "‖ kitId" of
 * §12.3/§12.8 is read as concatenation INSIDE the hash (a single digest, so a
 * kit change moves clientApiId), separated by "\n" so the boundary is
 * unambiguous. CLIENT_API_DESCRIPTOR is the frozen client surface: the 12
 * verbs + 2 relays (full descriptors), the JSON-RPC code map, the additive enum
 * table, every client JSON Schema this package publishes (which embed the
 * event-kind registry, ref schemes, refusal/card enums, the hello shape and
 * review-finding:v1 / change-note:v1), the M1.1 reservations that have no
 * schema yet (verb param values, content parts, status fields), and (P8-D93
 * round 3) the auth wire format: the three domains and one fixed preimage
 * vector per auth form (AUTH_WIRE_DESCRIPTOR). P8-D98 adds the three human-device
 * verbs, the reserved hello features, the log.read cursor, the closed P8-D98
 * values and the decisionSig v2 vector (DECISION_SIG_DESCRIPTOR).
 * A change to any of them moves clientApiId; `modAbiId` is NOT an input
 * (a mod-ABI change never churns clients, A24-2).
 *
 * PR-3 scope note: kit:v1 is represented by its frozen block list only; the
 * full kit schema (Image/Canvas fields) arrives with display-block:v1 in M1.1,
 * which will move kitId and therefore clientApiId once, before the 8.0 freeze.
 */

import { canonicalJson, deepFreeze, hex, sha256 } from './internal.js';
import {
  VERBS,
  CLIENT_RELAYS,
  ADDITIVE_ENUMS,
  GNOMON_RPC_V1,
  FAIL_SAFE_VALUES,
  VERB_PARAM_VALUES,
  RESERVED_CONTENT_PARTS,
  STATUS_RESERVED_FIELDS,
  AUTH_SERVER_DOMAIN,
  AUTH_CLIENT_DOMAIN,
  AUTH_TOKEN_DOMAIN,
  authServerPreimage,
  authClientPreimage,
  authTokenPreimage,
  HUMAN_DEVICE_VERBS,
  RESERVED_HELLO_FEATURES,
  LOG_READ_CURSOR_KEYS,
  D98_CLOSED_VALUES,
  VOICE_CLOSED_VALUES,
} from './rpc.js';
import { CLICK_ARMED_VIAS, CLICK_REVOKE_CAUSES, PRESENCE_MODE_CAUSES, PRESENCE_MODE_OPS, APPROVE_SCOPE_KINDS, APPROVE_SCOPE_PREFIX_MAX_WORDS, APPROVE_SIG_DOMAIN, DECISION_SIG_V2_DECISIONS, DECISION_SIG_V2_MARKER, DECISION_SIG_V2_SCOPED_DECISIONS, decisionMessageV2, scopeDigest } from './card.js';
import { JSON_RPC_CODES, MODEL_SWITCH_REASON_ROUTES } from './refusal.js';
import { CONTEXT_SOURCES, OFFER_BLOCK_KEYS, OFFER_BLOCK_MAX, OFFER_DECISIONS, OFFER_LIMITS, OFFER_PHASES, OFFER_QUESTION_MAX, OFFER_REACHES, OFFER_SUPPRESS_REASONS, OFFER_SUPPRESS_UNNAMED, OFFER_TEXT_MAX, OFFERS_PER_MOD_MAX } from './offer.js';
import { CHECKPOINT_NOTE_CAPS, CHECKPOINT_SECTIONS, INTAKE_SRC_KINDS, INTAKE_VIAS, MCP_OUTSIDE_MARKS, MCP_OUTSIDE_OPS, MCP_OUTSIDE_WHYS, NET_CLASSES, OUTSIDE_CHOICE_STATES, OUTSIDE_FIRST_MAX, OUTSIDE_LEDGER_KEYS, OUTSIDE_HELD_REASONS, OUTSIDE_LEDGER_OPTIONAL_KEYS, OUTSIDE_CONTEXT_MARKS_KEYS, NETGUARD_RESUME_DECISIONS, PARADIGM_TEXT_MAX, PARADIGM_TEXT_WHYS, FILE_REVIEW_ITEM_KEYS, OUTSIDE_REWIND_STATES, OUTSIDE_REWIND_WHYS, OUTSIDE_TEXT_DECISIONS, OUTSIDE_TEXT_VOICE_DECISIONS, REWIND_MODES, REWIND_REFUSAL_REASONS, REWIND_SINCE_LIST_MAX, REWIND_SINCE_NOTE_KEYS, REWIND_SINCE_NOTE_TAG, SESSION_RESET_VIAS, TAINT_CHOICES, TAINT_CHOICE_VIAS, FILE_INTAKE_VIAS, FILE_MARK_RETIRE_REASONS, FILE_REVIEW_MAX_ITEMS, FILE_WRITE_TOOLS, NET_GUARD_REASONS, NET_GUARD_ROW_STATES, NET_GUARD_STATES, NET_REFUSED_BY, NET_REFUSED_REASONS, NET_RUN_PHASES, NET_WINDOW_PHASES } from './event.js';
import { AUTO_WORK_OFF_REASONS, AUTO_WORK_SUSPEND_MAX_PATHS, AUTO_WORK_SUSPEND_REASONS, WORK_CHECK_FAMILIES, WORK_CHECK_ROW_FAMILIES, WORK_CHECK_PHASES, WORK_CHECK_REASONS, WRAPPER_IDENTITY_REASONS, CHECKPOINT_REF_PATTERN, KIND_PAYLOAD_OPTIONAL, MOD_INSTALL_LIMITS, MOD_INSTALL_SOURCES, MOD_INSTALL_URL_PATTERN, OFFER_MUTE_SCOPES, MODEL_SWITCH_CONTEXT_GUARD, SESSION_MODEL_OUTCOMES, STANDING_GRANT_MAX_MS, STANDING_PRESENCE_PREFIX, STANDING_REPO_TUPLES, STANDING_REVOKE_REASONS, STANDING_TUPLES, TURN_RESULT_PAIRING, OFFER_RETIRE_REASONS, SESSION_ANOMALY_REASONS, SESSION_ANOMALY_FIELDS, SWEEP_KILL_KINDS, SESSION_NAME_MAX, SESSION_NAME_INPUT_MAX, RULES_APPLY_MAX, RULE_OFF_MAX_MS, RULE_CHANGE_OPS, RULE_ENABLE_CAUSES, RULES_BATCH_PATTERN, GIT_VERBS, GIT_VERB_PHASES, GIT_VERB_REASONS, GIT_VERB_HOST_PATTERN, TOOL_BROKER_CLASSES, TOOL_BROKERED_DECISIONS, TOOL_BROKERED_AUTHORS, APPROVAL_AUTO_AUTHORS, APPROVAL_AUTO_GUARDED_MODE_REFS, TOOL_CALL_ID_PATTERN, TOOL_RESULT_POLICIES, TOOL_RESULT_SENT_POLICIES, SKILL_NAME_PATTERN, SKILL_RUN_VIAS, SKILL_RUN_DECISIONS, TOOL_BROKER_SERVER_PATTERN, TOOL_BROKER_TOOL_PATTERN, TOOL_SELECTION_TRIGGERS, TOOL_SELECTION_ID_PATTERN, TOOL_SELECTION_MAX_IDS, SESSION_MCP_STATES, SESSION_MCP_FITS, SESSION_MCP_ERROR_MAX, TOOL_TRUST_OPS, TOOL_TRUST_WHYS, TOOL_TRUST_ID_PATTERN, TOOL_TRUST_LAUNCH_PATTERN, SESSION_MEMORY_OPS, SESSION_MEMORY_KINDS, SESSION_MEMORY_REFUSALS, SESSION_MEMORY_SOURCE_PATTERN, SESSION_MEMORY_ID_PATTERN } from './event.js';
import { CONTRACT_SCHEMAS } from './schemas.js';
import { ROOMS_DESCRIPTOR } from './room.js';
import { APP_CLIENT_DESCRIPTOR } from './app.js';
import { PREFS_DESCRIPTOR } from './prefs.js';
import { LEASE_REFUSAL_REASONS } from './refusal.js';
import { INIT_TOOL_NAME_PATTERN, MESSAGING_RECIPIENT_KINDS } from './event.js';
import { SHA256_TAGGED } from './internal.js';
import { DIM_BY_CLASSES, DIM_CORE_KINDS, DIM_FALLBACK_LEAD, DIM_HASH_VECTOR_HASH, DIM_HASH_VECTOR_ROWS, DIM_ID_PATTERN, DIM_KIND_PATTERN, DIM_KINDS, DIM_LIMITS, DIM_MOD_ID, DIM_NODE_ID_PATTERN, DIM_NODE_KEYS, DIM_NODE_REQUIRED, DIM_OP_KEYS, DIM_OP_TYPES, DIM_OPENED, DIM_REF_PATTERN, DIM_REF_SCHEMES, DIM_REFUSAL_CODES, DIM_REL_PATTERN, DIM_ROW_VERSION, DIM_SHAPE_V1, DIM_SURFACES, DIM_WRITABLE_OP_TYPES, DIM_Z_PATTERN } from './dim.js';
import { CONTENT_PALETTE_V1, CONTENT_SWATCH_NAMES, CUSTOM_COLOUR_PATTERN } from './content-palette.js';
import { LOOP_AUTONOMY, LOOP_CLOSURE_BY, LOOP_LAND_WAIT_REASONS, LOOP_PAUSE_REASONS, LOOP_REQUEST_OPS, LOOP_RUN_END_REASONS, LOOP_SCOPES, LOOP_SESSION_ORIGIN, LOOP_VERDICTS } from './event.js';
import { LOOP_CHOICE_ONLY_DECISIONS } from './card.js';
import { FIRST_PARTY_DISPLAY_NAMES, FOUNDER_BRANDS, GIT_COMMIT_PATTERN, MANIFEST_FORMAT, MCP_SERVER_NAME_MAX, MOD_ID_LIMITS, MOD_ID_PATTERN, MOD_NAME_PATTERN, MOD_REFUSAL_ROUTES, PUBLISHER_PATTERN, QUALIFIED_TOOL_NAME_MAX, RESERVED_PUBLISHERS, WINDOWS_DEVICE_NAMES } from './mod-id.js';

export const KIT_V1 = 'kit:v1' as const;
export const KIT_V1_BLOCKS = Object.freeze([
  'Box',
  'Text',
  'List',
  'Table',
  'Markdown',
  'Diff',
  'Progress',
  'Button',
  'Image',
  'Canvas',
] as const);

export const KIT_V1_DESCRIPTOR = deepFreeze({ schemaVersion: KIT_V1, blocks: [...KIT_V1_BLOCKS] });

/**
 * The auth wire format (§4.9; Aegis ruling, T-2026-10-18-016 round 3, P8-D93):
 * the three signature domains plus ONE fixed preimage vector per form — fixed
 * inputs and the exact preimage string the helpers produce. A changed domain
 * or a changed message layout changes these strings, so it moves clientApiId.
 */
const VECTOR_NEGOTIATED = { clientApi: GNOMON_RPC_V1, features: ['b', 'a'] } as const;
export const AUTH_WIRE_DESCRIPTOR = deepFreeze({
  domains: { server: AUTH_SERVER_DOMAIN, client: AUTH_CLIENT_DOMAIN, token: AUTH_TOKEN_DOMAIN },
  vectors: {
    server: {
      inputs: { nonce: 'N', clientNonce: 'CN', endpointPath: '/s', negotiated: VECTOR_NEGOTIATED },
      preimage: authServerPreimage('N', 'CN', '/s', VECTOR_NEGOTIATED),
    },
    client: {
      inputs: { nonce: 'N', serverKeyId: 'k', principalId: 'p', deviceId: 'd', endpointPath: '/s', negotiated: VECTOR_NEGOTIATED },
      preimage: authClientPreimage('N', 'k', 'p', 'd', '/s', VECTOR_NEGOTIATED),
    },
    token: {
      inputs: { nonce: 'N', serverKeyId: 'k', tokenId: 'rtk:X', endpointPath: '/s', negotiated: VECTOR_NEGOTIATED },
      preimage: authTokenPreimage('N', 'k', 'rtk:X', '/s', VECTOR_NEGOTIATED),
    },
  },
  // TD-2026-10-19-063 (founder ruling "ONE Touch ID"; a DELIBERATE clientApiId move): the GUI resume form. The kernel
  // that accepted an upgrade card sends `gui.resume` to the accepting GUI connection only; the successor accepts
  // `auth {resumeToken}` exactly once, inside the TTL, as the bound principal (web endpoint only; never presence).
  resume: {
    form: { resumeToken: 'base64url(32 random bytes)' },
    transport: 'web',
    notification: { method: 'gui.resume', params: ['kernelPublicKey', 'resumeToken', 'ttlMs'] },
    ttlMs: 60_000,
    singleUse: true,
    via: 'resume',
    refusals: ['replayed-transcript', 'token-expired', 'unknown-token'],
  },
});

/**
 * decisionSig v2 (P8-D98): the version marker, the decisions that use it and ONE fixed message vector, so a changed
 * layout moves clientApiId. The kernel signer (slice A2) must produce exactly this message for these inputs.
 */
const DECISION_V2_INPUTS = {
  cardId: 'card:01J00000000000000000000000',
  decision: 'answer',
  cardContentHash: `sha256:${'c'.repeat(64)}`,
  approverPrincipalId: 'p:local/founder',
  answerDigest: `sha256:${'a'.repeat(64)}`,
} as const;
const SCOPE_VECTOR = { kind: 'prefix', prefix: ['git', 'log'] } as const;
export const DECISION_SIG_DESCRIPTOR = deepFreeze({
  domain: APPROVE_SIG_DOMAIN,
  v2: {
    marker: DECISION_SIG_V2_MARKER,
    decisions: [...DECISION_SIG_V2_DECISIONS],
    vector: { inputs: DECISION_V2_INPUTS, message: decisionMessageV2(DECISION_V2_INPUTS) },
  },
  // TD-2026-10-20-294: approve{scope}; a prefix-scoped always signs the v2 layout whose last line is scopeDigest(scope)
  scope: {
    kinds: [...APPROVE_SCOPE_KINDS],
    prefixWords: { min: 1, max: APPROVE_SCOPE_PREFIX_MAX_WORDS },
    decisions: [...DECISION_SIG_V2_SCOPED_DECISIONS],
    digest: 'sha256(canonicalJson({kind:"prefix", prefix}))',
    vector: { scope: SCOPE_VECTOR, scopeDigest: scopeDigest(SCOPE_VECTOR), message: decisionMessageV2({ ...DECISION_V2_INPUTS, decision: 'always', answerDigest: scopeDigest(SCOPE_VECTOR) }) },
  },
});

export const CLIENT_API_DESCRIPTOR = deepFreeze({
  clientApi: GNOMON_RPC_V1,
  verbs: VERBS,
  relays: CLIENT_RELAYS,
  jsonRpcCodes: JSON_RPC_CODES,
  additiveEnums: ADDITIVE_ENUMS,
  schemas: CONTRACT_SCHEMAS,
  // M1.1 reservations that live outside a JSON Schema (§4.11, §19.1 M1.1).
  verbParamValues: VERB_PARAM_VALUES,
  contentParts: RESERVED_CONTENT_PARTS,
  statusFields: STATUS_RESERVED_FIELDS,
  failSafe: FAIL_SAFE_VALUES,
  // P8-D93 round 3 (Aegis): domains + one preimage vector per auth form
  auth: AUTH_WIRE_DESCRIPTOR,
  // P8-D98 (T-2026-10-19-001): the human-device verbs, the reserved hello features, the log.read cursor shape,
  // the closed always-rule match and drain reason, and the decisionSig v2 layout.
  humanDeviceVerbs: HUMAN_DEVICE_VERBS,
  helloFeatures: { reserved: RESERVED_HELLO_FEATURES },
  logReadCursor: LOG_READ_CURSOR_KEYS,
  closedValues: D98_CLOSED_VALUES,
  decisionSig: DECISION_SIG_DESCRIPTOR,
  // TD-2026-10-19-194 (voice V0): closed disarm reasons + voice-strictness ceilings; status.arms/armCustody ride statusFields.
  voiceClosedValues: VOICE_CLOSED_VALUES,
  // TD-2026-10-20-086 F6: the daily standing grant's closed values (the deliberate clientApiId move, with T-2026-10-20-007).
  standingGrant: { tuples: [...STANDING_TUPLES], repoTuples: [...STANDING_REPO_TUPLES], revokeReasons: [...STANDING_REVOKE_REASONS], presencePrefix: STANDING_PRESENCE_PREFIX, maxMs: STANDING_GRANT_MAX_MS },
  // 8.0:model-switch: the mid-session Claude model switch's closed outcomes, refusal routes and context guard
  modelSwitch: { outcomes: [...SESSION_MODEL_OUTCOMES], reasons: MODEL_SWITCH_REASON_ROUTES, contextGuard: MODEL_SWITCH_CONTEXT_GUARD },
  // review M2: turn.result{turn} names the latest turn it closes (folded queued turns close with it); absent = FIFO
  turnResult: TURN_RESULT_PAIRING,
  // 8.0:T-2026-10-21-008 (re-review M-1): session.anomaly{why}'s closed reasons
  sessionAnomaly: { reasons: [...SESSION_ANOMALY_REASONS], fields: { 'sweep-kill': [...SESSION_ANOMALY_FIELDS['sweep-kill']], 'carve-link': [...SESSION_ANOMALY_FIELDS['carve-link']] }, killKinds: [...SWEEP_KILL_KINDS] },
  // 8.0:session-rename: request.session.rename{hsid, name} → session.renamed{hsid, name}; the name's limits ('' resets)
  sessionRename: { nameMax: SESSION_NAME_MAX, inputMax: SESSION_NAME_INPUT_MAX, reset: '' },
  // 8.2:session-hide (TD-2026-11-28-897): request.session.hide{hsid, hidden} → session.hidden{hsid, hidden}; owner only,
  // refused while the session is live (UNSUPPORTED, reason and why 'live'; the closed refusal codes have no CONFLICT); display state, never a capability
  sessionHide: { request: 'request.session.hide', row: 'session.hidden', keys: ['hsid', 'hidden'], liveRefusal: { code: 'UNSUPPORTED', reason: 'live', why: 'live' } },
  // 8.2:click (TD-2026-11-29-496 (3)): macOS click approvals. presence 'click' (PRESENCE_VALUES); request.presence.mode{op}
  // (off: one root card; on: a narrowing, no presence; arm: one password per kernel start on the app-bound connection);
  // the kernel's rows approval.presence.mode, approval.click.opened, approval.click.revoked
  clickApprovals: { presence: 'click', request: 'request.presence.mode', ops: [...PRESENCE_MODE_OPS], modeRow: 'approval.presence.mode', modeCauses: [...PRESENCE_MODE_CAUSES], opened: 'approval.click.opened', revoked: 'approval.click.revoked', armed: 'approval.click.armed', armedVia: [...CLICK_ARMED_VIAS], revokeCauses: [...CLICK_REVOKE_CAUSES], decideFields: ['clickKeyId', 'cardKind', 'cardClass'] },
  // 8.2.4:approvals (TD-2026-11-30-560): auto-work Tier A. Run mode auto-work rides RUN_MODES; contained checks run through
  // the kernel verb gnomon_check and pass with no card under modeRef mode:auto-work:check (approval.auto). `available`
  // is the client-visible flag status.autoWork.available carries (false off darwin); the rows' closed values follow.
  // Click mode's armedVia (clickApprovals) gains app-identity, with wrapper.identity{why}'s closed values here.
  // 8.2.5:auto-work (arky-825 §2): why it is off, from the kernel. status.autoWork.why names a machine reason (absent when
  // available); status.runModes.sessions[].autoWorkOff names a session's reason (null when offered). Both use offReasons.
  autoWork: {
    available: { status: 'status.autoWork.available', platforms: ['darwin'] },
    why: 'status.autoWork.why',
    sessionOff: 'status.runModes.sessions[].autoWorkOff',
    offReasons: [...AUTO_WORK_OFF_REASONS],
    families: [...WORK_CHECK_FAMILIES],
    // 8.2.5:auto-work: work.check{family} on the row (families plus 'unknown', requested|refused only)
    rowFamilies: [...WORK_CHECK_ROW_FAMILIES],
    modeRefs: ['mode:auto-work:check'],
    tool: 'gnomon_check',
    row: 'work.check',
    phases: [...WORK_CHECK_PHASES],
    reasons: [...WORK_CHECK_REASONS],
    suspended: { row: 'auto-work.suspended', resumed: 'auto-work.resumed', whys: [...AUTO_WORK_SUSPEND_REASONS], maxPaths: AUTO_WORK_SUSPEND_MAX_PATHS },
  },
  wrapperIdentity: { row: 'wrapper.identity', whys: [...WRAPPER_IDENTITY_REASONS] },
  // 8.2.4 taint arc (TD-2026-12-01-726, under 8.2.4:approvals; arky-plan §5): outside text, the choice and the reset.
  // prompt: one session.intake row per intake (src closed by kind), the outside-text card and taint.choice; the small
  // ledger in status.sessions[].outside, the full one through request.session.outside. rewind: which mode the kernel runs
  // is status.sessions[].outside.rewind's business; these are the closed values. checkpoint: the one-shot kernel verb,
  // its capped fields, the sections the human can leave out, and the session-reset card bound to the seed hash.
  outsideText: {
    prompt: {
      card: 'outside-text',
      intakeRow: 'session.intake',
      srcKinds: [...INTAKE_SRC_KINDS],
      netClasses: [...NET_CLASSES],
      vias: [...INTAKE_VIAS],
      choiceRow: 'taint.choice',
      choices: [...TAINT_CHOICES],
      choiceVias: [...TAINT_CHOICE_VIAS],
      ledger: { status: 'status.sessions[].outside', keys: [...OUTSIDE_LEDGER_KEYS], firstMax: OUTSIDE_FIRST_MAX, choices: [...OUTSIDE_CHOICE_STATES], rewind: [...OUTSIDE_REWIND_STATES], request: 'request.session.outside', optionalKeys: [...OUTSIDE_LEDGER_OPTIONAL_KEYS], rewindWhys: [...OUTSIDE_REWIND_WHYS], contextMarksKeys: [...OUTSIDE_CONTEXT_MARKS_KEYS] },
      // #outside-text-choice: the card's decisions, voice's (Continue only), and the kernel reason on a held request denied on reset
      decisions: [...OUTSIDE_TEXT_DECISIONS],
      voiceDecisions: [...OUTSIDE_TEXT_VOICE_DECISIONS],
      held: { row: 'session.inject', field: 'why', reasons: [...OUTSIDE_HELD_REASONS], toolUseIdField: 'toolUseId' },
      mcp: { request: 'request.mcp.outside', ops: [...MCP_OUTSIDE_OPS], row: 'mcp.outside.mark', marks: [...MCP_OUTSIDE_MARKS], whys: [...MCP_OUTSIDE_WHYS], pinRow: 'mcp.pin.changed' },
    },
    // C7: the kernel-written since list (the new session's row; the divider and the note are drawn from it) and the note tag
    // Claude reads it in, with the human's next turn
    rewind: { modes: [...REWIND_MODES], anchorRow: 'rewind.anchor', refusedRow: 'rewind.refused', refusals: [...REWIND_REFUSAL_REASONS], sinceRow: 'rewind.since', sinceKeys: [...REWIND_SINCE_NOTE_KEYS], sinceListMax: REWIND_SINCE_LIST_MAX, note: { ...REWIND_SINCE_NOTE_TAG } },
    checkpoint: { tool: 'gnomon_checkpoint', fields: CHECKPOINT_NOTE_CAPS, sections: [...CHECKPOINT_SECTIONS], written: 'checkpoint.written', reviewed: 'checkpoint.reviewed', card: 'session-reset', reviewedTicks: { field: 'reviewed', itemKeys: [...FILE_REVIEW_ITEM_KEYS], maxItems: FILE_REVIEW_MAX_ITEMS } },
    // C7: Back from the reset review (request.session.back{hsid}): the choice returns to pending; it narrows, so no presence
    reset: { request: 'request.session.reset', row: 'session.reset', vias: [...SESSION_RESET_VIAS], openField: 'session.open.resetFrom', back: 'request.session.back' },
    provenance: { fileRow: 'file.written', paradigmRow: 'paradigm.written' },
    // 8.2.4 D4 (arky-d4-plan §2, §7): the no-network guard of a tainted session. status.sessions[].outside.netGuard is
    // on or unavailable once settled (arming and failed on the way; off before any intake); session.netguard records it.
    // The proxy's refusals, the WebFetch windows and the gnomon_run verb (always a card) each have a closed row.
    netGuard: {
      status: 'status.sessions[].outside.netGuard',
      states: [...NET_GUARD_STATES],
      row: 'session.netguard',
      rowStates: [...NET_GUARD_ROW_STATES],
      whys: [...NET_GUARD_REASONS],
      refused: { row: 'net.refused', by: [...NET_REFUSED_BY], whys: [...NET_REFUSED_REASONS] },
      window: { row: 'net.window', phases: [...NET_WINDOW_PHASES] },
      run: { tool: 'gnomon_run', row: 'net.run', phases: [...NET_RUN_PHASES] },
      // 8.2.4 gaps: the resume-with-network card after a failed guard (cached presence, hand-only, never standing):
      // Resume with network is the main key; Rewind and Restart from a checkpoint are offered too; deny = Leave it stopped
      resumeCard: 'netguard-resume',
      resume: { card: 'netguard-resume', decisions: [...NETGUARD_RESUME_DECISIONS], main: 'allow', quiet: 'deny' },
    },
    // 8.2.4 D4 (arky-d4-plan §4): marks on what a tainted session wrote. A read of a live mark is an intake
    // (cause inherited-file, src kind file); the human reviews marks (presence-bound to the list shown) to retire them.
    marks: {
      cause: 'inherited-file',
      srcVias: [...FILE_INTAKE_VIAS],
      writeTools: [...FILE_WRITE_TOOLS],
      request: 'request.file.marks',
      // 8.2.4 gaps: the review's confirm card is its own kind (cached presence, hand-only, never standing)
      review: { request: 'request.file.review', row: 'file.reviewed', maxItems: FILE_REVIEW_MAX_ITEMS, card: 'file-review' },
      // 8.2.4 gaps: a read that named a live tainted Paradigm entry: src{op, id} (no path or markHash)
      idSrcKeys: ['op', 'id'],
      // 8.2.4 gaps: request.file.marks returns each Paradigm entry's text (outside text, capped) before it can be reviewed
      paradigmText: { field: 'text', frame: 'outside-text', maxChars: PARADIGM_TEXT_MAX, whys: [...PARADIGM_TEXT_WHYS] },
      paradigmReview: { request: 'request.paradigm.review', row: 'paradigm.reviewed', maxItems: FILE_REVIEW_MAX_ITEMS, card: 'file-review' },
      retired: { row: 'file.mark.retired', whys: [...FILE_MARK_RETIRE_REASONS] },
    },
  },
  // 8.0:git-verbs (T-2026-10-23-002): git.verb{verb, phase, why}'s closed values and the host rule
  gitVerbs: { verbs: [...GIT_VERBS], phases: [...GIT_VERB_PHASES], reasons: [...GIT_VERB_REASONS], hostPattern: GIT_VERB_HOST_PATTERN.source },
  // 8.0:local-lane (TD-2026-10-27-833 slice C1): tool.brokered{class, decision}'s closed values and the name rules
  toolBrokered: { classes: [...TOOL_BROKER_CLASSES], decisions: [...TOOL_BROKERED_DECISIONS], authors: [...TOOL_BROKERED_AUTHORS], serverPattern: TOOL_BROKER_SERVER_PATTERN.source, toolPattern: TOOL_BROKER_TOOL_PATTERN.source, callIdPattern: TOOL_CALL_ID_PATTERN.source },
  // 8.0:local-lane (C6'a2-4): approval.auto{author}'s closed values (human only; absent: the model's call); its callId
  // follows toolBrokered.callIdPattern
  // 8.2.4 gaps (D7): guarded:true marks a pass a tainted session got back only because its net guard is `on`
  approvalAuto: { authors: [...APPROVAL_AUTO_AUTHORS], guarded: { value: true, modeRefs: [...APPROVAL_AUTO_GUARDED_MODE_REFS] } },
  // 8.0:local-lane (TD-2026-10-28-956 / -969 slice C6'a2-1): tool.result.policy / tool.result.sent's closed policy and
  // skill.run's closed via, decision and name rule (the request.session.tools.* / skill.* kinds stay in the kernel)
  // C6'a2-3: tool.result.sent's policy also takes once (a one-off send of a held "/" result)
  toolResult: { policies: [...TOOL_RESULT_POLICIES], sentPolicies: [...TOOL_RESULT_SENT_POLICIES] },
  skillRun: { vias: [...SKILL_RUN_VIAS], decisions: [...SKILL_RUN_DECISIONS], namePattern: SKILL_NAME_PATTERN.source },
  // 8.0:local-lane (TD-2026-10-27-833 slice C3', Aegis M2): tool.selection{trigger}'s closed values and the id rule
  toolSelection: { triggers: [...TOOL_SELECTION_TRIGGERS], idPattern: TOOL_SELECTION_ID_PATTERN.source, maxIds: TOOL_SELECTION_MAX_IDS },
  // 8.0:local-lane (TD-2026-10-27-833 slice C5'a1, #mcp-servers): tool.trust{op, why}'s closed values and the id and
  // launch-hash rules (the request.mcp.trust kind stays in the kernel)
  toolTrust: { ops: [...TOOL_TRUST_OPS], whys: [...TOOL_TRUST_WHYS], idPattern: TOOL_TRUST_ID_PATTERN.source, launchPattern: TOOL_TRUST_LAUNCH_PATTERN.source },
  // 8.0:local-lane (TD-2026-10-27-833 slice C6'a1, #local-mcp-client): session.mcp{state, fit}'s closed values and the error cap
  sessionMcp: { states: [...SESSION_MCP_STATES], fits: [...SESSION_MCP_FITS], errorMax: SESSION_MCP_ERROR_MAX },
  // 8.0:local-lane (TD-2026-10-27-833 slice B2): session.memory{op, kind, why}'s closed values, the id and source rules;
  // session.context{aboveConfig} labels a human raise past the signed config (never above the endpoint's n_ctx)
  sessionMemory: { ops: [...SESSION_MEMORY_OPS], kinds: [...SESSION_MEMORY_KINDS], refusals: [...SESSION_MEMORY_REFUSALS], sourcePattern: SESSION_MEMORY_SOURCE_PATTERN.source, idPattern: SESSION_MEMORY_ID_PATTERN.source },
  // 8.0:rules-view (Aegis M2/L1/L2): request.rules.apply{changes:[{ruleId, op, until?}]} (dispatcher-only, the human on a
  // gui or device connection): remove/off narrow at once; every `on` of a batch rides ONE strictness card (detail.op
  // cardOp, fresh presence, never standing, never voice); `until` is an ISO time ≤ offMaxMs ahead of the kernel clock or
  // 'manual'. approval.rule.disabled / approval.rule.enabled ride the event schema.
  rulesView: { request: 'request.rules.apply', max: RULES_APPLY_MAX, ops: [...RULE_CHANGE_OPS], offMaxMs: RULE_OFF_MAX_MS, untilManual: 'manual', enableCauses: [...RULE_ENABLE_CAUSES], batchPattern: RULES_BATCH_PATTERN.source, cardOp: 'rules.apply' },
  // 8.0:TD-2026-10-20-812 (the Desk + the context meter, one batched move): the offer block grammar and limits, the
  // closed offer phases/decisions/reach, the mute scope, the install sources and their url/path rule, the restart's
  // checkpoint id and which KIND_PAYLOADS keys may be absent. The kinds and their payload keys ride the event schema;
  // offer-spec:v1 is its own published schema.
  desk: {
    offer: {
      phases: [...OFFER_PHASES],
      decisions: [...OFFER_DECISIONS],
      reaches: [...OFFER_REACHES],
      contextSources: [...CONTEXT_SOURCES],
      perMod: OFFERS_PER_MOD_MAX,
      limits: OFFER_LIMITS,
      block: { fence: '```offer', format: 'json', keys: [...OFFER_BLOCK_KEYS], maxChars: OFFER_BLOCK_MAX, maxReplyChars: OFFER_TEXT_MAX, questionMax: OFFER_QUESTION_MAX, onePerReply: true },
    },
    muteScopes: [...OFFER_MUTE_SCOPES],
    // 8.0:T-2026-10-21-006: offer.suppressed{why}, and the reasons that name no mod (a deliberate clientApiId move)
    suppress: { reasons: [...OFFER_SUPPRESS_REASONS], unnamed: [...OFFER_SUPPRESS_UNNAMED] },
    // 8.0:T-2026-10-21-008 (re-review M-2): offer.retired{why}'s closed reasons
    retire: { reasons: [...OFFER_RETIRE_REASONS] },
    install: { sources: [...MOD_INSTALL_SOURCES], urlPattern: MOD_INSTALL_URL_PATTERN.source, limits: MOD_INSTALL_LIMITS, commitPattern: GIT_COMMIT_PATTERN.source },
    // S0b (mod naming and versioning, inside this same move): the mod id grammar and limits, the reserved publishers,
    // the derived MCP server/tool name limits, the manifest formats and the published manifest refusal codes
    modId: {
      publisherPattern: PUBLISHER_PATTERN.source,
      namePattern: MOD_NAME_PATTERN.source,
      idPattern: MOD_ID_PATTERN.source,
      limits: MOD_ID_LIMITS,
      reservedPublishers: [...RESERVED_PUBLISHERS],
      deviceNames: [...WINDOWS_DEVICE_NAMES],
      founderBrands: FOUNDER_BRANDS,
      firstPartyDisplayNames: [...FIRST_PARTY_DISPLAY_NAMES],
      skeleton: 'lowercase; strip -; 0>o 1>l i>l 3>e 5>s; rn>m vv>w cl>d',
      mcpServer: { short: 'gm_<publisher>_<name>', max: MCP_SERVER_NAME_MAX, long: 'gx_<name[0..13]>_<base32(sha256(id))[0..10]>' },
      qualifiedToolMax: QUALIFIED_TOOL_NAME_MAX,
      envPrefix: { thirdParty: '<PUB>__<NAME>__', firstParty: '<NAME>__' },
      eventPrefix: 'modns.<publisher>.<name>.',
      principalLabel: 'mod-<publisher>.<name>',
      manifestFormat: MANIFEST_FORMAT,
      refusals: MOD_REFUSAL_ROUTES,
    },
    restart: { checkpointRefPattern: CHECKPOINT_REF_PATTERN.source },
    optionalPayloadKeys: KIND_PAYLOAD_OPTIONAL,
  },
  // ── 8.0:loops (docs/specs/gnomon-loops.md §2–§5; the ONE loops clientApiId move) ──────────────────────────────
  // The kinds and their payload field names ride the event schema; the two card kinds and decisions ride the card
  // enums. These are the closed values the loop rows carry, the loop-choice-only decisions and the kill switch form.
  loops: {
    verdicts: [...LOOP_VERDICTS],
    autonomy: [...LOOP_AUTONOMY],
    scopes: [...LOOP_SCOPES],
    requestOps: [...LOOP_REQUEST_OPS],
    pauseReasons: [...LOOP_PAUSE_REASONS],
    runEndReasons: [...LOOP_RUN_END_REASONS],
    closureBy: [...LOOP_CLOSURE_BY],
    landWaitReasons: [...LOOP_LAND_WAIT_REASONS],
    sessionOrigin: LOOP_SESSION_ORIGIN,
    choiceOnlyDecisions: [...LOOP_CHOICE_ONLY_DECISIONS],
    killSwitch: { kind: 'request.loop.pause', payload: { all: true } },
  },
  // ── Dimensions S1.2 (spec §12.7; the ONE dimension clientApiId move, with `canvas` in OFFER_REACHES, the seven
  // reserved names, the `dim` ref scheme and id prefix, and paradigm.dimension.exported) ────────────────────────
  // `shape` is the whole write vocabulary plus one fixed fold vector, so a changed fold or hash layout moves the id.
  // `palette` is the palette's PROTOCOL only: hex values, reserved colours, the minimum distance and the night
  // transform are presentation data (content-palette.ts) and are deliberately NOT inputs.
  dimension: {
    shape: {
      schemaVersion: DIM_SHAPE_V1,
      modId: DIM_MOD_ID,
      kinds: DIM_KINDS,
      rowVersion: DIM_ROW_VERSION,
      coreKinds: [...DIM_CORE_KINDS],
      kindPattern: DIM_KIND_PATTERN.source,
      idPattern: DIM_ID_PATTERN.source,
      nodeIdPattern: DIM_NODE_ID_PATTERN.source,
      nodeKeys: DIM_NODE_KEYS,
      nodeRequired: DIM_NODE_REQUIRED,
      opTypes: [...DIM_OP_TYPES],
      writableOpTypes: [...DIM_WRITABLE_OP_TYPES],
      opKeys: DIM_OP_KEYS,
      limits: DIM_LIMITS,
      zPattern: DIM_Z_PATTERN.source,
      relPattern: DIM_REL_PATTERN.source,
      refSchemes: [...DIM_REF_SCHEMES],
      refPattern: DIM_REF_PATTERN.source,
      surfaces: [...DIM_SURFACES],
      opened: [...DIM_OPENED],
      byClasses: [...DIM_BY_CLASSES],
      refusalCodes: [...DIM_REFUSAL_CODES],
      fallbackLead: DIM_FALLBACK_LEAD,
      hashVector: { rows: DIM_HASH_VECTOR_ROWS, hash: DIM_HASH_VECTOR_HASH },
    },
    palette: { schemaVersion: CONTENT_PALETTE_V1, swatches: [...CONTENT_SWATCH_NAMES], customPattern: CUSTOM_COLOUR_PATTERN.source },
  },
  // ── 8.3:linked-sessions (TD-2026-12-15-790; the arc's ONE clientApiId move) ───────────────────────────────────
  // messaging (spec §3.3, #messaging-closure): Claude Code's own cross-session messaging is closed. A send to a subagent
  // the session started passes under approval.auto{modeRef:'subagent-message'}; everything else is denied and writes
  // session.anomaly with one of these reasons (the reasons also ride sessionAnomaly.reasons; their fields are here, so
  // sessionAnomaly.fields stays the 8.2.4 pair).
  messaging: {
    modeRef: 'subagent-message',
    anomaly: {
      reasons: ['messaging-open', 'messaging-refused', 'init-tool-unknown'],
      fields: { 'messaging-refused': [...SESSION_ANOMALY_FIELDS['messaging-refused']], 'init-tool-unknown': [...SESSION_ANOMALY_FIELDS['init-tool-unknown']] },
      toHashPattern: SHA256_TAGGED.source,
      recipientKinds: [...MESSAGING_RECIPIENT_KINDS],
      toolPattern: INIT_TOOL_NAME_PATTERN.source,
    },
  },
  // rooms (spec §3.10, #repo-room): the rows' closed values, the caps, status.rooms, the lease refusal reasons, where a
  // foreign lease shows up in older rows (git.verb{why}, loop.land.waiting{reason}) and the phase 2 names (reserved only).
  rooms: { ...ROOMS_DESCRIPTOR, refusals: [...LEASE_REFUSAL_REASONS], gitVerbWhy: 'leased', landWaitReason: 'leased' },
  // prefs (spec §11.3, #config-prefs): the spec's prefs{keys, maxBytes}, each key's closed values, the row, the
  // dispatcher-only request and the auth result field.
  prefs: PREFS_DESCRIPTOR,
  // 8.4:app-link (#app-link, spec §3.11): the paired-app rows and asks, the settings with both ranges and their narrowing,
  // the refusal reasons, the gui.show notification and the protocol's name gnomon-app:v1. The protocol's own id (APP_API_ID,
  // schemas/app-api.ids.json) is NOT an input here: a protocol change does not move clientApiId.
  apps: APP_CLIENT_DESCRIPTOR,
  // The voice liability acknowledgement (spec §11.3): a consent record, never a preference.
  voiceLiabilityAck: {
    request: { kind: 'request.voice.liability.ack', keys: ['textHash'] },
    row: { kind: 'voice.liability.ack', keys: ['principal', 'textHash', 'at'] },
    status: { field: 'status.voice.liabilityAck', keys: ['at'] },
  },
});

export function computeKitId(kit: unknown = KIT_V1_DESCRIPTOR): string {
  return `sha256:${hex(sha256(canonicalJson(kit)))}`;
}

export function computeClientApiId(descriptor: unknown = CLIENT_API_DESCRIPTOR, kitId: string = computeKitId()): string {
  return `sha256:${hex(sha256(`${canonicalJson(descriptor)}\n${kitId}`))}`;
}

/** Frozen per release; reported by `status` and in the hello result. */
export const KIT_ID: string = computeKitId();
export const CLIENT_API_ID: string = computeClientApiId();
