/**
 * @symbol #gui
 *
 * #gui page wiring (spec §11.1–§11.5). Browser-only glue over the pure core:
 * launch (boot.js read-and-clear → pin decision → hello → WebCrypto serverSig
 * → auth), Reconnect, the log.read backlog + follow subscription, the
 * virtualized transcript, the sessions sidebar with new-session, the decision
 * stack (approve on a user gesture only, `G-GUI-04`; refusals shown
 * verbatim), the composer (session.open / session.send), the run-mode
 * control (header menu, ⇧Tab, palette; core/modes.ts), the voice pill and
 * attach controls (core/voice.ts, V2d), the voice app's lifecycle, dev banner,
 * enrolment dialog and notices (core/voice-client.ts, V2e), the palette,
 * themes + auto + reduced motion (the header Day / Night / Auto switch and the
 * Settings sheet, #gui-settings: ui/settings-sheet.ts over core/settings.ts),
 * the Shuttle view and /diag. Every string
 * reaches the DOM through core/render.ts as a text node.
 */
import { textNodeLines } from '../core/card-lines.js';
import { isCardDecidable, sanitizeDisplayText, VOICE_LIABILITY_ACK_HASH } from '@a-company/gnomon-contracts';
import { initialTeach, reduceTeach, teachCommit, type TeachEvent, type TeachState } from '../core/send-word-teach.js';
import { replyModeOf, replyModeRequest, type ReplyMode } from '../core/voice-ladder.js';
import { chooseRung, clientFactOf, crashCauseOf, inputChoices, ladderAria, ladderEntries, ladderFoot, ladderTargetLine, presetOfRung, rungNameOf, rungOfPresetCommand, shownRungOf, sendOfRung, sheetRows, stateOfRung, voicePillOf, type Readiness, type Rung, type SheetSection } from '../core/voice-ladder.js';
import { ladderEls, mountVoiceSheet, trapNext, type FlowView, type SheetView } from './voice-settings.js';
import { COMPOSER_LINES, composerFit, fitTallRoom, lineCountLabel, lineCountShown, TALL_FEED_MIN_PX } from '../core/composer.js';
import { actingPreset, CONFIG_PREFS_KIND, legacyStorage, pageDelay, pageLayout, pageMotion, pageTheme, prefDelay, prefLayout, prefMotion, PREFS_FEATURE, PrefsStore, type PrefsCache } from '../core/prefs.js';
import { acked, ackedAt, attachSend, captureOf, liabilityAckOf, liabilityAckRequest, parseCapturePref, parsePreset, policyOf, recordAck, saidTag, sendWordOf, voiceWho } from '../core/voice-presets.js';
import { followLog, GnomonClient, GUI_CLIENT, gnomonPost, RpcError, webSocketTransport, type Session, type ShownRefusal } from '../core/client.js';
import { clearRestarting, markRestarting, noteResume, peekResumeKey, restarting, RESTART_GUIDANCE, RESTART_KEY_REFUSED, resumeRepinText, takeRestart, upgradeBannerOf, waitForOrigin } from '../core/restart.js';
import { applyPreset, BLOCK_SAFE_COMMANDS, filterCommands, paletteEntries, placeWorkshop, resolveMotion, resolveTheme, togglePane, type Command, type Layout, type ThemeChoice, type WorkshopPlace } from '../core/commands.js';
import { parseStaleMsg, STALE_CHANNEL, staleView, watchStale, type StaleState } from '../core/stale.js';
import { applyCwdHint, clearCwdHint, cwdHintOf, decidePin, displayPath, type CwdHint, type CwdHintTarget, hostSurface, type LaunchLook, parseLaunchFragment, PIN_KEY } from '../core/launch.js';
import { AnswersInFlight, DEFAULT_SHOW_WAIT_MS, SESSION_RECORD_KEY, epochOfPerf, landingHolds, mainRaiseGuard, pendingLabelOf, planShow, readSessionRecord, sessionRecordFor, showWaitOf, staleChannelAllowed } from '../core/session-window.js';
import { appsStatusOf, sharedValue } from '../core/apps.js';
import { parseGuiOpen, parseGuiShow, showAnswer, type GuiShow } from '../core/session-show.js';
import { HELD_KEYS, installPressGate, markHeld, mountSessionGate, pressCountOf, type PressKind, type SessionGate, type SessionSwap } from './session-window.js';
import { rootRowsOf, approveParamsOf, editScopesOf, isBrokeredCard, askDetailOf, askNote, displayText, localNsOf, markCardBody, NR_FENCE, permissionTitleOf, prefixOptionsOf, cardFlags, cardVoiceOf, h, mdBlocks, mdInline, renderCard, stampWord, type MiniDoc, type MiniEl, type ScrollBodyEl, gitVerbOf, toolScopesOf, workCheckOf } from '../core/render.js';
import { base64UrlToBytes, keyIdOfSpki, verifiedDecisions } from '../core/server-sig.js';
import { Follow, INTENT_MS, ScrollIntent, scrollEvent } from '../core/follow.js';
import { choiceForKey, liveChoiceKey, pickChoice, pickChoices, renderChoices, replyChoices, replyHash, toggleChoice } from '../core/choices.js';
import { ASK_COPY, askComplete, askMissingText, askMove, askOptForKey, askPress, askPressOther, askPreviewOf, askSummary, askTabStop, askType, emptyPicks, type AskPicks } from '../core/ask-card.js';
import { armStanding, decideRequest, OFFER_ARM_TTL_MS, openStep, slipViews, type OfferArm, type SlipView } from '../core/offers.js';
import { publisherDisplayOf } from '../core/mod-label.js';
import { renderOfferSlip, wireOfferSlips } from './offer-slip.js';
import { renderHostSlips, wireHostSlips } from './host-slip.js';
import { copyTextOf, hostHintsOf, type HostHint } from '../core/host-hints.js';
import { bindInlineRename, planRename, renameRequest, type RenameBinding } from '../core/rename.js';
import { buildRail, groupLaunch, hashList, isRoomRowKind, pinKeysOf, railStateWord, unpinKeysOf, ROOMS_FEATURE, RoomState, UNPIN_UNDO_MS, withHashes, type GroupLaunch, type RailRowView, type RailSession, type RailView } from '../core/room.js';
import { openRoomLeaf, ROOM_LEAF_READY, setRoomPanel } from './room-leaf.js';
import { mountRoomPanel } from './room-panel.js';
import { groupEl, rowMarksEl, rowNameEl } from './room-rail.js';
import { hideRequest, isRemoveKey, matchesSearch, planRemove, removedLineWords, RemovedLines, removedNote, removedSay, removedToggleWords, removeKeyPlan, singlePress, StopThenHide } from '../core/hide.js';
import { ROW_KEY, sessionUsageOf, sheetClock, type ActionId, type SheetSession } from '../core/session-options.js';
import { mountSessionSheet, type SessionSheet } from './session-options.js';
import { activityIntakeSplit, activityToolClass, chatItems, derivedTitle, rowDetail, durationText, foldActivity, foldRaw, groupHue, rawFoldKey, GuiStore, isLiveState, replyParts, wireRowOf, sessionFullTitle, sessionNote, sessionTitle, splitActivePast, UNSCOPED, type ChatItem, type FoldedItem, type Row } from '../core/store.js';
import { HeightIndex, visibleRange, WidthCache } from '../core/virtual.js';
import { changedBefore, hasLive, LiveTicker, liveText, stepClockText, workShown } from '../core/live-turn.js';
import { stepFoldKey, stepParts, stepsFoldKey, stepText, withStepFolds } from '../core/turn-steps.js';
import { mountStandingFeed } from './standing-feed.js';
import { cardIn, notArrivedText, uncoverStack, type CardLabel, type CoveringSheet } from './card-focus.js';
import { mountToasts, noticeChannel, type Notice, type NoticeOptions, type ToastHandle, type Toasts } from './toasts.js';
import { RULE_RAN_TOAST, ruleRanByMerge, ruleRanOf, ruleRanText, type RuleRanBy, ruleRevokeFailWords, ruleRevokeRequest, trustDropToastOf, TRUST_DROP_TOAST, type ToastKind } from '../core/toasts.js';
import { appsKey, mountSettings } from './settings-sheet.js';
import { afterSave, applyRequest, beforeClose as rulesBeforeClose, discard as rulesDiscard, emptyRulesUi, expiryToastOf, reconcile as rulesReconcile, refusedResult, RULE_ROW_KINDS, rulesBlock, rulesStatusOf, ruleLearnedText, repinNoticeOf, repinRevertRequestOf, RULE_LEARNED_TOAST, REPIN_TOAST, stageOff, stageOn, stageRemove, toggleFold, toggleOffMenu, unstage, type RulePreset } from '../core/rules.js';
import { LocalModelController } from './local-model.js';
import { McpServersController } from './mcp-servers.js';
import { CARD_ARM_MS, AppsPress } from './apps-press.js';
import { appsForSettings, paintAppClocks, pairCardEl, pairKeysEl } from './apps-panel.js';
import { APPS_SECTION } from '../core/apps.js';
import { MCP_SECTION, mcpStatusOf } from '../core/mcp-servers.js';
import { changeForm, localCurrentOf, localStatusOf, requestLine, setupForm, LOCAL_SECTION } from '../core/local-model.js';
import { parseMotion, parseTheme, settingsModel, themeSwitchEntries, unlockSeenOf } from '../core/settings.js';
import { folderMapOf, autoWorkGrantRequest, grantCoversFor, grantRequest, isKernelPrincipal, kernelPrincipalOf, revokeOutcome, revokeRequest, standingStatusOf } from '../core/standing.js';
import { autoWorkAvailable, autoWorkGrantRow, autoWorkOffer, defaultScope, EDIT_RULE_REVOKE_LABEL, EDIT_RULE_REVOKE_NOTE, EDITS_BY_RULE_CHIP, EDITS_BY_RULE_NARROW, EDITS_BY_RULE_NARROW_NAME, menuEntries, modeChip, modeLabel, modeRequest, nextRunMode, planFor, RUN_MODES, scopeEntries, sessionModeOf, type ModeScope, type RunMode } from '../core/modes.js';
import { captureDismiss, captureDisplayOf, capturePollMs, captureStatusOf, captureStep, freshCapture, meterShownOf, type CaptureTrack, type GhostText, voiceRefusalText } from '../core/capture.js';
import { appMenuModel, APP_MENU_RUNS, linkView, menuKey, PANES_RUN, triggerKey, whoLine, type AppMenuRow, type LinkState } from '../core/header.js';
import { CLIENT_POLL_MS, clientOf, clientPillOf, micTitleLine, clientPollWanted, pillActionOf, clientRequest, stopSpeakingRequest, devBannerOf, enrolAllowed, enrolNudgeOf, ENROL_POLL_MS, enrolRequest, enrolSent, enrolStart, ERROR_TITLE_MAX, forgetRequest, isEnrolCard, needsStart, noticeOf, oneLine, reduceEnrolStatus, toastFresh } from '../core/voice-client.js';
import { DICTATION_POLL_MS, delayLabel, placeWords, plainAppend, type TextRange, dictationNote, dictationStatusOf, draftControls, hasDraft, inheritedQuote, initialDictation, liveLine, parseDelay, pieceFraction, reduceDictation, releaseTurnRows, ringFraction, ringRemaining, sendClaim, sendRequest, uncheckedWords, unverifiedQuote, unverifiedTextsOf, type DictationEvent, type QueuedTurnRow } from '../core/dictation.js';
import { modPanelsFocus, modPanelsStatus, mountModPanels } from './mod-panels-mount.js';
import { mountMods, requestMod } from './mods-panel.js';
import { modServerNotices, modsViewOf, noticeLines, setupRequest } from '../core/mods.js';
import { mountModelPicker, type ModelPicker } from './model-picker.js';
import { mountTierPicker, type TierPicker } from './tier-picker.js';
import { KeptFlow, mountToolsDrawer, type ToolsDrawer } from './tools-drawer.js';
import { drawerAccess, mcpFailToastOf, MCP_FAIL_TOAST, serversOffOf, serversOffText } from '../core/tools-drawer.js';
import { mountSlashMenu, renderRunRow, type SlashMenu } from './slash-menu.js';
import { SLASH_COMMANDS } from '../core/slash-menu.js';
import { runWords } from '../core/slash-runs.js';
import { binaryChangedLine, cardOutcomeOf, FolderField, FF_COPY, REPIN_COPY, RepinReturn, type KeptChoice } from '../core/folder-field.js';
import { mountFolderField, type MountedFolderField } from './folder-field.js';
import { sessionModelOf, sessionModelText } from '../core/model-picker.js';
import { alertEl, mountLoopsView, slipEl as loopSlipEl } from './loops-view.js';
import { loadBoard } from '../core/board.js';
import { DIM_LIST_COPY, followBoth, parseBoardCommand, type DimensionRow } from '../core/board-open.js';
import { DimSessions } from '../core/dim-session.js';
import { DimStore, parseTurnRef } from '../core/dim-store.js';
import { mountBoardDock } from './board-dock.js';
import { mountBoardTurn, type BoardTurnStrip } from './board-turn.js';
import { escFoldsFromComposer, latestTurn, refusalBrief } from '../core/board-turn.js';
import { cardHasFocus } from './card-focus.js';
import { autoWorkPausedOf, PAUSED_KEY, PAUSED_KEY_NARROW, PAUSED_KEY_NARROW_NAME, RESUME_ROW_BUSY, resumeRow, sessionTaintOf, taintChip, type SessionTaintView } from '../core/session-flags.js';
import { causeSentence, rewindWhyWords, earlierRows, sinceNoteOf, linkNoteParts, type LinkNote, choiceRowOf, HELD, headLink, intakeRowOf, intakeSummary, ledgerGroup, linkSheetLine, markIntakeItems, MARK, MARK_STEP_TITLE, OUTSIDE_KEY_NAME, OUTSIDE_KEY_TEXT, outsideKeyTitle, outsideOf, outsideVerbs, parseOutsideFull, railMark, resetLinksOf, RESTARTED_NOTE, type IntakeView, type OutsideFull, type OutsideSmall } from '../core/outside.js';
import { shortCard } from '../core/checkpoint-review.js';
import { guardFactsOf, guardNotesOf, headKey, NET_WORDS, netRunFaceOf, networkLines, armingWorking, railNote, refusedHighlight, RESUME_CARD, resumedNote, spawnBanner, SPAWN_BANNER_KEY, type GuardFacts, type NetGuardState } from '../core/net-guard.js';
import { SINCE_NOT_REVIEWED, SINCE_REVIEW_KEY } from '../core/file-review.js';
import { mountFileReview, type FileReview } from './file-review.js';
import { mountCheckpointReview, type CheckpointReview } from './checkpoint-review.js';
import { armNeeded, CLICK_RUNS, clickApprovalsOf, identityWhyOf, DONE_TEXT, markTitle, NOT_CONNECTED, presenceModeRequest } from '../core/click-approvals.js';
import { showArmToast } from './click-arm.js';
import { hhmm, loopsOff, cardLoopOf, choicePath, loopCardTitle, leafMeta, loopAlerts, loopRowToast, loopsOf, loopsWord, pauseAllText, PAUSE_ALL_REQUEST, trustSlip } from '../core/loops.js';
import { canAttach, cardNoticeStep, escStopsSpeaking, isVoiceWidenCard, SPEAK_POLL_MS, SPEAK_WATCH_MS, speakPollWanted, stopSpeakingShown, planVoice, sessionName, voiceRefusalNote, voiceRequest, voiceStatusOf, type VoiceState } from '../core/voice.js';

const doc = document as unknown as MiniDoc;
const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const clear = (el: HTMLElement): void => {
  while (el.firstChild) el.removeChild(el.firstChild);
};
const put = (el: HTMLElement, s: string): void => {
  el.textContent = sanitizeDisplayText(s).text;
};

/**
 * The #bare-entry hint box: applyCwdHint writes the note and the prefill here (values and text only); the New session
 * sheet's folder field shows them (the prefill is CHECKED by the kernel and chosen "from terminal"; never submitted).
 */
const hintBox: CwdHintTarget = { input: { value: '' }, note: { textContent: '', hidden: true }, dialog: { hidden: true } };
const hintTarget = (): CwdHintTarget => hintBox;

/** #gui-board-dock: the open board follows the page's theme (set once the dock is mounted) */
let boardLook: (theme: 'day' | 'night') => void = () => undefined;
const store = new GuiStore();
/**
 * #gui-dim-session (boards S1.3 P4b-1): ONE set of dimension sessions per page. Every row the GUI store takes also
 * goes to it (`logStore` is the one store `followLog` is handed), it is given the `GnomonClient` ITSELF on every new
 * socket, told when the link closes, and reset wherever the GUI store is.
 */
// S1.4 P4b: a grant targets the focus hsid the host joins to a LIVE session, so a session that is not live has its
// draw key disabled (never "may not edit")
const dimSessions = new DimSessions({
  store: new DimStore(),
  live: (hsid) => isLiveState(store.sessions.get(hsid)?.state ?? 'seen'),
  // Aegis E3 r4: a turn's close in the page's own rows (newest first): a turn.result of that session at turn n or later
  closeOf: (hsid, n) => {
    const rows = store.transcript(hsid);
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i]!;
      if (r.kind !== 'turn.result' || !r.payload || typeof r.payload !== 'object') continue;
      const t = parseTurnRef((r.payload as { turn?: unknown }).turn);
      if (t && t.hsid === hsid && t.n >= n) return typeof r.at === 'string' && Number.isFinite(Date.parse(r.at)) ? Date.parse(r.at) : Date.now();
    }
    return null;
  },
});
let boardRepaint: () => void = () => undefined;
/** true while the page waits for a restart to reconnect by itself; false when the Reconnect dialog is the only way back */
let linkComing = false;
const logStore = followBoth(store, {
  apply: (rows) => {
    dimSessions.apply(rows);
    boardRepaint();
  },
  reset: () => dimSessions.reset(),
});
let client: GnomonClient | null = null;
let session: Session | null = null;
let verifyKey: string | null = null;
let status: Record<string, unknown> | null = null;
store.loopCardsHidden = () => loopsOff(loopsOf(status)); // TD-2026-10-24-447: stale 8.0.0 loop cards are neither shown nor counted
let focused: string | null = null; // hsid
/** #session-window: the small window's gate when this page is the small window (session mode); null for the main window */
let swin: SessionGate | null = null;
let modPanelRow: (row: { kind?: unknown } | null) => void = () => undefined; // K0 mod panels hook
let stackScoped = false;
/**
 * #gui-prefs (#config-prefs, spec §11.3): the preferences of THIS device. The kernel holds them (the auth result's
 * `prefs`, applied in attach before the shell is shown); localStorage is the same-origin cache for the first frame,
 * and the whole store against a kernel without the hello feature `prefs` (core/prefs.ts).
 */
const prefsCache = ((): PrefsCache | null => {
  try {
    return localStorage;
  } catch {
    return null; // a private window may refuse storage: preferences still apply for this page
  }
})();
const prefs = new PrefsStore({
  cache: prefsCache,
  send: (req) => (client ? client.call('log.append', req) : Promise.reject(new RpcError({ code: 'CLOSED', reason: 'connection-closed', message: 'the connection is closed', next: [], data: null }))),
});
/** the legacy string keys over the store, for the model picker's memory and the standing offer's day */
const prefsStorage = legacyStorage(prefs);
let theme: ThemeChoice = pageTheme(prefs.get('theme'));
let motion: 'reduce' | 'system' = pageMotion(prefs.get('motion'));
let layout: Layout = pageLayout(prefs.get('layout')) ?? applyPreset('desk'); // S5.2: persisted per device
const local: Row[] = []; // this page's own composer lines (memory only)
let localRev = 0; // review M1: bumped when a local row is stamped or marked unsent in place (the memo key reads it)
const refusals = new Map<string, ShownRefusal>();
/** Verified decision keys per (cardId, contentHash) under the current verifyKey (C4, I4). */
const verified = new Map<string, string[]>();
/** cards whose signatures are being checked right now (their entry above is still empty) */
const checking = new Set<string>();
const verifiedKey = (cardId: string, contentHash: string): string => `${cardId}\n${contentHash}`;
const shortKeyId = (spki: string): string => {
  try {
    const id = keyIdOfSpki(base64UrlToBytes(spki));
    return `${id.slice(0, 16)}…${id.slice(-6)}`;
  } catch {
    return '(unreadable key)';
  }
};

/** The pending card a "decide the pending card in the stack" notice names (core/voice.ts cardNoticeStep, T-2026-10-20-002). */
let noticeCard: { cardId: string; seen: boolean } | null = null;
/** #gui-model-picker (ui/model-picker.ts), mounted below; null until then */
let modelPicker: ModelPicker | null = null;
let tierPicker: TierPicker | null = null;
/** #gui-capability-browser (C6'b1): the Tools and memory drawer of a local session (ui/tools-drawer.ts), mounted below */
let toolsDrawer: ToolsDrawer | null = null;
let slashMenu: SlashMenu | null = null;
/** #gui-toast: the one toast region (ui/toasts.ts), mounted on first use (the chat column's right edge). */
let toastRegion: Toasts | null = null;
const toasts = (): Toasts =>
  (toastRegion ??= mountToasts(document, $('toasts'), { say: document.getElementById('toast-say'), alert: document.getElementById('toast-alert'), returnFocus: () => $('voice-pill') }));
let noticeOut: Notice | null = null;
/** The toast the last notice() showed (cardWait keeps it to clear it when its card arrives). */
let noticeShown: ToastHandle | null = null;
/**
 * A GUI outcome as a toast (board gnomon-notices: the band keeps kernel alerts only). kind by meaning: info for an
 * outcome, warn for "not yet" and an asks-first step (held: it stays until cleared or replaced), fail for a refusal.
 * A source names the action: its fail clears when the same source succeeds (ui/toasts.ts noticeChannel).
 * notice(null) clears the last one: its cause was resolved.
 */
function notice(msg: string | null, kind: ToastKind = 'info', opts: NoticeOptions = {}): void {
  noticeCard = null; // any new notice (or a clear) replaces the card's
  noticeShown = (noticeOut ??= noticeChannel(toasts()))(msg, kind, opts);
}
/** A "card has not arrived yet" warn, cleared when that card shows in the stack (checked on every stack paint). */
let cardWait: { cardId: string; toast: ToastHandle } | null = null;
function checkCardWait(): void {
  if (!cardWait) return;
  if (!cardWait.toast.present) cardWait = null;
  else if (cardInPile(cardWait.cardId)) {
    cardWait.toast.dismiss();
    cardWait = null;
  }
}

// Mika Delta 11: a page-local line (the question card's early Submit) has no kernel code: just its words
function refusalText(r: ShownRefusal): string {
  return `${r.code ? `${r.code}${r.reason ? ` ${r.reason}` : ''}  ` : ''}${r.message}${r.next.length ? `\n  next: ${r.next.join(' · ')}` : ''}`;
}

/* ── theme / motion ─────────────────────────────────────────────── */
const darkQ = matchMedia('(prefers-color-scheme: dark)');
const motionQ = matchMedia('(prefers-reduced-motion: reduce)');
/**
 * The launch link's look hint (spec §11.2 rule 2, G-PRF-05), as static/boot.js applied it to the first frame. Held so
 * that the start of this script does not repaint the empty ground from the (empty) cache or the OS scheme before the
 * `auth` result arrives. It is NOT a preference: never stored, never sent, never shown in a menu. It is dropped when
 * the boot hold ends (the auth result's preferences, which always win; no auth coming) and after FIRST_FRAME_LOOK_MS
 * at the latest, the same bound as boot.js's hold.
 */
let firstFrameLook: LaunchLook | null = null;
const FIRST_FRAME_LOOK_MS = 800;
function dropFirstFrameLook(): void {
  if (firstFrameLook === null) return;
  firstFrameLook = null;
  applyLook();
}
function applyLook(): void {
  document.documentElement.dataset.theme = firstFrameLook === 'day' ? 'day' : firstFrameLook === 'night' ? 'night' : resolveTheme(theme, darkQ.matches);
  document.documentElement.dataset.motion = resolveMotion(motion, motionQ.matches);
  boardLook(document.documentElement.dataset.theme === 'night' ? 'night' : 'day');
  // #gui-wordmark-menu: the theme row in the open Gnomon menu shows the choice (auto names what it resolves to now)
  if (document.getElementById('wordmark-menu')?.hidden === false) paintAppMenu();
}
darkQ.addEventListener('change', () => (applyLook(), settings.repaint()));
motionQ.addEventListener('change', () => (applyLook(), settings.repaint()));

/**
 * #gui-prefs boot hold (G-PRF-01): static/boot.js holds the shell hidden (html[data-boot="hold"], styles.css) so the
 * first painted shell already has the kernel's theme. Released when the auth result was applied, when no auth is
 * coming (a failed attach, the reconnect sheet), or by boot.js's own timeout.
 */
function releaseBoot(): void {
  dropFirstFrameLook(); // before the shell is shown: it is painted from the preferences, never from the hint
  const held = document.documentElement.hasAttribute('data-boot');
  document.documentElement.removeAttribute('data-boot');
  // Mika (slice 6 review): a shortcut pressed during the hold opens the palette while it is hidden, where focus() does
  // nothing; once the shell is painted, give the open palette its field back
  if (held && !$('palette').hidden) ($('palette-input') as HTMLInputElement).focus();
}
/** Read every preference from the store into the page's state. Nothing else: no request, no attach, no microphone. */
function pullPrefs(): void {
  theme = pageTheme(prefs.get('theme'));
  motion = pageMotion(prefs.get('motion'));
  layout = pageLayout(prefs.get('layout')) ?? (prefs.kernel ? applyPreset('desk') : layout);
  pastOpen = prefs.get('pastOpen') === true;
  groupsCollapsed = hashList(prefs.get('groupsCollapsed'));
  pinnedLocations = hashList(prefs.get('pinnedLocations'));
  composerTall = prefs.get('composerTall') === true;
  voicePreset = parsePreset(prefs.get('voicePreset') ?? null);
  capturePref = parseCapturePref(prefs.get('voiceCapture') ?? null);
  const d = storedDelay();
  if (d !== dict.delayMs) {
    if (hasDraft(dict)) delayWaiting = { ms: d };
    else dict = { ...dict, delayMs: d };
  }
}
/** The kernel's values arrived (the auth result, or another tab's followed row): repaint what changed. */
function kernelPrefs(keys: readonly string[]): void {
  pullPrefs();
  const has = (...k: string[]): boolean => k.some((x) => keys.includes(x));
  if (has('theme', 'motion')) applyLook();
  if (has('layout')) applyLayout();
  if (has('theme', 'motion', 'layout')) settings.repaint();
  if (has('pastOpen', 'groupsCollapsed', 'pinnedLocations')) paintSessions();
  if (has('composerTall')) fitComposer();
  if (has('voicePreset', 'voiceCapture', 'dictationDelayMs')) {
    if (!$('voice-menu').hidden) paintVoiceMenu();
    voiceSheet.repaint();
  }
  if (has('standingOfferedDay')) standingFeed.repaint();
}
/** A live row from the one log follow: a `config.prefs` row is offered to the store, which applies only this device's. */
function prefsRow(w: unknown): void {
  const o = w && typeof w === 'object' ? (w as { view?: unknown; event?: unknown }) : null;
  const e = o?.view === 'full' && o.event && typeof o.event === 'object' ? (o.event as { kind?: unknown; payload?: unknown }) : null;
  if (!e || e.kind !== CONFIG_PREFS_KIND) return;
  const own = (status as { deviceId?: unknown } | null)?.deviceId;
  prefs.applyRow(e, e.payload, { ownDeviceId: typeof own === 'string' ? own : null, kernelPrincipal: kernelPrincipalOf(session?.principal) });
}

function applyLayout(): void {
  const d = document.querySelector('.desk')!;
  d.classList.toggle('no-sessions', !layout.visible.sessions);
  d.classList.toggle('no-stack', !layout.visible.stack);
  d.classList.toggle('stack-wide', layout.stackWide);
  // S5.2: the Workshop host sits in the footer (default) or in the 76 px column on either edge; under 900 px
  // (the drawer layout) it is always the footer. The voice indicator and the other kernel-owned regions are not here.
  const place: WorkshopPlace = narrowQ.matches ? 'footer' : layout.workshop;
  const show = layout.visible.workshop;
  const host = $('workshop-host');
  const col = $('workshop-col');
  const foot = $('pane-workshop');
  if (place === 'footer') {
    if (host.parentElement !== foot) foot.insertBefore(host, foot.firstChild);
  } else if (host.parentElement !== col) col.appendChild(host);
  col.hidden = !show || place === 'footer';
  d.classList.toggle('ws-left', show && place === 'left');
  d.classList.toggle('ws-right', show && place === 'right');
  foot.classList.toggle('slim', place !== 'footer');
  foot.hidden = !show;
  // kept per device (a no-op writes nothing; the untouched default desk is never written for a device that has none)
  const pl = prefLayout(layout);
  if (prefs.get('layout') !== undefined || JSON.stringify(pl) !== JSON.stringify(prefLayout(applyPreset('desk')))) prefs.set({ layout: pl });
}
const narrowQ = matchMedia('(max-width: 900px)');
narrowQ.addEventListener('change', () => applyLayout());

/* ── transcript (virtualized chat) ───────────────────────────────── */
const widths = new WidthCache(22);
let heights = new HeightIndex(22);
let width = 0;
let items: ChatItem[] = [];
let hiddenRows = 0;
let rawMode = false; // "show raw events": every row as its one-line summary
let feedView = false; // S2.3: the kernel feed is a palette view (view.kernel-feed), never the default centre
const expandedActs = new Set<string>(); // S2.5: activity lines the human expanded (keys are stable per transcript)
let pastOpen = prefs.get('pastOpen') === true; // S2.2: Past is collapsed by default; the toggle persists per device
/* #gui-room (core/room.ts): what the kernel said about rooms, and the rail's two preferences. Both lists hold location
   hashes only (a room's repoId, or the page's hash of a folder), never a path. */
const roomState = new RoomState();
let groupsCollapsed = hashList(prefs.get('groupsCollapsed'));
let pinnedLocations = hashList(prefs.get('pinnedLocations'));
/** the "▸ N idle" keys the person opened (this page load) */
const unfoldedIdle = new Set<string>();
/** rooms seen in this page load: a pinned room that emptied keeps its name and folder */
const roomsRemembered = new Map<string, { label: string; folder: string | null }>();
/** an empty location just unpinned: its undo line stands for 8 seconds */
let unpinUndo: { key: string; keys: string[]; name: string; folder: string | null; repo: boolean } | null = null;
let unpinTimer: ReturnType<typeof setTimeout> | null = null;
/** the rail as last painted, and the sessions it was built from */
let railView: RailView | null = null;
let railSessions: RailSession[] = [];
let roomStatusTimer: ReturnType<typeof setTimeout> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
/* #gui-session-hide (8.2:session-hide): "Show removed (N)" is off by default (per tab); the in-place undo lines and
   the sessions stopped from "Stop and remove", waiting to end (core/hide.ts) */
let showRemoved = false;
const removedLines = new RemovedLines(() => Date.now());
const stopThenHide = new StopThenHide();
let removedTimer: ReturnType<typeof setTimeout> | null = null;
/** a live row stopped by "Stop and remove" keeps its undo line in Active, where the person pressed (not in Past) */
const undoInActive = new Set<string>();
/** after a keyboard remove or restore, the key to focus once the rail is painted again (a kernel row repaints it) */
let railFocus: string | null = null;
let railPainting = false;
let placingFocus = false;
const follow = new Follow(); // stickiness: core/follow.ts (unit-tested)
/** founder report 2026-10-23: only the user's own scroll changes stickiness (core/follow.ts scrollEvent) */
const intent = new ScrollIntent();
const mounted = new Map<number, HTMLElement>();
/**
 * Founder report 2026-10-23: a mounted row that changes height by itself (a web font arriving, a slip settling, a
 * fold) repaints the feed, so a stuck feed stays at the bottom and a reading position stays where it is. Rows are
 * observed from the next frame (watchRow), so a paint this callback runs never queues a same-frame notification.
 */
const rowSizes = new ResizeObserver(() => {
  for (const [i, el] of mounted)
    if (el.isConnected && el.offsetHeight && el.offsetHeight !== heights.height(i)) {
      paintTranscript();
      return;
    }
});
const rowsToWatch = new Set<HTMLElement>();
let watchQueued = false;
function watchRow(el: HTMLElement): void {
  rowsToWatch.add(el);
  if (watchQueued) return;
  watchQueued = true;
  requestAnimationFrame(() => {
    watchQueued = false;
    for (const r of rowsToWatch) if (r.isConnected) rowSizes.observe(r);
    rowsToWatch.clear();
  });
}
/** Take a row out of the feed (and out of the size watch). */
function dropRow(el: HTMLElement): void {
  el.remove();
  rowSizes.unobserve(el);
  rowsToWatch.delete(el);
}
let memo: { key: string; out: { items: ChatItem[]; hidden: number } } | null = null;
/** #gui-board-turn: the chat's own (non-raw) items while the raw view is on: the turn strip reads the conversation */
let chatMemo: { key: string; out: { items: ChatItem[]; hidden: number } } | null = null;

const transcriptId = (): string => `${focused ?? (feedView ? 'feed' : 'empty')}${rawMode ? '\u0000raw' : ''}`;

function currentItems(rawView = rawMode): { items: ChatItem[]; hidden: number } {
  // S2.3: nothing focused and the kernel feed view not open ⇒ the quiet empty centre, no rows
  if (!focused && !feedView) return { items: [], hidden: 0 };
  const base = focused ? store.transcript(focused) : store.kernelFeed;
  const mine = local.filter((r) => (r.session ?? null) === focused);
  // T-2026-10-21-007: a running turn shows its working row only while the session is live (a kernel restart ends it)
  const live = !!focused && isLiveState(store.sessions.get(focused)?.state ?? 'seen');
  // #gui-outside-ledger (Luna 824 §3): the working key reads the held words while the session waits on the choice
  const held = live && !rawView ? heldSince(focused) : null;
  // #gui-outside-ledger (Luna 824 §7b): the link notes (a reset's rows may land in the kernel feed, not this transcript)
  const links = focused && !rawView ? linksOf(focused) : null;
  const linkSig = links ? `${links.from?.hsid ?? ''}>${links.to?.hsid ?? ''}:${links.from ? nameOfHsid(links.from.hsid) : ''}:${links.to ? nameOfHsid(links.to.hsid) : ''}` : '';
  const key = `${focused ?? (feedView ? 'feed' : 'empty')}${rawView ? '\u0000raw' : ''}\u0000${base.length}\u0000${mine.length}.${localRev}\u0000${store.logId ?? ''}\u0000${[...expandedActs].join(',')}\u0000${live}\u0000${held ?? ''}\u0000${linkSig}\u0000${focused ? (sessionModeOf(status, focused)?.effective ?? '') : ''}`;
  // #gui-board-turn: the chat's items asked for while the raw view is on are memoized apart (never the view's memo)
  const own = rawView === rawMode;
  const m = own ? memo : chatMemo;
  if (m?.key === key) return m.out;
  const rows0 = mine.length ? [...base, ...mine].sort((a, b) => a.seq - b.seq) : base;
  // #gui-outside-ledger (Luna 824 §7a, founder F3): after a rewind the kept history shows above the divider, read from
  // the earlier session's log (its turn.event rows up to the anchor); not dimmed: it is the conversation Claude has
  const sinceRow = focused && !rawView ? rows0.map((r) => sinceNoteOf(r)).find((x) => x) : null;
  const rows = sinceRow ? [...earlierRows(store.transcript(sinceRow.fromHsid), sinceRow.anchor), ...rows0] : rows0;
  // the kernel feed has no conversation: it stays the raw row list
  const raw = rawView || !focused;
  // Luna 825 S6: the taint note's consequence is the mode when the outside text came in (mode rows), else the mode now
  const modeNow = focused ? sessionModeOf(status, focused)?.effective : undefined;
  const base2 = chatItems(rows, { raw, live, ...(modeNow ? { mode: modeNow } : {}) });
  // S2.5: tool and auto rows fold into one activity line (raw mode and the kernel feed never fold)
  // raw rows fold the same way: an expanded one shows its whole line under it
  // #gui-turn-steps: the working key's list unfolds (and a step to its rows, rowDetail: the raw fold's redaction)
  const out0 = raw ? { items: foldRaw(base2.items, expandedActs), hidden: base2.hidden } : { items: foldActivity(withStepFolds(base2.items, rows, expandedActs, rowDetail), expandedActs), hidden: base2.hidden };
  const heldNet = held && focused && guardStateOf(focused) === 'arming' ? armingWorking(guardOf(focused).phase) : null;
  const items1 = held ? out0.items.map((it) => (it.role === 'working' ? { ...it, held, ...(heldNet ? { heldNet } : {}) } : it)) : out0.items;
  // #gui-net-guard (Luna D9 §1, §8): the restart's transcript notes and the spawn banner (kernel-owned role-system rows)
  const items0 = focused && !raw ? withGuardNotes(focused, items1, rows) : items1;
  // Luna 824 §7b: the new session's first role-system note and the old session's last one, each naming the other
  const notes = links ? linkNoteParts(links, nameOfHsid, sinceRow?.anchorAt ?? null) : { first: null, last: null };
  const noteItem = (n: LinkNote, which: 'first' | 'last', seq: number): ChatItem => ({ key: `link:${which}`, seq, role: 'system', text: `${n.before}${n.name}${n.after}`, linkNote: n });
  const out = notes.first || notes.last
    ? { items: [...(notes.first ? [noteItem(notes.first, 'first', rows[0]?.seq ?? 0)] : []), ...items0, ...(notes.last ? [noteItem(notes.last, 'last', rows[rows.length - 1]?.seq ?? 0)] : [])], hidden: out0.hidden }
    : { items: items0, hidden: out0.hidden };
  if (own) memo = { key, out };
  else chatMemo = { key, out };
  return out;
}

function unmountAll(): void {
  for (const el of mounted.values()) dropRow(el);
  mounted.clear();
}

/** A new transcript (focus, raw toggle): rebuild from scratch, stuck to the bottom. */
function resetTranscript(): void {
  if (slashMenu?.flow.state()?.hsid !== focused) slashMenu?.close(); // #gui-slash-menu: the menu is the focused session's
  if (focused) void slashMenu?.flow.ensureSkills(focused); // the host slips of its replies read its loaded skills
  unmountAll();
  memo = null;
  chatMemo = null;
  items = [];
  follow.jump();
  heights = widths.restore(transcriptId(), width, 0);
  paintChatHead();
  $('raw-toggle').hidden = !focused;
  $('more-btn').hidden = !focused && !feedView;
  closeMoreMenu();
  put($('raw-toggle'), rawMode ? 'chat' : 'raw');
  $('raw-toggle').title = rawMode ? 'Back to the chat view' : 'Show raw events (every row as its one-line summary)';
  paintTranscript();
}

/** S2.4: the chat header (session name in the title font; ■ project · backend · started HH:MM · elapsed) and the
 * quiet empty centre when nothing is focused and the kernel feed view is not open. */
function paintChatHead(): void {
  paintSessionWindow(); // #session-window: ended and its strip follow the session's state
  const s = focused ? store.sessions.get(focused) : undefined;
  const title = s ? sessionTitle(s) : focused ? focused.slice(-10) : feedView ? 'kernel feed' : 'No session open';
  put($('transcript-title'), title);
  // #gui-session-rename: the full title (the truncation stays) and the hsid in the tooltip; ✎ renames
  $('transcript-title').title = s ? `${sessionFullTitle(s)}\n${s.hsid}${s.name ? '' : '\n(double-click to rename)'}` : (focused ?? '');
  if (renaming?.where !== 'head') $('rename-btn').hidden = !s;
  const meta = $('chead-meta');
  // #gui-model-picker: a streaming session repaints this header on every row; the model key stays put (its open
  // menu, its focus) and the parts around it are rebuilt before and after it
  // #gui-tool-tier: the tier key (a local session's) stays put the same way
  for (const n of Array.from(meta.childNodes)) if (!(n instanceof HTMLElement && (n.hasAttribute('data-model-chip') || n.hasAttribute('data-tier-chip')))) meta.removeChild(n);
  if (!s) {
    modelPicker?.headChip(meta, null);
    tierPicker?.headChip(meta, null);
  }
  if (s) {
    const g = store.groups().find((x) => x.sessions.some((y) => y.hsid === s.hsid));
    const hue = groupHue(s.repo ?? UNSCOPED, g?.sessions ?? [s]);
    const started = s.openedAt ? sheetClock(s.openedAt, Date.now()) : ''; // Mika C: local time, the sheet's form
    const mins = s.openedAt ? Math.max(0, Math.round((Date.now() - Date.parse(s.openedAt)) / 60_000)) : null;
    const proj = s.repo && s.repo !== UNSCOPED ? s.repo : 'unscoped';
    // Mika (2026-10-23 delta): the project name ellipsizes last and keeps its whole name in the title
    meta.prepend(h(doc, 'span', { class: `pink h${hue}`, title: proj }, '■ ', h(doc, 'span', { class: 'chead-proj' }, proj)) as unknown as Node, h(doc, 'span', { class: 'chead-backend' }, ` · ${backendWord(s.backend)}`) as unknown as Node);
    modelPicker?.headChip(meta, s.hsid); // #gui-model-picker: the kernel's model for this session, ▾ to switch
    tierPicker?.headChip(meta, s.hsid); // #gui-tool-tier: a local session's tool tier, ▾ to change it (its owner)
    // #gui-capability-browser (C6'b1): a server of this session that stopped is plain meta text, never a chip
    const off = s.backend === 'local' ? serversOffText(serversOffOf(store.transcript(s.hsid), s.hsid)) : '';
    if (off) meta.appendChild(h(doc, 'span', { class: 'chead-off' }, off) as unknown as Node);
    // Mika (2026-10-23): "started · 9m" is the one part that ellipsizes, so the model key is never the one clipped
    // #gui-session-hide (Mika B2): a removed session says so in the meta; it gives way like "started", never the title
    if (store.isHidden(s.hsid)) meta.appendChild(h(doc, 'span', { class: 'chead-removed' }, ' · removed') as unknown as Node);
    // Luna D9 §1c: a session stopped after a failed restart says so (an ended one doesn't); it gives way like `· removed`
    else if (!isLiveState(s.state) && stoppedByGuard(s.hsid)) meta.appendChild(h(doc, 'span', { class: 'chead-removed chead-stopped' }, ' · stopped') as unknown as Node);
    // #gui-outside-ledger (Luna §7b, N10): `· continues <name>` / `· restarted as <name>`, giving way like `· removed`
    const ln = headLink(linksOf(s.hsid), nameOfHsid);
    if (ln) meta.appendChild(h(doc, 'span', { class: 'chead-link' }, ln.lead, h(doc, 'button', { class: 'key quiet in-text', type: 'button', 'data-open-session': ln.hsid, title: ln.title }, ln.name)) as unknown as Node);
    meta.appendChild(h(doc, 'span', { class: 'chead-when' }, `${started ? ` · started ${started}` : ''}${mins !== null && Number.isFinite(mins) ? ` · ${mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`}` : ''}`) as unknown as Node);
  }
  const t = s ? sessionTitle(s) : '';
  if (!swin) $<HTMLTextAreaElement>('composer-text').placeholder = s ? `Reply to ${t}${t.endsWith('…') ? '' : '…'}` : 'Open a session to write to it'; // #session-window: the gate says "This session has ended" and the rest
  fitChatHead();
  const empty = $('empty');
  empty.hidden = !!focused || feedView;
  if (!empty.hidden) put($('empty-meta'), `${store.liveCount()} live · ${store.visibleCardCount()} need you`);
}

const ROLE_LABEL: Partial<Record<ChatItem['role'], string>> = { user: 'you', assistant: 'claude' };
/** A backend id as the vocabulary words it (design-system: "one Claude (or local model) conversation"). */
function backendWord(b: string | null | undefined): string {
  return b === 'local' ? 'local model' : (b ?? 'claude');
}
/** Who answers in the focused session: a local-model session's replies are the local model's, never "claude". */
function agentLabel(): string {
  return backendWord(focused ? store.sessions.get(focused)?.backend : undefined) === 'local model' ? 'local model' : 'claude';
}
/** The speaker label the mounted transcript rows were drawn with (Mika #4: remount when it changes). */
let mountedAgent: string | null = null;
/** table talk: an assistant body whose lines start with a bold label (the agent's own A/B/C, 1/2/3 or names) shows those lines as chips. */
function replyBody(it: ChatItem): MiniEl {
  // S2.5: agent text renders a SAFE markdown subset (DOM nodes only, never markup); the user's words stay verbatim
  if (it.role !== 'assistant') return h(doc, 'div', { class: 'body' }, it.text);
  // #gui-table-talk: trailing lettered options render as choice chips (core/choices.ts), live on the latest reply only
  const ch = replyChoices(it.text, it.said ?? null);
  const text = ch ? ch.body : it.text;
  const parts = replyParts(text);
  const chips = ch
    ? renderChoices(doc, it.key, ch.choices, { live: it.key === liveChoice, picked: pickedChoices.get(it.key) ?? null, armed: armedChoice?.item === it.key ? armedChoice.key : null, multi: ch.multi, toggled: toggledChoices.get(it.key) ?? null, pickedSet: pickedMulti.get(it.key) ?? null, sendArmed: armedSend === it.key, painted: replyHash(it.text, it.said ?? null) })
    : null;
  if (!parts.some((x) => 'label' in x)) return h(doc, 'div', { class: 'body md' }, ...mdBlocks(doc, text), chips);
  return h(doc, 'div', { class: 'body md' }, ...parts.map((x) => ('label' in x ? h(doc, 'div', { class: 'reply-part' }, h(doc, 'strong', { class: 'reply-part-label' }, x.label), ' ', ...mdInline(doc, x.text)) : h(doc, 'div', { class: 'plain' }, ...mdBlocks(doc, x.text)))), chips);
}
/** #gui-table-talk choices: the live reply's item key, and each reply's picked option (this page only). */
let liveChoice: string | null = null;
const pickedChoices = new Map<string, string>();
/** Aegis M1: the chip waiting for its confirming second activation; L2: the pick riding the composer submit */
let armedChoice: { item: string; key: string } | null = null;
let pendingPick: { item: string; key: string } | null = null;
/** #gui-ask-card multi-select: each live reply's toggled options, the reply whose Send key is armed, the sent sets */
const toggledChoices = new Map<string, Set<string>>();
let armedSend: string | null = null;
const pickedMulti = new Map<string, Set<string>>();
let pendingMulti: { item: string; keys: Set<string> } | null = null;
/** Repaint one transcript item (its chips changed state). */
function remountItem(key: string | null): void {
  if (key === null) return;
  for (const [i, el] of mounted)
    if (items[i]?.key === key) {
      dropRow(el);
      mounted.delete(i);
    }
}
/** Mika Delta 11: repaint the transcript rows about one card (its decided line learnt what was answered). */
function remountCardRows(cardId: string): void {
  for (const it of items) if (it.cardId === cardId) remountItem(it.key);
  paintTranscript();
}
/** A chip pick: through the composer (send when empty, insert after a draft), only on a trusted gesture. */
function onChoice(e: Event, b: HTMLElement): void {
  const itemKey = b.dataset.choiceItem ?? '';
  const pick = b.dataset.choice ?? '';
  if (b.hasAttribute('disabled')) return;
  // Aegis L3: liveness from the current store, never a cached paint
  const cur = currentItems().items;
  const it = cur.find((x) => x.key === itemKey);
  if (!it) return;
  const ta = $<HTMLTextAreaElement>('composer-text');
  const liveKey = focused && !rawMode ? liveChoiceKey(cur) : null;
  if (replyChoices(it.text, it.said ?? null)?.multi) {
    // multi-select: a chip toggles (trusted, live, one of the reply's own); nothing is sent until Send
    const next = toggleChoice(e, { itemKey, liveKey, replyText: it.text, said: it.said ?? null, choiceKey: pick, painted: b.dataset.replyHash ?? '' }, toggledChoices.get(itemKey) ?? new Set());
    if (!next) return;
    toggledChoices.set(itemKey, next);
    if (armedSend === itemKey) armedSend = null;
    remountItem(itemKey);
    paintTranscript();
    ($('viewport').querySelector(`.choices.live [data-choice-item="${CSS.escape(itemKey)}"][data-choice="${CSS.escape(pick)}"]`) as HTMLElement | null)?.focus();
    return;
  }
  const armed = armedChoice?.item === itemKey && armedChoice.key === pick;
  const out = pickChoice(e, { itemKey, liveKey: focused && !rawMode ? liveChoiceKey(cur) : null, replyText: it.text, said: it.said ?? null, choiceKey: pick, painted: b.dataset.replyHash ?? '' }, {
    get value() {
      return ta.value;
    },
    set value(v: string) {
      ta.value = v;
      fitComposer();
    },
    dictationDraft: dictationOn() && dict.focusedHere && hasDraft(dict),
    // THE send path: the composer form's submit, exactly as typing and pressing send
    submit: () => {
      pendingPick = { item: itemKey, key: pick };
      $<HTMLFormElement>('composer').requestSubmit();
    },
    focus: () => ta.focus(),
  }, armed);
  if (out === 'refused') return;
  const was = armedChoice?.item ?? null;
  armedChoice = out === 'confirm' ? { item: itemKey, key: pick } : null;
  if (out === 'inserted') {
    if (dictationOn() && dict.focusedHere) dispatchDictation({ type: 'userEdit', text: ta.value, now: Date.now() });
    notice('the option is in the composer after your draft; nothing was sent');
  }
  remountItem(was);
  remountItem(itemKey);
  paintTranscript();
  if (out === 'confirm') ($('viewport').querySelector(`.choices.live [data-choice-item="${CSS.escape(itemKey)}"][data-choice="${CSS.escape(pick)}"]`) as HTMLElement | null)?.focus();
}
/** A multi-select group's Send key: the toggled options as ONE human message, through the composer (trusted only). */
function onChoiceSend(e: Event, b: HTMLElement): void {
  const itemKey = b.dataset.choiceSend ?? '';
  const cur = currentItems().items;
  const it = cur.find((x) => x.key === itemKey);
  if (!it) return;
  const ta = $<HTMLTextAreaElement>('composer-text');
  const toggled = toggledChoices.get(itemKey) ?? new Set<string>();
  const out = pickChoices(e, { itemKey, liveKey: focused && !rawMode ? liveChoiceKey(cur) : null, replyText: it.text, said: it.said ?? null, painted: b.dataset.replyHash ?? '' }, toggled, {
    get value() {
      return ta.value;
    },
    set value(v: string) {
      ta.value = v;
      fitComposer();
    },
    dictationDraft: dictationOn() && dict.focusedHere && hasDraft(dict),
    submit: () => {
      pendingMulti = { item: itemKey, keys: new Set(toggled) };
      $<HTMLFormElement>('composer').requestSubmit();
    },
    focus: () => ta.focus(),
  }, armedSend === itemKey);
  if (out === 'refused') return;
  armedSend = out === 'confirm' ? itemKey : null;
  if (out === 'inserted') {
    if (dictationOn() && dict.focusedHere) dispatchDictation({ type: 'userEdit', text: ta.value, now: Date.now() });
    notice('the options are in the composer after your draft; nothing was sent');
  }
  remountItem(itemKey);
  paintTranscript();
  if (out === 'confirm') ($('viewport').querySelector(`.choices.live [data-choice-send="${CSS.escape(itemKey)}"]`) as HTMLElement | null)?.focus();
}
/** #gui-turn-steps: the unfolded list's scroll per working key; a remount (a new step) keeps it, and follows the end while it was there. */
const stepsScroll = new Map<string, { top: number; atEnd: boolean }>();
function restoreSteps(el: HTMLElement): void {
  const ol = el.querySelector('ol.steps') as HTMLElement | null;
  if (!ol) return;
  const k = ol.dataset.item ?? '';
  const was = stepsScroll.get(k);
  ol.scrollTop = !was || was.atEnd ? ol.scrollHeight : was.top;
  ol.addEventListener('scroll', () => {
    stepsScroll.set(k, { top: ol.scrollTop, atEnd: ol.scrollTop + ol.clientHeight >= ol.scrollHeight - 4 });
    if (stepsScroll.size > 8) stepsScroll.delete(stepsScroll.keys().next().value!);
  });
}
/**
 * #gui-turn-steps: the working key names what the turn does now with its clock; its words ellipsize and the clock
 * never does (Mika: at 1024 a long Bash command cut the clock off). The full words are its title. The ticker
 * rewrites the words and the clock (a hook takes the key only after HOOK_DWELL_MS, so the words can change on a
 * tick). Enter, Space or a click unfolds this turn's steps under it. Mika (a11y): this row is no live region — it
 * remounts on every step, and a remounted live region announces unreliably, all of it or nothing — the page's one
 * persistent #turn-say says what the turn does once it has held 2 s (sayWork).
 */
function workingEl(it: FoldedItem): HTMLElement {
  const open = it.open === true;
  const k = stepsFoldKey(it.key);
  const w = workShown(it, Date.now());
  const key = h(doc, 'div', { class: `work-key${it.held ? ' held' : ''}`, role: 'button', tabindex: '0', 'aria-expanded': String(open), 'data-act': k, 'data-item': it.key, title: w.title }, h(doc, 'span', { class: 'spin', 'aria-hidden': 'true' }), h(doc, 'span', { class: 'caret', 'aria-hidden': 'true' }, open ? '▾ ' : '▸ '), h(doc, 'span', { class: 'work-label' }, w.label), h(doc, 'span', { class: 'live-clock' }, w.clock));
  const list = open
    ? h(doc, 'ol', { class: 'steps', 'data-item': it.key, 'aria-label': "This turn's steps" }, ...(it.steps ?? []).length ? (it.steps ?? []).flatMap((st) => {
        const sk = stepFoldKey(it.key, st.key);
        const p = stepParts(st);
        const full = stepText(st);
        const tone = st.outcome === 'blocked' || st.outcome === 'failed' || st.outcome === 'timed out' ? ' warn' : '';
        // #gui-outside-ledger (Luna 824 §3): a request held for the choice is a live step with no clock
        const heldTail = it.heldNet ? NET_WORDS.heldTail : HELD.stepTail;
        if (st.until === undefined && it.held && st.kind === 'tool') return [h(doc, 'li', { class: 'step live held', title: `${p.label}${heldTail}` }, h(doc, 'span', { class: 'caret blank', 'aria-hidden': 'true' }, '▸ '), h(doc, 'span', { class: 'step-label' }, p.label), h(doc, 'span', { class: 'step-tail' }, heldTail))];
        if (st.until === undefined) return [h(doc, 'li', { class: 'step live', title: full }, h(doc, 'span', { class: 'caret blank', 'aria-hidden': 'true' }, '▸ '), h(doc, 'span', { class: 'step-label' }, p.label), h(doc, 'span', { class: 'step-tail' }, ' · ', h(doc, 'span', { class: 'step-clock', 'data-since': st.since, 'aria-hidden': 'true' }, stepClockText(st.since, Date.now()))))];
        const sOpen = st.detail !== undefined;
        const row = h(doc, 'li', { class: `step fold${tone}${sOpen ? ' open' : ''}`, role: 'button', tabindex: '0', 'aria-expanded': String(sOpen), 'data-act': sk, 'data-item': it.key, title: full }, h(doc, 'span', { class: 'caret', 'aria-hidden': 'true' }, sOpen ? '▾ ' : '▸ '), h(doc, 'span', { class: 'step-label' }, p.label), h(doc, 'span', { class: 'step-tail' }, p.tail));
        return sOpen ? [row, h(doc, 'li', { class: 'step-detail' }, h(doc, 'pre', { class: 'raw-line', tabindex: '0', 'aria-label': 'its lines' }, st.detail!))] : [row];
      }) : [h(doc, 'li', { class: 'step' }, 'nothing yet')])
    : null;
  return h(doc, 'div', { class: `trow role-working${open ? ' open' : ''}` }, key, list) as unknown as HTMLElement;
}
/**
 * #gui-turn-steps (Mika, a11y): the focused transcript's running turn, said once in #turn-say ("Claude is waiting on
 * a Stop hook") when what it does has held SAY_HOLD_MS — the long steps a person waits on, never each 50 ms Read.
 */
const SAY_HOLD_MS = 2000;
let sayCand: { text: string; at: number } | null = null;
let saidWork: string | null = null;
function sayWork(now: number): void {
  const w = items.find((x) => x.role === 'working' && x.live);
  if (!w?.live) {
    sayCand = null;
    saidWork = null;
    return;
  }
  const who = agentLabel() === 'local model' ? 'The local model is' : 'Claude is';
  const ws = workShown(w, now);
  const text = ws.say ?? `${who} ${ws.aria}`;
  if (sayCand?.text !== text) sayCand = { text, at: now };
  if (text !== saidWork && now - sayCand.at >= SAY_HOLD_MS) {
    saidWork = text;
    const say = document.getElementById('turn-say');
    if (say) say.textContent = text;
  }
}
function itemEl(it: FoldedItem): HTMLElement {
  const el = itemEl0(it);
  return focused ? markIntake(el, it, focused) : el;
}
/** #gui-outside-ledger (Luna §5): `◌ ` on a tool line outside text came in with; the activity line names its intakes */
function markIntake(el: HTMLElement, it: FoldedItem, hsid: string): HTMLElement {
  const marks = intakeMarks(hsid);
  if (!marks.size) return el;
  if (it.role === 'activity') {
    const kids = kidsOf(it).filter((c) => marks.has(c.key));
    const ins = kids.map((c) => marks.get(c.key)!);
    if (!ins.length) return el;
    // Mika 824 S7: the ◌ part replaces those tools in "other tool" and sits before the duration
    const { head, tail } = activityIntakeSplit(it.text, kids.filter((c) => activityToolClass(c) === 'other').length);
    const first = el.firstChild;
    if (first && first.nodeType === 3) first.textContent = `${expandedActs.has(it.key) ? '▾' : '▸'} ${head}`;
    const clock = el.querySelector('.live-clock');
    el.insertBefore(h(doc, 'span', { class: 'intake-sum', title: MARK_STEP_TITLE }, `${head ? ' · ' : ''}${intakeSummary(ins)}`) as unknown as Node, clock);
    if (tail) el.insertBefore(doc.createTextNode(tail) as unknown as Node, clock);
    return el;
  }
  if (marks.has(it.key)) {
    el.classList.add('intake');
    el.prepend(h(doc, 'span', { class: 'intake-mark', 'aria-hidden': 'true', title: MARK_STEP_TITLE }, `${MARK} `) as unknown as Node);
    el.appendChild(h(doc, 'span', { class: 'sr-only' }, ', outside text') as unknown as Node);
  }
  return el;
}
function itemEl0(it: FoldedItem): HTMLElement {
  if (it.role === 'activity') {
    const open = expandedActs.has(it.key);
    // T-2026-10-21-007: the running turn's activity line counts live (the ticker rewrites only its .live-clock span)
    const clock = it.live ? h(doc, 'span', { class: 'live-clock' }, liveText(it, Date.now())) : null;
    return h(doc, 'div', { class: `trow role-activity${open ? ' open' : ''}${it.live ? ' live' : ''}`, role: 'button', tabindex: '0', 'aria-expanded': String(open), 'data-act': it.key, title: open ? 'Hide the steps' : 'Show the steps' }, `${open ? '▾' : '▸'} ${it.text}`, clock) as unknown as HTMLElement;
  }
  if (it.role === 'working') return workingEl(it);
  // #gui-outside-ledger (Luna 824 §7a): the since note, a `dl` in the readout voice; a flagged item has the corner ticks
  if (it.sinceNote) return sinceNoteEl(it.sinceNote);
  // #gui-net-guard (Luna D9 §8, N7): the spawn banner, a first-row role-system row led by ◌ with one quiet key
  if (it.banner) return h(doc, 'div', { class: 'trow role-system spawn-banner', ...(it.banner.title ? { title: it.banner.title } : {}) }, it.banner.text, it.banner.key ? ' ' : null, it.banner.key ? h(doc, 'button', { class: 'key quiet in-text', type: 'button', 'data-file-review': focused ?? '' }, SPAWN_BANNER_KEY) : null) as unknown as HTMLElement;
  // Luna 824 §7b: a link note's name is a quiet in-text key that opens the other session
  if (it.linkNote) {
    const n = it.linkNote;
    return h(doc, 'div', { class: 'trow role-system link-note' }, n.before, h(doc, 'button', { class: 'key quiet in-text', type: 'button', 'data-open-session': n.hsid, title: n.title }, n.name), n.after) as unknown as HTMLElement;
  }
  // #gui-slash-runs: a "/" run row, from this page's run (its result held in memory only) or the kernel's row (history)
  if (it.role === 'run') {
    const v = it.runKey ? slashMenu?.flow.run(it.runKey) : null;
    if (v) return renderRunRow(doc, runWords(v), { key: v.key, at: v.at, now: Date.now() }) as unknown as HTMLElement;
    if (it.runRow) return renderRunRow(doc, it.runRow, { key: null, at: it.at ?? '', now: Date.now() }) as unknown as HTMLElement;
  }
  // Luna #10: a voice-sent turn reads in words, "you · spoken · sent by <how>", never a glyph
  const spoken = it.role === 'user' && (it.voice === 'voice-edited' || it.speaker !== undefined) ? voiceWho({ speaker: it.speaker ?? 'you', edited: it.voice === 'voice-edited', sent: it.sentLabel ?? null }) : null;
  const label = spoken ? spoken.who : it.role === 'assistant' ? agentLabel() : ROLE_LABEL[it.role];
  const at = hhmm(it.at); // Mika 1 (review of PR #120): local time, never the UTC slice; the turn strip says the same
  // TD-2026-10-21-514: "spoken · sent by you / on release / by send word / as a piece" (the plain origin; TD-2026-10-23-939)
  const sentBy = spoken || it.sentLabel ? h(doc, 'span', { class: 'sent-by' }, `${spoken ? spoken.sent : it.sentLabel}`) : null;
  const body = label
    ? [h(doc, 'div', { class: 'who' }, label, sentBy, h(doc, 'span', { class: 't' }, at), it.took !== undefined ? h(doc, 'span', { class: 'took' }, `took ${durationText(it.took)}`) : null), ...(it.said !== undefined ? [h(doc, 'div', { class: 'said' }, h(doc, 'span', { class: 'said-tag' }, saidTag(it.saidBy === 'kernel' ? 'kernel' : 'reply', replyModeOf(status))), ' ', it.said)] : []), replyBody(it)]
    : it.role === 'raw'
      ? [h(doc, 'span', { class: 't' }, at), it.text]
      : it.role === 'card' && it.cardId !== undefined && askAnswers.has(it.cardId)
        ? [`answered · ${askAnswers.get(it.cardId)!}`] // Mika Delta 11: what this page answered (text node, sanitized by h)
        : [swin && it.role === 'card' ? it.text.replace('(decide it in the stack)', '(decide it below)') : it.text];
  if (it.role === 'raw' && it.detail !== undefined) {
    // the raw view: a row folds open to its whole line (the activity fold: ▸ / ▾, Enter or Space, the same expanded set)
    const k = rawFoldKey(it);
    const open = expandedActs.has(k);
    return h(doc, 'div', { class: `trow role-raw fold${open ? ' open' : ''}`, role: 'button', tabindex: '0', 'aria-expanded': String(open), 'data-act': k, title: open ? 'Hide the whole line' : 'Show the whole line' }, h(doc, 'span', { class: 'caret', 'aria-hidden': 'true' }, open ? '▾ ' : '▸ '), ...body) as unknown as HTMLElement;
  }
  if (it.role === 'raw-detail') {
    // text only, sanitized by h(); long lines scroll inside the fold, never the page
    return h(doc, 'div', { class: 'trow role-raw-detail' }, h(doc, 'pre', { class: 'raw-line', tabindex: '0', 'aria-label': 'the whole line' }, it.text)) as unknown as HTMLElement;
  }
  const slips = slipsAt.get(it.key) ?? [];
  // #gui-host-hints: the reply text above is shown verbatim; a host slip under it says the Gnomon way
  const host = it.role === 'assistant' && !rawMode ? hostHintsFor(it.key, it.text) : [];
  // #gui-session-hide (Mika B2): the line that removed this session carries Restore while it is removed
  const restore = it.role === 'system' && focused && store.hiddenRowSeq(focused) === it.seq ? h(doc, 'button', { class: 'key quiet trow-key', type: 'button', 'data-unhide': focused, 'aria-label': 'Restore this session to the sidebar' }, 'Restore') : null;
  return h(doc, 'div', { class: `trow role-${it.role}${it.divider ? ' rewind-divider' : ''}${it.speaker !== undefined ? ' voice' : ''}${it.tone === 'warn' ? ' warn' : it.tone === 'fail' ? ' fail' : ''}` }, ...body, ...renderHostSlips(doc, it.key, host, hostCopied), ...slips.map((v) => slipEl(v)), ...(restore ? [' ', restore] : [])) as unknown as HTMLElement;
}

/** Luna 824 §7a: the since note as a `dl` (label gutter, value), flagged items marked with the --fold fill and corner ticks. */
function sinceNoteEl(n: NonNullable<ChatItem['sinceNote']>): HTMLElement {
  return h(doc, 'div', { class: 'trow role-system since-note' },
    h(doc, 'p', { class: 'since-head' }, n.head),
    h(doc, 'dl', { class: 'since-dl' }, ...n.lines.flatMap((l) => [h(doc, 'dt', null, l.label), h(doc, 'dd', null, ...l.parts.map((p) => (p.why ? h(doc, 'span', { class: 'since-mark', title: p.why }, p.text) : p.text)))])),
    n.flagged ? h(doc, 'p', { class: 'since-flagged' }, n.flagged) : null,
    // Luna D9 §6c: under the files line, what reading them does and a quiet Review…
    n.lines.some((l) => l.label === 'files') ? h(doc, 'p', { class: 'since-review' }, SINCE_NOT_REVIEWED, ' ', h(doc, 'button', { class: 'key quiet in-text', type: 'button', 'data-file-review': focused ?? '' }, SINCE_REVIEW_KEY)) : null,
    h(doc, 'p', { class: 'since-tail' }, n.tail),
  ) as unknown as HTMLElement;
}

/**
 * #gui-slash-runs: a run row's keys. Decide in the stack focuses the card GROUP, never its Allow (a second Enter cannot
 * allow it); the data fold opens and folds in place, the focus staying on its key.
 */
function onRunKey(k: HTMLElement, e: Event): void {
  if (!e.isTrusted) return; // G-GUI-04
  const key = k.dataset.runKey ?? '';
  const v = slashMenu?.flow.run(key);
  if (!v) return;
  const act = k.dataset.runAct;
  if (act === 'decide' && v.cardId) return focusCardGroup(v.cardId, 'card');
  if (act === 'fold' || act === 'unfold') {
    slashMenu!.flow.fold(key, act === 'unfold');
    ($('viewport').querySelector(`[data-run="${CSS.escape(key)}"] .run-fold`) as HTMLElement | null)?.focus({ preventScroll: true });
  }
  if (k.getAttribute('aria-disabled') === 'true') return; // aria-busy: it sends nothing
  // C6'b2-2: Send this one; the row is remounted: focus goes back to the same key, else to the row's policy line
  if (act === 'send') void slashMenu!.flow.sendOne(key, true).then(() => focusRunKey(key, ['send']));
  // C6'b2-2: the first-use question; Keep to me hands focus to the Send this one key it brings
  if (act === 'always-send' || act === 'keep') void slashMenu!.flow.choosePolicy(key, act === 'always-send' ? 'send' : 'ask', true).then(() => focusRunKey(key, act === 'keep' ? ['keep', 'send'] : ['always-send']));
}
/** C6'b2-2: after a run row's key settles, focus the first of `acts` still there, else the row's policy line. */
function focusRunKey(key: string, acts: string[]): void {
  const row = $('viewport').querySelector(`[data-run="${CSS.escape(key)}"]`);
  const a = document.activeElement;
  if (a && a !== document.body && !row?.contains(a)) return; // the human moved on: focus stays where they put it
  const to = acts.map((x) => row?.querySelector(`[data-run-act="${CSS.escape(x)}"]`)).find(Boolean) ?? row?.querySelector('.run-policy');
  (to as HTMLElement | null | undefined)?.focus({ preventScroll: true });
}

/* ── #gui-host-hints (founder 2026-10-23): host slips under a reply that names what does not run in Gnomon ── */
/** the hints each mounted reply drew (the Copy key copies from here: the same string its <code> shows) */
const hostAt = new Map<string, { text: string; hints: HostHint[]; skills: string }>();
let hostCopied: string | null = null;
let hostCopiedTimer: ReturnType<typeof setTimeout> | null = null;
function hostHintsFor(key: string, text: string): HostHint[] {
  // #gui-slash-menu: a slash command naming one of this session's loaded skills runs from / (its slip says so)
  const skills = focused ? (slashMenu?.flow.loadedSkills(focused) ?? []) : [];
  const sig = skills.join(' ');
  const had = hostAt.get(key);
  if (had && had.text === text && had.skills === sig) return had.hints;
  const hints = hostHintsOf(text, skills);
  if (hints.length) hostAt.set(key, { text, hints, skills: sig });
  else hostAt.delete(key);
  if (hostAt.size > 400) hostAt.delete(hostAt.keys().next().value!);
  return hints;
}
/** Copy: a trusted press writes the slip's shown command to the clipboard; nothing runs. No clipboard: select it for ⌘C. */
function onHostCopy(ref: string, e: Event): void {
  if (!e.isTrusted) return;
  const cut = ref.lastIndexOf(':');
  const item = ref.slice(0, cut);
  const hint = hostAt.get(item)?.hints[Number(ref.slice(cut + 1))];
  const cmd = hint ? copyTextOf(hint) : null;
  if (cmd === null) return;
  // Aegis L2: copy only what the slip shows: the rendered command's text must equal cmd exactly, else nothing is copied
  const shown = $('viewport').querySelector(`[data-host-cmd="${CSS.escape(ref)}"]`)?.textContent ?? null;
  if (shown !== cmd) return void notice('The command on screen changed: nothing was copied', 'fail', { source: 'host-copy' });
  const selectIt = (): void => {
    const code = $('viewport').querySelector(`[data-host-cmd="${CSS.escape(ref)}"]`);
    const sel = window.getSelection();
    if (!code || !sel) return;
    const r = document.createRange();
    r.selectNodeContents(code);
    sel.removeAllRanges();
    sel.addRange(r);
    notice('Selected the command: press ⌘C to copy it', 'info', { source: 'host-copy' });
  };
  if (!navigator.clipboard?.writeText) return selectIt();
  // Mika Delta 10: the remount replaces the key, so a key that had focus gets it back (keyboard users stay put)
  const repaint = (): void => {
    const sel = `[data-host-copy="${CSS.escape(ref)}"]`;
    const had = document.activeElement === $('viewport').querySelector(sel);
    remountItem(item);
    paintTranscript();
    if (had) ($('viewport').querySelector(sel) as HTMLElement | null)?.focus({ preventScroll: true });
  };
  navigator.clipboard.writeText(cmd).then(
    () => {
      hostCopied = ref;
      repaint();
      put($('toast-say'), `Copied: ${cmd}`); // the polite live region: "Copied" is said, not only drawn
      if (hostCopiedTimer) clearTimeout(hostCopiedTimer);
      hostCopiedTimer = setTimeout(() => {
        hostCopied = null;
        repaint();
      }, 2000);
    },
    selectIt,
  );
}

/* ── #gui-offer-slip (TD-2026-10-20-812 O1): the margin slips under the reply that offered (core/offers.ts) ── */
/** the slips by the reply item they mount under; the live slip; the slip armed by a first trusted press (A5) */
let slipsAt = new Map<string, SlipView[]>();
const slipSig = new Map<string, string>();
let liveOffer: string | null = null;
let armedOffer: OfferArm | null = null;
let armTimer: ReturnType<typeof setTimeout> | null = null;
declare const __GNOMON_PREVIEW__: boolean;
/** L1: a heard "open" shows a hint; a heard "not now" dismisses once (this page's request) */
const voiceDismissed = new Set<string>();
/** rows up to here were backlog: their slips paint without the slide-in */
let offerLiveSince = Number.POSITIVE_INFINITY;
/** DEV ONLY (#gui-preview offer-armed): devArmOfferOnce() asked for the live slip painted armed; the served main.ts never does */
let devArmOffer = false;
function slipEl(v: SlipView): MiniEl {
  return renderOfferSlip(doc, v, { armed: armStanding(armedOffer, v.slip.offerId, Date.now()), voiceHint: v.slip.openHint, ambientHint: v.slip.ambientHint, arrive: v.live && v.slip.seq > offerLiveSince, publisher: publisherDisplayOf(status, v.slip.mod) });
}
/** Recompute the slips from the store (never from reply text) and remount the replies whose slips changed. */
function syncSlips(cur: readonly ChatItem[]): void {
  const views = focused && !rawMode ? slipViews(store.offers(focused), cur) : [];
  const next = new Map<string, SlipView[]>();
  for (const v of views) next.set(v.itemKey, [...(next.get(v.itemKey) ?? []), v]);
  const live = views.find((v) => v.live)?.slip.offerId ?? null;
  if (live !== liveOffer || (armedOffer && !armStanding(armedOffer, armedOffer.offerId, Date.now()))) armedOffer = null; // newer reply, human message, decision or TTL
  liveOffer = live;
  if (__GNOMON_PREVIEW__ && devArmOffer && live) {
    armedOffer = { offerId: live, at: Date.now() - OFFER_ARM_TTL_MS / 2 };
    devArmOffer = false;
  }
  slipsAt = next;
  const keys = new Set([...next.keys(), ...slipSig.keys()]);
  for (const k of keys) {
    const sig = (next.get(k) ?? []).map((v) => `${v.slip.offerId}:${v.slip.decided}:${v.slip.retired}:${v.live}:${armedOffer?.offerId === v.slip.offerId}:${v.slip.openHint}:${v.slip.ambientHint}`).join('|');
    if ((slipSig.get(k) ?? '') !== sig) remountItem(k);
    if (sig) slipSig.set(k, sig);
    else slipSig.delete(k);
  }
}
/** Open / not now on the live slip: trusted only (wireOfferSlips), liveness from the current store. */
function onOfferAct(act: 'open' | 'not-now', offerId: string, e: Event): void {
  syncSlips(currentItems().items);
  if (act === 'not-now') {
    if (!e.isTrusted || offerId !== liveOffer) return;
    return void sendOfferDecision(offerId, 'not-now');
  }
  const now = Date.now();
  const step = openStep({ isTrusted: e.isTrusted, repeat: (e as KeyboardEvent).repeat, detail: e.type === 'click' ? (e as MouseEvent).detail : undefined }, offerId, liveOffer, armedOffer, now);
  if (step === 'refused' || step === 'wait') return;
  if (step === 'armed') {
    armedOffer = { offerId, at: now };
    if (armTimer) clearTimeout(armTimer);
    armTimer = setTimeout(() => paintTranscript(), OFFER_ARM_TTL_MS + 50); // Aegis M1/L2: the arm lapses visibly
    paintTranscript();
    ($('viewport').querySelector(`.slip.live[data-offer="${CSS.escape(offerId)}"] .slip-open`) as HTMLElement | null)?.focus();
    return;
  }
  armedOffer = null;
  void sendOfferDecision(offerId, 'open');
}
async function sendOfferDecision(offerId: string, decision: 'open' | 'not-now'): Promise<void> {
  if (!client) return notice('not connected: nothing was sent', 'fail');
  try {
    await client.call('log.append', decideRequest(offerId, decision));
  } catch (err) {
    notice(err instanceof RpcError ? refusalText(err.refusal) : 'the offer decision was not sent', 'fail');
  }
  paintTranscript();
}
/** L1 voice / Aegis M2: a LIVE push-to-talk "not now" (the fold checks ptt, forwardable, not intercepted, and that
 * the slip was live when the row arrived) dismisses once per offer; never a row from the backlog. */
function offerVoiceRow(r: Row): void {
  if (r.kind !== 'voice.turn.user' || !(r.seq > offerLiveSince)) return;
  const hsid = r.session ?? null;
  if (!hsid) return;
  const s = store.offers(hsid).slips.find((x) => x.voiceDismiss === r.seq && x.decided === null && !x.retired);
  if (s && !voiceDismissed.has(s.offerId)) {
    voiceDismissed.add(s.offerId);
    void sendOfferDecision(s.offerId, 'not-now');
  }
}

/** How many leading items keep their key (T-2026-10-21-007: a result or working row placed above a waiting message changes only the tail). */
const commonPrefix = (a: readonly ChatItem[], b: readonly ChatItem[]): number => {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i]!.key === b[i]!.key) i++;
  return i;
};

/** T-2026-10-21-007: one interval while the focused transcript has a running turn; each tick rewrites the mounted clocks only. */
const liveTicker = new LiveTicker(() => {
  const now = Date.now();
  for (const [i, el] of mounted) {
    const it = items[i];
    if (!it?.live) continue;
    const c = el.querySelector('.live-clock') as HTMLElement | null;
    if (it.role === 'working') {
      // #gui-turn-steps: the words can change on a tick too (a hook takes the key after HOOK_DWELL_MS)
      const w = workShown(it, now);
      const lb = el.querySelector('.work-label') as HTMLElement | null;
      if (lb) put(lb, w.label);
      const wk = el.querySelector('.work-key') as HTMLElement | null;
      if (wk && wk.title !== w.title) wk.title = w.title;
      if (c) put(c, w.clock);
    } else if (c) put(c, liveText(it, now));
    // #gui-turn-steps: the unfolded list's live step counts too
    for (const sc of el.querySelectorAll<HTMLElement>('.step-clock[data-since]')) put(sc, stepClockText(sc.dataset.since!, now));
  }
  turnStrip?.tick(now); // #gui-board-turn: the strip's working key ticks with the chat's
  sayWork(now);
});

/**
 * Paint the visible items. Stuck ⇒ end at the bottom; scrolled up ⇒ the item at the top of the view stays exactly
 * where it is while heights are measured and items arrive (no jump, no reset to the top). `remeasure` (a width
 * change) rebuilds the height index from the per-width cache and keeps the same reading position.
 */
/* ── #gui-board-turn (boards S1.3 P4b-2): the latest turn under an open board ── */
/** set once the dock is mounted (the strip reads it); null before */
let turnStrip: BoardTurnStrip | null = null;
const NO_TURN = latestTurn([]);
/**
 * Paint the turn strip from the chat's items (the conversation's, never the raw view's): shown while a board is
 * open, the you row and the turn row as core/board-turn.ts orders them. What the strip never copies (a live choice,
 * an offer slip, a host slip, a run row) is said as ` · needs you` or ` · more in the chat`.
 */
function paintBoardTurn(): void {
  // in the next frame, once per frame: the strip's height moves the feed, and a paint run from a ResizeObserver
  // (the viewport's, the dock's) must not change what that observer watches inside its own delivery
  if (turnPaintQueued || !turnStrip) return;
  turnPaintQueued = true;
  requestAnimationFrame(() => {
    turnPaintQueued = false;
    paintBoardTurnNow();
  });
}
let turnPaintQueued = false;
function paintBoardTurnNow(): void {
  const strip = turnStrip;
  if (!strip) return;
  if (!focused || !boardDock.isOpen()) return strip.paint({ open: false, turn: NO_TURN, agent: 'Claude', room: () => 0, kept: false });
  const its: FoldedItem[] = rawMode ? currentItems(false).items : items;
  let u = its.length - 1;
  while (u >= 0 && its[u]!.role !== 'user') u--;
  const slipped = new Set(slipViews(store.offers(focused), its).map((v) => v.itemKey));
  for (let i = u + 1; i < its.length; i++) if (its[i]!.role === 'assistant' && hostHintsFor(its[i]!.key, its[i]!.text).length) slipped.add(its[i]!.key);
  strip.paint({
    open: true,
    // S1.4 P4b: the tail ' · drew N on the board', counted from the rows of the latest ENDED turn (never the reply)
    turn: { ...latestTurn(its, { liveChoice: liveChoiceKey(its), slipped }), drew: dimSessions.drewFor(focused) },
    agent: agentLabel() === 'local model' ? 'local model' : 'Claude',
    // the board's room measured WITHOUT the strip (Luna: two rows at 300px), so the switch cannot flicker
    room: () => (boardDock.current()?.leaf.room() ?? 0) + $('board-turn').offsetHeight,
    kept: boardDock.kept(),
    notices: boardDock.noticeStrip(),
  });
  // (deferred: the ticker also runs while only the strip shows a running turn, the raw view's case)
  liveTicker.sync(hasLive(items) || strip.live());
}
/**
 * T-2026-11-26-001: the press after show chat's fold (a fast double press) lands where the strip WAS, on page chrome
 * that takes no focus, and a mousedown there moved focus off the chat to BODY. For the length of a double-click after
 * the chat takes focus, a press on something that takes no focus leaves focus where show chat put it.
 */
const SHOW_CHAT_HOLD_MS = 500;
let showChatHeldUntil = 0;
document.addEventListener('mousedown', (e) => {
  if (performance.now() >= showChatHeldUntil) return;
  const t = e.target instanceof Element ? e.target : null;
  // T-2026-11-28-009 (traced under load): the turn strip is still drawn for a moment after show chat's fold (the next
  // paint hides it), so the second press landed on its show chat key, took the focus from the chat, and when the strip
  // went the focus fell to BODY. Within the hold a press on the strip leaves focus where show chat put it
  if (t && t.closest('#board-turn')) return void e.preventDefault();
  if (!t || t.closest('button, a[href], input, textarea, select, [tabindex], [contenteditable]')) return;
  e.preventDefault(); // (the default of a mousedown is the focus move; the press itself still happens)
}, true);
/**
 * Show chat (and the strip's working key) after the board folded: the chat at its latest row with focus in it, the
 * #jump-latest path. The working key also leaves its turn's steps unfolded and puts focus on that key in the chat.
 */
function showChatAt(workKey: string | null): void {
  showChatHeldUntil = performance.now() + SHOW_CHAT_HOLD_MS;
  if (workKey) expandedActs.add(stepsFoldKey(workKey));
  if (workKey) remountItem(workKey);
  follow.jump();
  paintTranscript();
  const key = workKey ? $('viewport').querySelector<HTMLElement>(`.work-key[data-item="${CSS.escape(workKey)}"]`) : null;
  (key ?? $('viewport')).focus({ preventScroll: true });
}

/** The page's own scroll writes, so the scroll handler can tell them from the user's (they must not change stickiness). */
let selfTop = -1;
let lastTop = 0;
function setScroll(vp: HTMLElement, top: number): void {
  vp.scrollTop = top;
  selfTop = vp.scrollTop;
}

function paintTranscript(remeasure = false): void {
  const vp = $('viewport');
  const anchor = items.length ? heights.indexAt(vp.scrollTop) : 0;
  const anchorDelta = items.length ? vp.scrollTop - heights.offsetOf(anchor) : 0;
  const { items: next, hidden } = currentItems();
  let appended = 0;
  const lcp = remeasure ? 0 : commonPrefix(items, next);
  if (remeasure || (lcp === 0 && items.length > 0)) {
    unmountAll();
    heights = widths.restore(transcriptId(), width, next.length);
  } else {
    // review H1: a kept item that changed in place (the activity line frozen when the reply lands, a 🔊 marker
    // folding its later sentences) is repainted in BOTH branches, so nothing before the changed tail stays stale
    const stale = new Set(changedBefore(items, next, lcp));
    for (const [i, el] of mounted)
      if (i >= lcp || stale.has(i)) {
        dropRow(el);
        mounted.delete(i);
      }
    // re-review L-4: a stale kept item is remounted with new content: its old measured height no longer holds
    for (const i of stale) if (i < lcp) heights.invalidate(i);
    if (lcp < items.length) {
      // the tail changed (a turn's result anchored under its turn, the working row moving down): keep the prefix
      // mounted and measured, rebuild only from the first changed item
      heights.truncate(lcp);
      heights.push(next.length - lcp);
      appended = Math.max(0, next.length - items.length);
    } else {
      appended = next.length - items.length;
      if (appended > 0) heights.push(appended);
    }
  }
  items = next;
  hiddenRows = hidden;
  const live = focused && !rawMode ? liveChoiceKey(items) : null;
  if (live !== liveChoice) {
    remountItem(liveChoice);
    liveChoice = live;
    remountItem(live);
  }
  syncSlips(items);
  paintBoardTurn(); // #gui-board-turn: the latest turn under an open board, from the items just painted
  liveTicker.sync(hasLive(items) || !!turnStrip?.live());
  sayWork(Date.now()); // #gui-turn-steps: a turn that ended clears what was said
  follow.onAppend(appended);
  for (let pass = 0; pass < 4; pass++) {
    $('spacer').style.height = `${heights.total()}px`;
    if (follow.shouldStick) setScroll(vp, vp.scrollHeight);
    else if (items.length) {
      const want = heights.offsetOf(Math.min(anchor, items.length - 1)) + anchorDelta;
      if (Math.abs(vp.scrollTop - want) >= 1) setScroll(vp, want);
    }
    const { start, end } = visibleRange(heights, vp.scrollTop, vp.clientHeight || 600);
    // Mika #4: a row mounted before the session's backend arrived carries the wrong speaker label: remount them all
    const agent = agentLabel();
    if (agent !== mountedAgent) {
      for (const el of mounted.values()) dropRow(el);
      mounted.clear();
      mountedAgent = agent;
    }
    for (const [i, el] of mounted)
      if (i < start || i >= end) {
        dropRow(el);
        mounted.delete(i);
      }
    let changed = false;
    for (let i = start; i < end; i++) {
      let el = mounted.get(i);
      if (!el) {
        el = itemEl(items[i]!);
        el.style.top = `${heights.offsetOf(i)}px`;
        vp.appendChild(el);
        mounted.set(i, el);
        restoreSteps(el);
        watchRow(el);
      }
      const hgt = el.offsetHeight || heights.estimate;
      if (hgt !== heights.height(i)) {
        heights.set(i, hgt);
        changed = true;
      }
    }
    for (const [i, el] of mounted) el.style.top = `${heights.offsetOf(i)}px`;
    if (!changed) break;
  }
  put($('transcript-count'), !focused && !feedView ? '' : focused && !rawMode ? `${items.length} items${hiddenRows ? ` · ${hiddenRows} raw hidden` : ''}` : `${items.length} rows`);
  const jump = $('jump-latest');
  jump.hidden = !follow.showJump;
  put(jump, follow.unseen ? `↓ latest · ${follow.unseen} new` : '↓ latest');
}

/* ── narrow widths: the side panes are drawers behind the header toggles (styles.css @media) ── */
function toggleDrawer(which: 'sessions' | 'stack'): void {
  if (swin) return; // #session-window: the sessions and decisions panes are not in the small window
  const d = document.querySelector('.desk')!;
  const open = !d.classList.contains(`open-${which}`);
  d.classList.remove('open-sessions', 'open-stack');
  if (open) d.classList.add(`open-${which}`);
  $('scrim').hidden = !open;
  $('toggle-sessions').setAttribute('aria-expanded', String(open && which === 'sessions'));
  $('toggle-stack').setAttribute('aria-expanded', String(open && which === 'stack'));
}
function closeDrawers(): void {
  document.querySelector('.desk')?.classList.remove('open-sessions', 'open-stack');
  $('scrim').hidden = true;
  $('toggle-sessions').setAttribute('aria-expanded', 'false');
  $('toggle-stack').setAttribute('aria-expanded', 'false');
}

/* ── sessions sidebar ───────────────────────────────────────────── */
/** S2.2 / fidelity 2: the rail as the comp: ACTIVE n, then ONE line per session (12px swatch in the project hue · name
 * (sessionTitle) · right-aligned state note), grouped by project order but with no heading rows; then ▸ PAST n
 * (collapsed by default). Voice attaches from the header pill's menu (never a rail row). The kernel feed is a palette view. */
type RailRow = ReturnType<GuiStore['groups']>[number]['sessions'][number];
/**
 * #gui-session-hide: a rail row in its wrap. The remove control is a quiet key BESIDE the row button (a key never sits
 * inside a button), shown on the wrap's hover or focus. A row removed in this tab collapses in place to
 * "Removed · Undo" while its undo window stands; under "Show removed" a removed row is dimmed with Restore.
 */
function railRowEl(s: RailRow, hue: number, grp: RailRowView | null = null): HTMLElement {
  const title = sessionTitle(s);
  const kind = s.hidden ? removedLines.kindOf(s.hsid) : null;
  if (kind) {
    // Mika B3/B4: the line in place; no live region of its own (the one announcement goes through #toast-say)
    const w = removedLineWords(kind);
    return h(doc, 'div', { class: `srow removed-line${kind === 'stopped' ? ' stopped' : ''}`, 'data-removed': s.hsid, 'data-title': title },
      h(doc, 'span', { class: `swatch h${hue}` }),
      h(doc, 'span', { class: 'sname' }, h(doc, 'span', { class: 'rm-word' }, w.lead), h(doc, 'span', { class: 'rm-title' }, ` · ${title}`)),
      h(doc, 'button', { class: 'key quiet srow-key', type: 'button', 'data-unhide': s.hsid, 'aria-label': `${w.key} · put ${title} back in the sidebar` }, w.key),
    ) as unknown as HTMLElement;
  }
  if (s.hidden) {
    const note = removedNote(s);
    return h(doc, 'div', { class: `srow is-removed${note ? ' has-note' : ''}`, 'data-removed': s.hsid },
      sessionRowEl(s, hue, note),
      h(doc, 'button', { class: 'key quiet srow-key', type: 'button', 'data-unhide': s.hsid, 'aria-label': `Restore ${title} to the sidebar` }, 'Restore'),
    ) as unknown as HTMLElement;
  }
  // #gui-session-options (T-2026-11-29-005): the row's one key is ⋯; every verb (Stop, Stop and remove, Remove) is in
  // the session sheet it opens. Shown on hover, focus-within and while its sheet is open; never over the title
  return h(doc, 'div', { class: 'srow' },
    sessionRowEl(s, hue, undefined, grp),
    h(doc, 'button', { class: 'key quiet srow-key srow-opt', type: 'button', 'data-opt': s.hsid, 'aria-label': ROW_KEY.aria(title), 'aria-haspopup': 'dialog', 'aria-expanded': String(sessionSheet?.hsid() === s.hsid), title: ROW_KEY.title }, ROW_KEY.glyph),
  ) as unknown as HTMLElement;
}
function sessionRowEl(s: RailRow, hue: number, removedText?: string, grp: RailRowView | null = null): HTMLElement {
  const was = lastState.get(s.hsid);
  lastState.set(s.hsid, s.state);
  if (s.state === 'failed' && was !== undefined && was !== 'failed') drooped.add(s.hsid);
  const knot = [...store.cards.values()].some((c) => c.hsid === s.hsid && /knot/.test(c.kind));
  const n00 = sessionNote({ ...s, knot });
  // #gui-room: a grouped row's plain state is the design's word (new, working, idle 12m); a failure carries its ✕
  const n0 = !grp ? n00 : n00.tone === 'plain' ? { text: railStateWord(s.state, s.lastAt ?? null, Date.now()), tone: n00.tone } : n00.tone === 'fail' ? { text: `✕ ${n00.text}`, tone: n00.tone } : n00;
  // #gui-session-options: a session stopped from its sheet (or waiting to be removed) says so until it ends
  const n1 = isLiveState(s.state) && isStopping(s.hsid) && n0.tone === 'plain' ? { text: 'stopping', tone: n0.tone } : n0;
  // #gui-outside-ledger (Luna §3, §5, §7b): `◌` before the state note; held reads `◌ needs you`; a replaced one `○ restarted`
  const rm = railMark(outsideNow(s.hsid));
  const replaced = !isLiveState(s.state) && linksOf(s.hsid).to !== null;
  // #gui-net-guard (Luna D9 §1a, §1c): `◌ restarting` while it restarts without network; `◌ needs you` while the
  // failed-restart card waits
  const ng = rm ? railNote(guardStateOf(s.hsid), isLiveState(s.state), guardCardOf(s.hsid) !== null) : null;
  const note = replaced ? { text: `○ ${RESTARTED_NOTE}`, tone: 'plain' as typeof n1.tone } : ng ? { text: ng.text.replace(/^◌ /, ''), tone: (ng.need ? 'need' : 'plain') as typeof n1.tone } : rm?.held && isLiveState(s.state) ? { text: HELD.railNote, tone: 'need' as typeof n1.tone } : n1;
  if (ng && rm) rm.title = ng.title;
  const vv = voiceStatusOf(status);
  const mic = vv.state !== 'off' && vv.hsid === s.hsid ? (vv.state === 'ambient' ? 'voice · ' : 'voice · talk · ') : '';
  return h(
    doc,
    'button',
    { class: `session-row sess state-${s.state}${isLiveState(s.state) ? ' live' : ' gone'}${focused === s.hsid ? ' active' : ''}${drooped.has(s.hsid) ? ' fx' : ''}${grp ? ` in-grp${grp.loop ? ' loop' : ''}` : ''}`, type: 'button', 'data-hsid': s.hsid, title: `${s.hsid}${s.backend ? ` · ${backendWord(s.backend)}` : ''}`},
    grp ? null : h(doc, 'span', { class: `swatch h${hue}` }),
    grp && !grp.loop ? rowNameEl(doc, sessionTitle(s), sessionFullTitle(s)) : h(doc, 'span', { class: 'sname' }, grp?.loop ? '↻ a loop' : sessionTitle(s)),
    grp ? rowMarksEl(doc, grp, !(rm && !replaced)) : null,
    // Mika 824 S17 (W§5): the ◌ is ink, never the need tone: it sits in its own span
    h(doc, 'span', { class: `snote tone-${removedText ? 'info' : note.tone}${grp && note.text === 'working' ? ' work' : ''}`, ...(removedText ? { title: removedText } : rm && !replaced ? { title: rm.title } : {}) }, ...(removedText !== undefined ? [removedText] : [mic, rm && !replaced ? h(doc, 'span', { class: 'rail-mark' }, MARK) : null, rm && !replaced && note.text ? ' ' : '', note.text])),
    rm && !replaced && removedText === undefined ? h(doc, 'span', { class: 'sr-only' }, rm.name) : null,
  ) as unknown as HTMLElement;
}
/** #gui-room: a session as core/room.ts groups it: what the store holds from kernel rows, and the row's title. */
function railSessionOf(s: RailRow): RailSession {
  return { hsid: s.hsid, title: sessionTitle(s), name: s.name ?? null, state: s.state, pending: s.pending, openedSeq: s.openedSeq, cwd: s.cwd ?? null, repo: s.repo && s.repo !== UNSCOPED ? s.repo : null, worktree: s.worktree ?? null, loop: s.loop === true, hidden: s.hidden, lastAt: s.lastAt ?? null };
}
/** #gui-room: fold or unfold a group; the choice is kept in the preference `groupsCollapsed` (location hashes). */
function toggleGroup(key: string): void {
  const g = railView?.groups.find((x) => x.key === key);
  if (!g || g.searching) return;
  groupsCollapsed = withHashes(groupsCollapsed, g.collapsed ? g.keys : [g.key], !g.collapsed);
  prefs.set({ groupsCollapsed });
  paintSessions();
}
/** #gui-room: pin or unpin a location (`pinnedLocations`). Unpinning an empty one leaves its undo line for 8 seconds. */
function togglePin(key: string): void {
  const g = railView?.groups.find((x) => x.key === key);
  if (!g || !g.canPin) return;
  const keys = pinKeysOf(g);
  pinnedLocations = g.pinned ? withHashes(pinnedLocations, unpinKeysOf(g), false) : withHashes(pinnedLocations, keys, true);
  prefs.set({ pinnedLocations });
  if (g.pinned && g.empty) {
    unpinUndo = { key: g.key, keys, name: g.name, folder: g.folder, repo: g.kind === 'repo' };
    if (unpinTimer) clearTimeout(unpinTimer);
    unpinTimer = setTimeout(() => {
      unpinTimer = null;
      unpinUndo = null;
      paintSessions();
    }, UNPIN_UNDO_MS);
    railFocus = `[data-gundo="${CSS.escape(g.key)}"]`;
    put($('toast-say'), `Unpinned ${g.name}. Undo is in the sidebar for 8 seconds.`);
  }
  paintSessions();
}
function undoUnpin(): void {
  const u = unpinUndo;
  if (!u) return;
  if (unpinTimer) clearTimeout(unpinTimer);
  unpinTimer = null;
  unpinUndo = null;
  pinnedLocations = withHashes(pinnedLocations, u.keys, true);
  prefs.set({ pinnedLocations });
  railFocus = `[data-gpin="${CSS.escape(u.key)}"]`;
  paintSessions();
}
/** #gui-room: one followed room.* or lease.* row. Applied in order; then status is read again, since a row has no label, status text or taint. */
function roomRow(r: Row): void {
  if (!isRoomRowKind(r.kind) || !roomState.applyRow(r, { kernelPrincipal: kernelPrincipalOf(session?.principal) })) return;
  paintSessions();
  if (roomStatusTimer) clearTimeout(roomStatusTimer);
  roomStatusTimer = setTimeout(() => {
    roomStatusTimer = null;
    void refreshStatus();
  }, 150);
}
function paintSessions(): void {
  // #gui-session-rename: a list rename holds the rail still (a repaint would drop the input); it repaints on settle
  if (renaming?.where === 'list') return void (sessionsDirty = true);
  const list = $('session-list');
  // #gui-session-hide: a repaint keeps keyboard focus on the same row or key (a kernel row repaints the rail)
  const had = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement : null;
  const keepFocus = had ? (['hsid', 'remove', 'unhide', 'grp', 'gpin', 'gadd', 'gfold', 'gundo', 'groom'].map((k) => (had.dataset[k] ? `[data-${k}="${CSS.escape(had.dataset[k]!)}"]` : null)).find(Boolean) ?? null) : null;
  // Mika B4: if the focused key's line goes, focus moves to the row after it (else the one before)
  const wrap = had?.closest('.srow');
  const nextRow = (wrap?.nextElementSibling?.querySelector('button[data-hsid]') ?? wrap?.previousElementSibling?.querySelector('button[data-hsid]')) as HTMLElement | null | undefined;
  // #gui-room: rows sit inside groups and lanes, so a row with no sibling falls back to the row after it in the rail
  const railRows = had?.dataset.hsid || wrap ? [...list.querySelectorAll<HTMLElement>('button[data-hsid]')] : [];
  const at = wrap ? railRows.indexOf(wrap.querySelector<HTMLElement>('button[data-hsid]') ?? had!) : -1;
  const nearRow = nextRow ?? (at >= 0 ? (railRows[at + 1] ?? railRows[at - 1]) : null);
  const nextSel = nearRow?.dataset.hsid ? `button[data-hsid="${CSS.escape(nearRow.dataset.hsid)}"]` : null;
  // a group key whose group goes (an undo line that ran out): the header of the group after it, else before it
  const grpOf = had && !wrap ? had.closest('.grp') : null;
  const nearGrp = (grpOf?.nextElementSibling?.querySelector('[data-grp], [data-gadd]') ?? grpOf?.previousElementSibling?.querySelector('[data-grp], [data-gadd]')) as HTMLElement | null | undefined;
  const grpSel = nearGrp ? (nearGrp.dataset.grp ? `[data-grp="${CSS.escape(nearGrp.dataset.grp)}"]` : `[data-gadd="${CSS.escape(nearGrp.dataset.gadd ?? '')}"]`) : null;
  railPainting = true; // clearing drops the focused key: its focusout must not repaint inside this paint
  const linesBefore = new Map([...list.querySelectorAll<HTMLElement>('.removed-line')].map((x) => [x.dataset.removed!, { title: x.dataset.title ?? '', kind: x.classList.contains('stopped') ? ('stopped' as const) : ('removed' as const) }]));
  clear(list);
  const q = ($('session-search') as HTMLInputElement).value.trim().toLowerCase();
  // #gui-session-hide: a removed session leaves the lists (search included) unless it still shows its undo line in
  // place; with "Show removed" on, removed rows list dimmed at the foot, each with Restore
  const all = store.groups({ includeHidden: true }).map((g) => ({ ...g, hue: groupHue(g.repo, g.sessions.filter((s) => !s.hidden)) }));
  const inPlace = (s: RailRow): boolean => !s.hidden || removedLines.showing(s.hsid);
  const groups = all.map((g) => ({ ...g, sessions: g.sessions.filter((s) => inPlace(s) && matchesSearch({ hsid: s.hsid }, g.repo, sessionTitle(s), q, false)) }));
  const held = (s: RailRow): boolean => s.hidden && undoInActive.has(s.hsid) && removedLines.showing(s.hsid);
  // Mika 824 S11: a session stopped by a failed restart stays in Active while its restart card waits
  // #gui-room: the Active sessions before the search (core/room.ts groups them by location and applies the search)
  const active = all.flatMap((g) => g.sessions.filter((s) => inPlace(s) && (held(s) || stoppedByGuard(s.hsid) || splitActivePast([s]).active.length > 0)));
  const past = groups.flatMap((g) => splitActivePast(g.sessions.filter((s) => !held(s) && !stoppedByGuard(s.hsid))).past.map((s) => ({ s, hue: g.hue }))).sort((a, b) => b.s.lastSeq - a.s.lastSeq);
  for (const h of [...undoInActive]) if (!stopThenHide.has(h) && !removedLines.showing(h)) undoInActive.delete(h);
  railSessions = active.map(railSessionOf);
  const view = buildRail({
    sessions: railSessions,
    rooms: roomState,
    collapsed: groupsCollapsed,
    pinned: pinnedLocations,
    known: [...store.sessions.values()].filter((s) => typeof s.cwd === 'string' && s.cwd).map((s) => ({ folder: s.cwd!, repo: s.repo && s.repo !== UNSCOPED ? s.repo : null })),
    remembered: roomsRemembered,
    query: q,
    matches: (s, name) => matchesSearch({ hsid: s.hsid }, `${name} ${s.repo ?? ''}`, s.title, q, false),
    unfolded: unfoldedIdle,
    focused,
    undo: unpinUndo,
  });
  railView = view;
  for (const g of view.groups) if (roomState.rooms.has(g.key)) roomsRemembered.set(g.key, { label: g.name, folder: g.folder });
  list.appendChild(h(doc, 'div', { class: 'sec-head' }, h(doc, 'span', null, 'Active'), h(doc, 'span', null, String(view.total))) as unknown as Node);
  const rowOf = new Map(active.map((s) => [s.hsid, s]));
  for (const g of view.groups) {
    const hue = groupHue(g.hueKey, []);
    list.appendChild(groupEl(doc, g, { hue, row: (r) => (rowOf.has(r.hsid) ? railRowEl(rowOf.get(r.hsid)!, hue, r) : null), launching: nsGroupKey === g.key && !$('new-session-dialog').hidden, roomKey: ROOM_LEAF_READY }) as unknown as Node);
  }
  if (view.groups.length === 0) list.appendChild(h(doc, 'p', { class: 'rail-none' }, q ? 'No session matches' : 'No sessions yet') as unknown as Node);
  list.appendChild(h(doc, 'button', { class: 'sec-head sec-toggle', type: 'button', 'data-past-toggle': '1', 'aria-expanded': String(pastOpen) }, h(doc, 'span', null, `${pastOpen ? '▾' : '▸'} Past`), h(doc, 'span', null, String(past.filter((x) => !x.s.hidden).length))) as unknown as Node);
  if (pastOpen) for (const { s, hue } of past) list.appendChild(railRowEl(s, hue));
  const removed = all.flatMap((g) => g.sessions.filter((s) => s.hidden && !removedLines.showing(s.hsid)).map((s) => ({ s, hue: g.hue, repo: g.repo }))).sort((a, b) => b.s.lastSeq - a.s.lastSeq);
  if (removed.length) {
    const tw = removedToggleWords(showRemoved, removed.length);
    list.appendChild(h(doc, 'button', { class: 'sec-head sec-toggle removed-toggle', type: 'button', 'data-removed-toggle': '1', 'aria-expanded': String(showRemoved) }, h(doc, 'span', null, tw.label), h(doc, 'span', null, tw.count)) as unknown as Node);
    if (showRemoved) for (const { s, hue, repo } of removed) if (matchesSearch(s, repo, sessionTitle(s), q, true)) list.appendChild(railRowEl(s, hue));
  } else showRemoved = false;
  if (!railFocus && keepFocus) {
    const k = list.querySelector<HTMLElement>(keepFocus);
    placingFocus = true;
    if (k) k.focus();
    else if (nextSel) list.querySelector<HTMLElement>(nextSel)?.focus();
    else if (grpSel) list.querySelector<HTMLElement>(grpSel)?.focus();
    placingFocus = false;
  }
  railPainting = false;
  // Mika B4: a line that ran out (not undone: the session is still removed) is said once, politely
  for (const [hsid, w] of linesBefore) if (!removedLines.showing(hsid) && store.isHidden(hsid)) put($('toast-say'), removedSay(w.title, w.kind));
  if (railFocus) {
    const k = list.querySelector<HTMLElement>(railFocus);
    if (k) {
      // Mika B4: focus the page places after a keyboard remove is not a hold (focus the person moves there is)
      placingFocus = true;
      k.focus();
      placingFocus = false;
      railFocus = null;
    }
  }
  // #gui-session-options: an open sheet survives the repaint (re-rendered, re-placed, its row's ⋯ pressed again)
  sessionSheet?.repaint();
  // #gui-room: a grouped row says how long it has been idle ("idle 12m"): while one shows, the rail paints again in a minute
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = railSessions.some((s) => s.state === 'idle' && !s.hidden) ? setTimeout(() => {
    idleTimer = null;
    paintSessions();
  }, 60_000) : null;
  // one timer: the next undo line to go repaints the rail
  if (removedTimer) clearTimeout(removedTimer);
  removedTimer = null;
  const due = removedLines.due();
  if (due !== null) removedTimer = setTimeout(() => {
    removedTimer = null;
    paintSessions();
  }, due + 20);
}

/* ── #gui-session-options: the session sheet (T-2026-11-29-005; core/session-options.ts, ui/session-options.ts) ── */
/** sessions stopped with the sheet's Stop: hsid → the seq of the open it was stopped in (a resume drops it) */
const stopping = new Map<string, number | null>();
function isStopping(hsid: string): boolean {
  const s = store.sessions.get(hsid);
  if (stopping.has(hsid) && (!s || !isLiveState(s.state) || (s.openSeq ?? null) !== stopping.get(hsid))) stopping.delete(hsid);
  return stopping.has(hsid) || stopThenHide.has(hsid);
}
let sessionSheet: SessionSheet | null = null;
/** What the sheet knows of a session, fresh on every paint (display only; the kernel decides every verb). */
function sheetModel(hsid: string): SheetSession | null {
  const s = store.sessions.get(hsid);
  if (!s) return null;
  const g = store.groups({ includeHidden: true }).find((x) => x.sessions.some((y) => y.hsid === hsid));
  const live = isLiveState(s.state);
  const last = dimSessions.store.lastDimOf(hsid);
  const listing = last ? dimSessions.store.list().find((l) => l.dim === last) : undefined;
  return {
    hsid, title: sessionTitle(s), fullTitle: sessionFullTitle(s), project: s.repo && s.repo !== UNSCOPED ? s.repo : 'unscoped', hue: groupHue(s.repo ?? UNSCOPED, (g?.sessions ?? [s]).filter((x) => !store.isHidden(x.hsid))),
    state: s.state, live, backend: s.backend, hidden: store.isHidden(hsid), orphanMaybeRunning: s.orphanMaybeRunning === true, stopping: live && isStopping(hsid),
    cwd: s.cwd ?? null, worktree: s.worktree ?? null, branch: s.branch ?? null, model: sessionModelOf(store.transcript(hsid))?.model ?? null, endpoint: s.endpoint ?? null, tier: s.tier?.tier ?? null,
    runMode: live ? (sessionModeOf(status, hsid)?.effective ?? null) : null, openedAt: s.openedAt ?? null, lastAt: s.lastAt ?? null, turns: s.turns ?? 0, usage: sessionUsageOf(status, hsid), taint: sessionTaintOf(status, hsid, store.transcript(hsid)),
    outside: sheetOutside(hsid, live), link: linkSheetLine(linksOf(hsid), nameOfHsid),
    boardTitle: listing?.title ?? null, tools: live && s.backend === 'local' && !!toolsSessionOf(hsid),
  };
}
/** The sheet's verbs, on the person's own press or key (G-GUI-04: a request needs a trusted event). */
function sessionSheetAct(id: ActionId, hsid: string, e: Event): void {
  const trusted = e.isTrusted;
  if (!trusted) return;
  if (id === 'open-chat') {
    sessionSheet?.close(false);
    focus(hsid);
    return void $('composer-text').focus();
  }
  if (id === 'open-board') {
    sessionSheet?.close(false);
    if (focused !== hsid) focus(hsid);
    return boardDock.menu(e);
  }
  if (id === 'tools') {
    sessionSheet?.close(false);
    if (focused !== hsid) focus(hsid);
    return openTools(trusted, $('session-list').querySelector<HTMLElement>(`.srow-opt[data-opt="${CSS.escape(hsid)}"]`));
  }
  if (id === 'rename') {
    sessionSheet?.close(false);
    return startRename(hsid, 'list', trusted);
  }
  if (id === 'restore') {
    sessionSheet?.close(false);
    return void restoreSession(hsid, trusted);
  }
  if (id === 'stop') return void stopFromSheet(hsid);
  if (id === 'outside-show') return showWhatCameIn(hsid, 0);
  if (id === 'outside-rewind' || id === 'outside-checkpoint') return void resetChoice(hsid, id === 'outside-rewind' ? 'rewind' : 'checkpoint', e);
  if (id === 'remove' || id === 'stop-remove') {
    // no confirm: the sheet closes into the row's undo line, focus on its Undo / Show again key
    sessionSheet?.close(false);
    return void removeSession(hsid, trusted, true);
  }
}
/** Stop: the sheet stays open; the head reads "stopping" and "Stopping…" holds Stop's slot until the session ends. */
async function stopFromSheet(hsid: string): Promise<void> {
  const s = store.sessions.get(hsid);
  if (!s || !isLiveState(s.state) || isStopping(hsid)) return;
  if (!client) return notice('not connected: the session was not stopped', 'fail', { source: 'hide' });
  stopping.set(hsid, s.openSeq ?? null);
  paintSessions();
  try {
    await client.call('session.stop', { hsid });
  } catch (err) {
    stopping.delete(hsid);
    paintSessions();
    notice(err instanceof RpcError ? refusalText(err.refusal) : 'the session was not stopped', 'fail', { source: 'hide' });
  }
}

/* ── #gui-session-hide: remove a session from the sidebar (one press, no confirm; core/hide.ts) ── */
/** Send request.session.hide (a trusted gesture only); the row's line changes once the kernel answers. */
async function sendHide(hsid: string, hidden: boolean, trusted: boolean): Promise<boolean> {
  if (!trusted) return false;
  if (!client) {
    notice('not connected: nothing was changed', 'fail', { source: 'hide' });
    return false;
  }
  try {
    await client.call('log.append', hideRequest(hsid, hidden));
    notice(null, 'info', { source: 'hide' });
    return true;
  } catch (err) {
    notice(err instanceof RpcError ? refusalText(err.refusal) : 'the sidebar was not changed', 'fail', { source: 'hide' });
    return false;
  }
}
/** One press: an ended row hides at once (then "Removed · Undo"); a live row is "Stop and remove". */
async function removeSession(hsid: string | null, trusted: boolean, refocus: boolean): Promise<void> {
  const s = hsid ? store.sessions.get(hsid) : undefined;
  if (!trusted || !s || stopThenHide.has(s.hsid)) return;
  const plan = planRemove({ state: s.state, hidden: store.isHidden(s.hsid) }, isLiveState);
  if (plan.kind === 'none') return;
  if (plan.kind === 'stop-then-hide') {
    if (!client) return notice('not connected: nothing was changed', 'fail', { source: 'hide' });
    const already = stopping.has(s.hsid) && isStopping(s.hsid); // the sheet's Stop is in flight: follow it through
    stopThenHide.add(s.hsid, s.openSeq ?? null);
    undoInActive.add(s.hsid);
    paintSessions();
    if (already) return finishStopThenHide();
    try {
      await client.call('session.stop', { hsid: s.hsid });
    } catch (err) {
      stopThenHide.cancel(s.hsid);
      undoInActive.delete(s.hsid);
      paintSessions();
      return notice(err instanceof RpcError ? refusalText(err.refusal) : 'the session was not stopped', 'fail', { source: 'hide' });
    }
    return finishStopThenHide();
  }
  removedLines.mark(s.hsid);
  if (await sendHide(s.hsid, true, trusted)) {
    if (refocus) railFocus = `[data-removed="${CSS.escape(s.hsid)}"] [data-unhide]`;
    paintSessions();
    if (s.hsid === focused) paintTranscript(true);
  } else {
    removedLines.clear(s.hsid);
    paintSessions();
  }
}
/** A session stopped by "Stop and remove" ended: hide it now (the kernel checks again that it is not live). */
function finishStopThenHide(): void {
  for (const hsid of stopThenHide.ended((x) => store.sessions.get(x)?.state, isLiveState, (x) => store.sessions.get(x)?.openSeq ?? null)) {
    removedLines.mark(hsid, 'stopped'); // Mika B3: "Stopped and removed · <title> [Show again]"
    void sendHide(hsid, true, true).then((ok) => {
      if (!ok) removedLines.clear(hsid);
      paintSessions();
    });
  }
}
async function restoreSession(hsid: string, trusted: boolean, refocus = true): Promise<void> {
  if (await sendHide(hsid, false, trusted)) {
    removedLines.clear(hsid);
    if (refocus) railFocus = `button[data-hsid="${CSS.escape(hsid)}"]`;
    paintSessions();
    paintChatHead();
    if (hsid === focused) paintTranscript(true); // the transcript's Restore key goes with the state
  }
}

/* ── #gui-session-rename: inline rename (header, session list, palette) ── */
let renaming: { hsid: string; where: 'head' | 'list'; binding: RenameBinding } | null = null;
let sessionsDirty = false;
/** Open the inline name input for a session (a trusted gesture only). Enter / blur save, Esc cancels (core/rename.ts). */
function startRename(hsid: string | null, where: 'head' | 'list', trusted: boolean): void {
  const s = hsid ? store.sessions.get(hsid) : undefined;
  if (!trusted || !s || renaming) return;
  let input: HTMLInputElement;
  if (where === 'head') {
    input = $<HTMLInputElement>('rename-input');
    $('transcript-title').hidden = true;
    $('rename-btn').hidden = true;
    input.hidden = false;
  } else {
    const row = $('session-list').querySelector(`[data-hsid="${CSS.escape(s.hsid)}"]`);
    if (!row) return;
    // (Aegis P-1) the render allowlist refuses `spellcheck` and `autocomplete`, which threw here so the list rename never
    // opened: they are set as properties after
    input = h(doc, 'input', { class: 'field rename-input', type: 'text', 'aria-label': `Rename session ${sessionTitle(s)}`, maxlength: '160' }) as unknown as HTMLInputElement;
    input.spellcheck = false;
    input.autocomplete = 'off';
    const swatch = row.querySelector('.swatch')?.cloneNode(true) ?? null;
    row.replaceWith(h(doc, 'div', { class: `${row.className} renaming`, 'data-renaming': s.hsid }, swatch as never, input as never) as unknown as Node);
  }
  input.value = s.name ?? '';
  input.placeholder = derivedTitle(s);
  const current = s.name ?? null;
  const done = (): void => {
    renaming = null;
    if (where === 'head') {
      input.hidden = true;
      $('transcript-title').hidden = false;
    }
    const dirty = sessionsDirty || where === 'list'; // the list input row is replaced by a fresh paint
    sessionsDirty = false;
    if (dirty) paintSessions();
    paintChatHead();
  };
  const binding = bindInlineRename(input, {
    onSave: (v) => {
      done();
      void saveRename(s.hsid, current, v);
    },
    onCancel: done,
  });
  renaming = { hsid: s.hsid, where, binding };
  input.focus();
  input.select();
}
/** Send the rename (the kernel normalises again; the name shows once its session.renamed row arrives). */
async function saveRename(hsid: string, current: string | null, typed: string): Promise<void> {
  const plan = planRename(current, typed);
  if (plan.kind === 'none') return;
  if (plan.kind === 'refuse') return notice(plan.note, 'fail', { source: 'rename' });
  if (!client) return notice('not connected: the name was not changed', 'fail', { source: 'rename' });
  try {
    await client.call('log.append', renameRequest(hsid, plan.name));
    notice(null, 'info', { source: 'rename' });
  } catch (err) {
    notice(err instanceof RpcError ? refusalText(err.refusal) : 'the name was not changed', 'fail', { source: 'rename' });
  }
}

/* ── decision stack ─────────────────────────────────────────────── */
const PILE_MAX = 6;
const RELAYOUT_GUARD_MS = 300;
let stackLaidOutAt = -Infinity;
/**
 * #gui-connected-apps: a pairing card lands on top of the stack and moves every card under it (and moves them back when
 * it goes). A press already under way holds that change until it is over, and no card in the stack takes a press that
 * began before the cards had been still for the pairing card's own wait (CARD_ARM_MS).
 */
let stackPairs = '';
let stackMovedAt = -Infinity;
let stackDown = false;
let stackDownAt = -Infinity;
let stackOwed: Set<string> | null = null;
/** When the press behind this click began: its pointer going down, or now for a key. */
const pressBegan = (e: Event): number => ((e as MouseEvent).detail > 0 ? stackDownAt : performance.now());
function watchStackPress(): void {
  document.addEventListener('pointerdown', (e) => {
    stackDownAt = performance.now();
    stackDown = e.isPrimary && e.button === 0 && !e.ctrlKey && !!(e.target as HTMLElement).closest?.('#stack');
  }, true);
  const lift = (): void => {
    if (!stackDown) return;
    // after the click this release makes
    setTimeout(() => {
      stackDown = false;
      const owed = stackOwed;
      stackOwed = null;
      if (owed) void paintStack(owed);
    }, 0);
  };
  for (const t of ['pointerup', 'pointercancel', 'contextmenu']) document.addEventListener(t, lift, true);
  window.addEventListener('blur', lift);
}
let pileOpen = false;
/** S3: a card's project line: its repo basename in the ONE project hue (the rail's group hue for that repo). */
function projectOfCard(c: { repo: string | null; hsid: string | null }): { name: string; hue: number } | null {
  const repo = c.repo ?? (c.hsid ? (store.sessions.get(c.hsid)?.repo ?? null) : null);
  if (!repo) return null;
  const g = store.groups().find((x) => x.repo === repo);
  return { name: repo.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || repo, hue: groupHue(repo, g?.sessions ?? []) };
}
/**
 * S4 motion: a card the human approved (the kernel accepted it; never on a refusal) stamps the decision it took
 * (stampWord), then 550 ms later fades out (opacity only, --t-fade; founder 2026-10-23: "get rid of the whole card tilt
 * and spin aspect and can go with a simple and tasteful fade out"), and on that fade's animationend the pile closes up
 * over its height (--reflow) and it is removed. While it leaves it is kept out of fresh paints (no duplicate) and
 * re-inserted at its place. Reduced motion (in-app or the OS): removed at once, nothing waits on an animation that
 * never runs. A 1.5 s fallback removes it even if animationend or transitionend never fires (a hidden tab).
 */
const departing = new Map<string, Array<{ el: HTMLElement; parent: HTMLElement; index: number }>>();
function motionReduced(): boolean {
  return document.documentElement.dataset.motion === 'reduced' || motionQ.matches;
}
function settleDeparture(cardId: string): void {
  const d = departing.get(cardId);
  if (!d) return;
  departing.delete(cardId);
  if (d.some((x) => x.el.classList.contains('kind-app-pair'))) stackMovedAt = performance.now();
  for (const x of d) x.el.remove();
  apps.settled(); // #gui-connected-apps: Settings held its paint for the accepted card
  void paintStack();
}
/** The fade is done: close the space the card held (its measured height to 0), then remove it. */
function closeUp(cardId: string, el: HTMLElement): void {
  if (el.classList.contains('closing')) return;
  el.style.height = `${el.offsetHeight}px`;
  void el.offsetHeight; // the measured height is the transition's start
  el.classList.add('closing');
  el.style.height = '0px';
  if (el.classList.contains('kind-app-pair')) stackMovedAt = performance.now();
  el.addEventListener('transitionend', (e) => {
    if ((e as TransitionEvent).propertyName === 'height') settleDeparture(cardId);
  });
}
function fadeOff(cardId: string, decision: string): void {
  const els = [...document.querySelectorAll<HTMLElement>(`.card[data-card-id="${CSS.escape(cardId)}"]`)];
  if (!els.length || motionReduced()) return;
  departing.set(cardId, els.map((el) => ({ el, parent: el.parentElement as HTMLElement, index: Array.prototype.indexOf.call(el.parentElement?.children ?? [], el) })));
  for (const el of els) {
    // Aegis S4 low (2): a leaving card takes no keyboard: drop focus out of it and make it inert
    if (el.contains(document.activeElement)) (document.activeElement as HTMLElement | null)?.blur();
    el.inert = true;
    el.classList.add('leaving');
    const st = el.querySelector('.stamp');
    if (st) {
      st.textContent = stampWord(decision); // Aegis S4 low (1): the decision the kernel accepted
      // #gui-net-guard (Luna D9 §5): the failed-restart card's stamps (REWOUND, RESTARTING, RESUMED, LEFT STOPPED)
      if (el.classList.contains('kind-netguard-resume') && RESUME_CARD.stamp[decision]) st.textContent = RESUME_CARD.stamp[decision]!;
      if (el.classList.contains('kind-app-pair')) st.textContent = 'CONNECTED'; // #gui-connected-apps
      st.classList.add('on');
    }
  }
  setTimeout(() => {
    for (const el of els) {
      el.classList.add('out');
      el.addEventListener('animationend', (e) => {
        if ((e as AnimationEvent).animationName === 'card-fade') closeUp(cardId, el);
      });
    }
  }, 550);
  setTimeout(() => settleDeparture(cardId), 1500);
}
/** S4 droop: a session that flips to failed in this page's view droops once (never a shake). */
const lastState = new Map<string, string>();
const drooped = new Set<string>();

/**
 * design-system card.body-scroll (Mika 2026-10-23): a card body is a tab stop, and shows its "more below" cue, only
 * while it overflows its cap: measured after mount and on every box change (a resize, a details opening) and scroll.
 * paintStack rebuilds every card, so it disconnects the observer before it clears the stack (no detached bodies kept).
 */
const markBodyOf = (b: HTMLElement): void => {
  const cue = b.nextElementSibling;
  // a fence of a Run with network body whose end is under what is in view (offsets, so a card's tilt changes nothing)
  const below = (cls: string): boolean => {
    const f = b.querySelector<HTMLElement>(`:scope > .${cls}`);
    if (!f) return false;
    const top = f.offsetParent === b ? 0 : b.offsetTop + b.clientTop;
    return f.offsetTop + f.offsetHeight - top > b.scrollTop + b.clientHeight + 2;
  };
  markCardBody(b as unknown as ScrollBodyEl, cue && cue.classList.contains('card-more') ? (cue as HTMLElement) : null, { names: below(NR_FENCE.names), folder: below(NR_FENCE.folder) });
};
const bodyWatch = typeof ResizeObserver === 'function' ? new ResizeObserver((es) => es.forEach((e) => markBodyOf(e.target as HTMLElement))) : null;
function watchCardBody(card: HTMLElement): void {
  const b = card.querySelector<HTMLElement>('.card-body');
  if (!b) return;
  b.addEventListener('scroll', () => markBodyOf(b), { passive: true });
  bodyWatch?.observe(b);
}

async function paintStack(arrived: Set<string> = new Set()): Promise<void> {
  const focusRepo = focused ? (store.sessions.get(focused)?.repo ?? null) : null;
  // TD-2026-10-24-447: with loops off in this build a loop-trust / loop-choice card still held from an 8.0.0 install is not shown
  const cards = (stackScoped && focused ? store.stack(focusRepo) : store.stack()).filter((c) => !departing.has(c.cardId));
  cards.sort((a, b) => Number(b.kind === 'app-pair') - Number(a.kind === 'app-pair')); // #gui-connected-apps: it is timed, so it comes first
  // fidelity 2: the comp's head ("Stack" · "4 · hover to fan"); the scope is a small filter key (named when it filters)
  const scoped = stackScoped && !!focused;
  put($('stack-scope'), scoped ? 'this project ▾' : '▾');
  $('stack-scope').title = scoped ? 'Showing this session\'s project only (click: all projects)' : 'Showing all projects (click: only this session\'s project)';
  $('stack-scope').setAttribute('aria-pressed', String(scoped));
  put($('inbox'), `${store.visibleCardCount()}`);
  // #gui-connected-apps: the pairing card shows in Settings too, whatever the stack's filter: it is always checked
  const unscoped = store.stack().filter((c) => c.kind === 'app-pair' && !departing.has(c.cardId) && !cards.some((x) => x.cardId === c.cardId));
  apps.cardChanged();
  for (const c of [...cards, ...unscoped]) {
    const k = verifiedKey(c.cardId, String(c.card.contentHash ?? ''));
    if (!verified.has(k) && verifyKey && session) {
      verified.set(k, []);
      checking.add(k);
      verified.set(k, await verifiedDecisions(crypto.subtle, verifyKey, session.hello.serverKeyId, { cardId: c.cardId, contentHash: String(c.card.contentHash ?? ''), actions: Array.isArray(c.card.actions) ? c.card.actions : [] }));
      checking.delete(k);
      if (c.kind === 'app-pair') settings.repaint(); // its accept key shows once the kernel's signature checked out
    }
  }
  const pairs = cards.filter((c) => c.kind === 'app-pair').map((c) => c.cardId).join(' ');
  if (pairs !== stackPairs) {
    if (stackDown) return void (stackOwed = new Set([...(stackOwed ?? []), ...arrived]));
    stackPairs = pairs;
    stackMovedAt = performance.now();
  }
  const mk = (c: (typeof cards)[number], zone: 'pile' | 'pinned'): HTMLElement => {
    // #gui-connected-apps: the pairing card has one face, here and in Settings
    const pair = c.kind === 'app-pair' ? apps.pairCard() : null;
    if (pair?.cardId === c.cardId) {
      const el = pairCardEl(doc, pair) as unknown as HTMLElement;
      if (arrived.has(`card-in:${c.cardId}`)) {
        el.classList.add('arriving');
        el.addEventListener('animationend', () => el.classList.remove('arriving'), { once: true });
      }
      return el;
    }
    const el = renderCard(
      { doc },
      {
        cardId: c.cardId,
        kind: c.kind,
        requestedBy: String(c.card.requestedBy ?? '?'),
        hsid: c.hsid,
        repo: c.repo,
        state: String(c.card.state ?? '?'),
        contentHash: String(c.card.contentHash ?? ''),
        flags: cardFlags(c.card, c.flags),
        decisions: verified.get(verifiedKey(c.cardId, String(c.card.contentHash ?? ''))) ?? [],
        decidable: isCardDecidable(c.card as never),
        ask: c.kind === 'ask-user' ? askDetailOf(c.card) : null,
        askPicks: c.kind === 'ask-user' ? (askPicks.get(c.cardId) ?? null) : null, // #gui-ask-card: the page's picks survive a repaint
        prefixOptions: c.kind === 'permission' ? prefixOptionsOf(c.card) : null,
        editScopes: c.kind === 'permission' ? editScopesOf(c.card) : null, // TD-2026-10-23-939 follow-up: scoped edit always
        gitVerb: c.kind === 'permission' ? gitVerbOf(c.card) : null, // #git-verbs: push/create facts + the remote's Always
        workCheck: c.kind === 'permission' ? workCheckOf(c.card) : null, // Mika M3: the contained-check / Resume card's face
        alwaysOpen: alwaysOpen.has(`${zone}|${c.cardId}`), // Mika 2026-10-23: the "Always ▾" fold survives a repaint
        project: projectOfCard(c),
        raisedAt: c.raisedAt ?? null,
        now: Date.now(),
        voice: cardVoiceOf(c.card),
        composedTitle: permissionTitleOf(c.card, c.tool, c.toolInput),
        brokered: isBrokeredCard(c.card.block, c.tool), // C5'a3: no plain always key on a brokered MCP card
        toolScope: c.kind === 'permission' ? toolScopesOf(c.card) : null, // C5'b: the scoped Always, only from a verified tool-scope node
        outsideText: c.kind === 'outside-text' && c.hsid ? outsideTextView(c.hsid, c.cardId, c.card) : null, // #gui-outside-ledger (Luna §2)
        sessionReset: c.kind === 'session-reset' && c.hsid ? shortCard(nameOfHsid(c.hsid), resetPhaseOf(c.card)) : null, // #gui-checkpoint-review
        netGuardResume: c.kind === 'netguard-resume' && c.hsid ? netGuardResumeView(c.hsid, c.cardId, c.card) : null, // #gui-net-guard (Luna D9 §5)
        netRun: c.kind === 'permission' ? netRunFaceOf(c.card, (cwd) => relCwdOf(c.hsid, cwd)) : null, // Luna D9 §3; Mika S16: contentHash-verified
        refusedLine: c.hsid ? refusedLineFor(c.hsid, c.raisedAt ?? null) : null, // Luna D9 §11
        localNs: localNsOf(session?.principal),
        appWindow: swin ? swin.mark : null, // #session-window: an app-opened small window draws no approving key here
        // #gui-loops: the kernel's authorship basis (status.loops authoredBy agent-key-claim), never guessed from a name
        loopClaimedBy: c.kind.startsWith('loop-') ? loopClaimOf(c.card) : null,
        // Aegis C1e: what a root-class decision signs, verified against contentHash (null ⇒ no root key)
        rootRows: rootRowsOf(c.card, { local: localCurrentOf(localStatusOf(status)) }),
        // Q2: status.helper.batch 'unavailable (helper <1.8.0)' ⇒ a one-line notice on root cards
        batchUnavailable: typeof (status?.helper as { batch?: unknown } | undefined)?.batch === 'string' && String((status!.helper as { batch: string }).batch).startsWith('unavailable'),
      },
      c.card.block,
    ) as unknown as HTMLElement;
    if (c.kind === 'loop-trust' || c.kind === 'loop-choice') decorateLoopCard(el, c.kind, c.card, c.cardId);
    watchCardBody(el);
    // #session-window (M3): a card built while the small window is held draws its approving keys held from the start
    if (swin && !swin.live()) for (const k of el.querySelectorAll<HTMLElement>('[data-decision], [data-always-fold]')) markHeld(k, true);
    const r = refusals.get(c.cardId);
    if (r) el.appendChild(h(doc, 'p', { class: 'refusal' }, refusalText(r)) as unknown as Node);
    if (arrived.has(`card-in:${c.cardId}`)) {
      el.classList.add('arriving');
      // TD-2026-10-19-063: a claim-mismatch card arrives with Deny focused (a keypress never lands on allow)
      queueMicrotask(() => (el.querySelector('[data-default]') as HTMLElement | null)?.focus());
      // S4 droop: a failed-session card droops once as it lands (it keeps the chained animation; nothing restarts)
      if (el.classList.contains('failed')) el.classList.add('fx');
      else el.addEventListener('animationend', () => el.classList.remove('arriving'), { once: true });
    }
    return el;
  };
  const pile = $('stack');
  const refocus = alwaysFocusOf() ?? askFocusOf() ?? pairFocusOf() ?? landFocusOf(); // a repaint keeps focus on an Always fold or choice (Mika 2026-10-23), or in a question card, or on the card Open in Gnomon landed on
  for (const id of [...askPicks.keys()]) if (!store.cards.has(id)) askPicks.delete(id); // #gui-ask-card: picks go with their card
  bodyWatch?.disconnect(); // every card is rebuilt below (card.body-scroll)
  clear(pile);
  stackLaidOutAt = performance.now();
  // S3: a paper pile; more than PILE_MAX cards ⇒ the first PILE_MAX piled plus "+n more" (it opens the fanned pile)
  const shown = pileOpen ? cards : cards.slice(0, PILE_MAX);
  for (const c of shown) pile.appendChild(mk(c, 'pile'));
  pile.classList.toggle('open', pileOpen);
  // Aegis C1e: a root decision whose logged rowsDigest is not the digest of the rows its card showed: flagged red
  for (const m of store.rootMismatches) pile.appendChild(h(doc, 'p', { class: 'refusal root-digest-mismatch', role: 'alert' }, `The ${m.decision} of ${m.cardId} was logged with rows the card did not show (rowsDigest ${m.logged ?? 'missing'} ≠ shown ${m.shown}). Check gnomon verify.`) as unknown as Node);
  if (cards.length > PILE_MAX && !pileOpen) pile.appendChild(h(doc, 'button', { class: 'key quiet pile-more', type: 'button', 'data-pile-more': '1' }, `+${cards.length - PILE_MAX} more`) as unknown as Node);
  // #gui-loops (the stack-of-alerts zone change): decision cards first, then loop alerts, then the trust slip at the foot
  const lm = loopsOf(status);
  for (const a of loopAlerts(lm, loopDismissed)) pile.appendChild(alertEl(document, a, a.repo ? hueOfRepo(a.repo) : 0));
  const slip = trustSlip(lm, new Set([...store.cards.values()].filter((c) => c.kind === 'loop-trust').map((c) => cardLoopOf(c.card, store.loopCards)?.loopId).filter((x): x is string => !!x)));
  if (slip) pile.appendChild(loopSlipEl(document, slip));
  stackLoopSig = loopStackSig();
  put($('stack-hint'), cards.length > 1 ? ' · hover to fan' : '');
  const pinned = $('pinned');
  clear(pinned);
  const mine = focused ? store.stack(focusRepo).filter((c) => c.hsid === focused) : [];
  // S2.6: the pinned cards carry their label (only when there are any)
  if (mine.length) pinned.appendChild(h(doc, 'span', { class: 'lbl' }, pendingLabelOf(mine.length, swin !== null)) as unknown as Node); // F12: the count is the small window's
  // S4: a pinned card settles at one of four preset tilts (classes, never inline style), picked by its cardId
  for (const c of mine) {
    const el = mk(c, 'pinned');
    let x = 0;
    for (const ch of c.cardId) x = (x + ch.charCodeAt(0)) % 997; // a tilt pick, not a hue: hues come from projectHue
    el.classList.add(['r-a', 'r-b', 'r-c', 'r-d'][x % 4]!);
    pinned.appendChild(el);
  }
  swin?.paint();
  paintArmed(); // a: an app-raised main window holds its approving keys until the wait ends
  // S4: cards still fading off go back where they were (the fresh paint never shows them twice)
  for (const d of departing.values())
    for (const x of d)
      if (!x.el.isConnected && (x.parent === pile || x.parent === pinned)) x.parent.insertBefore(x.el, x.parent.children[x.index] ?? null);
  if (refocus) refocus();
  paintUpdateBanner();
  checkCardWait();
}

/* ── #gui-loops (gnomon-loops.md §6; Atelier 2026-10-22-gnomon-loops-ui) ───────────── */
const loopDismissed = new Set<string>();
let stackLoopSig = '';
const hueOfRepo = (repo: string): number => groupHue(repo, store.groups().find((g) => g.repo === repo)?.sessions ?? []);
/** what the stack's loop pieces depend on (a status refresh repaints the stack only when this changes) */
function loopStackSig(): string {
  const lm = loopsOf(status);
  return JSON.stringify([loopAlerts(lm, loopDismissed).map((a) => a.id), trustSlip(lm, new Set())?.lines.map((l) => l.key) ?? []]);
}
/** The kernel's text lines of a card block (the loop-trust card's listing and diff). */
function blockLines(block: unknown): string[] {
  const out: string[] = [];
  const walk = (b: unknown): void => {
    if (!b || typeof b !== 'object') return;
    const o = b as { type?: unknown; text?: unknown; children?: unknown };
    if (o.type === 'Text' && typeof o.text === 'string') out.push(...textNodeLines(o.text));
    if (Array.isArray(o.children)) o.children.forEach(walk);
  };
  walk(block);
  return out;
}
/**
 * A loop card in the stack (design-system card variants loop-trust, loop-choice): loop-trust is short in the pile,
 * with Read (it unfolds the same card over the centre, where Trust waits after the whole definition) and Don't trust;
 * loop-choice carries the kernel line naming the loop and its run path, then Continue and Stop.
 */
/** The agent a loop card's loop is claimed by (the kernel's agent-key-claim basis), or null. */
function loopClaimOf(card: Record<string, unknown>): string | null {
  const cl = cardLoopOf(card, store.loopCards);
  const x = cl ? loopsOf(status)?.loops.find((y) => y.loopId === cl.loopId && (!cl.repoKey || y.repoKey === cl.repoKey)) : undefined;
  return x?.claimed && x.shape ? x.shape.authoredBy : null;
}
function decorateLoopCard(el: HTMLElement, kind: string, card: Record<string, unknown>, cardId: string): void {
  const cl = cardLoopOf({ ...card, cardId }, store.loopCards);
  const m = loopsOf(status);
  const keys = el.querySelector('.card-keys');
  // the title is a sentence (never the kind word); the kernel's own first line stays, as the kernel line under it
  const title = el.querySelector<HTMLElement>('.card-title');
  const sentence = loopCardTitle(kind, cl, m);
  if (title && sentence && sentence !== cl?.kernelLine) {
    title.textContent = sentence;
    title.title = sentence;
    if (cl?.kernelLine) title.after(h(doc, 'span', { class: 'k-line kernel-owned' }, cl.kernelLine) as unknown as Node);
  }
  if (kind === 'loop-trust') {
    const allow = el.querySelector<HTMLElement>('[data-decision="allow"]');
    if (allow) allow.hidden = true;
    const deny = el.querySelector<HTMLElement>('[data-decision="deny"]');
    if (deny) deny.textContent = "Don't trust";
    keys?.insertBefore(h(doc, 'button', { class: 'key pri', type: 'button', 'data-loop-read': cardId, title: 'Read the whole definition; Trust is at its foot' }, 'Read') as unknown as Node, keys.firstChild);
    return;
  }
  for (const b of el.querySelectorAll<HTMLElement>('[data-decision]')) b.textContent = b.dataset.decision === 'continue' ? 'Continue' : b.dataset.decision === 'stop' ? 'Stop' : b.textContent;
  const path = choicePath(cl, m);
  if (path) (el.querySelector('.k-line') ?? title)?.after(h(doc, 'p', { class: 'path' }, path) as unknown as Node);
}
function paintLoopsWord(): void {
  const w = loopsWord(loopsOf(status));
  const b = $('loops-word');
  b.hidden = !w.shown || link.state !== 'connected';
  put($('loops-word-text'), w.text);
  put($('loops-word-narrow'), w.narrow);
  b.title = w.title;
  b.setAttribute('aria-label', w.text);
}
async function loopRequest(req: { kind: string; payload: Record<string, unknown> }, trusted: boolean, done: string, onRefused?: (r: ShownRefusal) => void): Promise<boolean> {
  if (!trusted) return false; // Aegis L2: a request needs the human's own press
  if (!client) {
    notice('not connected: nothing was sent', 'fail', { source: 'loops' });
    return false;
  }
  try {
    await client.call('log.append', req);
    notice(done, 'info', { source: 'loops' });
    return true;
  } catch (err) {
    notice(err instanceof RpcError ? refusalText(err.refusal) : 'the loop request was not sent', 'fail', { source: 'loops' });
    if (err instanceof RpcError) onRefused?.(err.refusal);
    return false;
  } finally {
    await refreshStatus();
  }
}
async function pauseAllLoops(trusted: boolean): Promise<void> {
  if (loopsOff(loopsOf(status))) return; // TD-2026-10-24-447: nothing to pause in this build
  const before = loopsOf(status)?.running ?? 0;
  const n = (loopsOf(status)?.loops ?? []).filter((x) => x.state !== 'waiting-trust' && x.state !== 'invalid').length;
  if (await loopRequest(PAUSE_ALL_REQUEST, trusted, '')) {
    notice(null, 'info', { source: 'loops' });
    toasts().show(pauseAllText(before ? n : 0).replace(/^paused \d+ loops?/, `paused ${n === 1 ? '1 loop' : `${n} loops`}`), { tag: '↻ loops' });
  }
}
let loopRefresh: ReturnType<typeof setTimeout> | null = null;
/** A live loop row: done toasts (goal, landed, a notify toast), and a status re-read for the view, the word and the stack. */
function loopRow(r: Row): void {
  if (!r.kind.startsWith('loop.')) return;
  const t = loopRowToast(r, loopsOf(status));
  if (t)
    toasts().show(t.text, {
      tag: t.tag,
      ...(t.key ? { key: { label: 'Open run', onPress: () => loopsView.open({ key: t.key!, ...(t.runId ? { runId: t.runId } : {}) }) } } : {}),
    });
  if (loopRefresh) return;
  loopRefresh = setTimeout(() => {
    loopRefresh = null;
    void refreshStatus();
  }, 250);
}

/* ── self-update (TD-2026-10-19-063, core/restart.ts) ───────────── */
/**
 * #gui-toast (board gnomon-notices): update available is a persistent toast with "Restart now", which focuses the
 * upgrade card (the restart is the card's accept, with Touch ID; a toast never decides). It stays until the card is
 * decided; closing it hides it for that card only.
 */
let updateToast: { cardId: string; text: string; handle: ToastHandle } | null = null;
let updateClosedFor: string | null = null;
function paintUpdateBanner(): void {
  const b = upgradeBannerOf([...store.cards.values()].map((c) => ({ cardId: c.cardId, kind: c.kind, card: c.card as Record<string, unknown> })));
  if (updateToast && (!b || b.cardId !== updateToast.cardId || b.text !== updateToast.text || !updateToast.handle.present)) {
    updateToast.handle.dismiss();
    updateToast = null;
  }
  if (!b || updateToast || updateClosedFor === b.cardId) return;
  const cardId = b.cardId;
  const handle = toasts().show(b.text, {
    kind: 'info',
    persistent: true,
    key: { label: 'Restart now', title: 'Focus the upgrade card (the restart is its accept, with Touch ID)', onPress: () => focusCard(cardId, 'upgrade card') },
    onClose: () => (updateClosedFor = cardId),
  });
  updateToast = { cardId, text: b.text, handle };
}

/** The socket closed after this page accepted the upgrade: wait for the successor, then load its bundle. */
async function awaitRestart(): Promise<void> {
  setLink('restarting');
  notice('Gnomon is restarting with the new version…', 'info', { held: true }); // held until the page reloads
  if (!(await waitForOrigin((u) => fetch(u, { cache: 'no-store' }), location.origin))) {
    clearRestarting(sessionStorage);
    return showReconnect(RESTART_GUIDANCE);
  }
  // Aegis H (defence in depth): before the token goes anywhere, the kernel at this address must sign a fresh nonce
  // with the key the old kernel delivered; otherwise the marker (and its token) is dropped
  const key = peekResumeKey(sessionStorage);
  if (key) {
    const endpointPath = `ws://${location.host}/rpc`;
    let ok = false;
    try {
      ok = await new GnomonClient(await webSocketTransport(endpointPath)).probeKey({ surface: SURFACE, endpointPath, verifyKey: key, subtle: globalThis.crypto?.subtle });
    } catch {
      ok = false;
    }
    if (!ok) {
      clearRestarting(sessionStorage);
      return showReconnect(RESTART_KEY_REFUSED);
    }
  }
  location.reload();
}

/* ── #gui-ask-card: the question card (design-system question-card) ── */
/** The page's picks per ask-user card (both zones show the same picks; dropped when the card leaves). */
const askPicks = new Map<string, AskPicks>();
/** Mika Delta 11: cards whose shown refusal is the page's own early-Submit line (cleared once complete) */
const askRefused = new Set<string>();
/**
 * Mika Delta 11: what this page answered, by cardId, for the transcript's decided line ("answered · …"). Page-only and
 * never sent anywhere: the kernel logs a noteHash only (privateNote), so after a reload the line is "decided · answer".
 */
const askAnswers = new Map<string, string>();
function picksOf(cardId: string): { ask: NonNullable<ReturnType<typeof askDetailOf>>; picks: AskPicks } | null {
  const c = store.cards.get(cardId);
  const ask = c && c.kind === 'ask-user' ? askDetailOf(c.card) : null;
  if (!ask) return null;
  let picks = askPicks.get(cardId);
  if (!picks) {
    picks = emptyPicks(ask);
    askPicks.set(cardId, picks);
  }
  return { ask, picks };
}
/** ask-user: the page's picks ⇒ the approve note (null = a question is unanswered). */
function askNoteFrom(_cardEl: HTMLElement, cardId: string): string | null {
  const x = picksOf(cardId);
  return x ? askNote(x.ask.questions, x.picks) : null;
}
/** Every rendered picker of the card (pinned and pile) follows the picks in place: no rebuild, so typing keeps its caret. */
function syncAsk(cardId: string, focus: { q: number; opt: number } | null = null): void {
  const x = picksOf(cardId);
  if (!x) return;
  for (const pk of document.querySelectorAll<HTMLElement>(`.ask-picker[data-ask-card="${CSS.escape(cardId)}"]`)) {
    for (const q of x.ask.questions) {
      const p = x.picks.get(q.n);
      for (const b of pk.querySelectorAll<HTMLElement>(`[data-ask-q="${q.n}"][data-ask-opt]`)) {
        const on = !!p?.chosen.includes(Number(b.dataset.askOpt));
        b.classList.toggle('picked', on);
        b.setAttribute('aria-checked', String(on));
      }
      const o = pk.querySelector<HTMLElement>(`[data-ask-q="${q.n}"][data-ask-other]`);
      if (o) {
        o.classList.toggle('picked', !!p?.other);
        o.setAttribute('aria-checked', String(!!p?.other));
      }
      // Mika Delta 11: a one-pick question stays one tab stop, following the pick (or the focus, while moving)
      const stop = askTabStop(q, x.picks);
      if (stop !== null) {
        const stops = [...pk.querySelectorAll<HTMLElement>(`[data-ask-q="${q.n}"][data-ask-opt], [data-ask-q="${q.n}"][data-ask-other]`)];
        const at = focus && focus.q === q.n ? Math.min(focus.opt, stops.length - 1) : stop;
        stops.forEach((b, i) => (i === at ? b.removeAttribute('tabindex') : b.setAttribute('tabindex', '-1')));
      }
      const f = pk.querySelector<HTMLInputElement>(`[data-ask-q="${q.n}"][data-ask-free]`);
      if (f && f.value !== (p?.free ?? '')) f.value = p?.free ?? '';
      const pre = pk.querySelector<HTMLElement>(`[data-ask-preview="${q.n}"]`);
      // Aegis M2: through THE display sanitizer (bidi and invisible characters never reach the screen)
      if (pre) pre.textContent = displayText(askPreviewOf(q, x.picks, focus && focus.q === q.n ? focus.opt : null) ?? (focus && focus.q === q.n && focus.opt < q.options.length ? ASK_COPY.noPreview : ASK_COPY.previewHint));
    }
    const key = pk.closest('.card')?.querySelector<HTMLElement>('[data-decision="answer"]');
    if (key) {
      if (askComplete(x.ask, x.picks)) {
        key.removeAttribute('aria-disabled');
        key.removeAttribute('title');
        // Mika Delta 11: the early-Submit line goes once every question has an answer
        if (askRefused.has(cardId)) {
          refusals.delete(cardId);
          askRefused.delete(cardId);
          pk.closest('.card')?.querySelector('.refusal')?.remove();
        }
      } else {
        key.setAttribute('aria-disabled', 'true');
        key.title = 'answer every question first';
      }
    }
  }
}
/** A trusted press on an option or Other: one pick picks it, many toggle it; Other then focuses its text field. */
function onAskPress(e: Event, b: HTMLElement): void {
  if (!e.isTrusted) return; // design-system question-card: never on a synthetic event
  const cardId = b.dataset.askCard ?? '';
  const x = picksOf(cardId);
  const q = x?.ask.questions.find((y) => y.n === Number(b.dataset.askQ));
  if (!x || !q) return;
  if (b.dataset.askOther) {
    askPressOther(x.picks, q);
    syncAsk(cardId);
    if (x.picks.get(q.n)?.other) (b.closest('.ask-q')?.querySelector('[data-ask-free]') as HTMLElement | null)?.focus();
    return;
  }
  const opt = Number(b.dataset.askOpt);
  if (!askPress(x.picks, q, opt)) return;
  syncAsk(cardId, { q: q.n, opt });
}
/** Typing an Other answer (a trusted input event only). */
function onAskInput(e: Event): void {
  const f = e.target as HTMLInputElement;
  if (!e.isTrusted || !f.dataset?.askFree) return;
  const cardId = f.dataset.askCard ?? '';
  const x = picksOf(cardId);
  const q = x?.ask.questions.find((y) => y.n === Number(f.dataset.askQ));
  if (!x || !q) return;
  askType(x.picks, q, f.value);
  syncAsk(cardId);
  // the same card in the other zone shows the same text
  for (const g of document.querySelectorAll<HTMLInputElement>(`[data-ask-card="${CSS.escape(cardId)}"][data-ask-q="${q.n}"][data-ask-free]`)) if (g !== f) g.value = f.value;
}
/** Keyboard inside a question (never while typing in its text field): arrows move, a number or letter picks or toggles. */
function onAskKey(e: KeyboardEvent): void {
  const f = e.target as HTMLInputElement;
  if (e.key === 'Enter' && !e.isComposing && !e.shiftKey && f.dataset?.askFree && e.isTrusted) {
    // Enter in an Other field submits the card (the Submit key's own path; refused there while a question is open)
    e.preventDefault();
    const key = f.closest('.card')?.querySelector<HTMLElement>('[data-decision="answer"]') ?? null;
    return void decide(f.dataset.askCard ?? '', 'answer', f.closest('[data-card-id].card') as HTMLElement | null, key);
  }
  const b = (e.target as HTMLElement).closest?.('.ask-picker [data-ask-opt], .ask-picker [data-ask-other]') as HTMLElement | null;
  if (!b || e.metaKey || e.ctrlKey || e.altKey) return;
  const group = b.closest('.ask-q') as HTMLElement | null;
  const stops = group ? [...group.querySelectorAll<HTMLElement>('[data-ask-opt], [data-ask-other]')] : [];
  const to = askMove(e.key, stops.indexOf(b), stops.length);
  if (to !== null) {
    e.preventDefault();
    return stops[to]?.focus();
  }
  const x = picksOf(b.dataset.askCard ?? '');
  const q = x?.ask.questions.find((y) => y.n === Number(b.dataset.askQ));
  const at = q ? askOptForKey(e.key, q) : null;
  if (at === null || !q) return;
  e.preventDefault();
  const t = at === 'other' ? stops[stops.length - 1] : stops[at];
  t?.focus();
  if (t) onAskPress(e, t); // a key press is a trusted gesture: it picks (or toggles) like a click
}
/** A focused option shows its preview (display only). */
function onAskFocus(e: FocusEvent): void {
  const b = (e.target as HTMLElement).closest?.('.ask-picker [data-ask-opt], .ask-picker [data-ask-other]') as HTMLElement | null;
  if (!b) return;
  // Other is the stop after the options (Mika Delta 11: the one-pick tab stop follows it too)
  const opt = b.dataset.askOther ? (b.closest('.ask-q')?.querySelectorAll('[data-ask-opt]').length ?? 0) : Number(b.dataset.askOpt);
  syncAsk(b.dataset.askCard ?? '', { q: Number(b.dataset.askQ), opt });
}
/** #gui-connected-apps: focus on the pairing card or one of its keys survives a stack repaint. */
function pairFocusOf(): (() => void) | null {
  const a = document.activeElement as HTMLElement | null;
  const card = a?.closest<HTMLElement>('#stack .ca-pair');
  if (!a || !card) return null;
  const sel = `#stack .ca-pair[data-card-id="${CSS.escape(card.dataset.cardId ?? '')}"]`;
  const act = a.dataset.lmAct;
  return () => (document.querySelector<HTMLElement>(act ? `${sel} [data-lm-act="${act}"]` : sel) ?? document.querySelector<HTMLElement>(sel))?.focus({ preventScroll: true });
}
/** Before a stack repaint: a function that puts focus (and the caret) back in the same question card, or null. */
function askFocusOf(): (() => void) | null {
  const a = document.activeElement as HTMLElement | null;
  if (!a || !a.closest?.('.ask-picker')) return null;
  const zone = a.closest('#pinned') ? 'pinned' : 'stack';
  const sel = `[data-ask-card="${CSS.escape(a.dataset.askCard ?? '')}"][data-ask-q="${CSS.escape(a.dataset.askQ ?? '')}"]${a.dataset.askOpt !== undefined ? `[data-ask-opt="${CSS.escape(a.dataset.askOpt)}"]` : a.dataset.askOther ? '[data-ask-other]' : '[data-ask-free]'}`;
  const caret = a instanceof HTMLInputElement ? [a.selectionStart, a.selectionEnd] : null;
  return () => {
    const el = document.querySelector<HTMLElement>(`#${zone} ${sel}`);
    el?.focus();
    if (caret && el instanceof HTMLInputElement && caret[0] !== null && caret[1] !== null) el.setSelectionRange(caret[0], caret[1]);
  };
}

/** F4 (W4): a card being answered is in use while any answer of this page is out, in both windows. */
const answersOut = new AnswersInFlight();
function markAnswering(busy: boolean): void {
  mainCardPressed = busy;
  swin?.answering(busy);
}
async function decide(cardId: string, decision: string, cardEl?: HTMLElement | null, keyEl?: HTMLElement | null): Promise<void> {
  if (!client) return;
  // #gui-session-window (R3): after an app's show or open-main raised this window, no approval counts until the wait has passed
  if (!mainRaiseGuard.counts(Date.now())) return;
  // Aegis S2/S3 M2: a key that moved under the pointer (the stack was just re-laid out) never takes the click
  if (performance.now() - stackLaidOutAt < RELAYOUT_GUARD_MS) return;
  let note: string | null = null;
  if (decision === 'answer') {
    note = cardEl ? askNoteFrom(cardEl, cardId) : null;
    if (note === null) {
      // Mika Delta 11: the page's own line (no kernel code) naming what is still open, under the Submit key; the
      // Submit key in the same zone keeps the focus (it was rebuilt) and the line is scrolled into view with it
      const x = picksOf(cardId);
      refusals.set(cardId, { code: '', reason: '', message: x ? askMissingText(x.ask, x.picks) : ASK_COPY.incomplete, next: [], data: null });
      askRefused.add(cardId);
      const zone = cardEl?.closest('#pinned') ? 'pinned' : 'stack';
      await paintStack();
      const card = document.querySelector<HTMLElement>(`#${zone} .ask-picker[data-ask-card="${CSS.escape(cardId)}"]`)?.closest<HTMLElement>('.card');
      card?.querySelector<HTMLElement>('[data-decision="answer"]')?.focus();
      card?.querySelector<HTMLElement>('.refusal')?.scrollIntoView({ block: 'nearest' });
      return;
    }
  }
  // Mika Delta 11: what is being answered, read now (the card leaves the store as its decided row arrives)
  const asked = decision === 'answer' ? picksOf(cardId) : null;
  const answered = asked ? askSummary(asked.ask, asked.picks) : null;
  const c0 = store.cards.get(cardId);
  const upgrade = decision === 'accept' && !!c0 && upgradeBannerOf([{ cardId, kind: c0.kind, card: c0.card as Record<string, unknown> }]) !== null;
  if (upgrade) markRestarting(sessionStorage, cardId);
  markAnswering(answersOut.begin()); // F4 (W4): counted here, so every route into decide (a key, an Enter in a question) counts
  try {
    await client.call('approve', approveParamsOf(cardId, decision, note, keyEl ? { ...(keyEl.dataset.scope !== undefined ? { scope: keyEl.dataset.scope } : {}), ...(keyEl.dataset.prefix !== undefined ? { prefix: keyEl.dataset.prefix } : {}) } : null));
    refusals.delete(cardId);
    fadeOff(cardId, decision); // S4: only after the kernel accepted the decision (a refusal throws before this)
    // #gui-net-guard (Luna D9 §11): a decided card that showed the refused-network line ends the highlight
    if (c0?.hsid && refusedLineFor(c0.hsid, c0.raisedAt ?? null)) refusedSeen.set(c0.hsid, new Date().toISOString());
    // Luna D9 §5 (A2): on the failed-restart card the kernel does nothing for Rewind and Restart from a checkpoint: the
    // page opens the reset review on the ended session (request.session.reset{hsid, via}, the C6/C7 preview then commit)
    if (c0?.kind === 'netguard-resume' && c0.hsid && (decision === 'rewind' || decision === 'checkpoint')) void resetAfterGuard(c0.hsid, decision);
    askRefused.delete(cardId);
    if (decision === 'answer') {
      // Mika Delta 11: the transcript's decided line says what was answered (this page only), and the focus goes on to
      // the composer: the card and its keys leave, and the session continues there
      if (answered !== null) askAnswers.set(cardId, answered);
      remountCardRows(cardId);
      $<HTMLTextAreaElement>('composer-text').focus();
    }
    // TD-2026-11-29-483 (Aegis floor §3): "Rule learned: … · Revoke" — what passes next time and what still asks; Revoke
    // takes no presence (request.rules.revoke, the Rules view's own path). The rule id is the card id.
    if (decision === 'always') {
      const text = ruleLearnedText(keyEl?.dataset.scope, keyEl?.dataset.prefix, c0?.tool ?? null, c0 && c0.kind === 'permission' ? toolScopesOf(c0.card as Record<string, unknown>) : null);
      // Mika #158: the rule-ran toast's Revoke, copied: once per press, "Revoking…", the removed text, its fail words
      const learned = { handle: null as unknown as ToastHandle };
      learned.handle = toasts().show(text, {
        kind: 'info',
        key: {
          label: RULE_LEARNED_TOAST.key,
          ariaLabel: RULE_LEARNED_TOAST.ariaLabel,
          onPress: (e: MouseEvent) => {
            const k = learned.handle.keyEl;
            if (!e.isTrusted || !k || k.getAttribute('aria-disabled') === 'true') return; // G-GUI-04; once per press
            if (!client) return void notice('Not removed: nothing was sent, Gnomon is not connected · next: try again once it is', 'fail', { source: 'rule-revoke' });
            k.setAttribute('aria-disabled', 'true');
            k.setAttribute('aria-busy', 'true');
            k.textContent = RULE_LEARNED_TOAST.removing;
            client
              .call('log.append', ruleRevokeRequest(cardId))
              .then(() => {
                learned.handle.update(RULE_LEARNED_TOAST.removed, { dropKey: true });
                void refreshStatus();
              })
              .catch((err: unknown) => {
                k.removeAttribute('aria-disabled');
                k.removeAttribute('aria-busy');
                k.textContent = RULE_LEARNED_TOAST.key;
                notice(ruleRevokeFailWords(err instanceof RpcError ? err.refusal.reason : null, !(err instanceof RpcError)), 'fail', { source: 'rule-revoke' });
              });
          },
        },
      });
    }
  } catch (err) {
    ngBusy.delete(cardId);
    // a refused accept restarts nothing; a delivery-unknown one may: keep the marker then (the close decides)
    if (upgrade && !(err instanceof RpcError && err.refusal.code === 'DELIVERY_UNKNOWN')) clearRestarting(sessionStorage);
    // approve needs the approvals key + presence (#identity M1.3): the refusal is shown as the kernel gave it
    if (err instanceof RpcError) refusals.set(cardId, err.refusal);
  } finally {
    markAnswering(answersOut.end());
  }
  void paintStack();
}

/* ── S5.4 the status line: the old shuttle readout, one --sec line at the footer's right end (opens the kernel feed) ── */
function paintShuttle(): void {
  const s = $('status-line');
  clear(s);
  const by = store.pendingByKind();
  const live = store.liveCount();
  // fidelity 2: one quiet line (the detail is in its title=); a clientApiId drift still shows in the line itself
  const waiting = Object.values(by).reduce((n, x) => n + x, 0);
  const parts = [`${live} live`, waiting ? `${waiting} waiting` : 'stack clear', `log ${store.head}`];
  if (session) parts.push(`${session.hello.clientApi}${session.clientApiDrift ? ' · clientApiId drift' : ''}`);
  s.appendChild(h(doc, 'span', null, parts.join(' · ')) as unknown as Node);
  s.title = `sessions ${live} live · ${store.sessions.size} seen\nstack ${Object.keys(by).length ? Object.entries(by).map(([k, n]) => `${k} ×${n}`).join(' · ') : 'clear'}\nlog head ${store.head} · ${store.rowsSeen} rows${session ? `\napi ${session.hello.clientApi}` : ''}\n(click: the kernel feed)`;
}

let paintQueued = false;
let pending = new Set<string>();
function schedule(what: Set<string>): void {
  for (const w of what) pending.add(w);
  if (paintQueued) return;
  paintQueued = true;
  requestAnimationFrame(() => {
    paintQueued = false;
    const w = pending;
    pending = new Set();
    if ([...w].some((x) => x === 'feed' || x.startsWith('transcript:'))) paintTranscript();
    if (w.has('sessions') || w.has('cards')) {
      if (w.has('sessions')) finishStopThenHide(); // #gui-session-hide: "Stop and remove" follows the session's end
      paintSessions();
      paintChatHead(); // S2: the session's name (its first message) and the empty centre's counts follow the log
    }
    if (w.has('cards')) void paintStack(w);
    // T-2026-10-20-002: the card the notice names was decided (or swept): the stale notice goes with it
    if (noticeCard) {
      const step = cardNoticeStep(noticeCard, store.cards);
      if (step.clear) notice(null);
      else noticeCard = step.next;
    }
    if (w.has('modes') || w.has('voice')) void refreshStatus();
    if (w.has('voice-activity')) watchSpeech();
    if (w.has('voice-toast')) showToast(); // board header-5b: the idle auto-off, a warn toast in the ladder's words
    paintShuttle();
  });
}
store.onChange(schedule);
// TD-2026-10-20-086 F6: the standing-grant feed (toasts, today's list + Revoke, the once-a-day offer); its own module
const standingFeed = mountStandingFeed(document, {
  client: () => client,
  status: () => status,
  refresh: () => refreshStatus(),
  pendingKinds: () => [...store.cards.values()].map((c) => String(c.kind)),
  focusRepo: () => (focused ? (store.sessions.get(focused)?.repo ?? null) : null),
  // luna 825: the opt-in key's folder and eligibility; the menu's asking row repaints on a request's start and end
  focusMode: () => sessionModeOf(status, focused),
  // Mika 825: onBusy fires inside the row's own click; repainting there detached the target before the outside-click
  // check ran, so the menu closed and 'asking…' never showed. The repaint waits for the click; focus stays on the row.
  onBusy: () => queueMicrotask(() => {
    if (!$('mode-menu').hidden) paintModeMenu();
  }),
  notice,
  toast: (text, o) => toasts().show(text, o),
  focusCard: (cardId) => focusCard(cardId, 'grant card'),
  kernelPrincipal: () => kernelPrincipalOf(session?.principal),
  storage: prefsStorage,
});
store.onChange(() => standingFeed.repaint());
// #gui-model-picker: the New-session model select, the header chip + switch, the Settings slot; its own module
modelPicker = mountModelPicker(document, { client: () => client, rows: (hsid) => store.transcript(hsid), live: (hsid) => isLiveState(store.sessions.get(hsid)?.state ?? 'seen'), focused: () => focused, notice, folder: () => nsField.value(), storage: prefsStorage });
store.onChange(() => modelPicker?.repaint());
// #gui-tool-tier (C4'b): a local session's tool tier in the header (the owner's key ▾, a plain chip otherwise)
tierPicker = mountTierPicker(document, { client: () => client, session: (hsid) => store.sessions.get(hsid), live: (hsid) => isLiveState(store.sessions.get(hsid)?.state ?? 'seen'), me: () => session?.principal ?? myPrincipal(), model: (hsid) => sessionModelOf(store.transcript(hsid))?.model ?? 'this model', notice, openTools: (hsid, trusted, opener) => void toolsDrawer?.open(hsid, 'tools', trusted, opener) });
store.onChange(() => tierPicker?.repaint());
// #gui-capability-browser (C6'b1): the Tools and memory drawer (⋯ more menu, the tier key's menu, the palette)
toolsDrawer = mountToolsDrawer(document, {
  client: () => client,
  session: (hsid) => toolsSessionOf(hsid),
  rows: (hsid) => store.transcript(hsid),
  now: () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  openTier: (hsid) => tierPicker?.openMenu(hsid) ?? false,
  openSettings: () => settings.open(MCP_SECTION),
});
/** Who may see what of a session in the Tools and memory drawer (null: not a local attended session). */
function toolsSessionOf(hsid: string): { access: NonNullable<ReturnType<typeof drawerAccess>>; title: string } | null {
  const s = store.sessions.get(hsid);
  const access = s ? drawerAccess({ backend: s.backend, loop: s.loop === true, live: isLiveState(s.state), owner: s.owner ?? null, me: session?.principal ?? myPrincipal() }) : null;
  return s && access ? { access, title: sessionTitle(s) } : null;
}
/** The palette's and the more menu's "Tools and memory…": the focused session's drawer, or why not. */
function openTools(trusted: boolean, opener: HTMLElement | null = null): void {
  if (!focused || !toolsSessionOf(focused)) return notice('Tools and memory is for a local model session: focus one first', 'info', { source: 'tools' });
  toolsDrawer?.open(focused, null, trusted, opener);
}
// #gui-slash-menu (C6'b2-1): the "/" menu above the composer; #gui-slash-runs: its run rows in the transcript
slashMenu = mountSlashMenu(document, {
  client: () => client,
  textarea: $<HTMLTextAreaElement>('composer-text'),
  host: $('composer'),
  now: () => Date.now(),
  access: (hsid) => slashAccessOf(hsid),
  get commands() {
    return swin ? SLASH_COMMANDS.filter((c) => sessionWindowRun(c.id)) : SLASH_COMMANDS; // M1: the small window lists only the commands it runs
  },
  runAdded: (v) => {
    // the row is in the transcript at the press (memory only, like the composer echo)
    local.push({ seq: store.head + 0.5, kind: 'slash-run', connId: 'local', session: v.hsid, payload: { key: v.key, server: v.server, tool: v.tool }, at: v.at });
    paintTranscript();
  },
  runChanged: (v) => {
    for (const it of items) if (it.runKey === v.key) remountItem(it.key);
    paintTranscript();
  },
  command: (id, trusted, event) => run(id, trusted, event),
  openTools: (hsid, trusted) => void toolsDrawer?.open(hsid, 'tools', trusted, $('composer-text')),
  skillRan: (hsid, name, args, turn) => {
    // a skill run posts as the human's turn: "you ran skill /name args", stamped with its turn id (pairs with turn.sent)
    local.push({ seq: store.head + 0.5, kind: 'skill-ran', connId: 'local', session: hsid, payload: { name, args }, at: new Date().toISOString(), ...(turn ? { turn } : {}) });
    follow.jump();
    paintTranscript();
  },
  skillsChanged: (hsid) => {
    if (hsid !== focused) return;
    for (const it of items) if (it.role === 'assistant') remountItem(it.key);
    paintTranscript();
  },
});
/** The palette's and a host slip's "Open / menu": the focused session's menu, or why not. */
function openSlash(trusted: boolean): void {
  if (!focused || !slashAccessOf(focused)) return notice('The / menu is for a running session you opened: focus one first', 'info', { source: 'slash' });
  slashMenu?.openFor(focused, trusted);
}
/** What "/" offers in a session: its owner's skills while it runs; a local attended session's tools too (null: nothing). */
function slashAccessOf(hsid: string): { tools: boolean; skills: boolean } | null {
  const s = store.sessions.get(hsid);
  const me = session?.principal ?? myPrincipal();
  if (!s || s.loop === true || !isLiveState(s.state) || s.owner == null || me === null || s.owner !== me) return null;
  return { tools: drawerAccess({ backend: s.backend, loop: false, live: true, owner: s.owner, me }) === 'owner', skills: true };
}
// #gui-settings: the sheet (⚙, ⌘, and the palette's "Settings…"); every control is an existing command or Revoke
// #gui-local-model: the Local model section's press paths (ui/local-model.ts); the sheet hands it presses
const localModel = new LocalModelController({
  call: (req) => (client ? client.call('log.append', req) : Promise.reject(new Error('not connected'))),
  status: () => status,
  loopsUsing: () => loopsUsingLocal(),
  now: () => Date.now(),
  time: (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  refreshStatus: () => refreshStatus(),
  repaint: () => settings.repaint(),
  focus: (t) => settings.focusLocal(t),
  decide: (cardId) => {
    settings.close();
    focusCardGroup(cardId);
  },
  sheetOpen: () => settings.isOpen(),
  toast: (text, kind, open) => void toasts().show(text, { kind, tag: 'local model', ...(open ? { key: { label: 'Open settings', onPress: (e: MouseEvent) => e.isTrusted && settings.open(LOCAL_SECTION) } } : {}) }),
  card: (cardId) => localCardRequest(cardId),
});
let rulesUi = emptyRulesUi();
// #gui-mcp-servers (T-2026-10-23-003): the MCP servers section's press path (ui/mcp-servers.ts)
const mcpServers = new McpServersController({
  call: (req) => (client ? client.call('log.append', req) : Promise.reject(new Error('not connected'))),
  status: () => status,
  hsid: () => focused,
  now: () => Date.now(),
  time: (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  refreshStatus: () => refreshStatus(),
  repaint: () => settings.repaint(),
  decide: (cardId) => {
    settings.close();
    focusCardGroup(cardId);
  },
  // #gui-mod-setup: Settings › MCP servers points at Mods for mod servers that need setup
  openMods: () => {
    settings.close();
    modsPanel.open();
  },
  focus: (sel) => (document.querySelector(`#settings-body [data-section="${MCP_SECTION}"] ${sel}`) as HTMLElement | null)?.focus(),
  connId: () => session?.connId ?? null, // a card's skips are shown only to the connection that decided it
  // C5'b: the trust panel moves focus only when it is already in the panel (or on its Trust… key)
  focused: () => {
    const a = document.activeElement as HTMLElement | null;
    return a && a.closest(`#settings-body [data-section="${MCP_SECTION}"]`) ? (a.dataset.lmAct ?? null) : null;
  },
});
// #gui-capability-browser (C6'b1): Settings › Local model › Kept memory (the ended sessions' working memory)
const keptTitle = (hsid: string): string => {
  const s = store.sessions.get(hsid);
  return s ? sessionTitle(s) : `session …${hsid.slice(-8)}`;
};
const kept = new KeptFlow({
  call: (req) => (client ? client.call('log.append', req) : Promise.reject(new Error('not connected'))),
  repaint: () => settings.repaint(),
  title: keptTitle,
  // Open: the drawer over the sheet; Esc closes it and focus returns to this Open key
  open: (hsid) => void toolsDrawer?.openMemory(hsid, keptTitle(hsid), true, document.activeElement as HTMLElement | null),
  focus: (f) => {
    const sec = document.querySelector(`#settings-body [data-section="${LOCAL_SECTION}"]`);
    const el = 'heading' in f ? sec?.querySelector('h3') : sec?.querySelector(`[data-lm-act="${CSS.escape(f.act)}"]${f.value !== undefined ? `[data-lm-value="${CSS.escape(f.value)}"]` : ''}`);
    (el as HTMLElement | null | undefined)?.focus();
  },
});
// #gui-connected-apps: which other apps may see the sessions; the pairing card in Settings and in the stack
const appsSection = (): HTMLElement | null => document.querySelector(`#settings-body [data-section="${APPS_SECTION}"]`);
const appPairCard = (): { cardId: string; card: Record<string, unknown>; verified: readonly string[] | null } | null => {
  for (const c of store.stack()) if (c.kind === 'app-pair' && !departing.has(c.cardId)) {
    const k = verifiedKey(c.cardId, String(c.card.contentHash ?? ''));
    return { cardId: c.cardId, card: c.card as Record<string, unknown>, verified: checking.has(k) ? null : (verified.get(k) ?? null) };
  }
  return null;
};
const apps = new AppsPress({
  call: (method, params) => (client ? client.call(method, params) : Promise.reject(new Error('not connected'))),
  status: () => status,
  linked: () => client !== null,
  own: () => clickApprovalsOf(status).appBound === true,
  repoName: (key) => folderMapOf(status).get(key)?.split('/').filter(Boolean).pop() ?? null,
  feed: () => store.kernelFeed,
  card: appPairCard,
  now: () => Date.now(),
  refreshStatus: () => refreshStatus(),
  repaint: () => settings.repaint(),
  sheetOpen: () => settings.isOpen(),
  openSheet: () => settings.open(APPS_SECTION),
  pageVisible: () => document.visibilityState === 'visible',
  focusIn: () => {
    const a = document.activeElement;
    return a && appsSection()?.contains(a) ? 'section' : a?.closest('#settings') ? 'sheet' : 'elsewhere';
  },
  focus: (sel) => {
    const el = appsSection()?.querySelector<HTMLElement>(sel) ?? null;
    if (!el) return false;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest' });
    return document.activeElement === el;
  },
  paintKeys: (c) => {
    for (const card of document.querySelectorAll<HTMLElement>(`.ca-pair[data-card-id="${CSS.escape(c.cardId)}"]:not(.leaving)`)) {
      const old = card.querySelector('.ca-pair-foot');
      if (!old) continue;
      const act = old.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.lmAct : undefined;
      const now = pairKeysEl(doc, c) as unknown as HTMLElement;
      const tall = card.offsetHeight;
      old.replaceWith(now);
      if (card.offsetHeight !== tall && card.closest('#stack')) stackMovedAt = performance.now(); // a line under its keys moves the cards below
      if (act) (now.querySelector<HTMLElement>(`[data-lm-act="${act}"]`) ?? card).focus({ preventScroll: true });
    }
  },
  clocks: (left, total) => paintAppClocks(document, left, total, motionReduced()),
  say: (text) => {
    const l = appsSection()?.querySelector<HTMLElement>('[data-live]');
    if (l && l.textContent !== text) l.textContent = text;
  },
  stamp: (cardId) => {
    const inSheet = !!appsSection()?.querySelector(`[data-card-id="${CSS.escape(cardId)}"]`);
    fadeOff(cardId, 'accept');
    return inSheet && departing.has(cardId);
  },
  toast: (text, o) => void toasts().show(text, { kind: o.kind, persistent: o.persistent, ...(o.key ? { key: { label: o.key.label, onPress: (e: MouseEvent) => e.isTrusted && o.key!.press() } } : {}) }),
});
document.addEventListener('visibilitychange', () => apps.wake());
const settingsSheet = mountSettings(document, {
  apps,
  local: localModel,
  mcp: mcpServers,
  kept,
  onOpen: () => void kept.read(),
  model: () =>
    settingsModel({
      theme,
      motion,
      prefersDark: darkQ.matches,
      prefersReduced: motionQ.matches,
      layout,
      status,
      mode: currentMode(),
      ...(currentMode() ? { autoWork: autoWorkOffer(currentMode()!, autoWorkAvailable(status)) } : {}),
      voicePreset,
      sessionModel: sessionModelText(focused ? sessionModelOf(store.transcript(focused)) : null),
      connection: session && client ? { principal: session.principal, connId: session.connId, surface: SURFACE, clientApiDrift: session.clientApiDrift } : null,
      gui: GUI_CLIENT,
      identityWhy: identityWhyOf(store.kernelFeed),
      unlock: unlockSeenOf(store.kernelFeed, session?.connId ?? null, kernelPrincipalOf(session?.principal)),
      local: { ui: localModel.ui(), loopsUsing: loopsUsingLocal() },
      rules: rulesBlock(rulesStatusOf(status), rulesUi, (hsid) => sessionName(hsid) || null),
      mcp: { ui: mcpServers.ui(), hsid: focused },
      kept: kept.ui(),
      apps: appsForSettings(apps.view(), apps.live(), apps.repoView(currentMode()?.repo ?? null)),
    }),
  run: (id) => run(id, true), // the sheet acts on trusted presses only (settings-sheet.ts)
  revoke: (grantId) => void revokeGrant(grantId),
  // #gui-rules-view (8.0:rules-view): staged in the page; ONE request.rules.apply on Save
  rules: {
    press: (act, ruleId, value) => {
      if (!ruleId) return;
      const rs = rulesStatusOf(status);
      // founder 2026-10-23 ("folded works"): a repo group's heading folds and unfolds it (ruleId is the repoKey here)
      if (act === 'fold') {
        const g = rulesBlock(rs, rulesUi).groups.find((x) => x.repoKey === ruleId);
        if (!g?.foldable) return;
        rulesUi = toggleFold(rulesUi, ruleId, !g.folded);
        return settings.repaint(); // focus stays on the same heading key (the sheet restores it by act and id)
      }
      if (act === 'off-menu') rulesUi = toggleOffMenu(rulesUi, ruleId);
      else if (act === 'off' && (value === 'hour' || value === 'tomorrow' || value === 'manual')) rulesUi = stageOff(rulesUi, ruleId, value as RulePreset, rs);
      else if (act === 'on') rulesUi = stageOn(rulesUi, ruleId);
      else if (act === 'remove') rulesUi = stageRemove(rulesUi, ruleId);
      else if (act === 'keep' || act === 'undo') rulesUi = unstage(rulesUi, ruleId);
      settings.repaint();
      // the presets open inline: focus the first; a staged row keeps focus on its undo/keep key
      if (act === 'off-menu') (document.querySelector(`#settings-body .rule-row[data-rule-id="${CSS.escape(ruleId)}"] [data-rule-value]`) as HTMLElement | null)?.focus();
      else if (act !== 'keep' && act !== 'undo') (document.querySelector(`#settings-body .rule-row[data-rule-id="${CSS.escape(ruleId)}"] [data-rule-act]`) as HTMLElement | null)?.focus();
    },
    save: () => void saveRules(),
    discard: () => {
      rulesUi = rulesDiscard(rulesUi);
      settings.repaint();
      (document.querySelector('#settings-h-rules') as HTMLElement | null)?.focus();
    },
    decide: () => {
      const id = rulesUi.waiting?.cardId;
      if (!id) return;
      settings.close();
      focusCard(id);
    },
    filter: (text) => {
      rulesUi = { ...rulesUi, filter: text.slice(0, 200) };
      settings.repaint();
    },
    beforeClose: () => {
      const c = rulesBeforeClose(rulesUi);
      rulesUi = c.ui;
      return c.close;
    },
    escape: () => {
      const id = rulesUi.offOpen;
      if (!id) return false;
      rulesUi = toggleOffMenu(rulesUi, id);
      settings.repaint();
      (document.querySelector(`#settings-body .rule-row[data-rule-id="${CSS.escape(id)}"] [data-rule-act="off-menu"]`) as HTMLElement | null)?.focus();
      return true;
    },
  },
});
/** M1: the Settings sheet is not in the small window: every opener (the run, the menus, the keys, a link) comes through here */
const settings = { ...settingsSheet, open: (...a: Parameters<typeof settingsSheet.open>) => (swin ? undefined : settingsSheet.open(...a)) };
/**
 * #gui-rules-view: the one save. Narrowing applies at once; a batch that turns any rule back on comes back as ONE
 * strictness card that this same press decides allow (Touch ID or the Mac password once, the setMode pattern). A
 * refusal keeps every change staged; a check refused or still waiting reads "card waiting · Decide in the stack".
 */
async function saveRules(): Promise<void> {
  const req = applyRequest(rulesUi);
  if (!req || rulesUi.saving) return;
  if (!client) {
    rulesUi = { ...rulesUi, result: { kind: 'refused', text: 'Nothing was saved: not connected.', next: 'Reconnect (⌘K), then save again' } };
    return settings.repaint();
  }
  rulesUi = { ...rulesUi, saving: true, result: null, closePrompt: false };
  settings.repaint();
  try {
    const r = await client.call<{ cardId?: string | null }>('log.append', req);
    let decided: boolean | null = null;
    if (typeof r.cardId === 'string') {
      try {
        await client.call('approve', { cardId: r.cardId, decision: 'allow' });
        decided = true;
      } catch {
        decided = false; // the card stays in the stack: decide it there
      }
    }
    rulesUi = afterSave(rulesUi, { cardId: typeof r.cardId === 'string' ? r.cardId : null, decided });
  } catch (err) {
    rulesUi = { ...rulesUi, saving: false, result: err instanceof RpcError ? refusedResult(err.refusal) : { kind: 'refused', text: 'Nothing was saved: Gnomon did not answer.', next: 'check the connection, then save again' } };
  }
  await refreshStatus();
}
store.onChange((w) => {
  if (w.has('feed') || w.has('modes') || w.has('voice')) settings.repaint();
});
// #gui-voice-settings: the Voice settings sheet (a right-side drawer: your voice, send word, keys, listen, timing, risk)
const voiceSheet = mountVoiceSheet(document, {
  view: () => sheetView(),
  act: (a, v, trusted) => sheetAct(a, v, trusted),
  input: (field, text) => {
    if (field !== 'enrol-name') return; // the custom send word is read on its own press
    enrolName = text;
    voiceSheet.repaint();
  },
  onClose: () => {
    pendingRung = null;
    setFlow(null);
  },
});
// #gui-mods-panel: the Mods sheet (header Mods key, ⌘K "Mods…", the Workshop footer's key); requests only, never a decision
// #gui-board-dock (boards S1.3 P4b-1): the board leaf over the chat header and the chat, its edge tab, its opening rules
const boardDock = mountBoardDock({
  pane: $('pane-transcript'),
  feed: $('pane-transcript').querySelector('.feed') as HTMLElement,
  sessions: dimSessions,
  load: () => loadBoard(), // the engine chunk is fetched on the first open, never with the app
  theme: () => (document.documentElement.dataset.theme === 'night' ? 'night' : 'day'),
  cardFocused: () => cardHasFocus(document),
  pinned: () => $('pinned').querySelectorAll('.card').length,
  // the open board's row in the palette's Dimensions list changes its words in place while the list is open (aegis C2.4)
  checkChanged: () => void (palDims && !$('palette').hidden && paintPalette()),
  focused: () => focused,
  sessionInfo: (hsid) => {
    const s = store.sessions.get(hsid);
    const p = projectOfCard({ repo: null, hsid });
    return { name: s ? sessionTitle(s) : hsid.slice(-10), fullName: s ? sessionFullTitle(s) || sessionTitle(s) : '', project: p?.name ?? 'this project', hue: `h${p?.hue ?? 0}`, repo: s?.repo ?? null };
  },
  principal: () => session?.principal ?? null,
  say: (text, kind) => notice(text, kind, { source: 'board' }),
  reconnecting: () => linkComing,
  fallbackFocus: () => $('composer-text'),
  // the leaf head's Dimensions ▾ key: the same list as /boards (design board-leaf anatomy), on its own trusted press
  dimensions: () => openDimensions(),
  turn: () => paintBoardTurn(),
  localModel: (hsid) => backendWord(store.sessions.get(hsid)?.backend) === 'local model',
});
// #gui-board-turn: the strip's keys press through the dock (trusted only; a held board is not folded), then the chat
turnStrip = mountBoardTurn({
  el: $('board-turn'),
  onShowChat: (e) => boardDock.showChat(e, () => showChatAt(null)),
  onWorkKey: (e, key) => boardDock.showChat(e, () => showChatAt(key)),
  // S1.4 E3: the notices' keys, the U2 freeze, and focus to the board when a focused key's row leaves
  onNoticeKey: (what, target, e) => boardDock.noticeKey(what, target, e),
  onFreeze: (on) => boardDock.freezeNotices(on),
  onFocusBoard: () => boardDock.focusBoard(),
  onTrace: (key) => boardDock.traceNotice(key),
  // Mika E3 B3: the +k menu stays over the board's stage, above the hands foot (it never covers a draw key or the stop)
  menuRoom: () => {
    const foot = document.querySelector('.bd-host .bd-foot')?.getBoundingClientRect();
    const stage = document.querySelector('.bd-host .bd-stage')?.getBoundingClientRect();
    return foot && stage ? { top: stage.top, bottom: foot.top, left: stage.left, right: stage.right } : null;
  },
});
boardRepaint = () => boardDock.repaint();
boardLook = (t) => boardDock.setTheme(t);
const loopsView = mountLoopsView({
  doc: document,
  host: $('pane-transcript'),
  status: () => status,
  hue: (repo) => hueOfRepo(repo),
  request: (req, trusted, done, onRefused) => loopRequest(req, trusted, done, onRefused),
  openLocal: () => settings.open(LOCAL_SECTION),
  pauseAll: (trusted) => void pauseAllLoops(trusted),
  say: (text, kind = 'info') => notice(text, kind, { source: 'loops' }),
  trustCard: (cardId) => {
    const c = store.cards.get(cardId);
    const inPile = cardInPile(cardId) as HTMLElement | null;
    if (!c || !inPile) return null;
    const el = inPile.cloneNode(true) as HTMLElement;
    el.querySelector('[data-loop-read]')?.remove();
    const allow = el.querySelector<HTMLElement>('[data-decision="allow"]');
    if (allow) allow.hidden = false;
    for (const d of el.querySelectorAll('details.card-details')) d.remove();
    return { el, lines: blockLines(c.card.block), loopId: cardLoopOf(c.card, store.loopCards)?.loopId ?? null };
  },
  hasCard: (cardId) => store.cards.has(cardId),
  onCardClick: (e) => onCardPress(e),
});
/**
 * #gui-room: the room leaf (ui/room-panel.ts), over the centre column as Loops is. It reads the room state and the
 * page's own facts of each session, and sends only request.lease.release / request.lease.enforce (log.append) and the
 * existing voice attach, each on the human's own press.
 */
const roomPanel = mountRoomPanel({
  doc: document,
  host: $('pane-transcript'),
  rooms: () => roomState,
  facts: (hsid) => {
    const s = store.sessions.get(hsid);
    const live = !!s && isLiveState(s.state);
    return { name: s?.name ?? null, model: s ? (sessionModelOf(store.transcript(hsid))?.model ?? null) : null, mode: live ? (sessionModeOf(status, hsid)?.effective ?? null) : null, pending: s ? (store.groups({ includeHidden: true }).flatMap((g) => g.sessions).find((x) => x.hsid === hsid)?.pending ?? 0) : 0, railTitle: s && !s.name && s.firstUser ? sessionTitle(s) : null };
  },
  talking: () => {
    const v = voiceStatusOf(status);
    return v.state !== 'off' ? v.hsid : null;
  },
  restartAt: () => store.restartAt,
  linkUp: () => client !== null,
  statusAt: () => statusAt,
  hue: (repoId) => groupHue(repoId, []),
  refresh: () => refreshStatus(),
  send: async (req) => {
    if (!client) return { ok: false, code: 'UNAVAILABLE', reason: 'link-down' };
    try {
      return { ok: true, result: (await client.call<Record<string, unknown>>('log.append', req)) ?? {} };
    } catch (err) {
      return err instanceof RpcError ? { ok: false, code: err.refusal.code, reason: err.refusal.reason } : { ok: false, code: 'ENGINE', reason: null };
    }
  },
  talk: (hsid, trusted) => void talkTo(hsid, trusted),
  open: (hsid) => focus(hsid),
  say: (text) => notice(text, 'info', { source: 'room' }),
  seen: (repoId) => {
    roomState.markSeen(repoId);
    paintSessions();
  },
});
setRoomPanel(roomPanel);
/**
 * #gui-room: `talk` on a room's session row is the existing voice attach (voice.session.start{hsid} through setVoice,
 * at the rung the person last chose); on the attached session it detaches. No wire shape is added.
 */
async function talkTo(hsid: string, trusted: boolean): Promise<void> {
  if (!trusted) return;
  const v = voiceStatusOf(status);
  if (v.state !== 'off' && v.hsid === hsid) return setVoice('off', hsid, true);
  const r = RUNG_OF_PRESET[actingVoicePreset()];
  const c = chooseRung(r, readiness());
  if (c.kind === 'setup') return openVoiceSettings(c.section, r);
  await setVoice(stateOfRung(r), hsid, true, sendOfRung(r));
}
const modsPanel = mountMods(document, { client: () => client, status: () => status, cards: () => store.cards.values(), refreshStatus: () => refreshStatus(), focusCard: (cardId) => focusCard(cardId) });
store.onChange(() => {
  modsPanel.repaint();
  paintModNotice();
});

/**
 * #gui-mod-setup (8.2 fixes item 1): one kernel-voiced line at the foot of the focused session's transcript for a mod
 * server it does not have: "gm_x isn't set up, so this session doesn't have it · Set up from your Claude Code config"
 * (one press when the kernel marks a one-press candidate, else Mods opens at the row) or "gm_x failed to start · Review
 * its setup". GUI constant words and the server name only: a failed row's detail (it may echo env values) is never shown.
 * T-2026-11-29-008: a failed server's line gives the KERNEL's reason from status (needs approval, can't write its vault
 * folder, exited (code N)), and a failure from before an approval reads "approved: starts in new sessions".
 */
const modNotice = document.createElement('div');
modNotice.id = 'mod-notice';
modNotice.className = 'mod-notice';
modNotice.setAttribute('role', 'status');
modNotice.setAttribute('aria-label', 'mod servers this session does not have');
modNotice.hidden = true;
document.getElementById('pinned')?.before(modNotice);
let modNoticeKey = '';
function paintModNotice(): void {
  const view = modsViewOf(status, store.cards.values());
  const ls = focused ? noticeLines(modServerNotices(view, store.transcript(focused)), view) : [];
  const k = JSON.stringify(ls);
  if (k === modNoticeKey) return;
  modNoticeKey = k;
  while (modNotice.firstChild) modNotice.removeChild(modNotice.firstChild);
  modNotice.hidden = ls.length === 0;
  const doc = document as unknown as MiniDoc;
  for (const l of ls) {
    // Mika A8: the words carry their own " ·"; the keys wrap beside them
    const line = h(doc, 'p', { class: 'meta k-line kernel-owned mod-notice-line', 'data-notice-state': l.state }, h(doc, 'span', { class: 'mod-notice-text' }, l.text));
    for (const key of l.keys) line.appendChild(h(doc, 'button', { class: key.quiet ? 'key quiet' : 'key', type: 'button', 'data-notice-act': key.act, 'data-notice-items': JSON.stringify(key.items ?? []), 'data-notice-mod': key.mod ?? '', 'data-notice-card': key.cardId ?? '' }, key.label));
    modNotice.appendChild(line as unknown as Node);
  }
}
modNotice.addEventListener('click', (e) => {
  if (!e.isTrusted) return; // G-GUI-04
  const b = (e.target as HTMLElement).closest('[data-notice-act]') as HTMLButtonElement | null;
  if (!b || b.disabled) return;
  const act = b.dataset.noticeAct;
  if (act === 'card') return void focusCard(b.dataset.noticeCard ?? '');
  if (act === 'mods') return void modsPanel.open(b.dataset.noticeMod || undefined);
  const items = JSON.parse(b.dataset.noticeItems ?? '[]') as Array<{ name: string; from: string }>;
  if (!items.length) return void modsPanel.open();
  b.disabled = true;
  void requestMod(client, setupRequest(items)).then((r) => {
    toasts().show(r.text, { kind: r.fail ? 'fail' : 'info' });
    b.disabled = false;
    return refreshStatus();
  });
});
/**
 * Settings → Revoke: the standing feed's own request (request.grant.standing.revoke, a tighten, no presence). Today's
 * grant is ONE over every live grant (content.todays_grant): Revoke ends all of them, one request each.
 */
async function revokeGrant(grantIds: string): Promise<void> {
  if (!client) return notice('not connected: the grant was not revoked', 'fail', { source: 'revoke' });
  const c = client;
  try {
    // Mika 825: allSettled, so a partial failure says how many ended instead of 'not revoked'
    const rs = await Promise.allSettled(grantIds.split(' ').filter(Boolean).map((id) => c.call('log.append', revokeRequest(id))));
    const err = rs.find((r): r is PromiseRejectedResult => r.status === 'rejected')?.reason;
    const msg = revokeOutcome(rs.length, rs.filter((r) => r.status === 'rejected').length, err instanceof RpcError ? refusalText(err.refusal) : null);
    notice(msg, msg ? 'fail' : 'info', { source: 'revoke' });
  } finally {
    await refreshStatus();
  }
}

/* ── connection ─────────────────────────────────────────────────── */
/** Backlog + follow with the {logId, seq} cursor; a cursor-epoch refusal clears the store and re-reads (core/client.ts). */
function subscribe(c: GnomonClient): Promise<void> {
  return followLog(c, logStore);
}

/** Read once at load: the wrapper's frozen marker, else the browser (T-2026-10-18-018 N1). */
const SURFACE = hostSurface();
// the extension-risk chip is the browser's (S25-L1): shown from boot, before any attach (Aegis), hidden only in the
// wrapper, which has no extensions
$('risk').hidden = SURFACE === 'wrapper';

async function attach(auth: { launchToken: string } | { reconnect: true } | { resumeToken: string }, fragmentKey: string | null, hint: CwdHint | null = null): Promise<void> {
  const pin = decidePin(fragmentKey, localStorage.getItem(PIN_KEY));
  if (!pin.ok) return showReconnect(pin.message);
  const endpointPath = `ws://${location.host}/rpc`;
  let t;
  try {
    t = await webSocketTransport(endpointPath);
  } catch {
    return showReconnect(staleView('down').text); // #gui-relaunch: never a terminal as the only way back
  }
  const c = new GnomonClient(t);
  const out = await c.connect({ surface: SURFACE, endpointPath, verifyKey: pin.verifyWith, auth, subtle: globalThis.crypto?.subtle });
  if (!out.ok) {
    releaseBoot();
    c.close();
    if (out.stage === 'server-sig') {
      // a forged or foreign serverSig: render nothing but the error and send nothing more (§4.9, G-GUI-12 page side)
      // the toast region lives in the chat column: keep it (pinned to the window's top right) before the desk goes
      const anchor = document.querySelector('.toast-anchor');
      if (anchor) {
        anchor.classList.add('lifted'); // styles.css: pinned to the window's top right
        $('gnomon').appendChild(anchor);
      }
      document.querySelector('.desk')?.remove();
      notice(out.message, 'fail');
      return;
    }
    return showReconnect(out.refusal ? refusalText(out.refusal) : out.message);
  }
  const previousPin = localStorage.getItem(PIN_KEY);
  if (pin.store) localStorage.setItem(PIN_KEY, pin.store);
  // Aegis N1 (review of PR #119): a `gui.reconnect` attaches while the previous socket may still be open. Once this
  // one is live the previous one is closed: it can feed nothing more. (Its close does not end the link: the onClose
  // guard below is for the socket that is live.)
  const previous = client;
  client = c;
  if (previous && previous !== c) previous.close();
  session = out.session;
  // #config-prefs "Load": the kernel's preferences for this device are applied BEFORE the held shell is shown
  // (G-PRF-01). No `prefs` in the auth result (an older kernel): the legacy localStorage store, as before.
  ackByKernel = Array.isArray(out.session.hello.features) && out.session.hello.features.includes(PREFS_FEATURE);
  roomState.reset(Array.isArray(out.session.hello.features) && out.session.hello.features.includes(ROOMS_FEATURE)); // #gui-room
  prefs.applyAuth(out.session.prefs);
  releaseBoot();
  if (verifyKey !== pin.verifyWith) verified.clear(); // I4: decisions verified under another key are not reused
  verifyKey = pin.verifyWith;
  // #bare-entry (Aegis M1): the folder hint is shown ONLY after this launch token verified (hello + serverSig ok);
  // a failed attach drops it (no prefill, no note) and Reconnect never carries one (attach's default is null)
  if (hint) {
    applyCwdHint(hintTarget(), hint);
    openNewSessionSheet();
  }
  if (pin.notice && previousPin) {
    // C2: a re-pin is sticky, kernel-owned, names both keyIds, and is recorded in gui.log
    const from = shortKeyId(previousPin);
    const to = shortKeyId(pin.verifyWith);
    put($('repin-text'), 'resumeToken' in auth ? resumeRepinText(from, to) : `kernel key re-pinned from ${from} to ${to} (the new key came with a launch from \`gnomon\` or \`gnomon up\`)`);
    $('repin').hidden = false;
    void gnomonPost(fetch, '/diag', out.session.guiToken, `kernel key re-pinned from ${from} to ${to}`).catch(() => undefined);
  }
  c.onProtocolError((r) => {
    notice(`kernel could not read a frame from this page: ${refusalText(r)}`, 'fail');
    void gnomonPost(fetch, '/diag', out.session.guiToken, `protocol error ${r.code} ${r.reason ?? ''} ${r.message}`).catch(() => undefined);
  });
  $('reconnect').hidden = true;
  staleStop = true;
  staleChannel()?.postMessage({ t: 'attached' }); // #gui-relaunch: a stale same-origin tab may step aside (no secrets)
  // board header-5b: the link is quiet when well (a filled dot; its word only for screen readers); who and which
  // connection are in its title=, the Gnomon menu's who line and Settings → About (Kernel connection)
  setLink('connected', { principal: out.session.principal, connId: out.session.connId });
  swin?.setConnected(true); // #session-window: a reconnect holds the small window again, and its approving keys are off (F5)
  if (swin) void paintStack();
  c.onNotification((method, params) => {
    // Aegis N1: only the LIVE socket feeds the page (no row into the stores, no follow restarted over an old socket)
    if (client !== c) return;
    if (method === 'gui.resume') return void noteResume(sessionStorage, params);
    if (method === 'gui.show') return void onGuiShow(c, params);
    if (method === 'gui.open') return void onGuiOpen(params); // the main window: focus the session, land on the card // #session-window: an app shows a session (the small window only)
    if (method !== 'event') return;
    const p = (params ?? {}) as { row?: unknown; end?: { since?: number } };
    if (p.row) {
      prefsRow(p.row); // #gui-prefs: another tab of this device changed a preference (the one follow, no second read)
      logStore.apply([p.row]); // the GUI store and the dimension sessions, both
      const r = wireRowOf(p.row); // Aegis L1: never a page-only field from the wire
      if (r) {
        dictationRow(r); // dictation: only LIVE rows feed the composer (the backlog page never does)
        roomRow(r); // #gui-room: room.* and lease.* rows of this one follow
        offerVoiceRow(r); // #gui-offer-slip L1: only a LIVE heard "not now" dismisses (never a backlog replay)
        standingFeed.row(r); // F6: a live grant.standing.used row is a toast + a feed line
        loopRow(r); // #gui-loops: loop done toasts and a status re-read
        localModel.row(r); // #gui-local-model: our card's outcome, a restart, a removal elsewhere, a probe
        rulesRow(r); // #gui-rules-view: a rule row re-reads status.rules; a timed off that ended is a 6 s toast
        repinRow(r); // TD-2026-11-29-483: an auto-passed claude-binary re-pin is a notify toast, never a card
        trustDropRow(r); // C5'b: a server whose trust the kernel dropped (it changed) is a warn toast
        ruleRanRow(r); // C6'b2-2: an Always rule passed an MCP call with no card: "ran by rule", one toast per rule
        mcpFailRow(r); // C6'b1: a server of my running local session stopped: a fail toast with "see Tools"
        toolsDrawer?.row(r); // C6'b1: the open drawer re-reads on its session's tool.selection and session.mcp rows
        slashMenu?.flow.row(r); // C6'b2-1: a carded "/" run settled (read its result once); the open menu re-reads
        if (r.kind === 'session.memory' && settings.isOpen() && (r.payload as { op?: unknown } | undefined)?.op === 'delete') void kept.read(); // C6'b1: Kept memory
        mcpServers.row(r); // #gui-mcp-servers: our enable card's outcome
        apps.row(r); // #gui-connected-apps: a connection, a refusal or a setting changed
      }
      modPanelRow(r); // K0 mod panels: a live #mod-host feed-kind row re-renders them (debounced)
    } else if (p.end) void followLog(c, logStore).catch(() => undefined);
  });
  c.onClose(() => {
    // Aegis M2: only the LIVE socket's close ends the link. After `gui.reconnect` made a second socket live, the
    // first one closing must not null the client or hold the board still on a link that is up.
    if (client !== c) return;
    client = null;
    session = null;
    stopStatusPolls();
    swin?.setConnected(false); // #session-window: "Not connected to Gnomon" until the connection is back
    apps.statusChanged(); // #gui-connected-apps: its clock and polls stop; the section says it is not connected
    settings.repaint();
    linkComing = restarting(sessionStorage); // the board's held-still line says "Reconnecting" only when the page is
    dimSessions.linkDown(); // #gui-dim-session: an open board is held still; nothing is queued
    boardDock.repaint();
    paintCapture(voiceStatusOf(status), false);
    if (restarting(sessionStorage)) return void awaitRestart();
    showReconnect('the connection ended; the GUI session ended with it (D54)');
    void goStale();
  });
  try {
    status = await c.call<Record<string, unknown>>('status');
    statusAt = Date.now();
    hiddenFromStatus(status);
    roomState.setStatus(status.rooms, store.head); // #gui-room: each entry is checked again before use
  } catch {
    status = null;
  }
  paintClickApprovals();
  modPanelRow = mountModPanels({ client: c, status, focused: () => focused, workshop: { openMods: () => modsPanel.open(), refreshStatus: () => refreshStatus() } }); // K0 mod panels (ui/mod-panels-mount.ts)
  voicePresenceDone = false; // ambient's Touch ID is once per GUI login (V2d)
  paintMode();
  paintVoice();
  // aegis I-6: only a backlog read to its end gives the rebuilt boards their grant map
  let backlog = true;
  try {
    await subscribe(c);
  } catch (err) {
    backlog = false;
    notice(err instanceof RpcError ? refusalText(err.refusal) : 'log.read failed', 'fail');
  }
  // the backlog is read: the sessions get THIS socket's client object itself (a gesture stamp is numbered per client
  // object), and an open dimension is rebuilt from the log as it now stands. Never for a socket that already closed.
  if (client === c) dimSessions.connect({ client: c, principal: out.session.principal, connId: out.session.connId }, { backlog });
  // #gui-room: a room row read in the backlog pages is not applied, so the rooms are read once more at the head
  if (client === c && roomState.negotiated) void refreshStatus();
  boardDock.repaint();
  dispatchDictation({ type: 'start', sinceSeq: store.head, now: Date.now() }); // everything read so far is backlog
  offerLiveSince = store.head; // #gui-offer-slip: a slip shown after this slides in
  syncDictationContext();
}

/* ── #gui-relaunch (T-2026-10-20-001, core/stale.ts): a stale tab after a stop-then-start ── */
let staleStop = false;
const reconnectBtn = (): HTMLElement => document.getElementById('reconnect-btn')!;
let staleCh: BroadcastChannel | null | undefined;
/**
 * The stale-tab channel of this origin. The wrapper's web views share one data store, so every page of the origin hears
 * it. The small session window never takes part (F7): it does not say "attached", answer "who", or react to a window that
 * reconnected, so a reconnect in Gnomon's own window cannot take away the small window's Reconnect key.
 */
function staleChannel(): BroadcastChannel | null {
  if (!staleChannelAllowed(swin !== null)) return null;
  if (staleCh === undefined) {
    staleCh = typeof BroadcastChannel === 'function' ? new BroadcastChannel(STALE_CHANNEL) : null;
    staleCh?.addEventListener('message', (e) => {
      const m = parseStaleMsg(e.data);
      if (m?.t === 'who' && client) staleCh?.postMessage({ t: 'attached' });
      else if (m?.t === 'attached' && !client && !staleStop) paintStale('reopened');
    });
  }
  return staleCh;
}
function paintStale(st: StaleState): void {
  const v = staleView(st);
  if (st === 'reopened') staleStop = true;
  showReconnect(v.text);
  let close = document.getElementById('reconnect-close');
  if (!close) {
    close = h(doc, 'button', { class: 'key', type: 'button' }, 'Close this tab') as unknown as HTMLElement;
    close.id = 'reconnect-close'; // Aegis L4: not through h()
    // a user click only; window.close() is allowed for a tab with one history entry, else the text says to continue there
    close.addEventListener('click', (e) => void (e.isTrusted && window.close()));
    reconnectBtn().after(close);
  }
  close.hidden = v.action !== 'close';
  reconnectBtn().hidden = v.action === 'close';
}
async function goStale(): Promise<void> {
  staleStop = false;
  staleChannel()?.postMessage({ t: 'who' });
  await watchStale({ fetchFn: (u) => fetch(u, { cache: 'no-store' }), origin: location.origin, onState: (st) => paintStale(st), stopped: () => staleStop || !!client });
}

function showReconnect(why: string): void {
  releaseBoot(); // no auth is coming until the person reconnects: show the shell
  setLink('none');
  put($('reconnect-why'), why);
  $('reconnect').hidden = false;
}

/* ── composer / new session ─────────────────────────────────────── */
/** true once the kernel took the message; `accepted` runs as the message goes out (never on an early return). */
async function send(textValue: string, accepted?: () => void): Promise<boolean> {
  if (!textValue.trim()) return false;
  // dictation: a draft with dictated turns for the focused session goes through the dictation send (one part per turn)
  if (dictationOn() && dict.focusedHere && dict.parts.length && hasDraft(dict)) {
    dispatchDictation({ type: 'sendNow', now: Date.now() });
    return false;
  }
  if (hasDraft(dict)) dispatchDictation({ type: 'sent', now: Date.now() }); // a typed message clears hold
  // never swallow a message silently: say why nothing was sent (dogfood: Enter on the kernel feed "did nothing")
  if (!client) {
    notice('not connected: nothing was sent', 'fail');
    return false;
  }
  if (!focused) {
    notice('no session focused: pick a session on the left or open a new one; nothing was sent', 'fail');
    return false;
  }
  accepted?.();
  const hsid = focused;
  const echo: Row = { seq: store.head + 0.5, kind: 'composer', connId: 'local', session: hsid, payload: textValue, at: new Date().toISOString() };
  local.push(echo);
  schedule(new Set([`transcript:${hsid}`]));
  try {
    stampEcho(echo, await client.call<{ turn?: unknown }>('session.send', { hsid, content: [{ text: textValue }] }));
    return true;
  } catch (err) {
    unsentEcho(echo, err);
    return false;
  }
}

/** review M1: the composer echo pairs with ITS turn.sent: stamp it with the turn id session.send returned. */
function stampEcho(echo: Row, r: { turn?: unknown } | null | undefined): void {
  if (typeof r?.turn !== 'string') return;
  echo.turn = r.turn;
  localRev++;
  schedule(new Set([`transcript:${echo.session}`]));
}
/** review M1: a refused or network-failed send is no turn: the echo stops waiting, the reason shows under it. */
function unsentEcho(echo: Row | null, err: unknown, hsid: string | undefined = echo?.session): void {
  if (echo) echo.unsent = true;
  localRev++;
  // founder report 2026-10-23: a refused voice SEND reads in plain words (core/capture.ts voiceRefusalText). Mika
  // 2026-10-23: only here, on the send path; in refusalText every voice-* refusal (an attach, an input change) read
  // "not sent by voice · … next: press Enter to send it"
  const why = err instanceof RpcError ? (voiceRefusalText(err.refusal) ?? refusalText(err.refusal)) : 'may not have been sent: the connection to the kernel failed';
  const voice = err instanceof RpcError ? voiceRefusalText(err.refusal) : null;
  // #gui-board-turn: the strip says the refusal's message (never its code), or the chat's own not-sent words
  const brief = refusalBrief({ voice, message: err instanceof RpcError ? err.refusal.message : null });
  if (echo || err instanceof RpcError) local.push({ seq: store.head + 0.6, kind: 'send.refused', connId: 'local', session: hsid, payload: why, brief });
  schedule(new Set([`transcript:${hsid}`]));
}

/** session.open; null when it opened, else the refusal (the New session sheet shows it in place). */
async function openSession(cwd: string, model: string): Promise<{ why: string; refusal: ShownRefusal | null } | null> {
  if (!client) return { why: 'not connected: nothing was sent', refusal: null };
  try {
    const r = await client.call<{ hsid: string }>('session.open', { cwd, model, attended: true });
    focus(r.hsid);
    return null;
  } catch (err) {
    // the sheet keeps the choice and shows the refusal in place (a changed claude binary: with its Review re-pin card key)
    return err instanceof RpcError ? { why: refusalText(err.refusal), refusal: err.refusal } : { why: 'session.open failed', refusal: null };
  }
}

/* ── New session sheet (#gui-folder-field, TD-2026-10-23-162) ─────────────────────────────────────────────────── */
let nsMounted: MountedFolderField | null = null;
let nsOpening = false;
/* #gui-room (design 2b): the sheet opened from a group's `+`. The folder is the group's own and is not chosen again;
   one fact line says who is already in that checkout. A refusal puts the folder field back, with the refusal in place. */
let nsGroup: GroupLaunch | null = null;
let nsGroupKey: string | null = null;
let nsGroupName = '';
let nsGroupChecked = false;
/** The New session folder field: recents, the kernel's chooser, a typed path (core/folder-field.ts). */
const nsField: FolderField = new FolderField({
  purpose: 'session',
  call: (req) => (client ? client.call('log.append', req) : Promise.reject(new Error('not connected'))),
  changed: () => paintNewSession(),
  // founder: every folder choice restores the claude model remembered for that folder
  chose: (real) => modelPicker?.onFolder(real),
});

function paintNewSession(): void {
  if (!nsMounted) nsMounted = mountFolderField(document, $('ns-folder'), nsField, { id: 'ns-ff', variant: 'recents', legend: { text: FF_COPY.legend, cls: 'meta' }, onEnter: (trusted) => void submitNewSession(trusted) });
  if ($('new-session-dialog').hidden) return;
  nsMounted.paint();
  const why = nsOpening ? null : nsField.whyOff();
  // the group's folder failed its check: the folder field shows why, and another folder can be chosen
  if (nsGroup && nsGroupChecked && why !== null) nsGroup = null;
  put($('ns-title'), nsGroup ? nsGroup.title : 'New session');
  $('ns-folder').hidden = nsGroup !== null;
  const factText = !nsGroup ? '' : !nsGroupChecked && !nsOpening ? `reading ${nsGroupName}…` : (nsGroup.fact ?? '');
  put($('ns-fact'), factText);
  $('ns-fact').hidden = factText === '';
  placeGroupSheet();
  const open = $<HTMLButtonElement>('ns-open');
  open.textContent = nsOpening ? FF_COPY.opening : FF_COPY.open;
  open.disabled = nsOpening || why !== null;
  if (nsOpening) open.setAttribute('aria-busy', 'true');
  else open.removeAttribute('aria-busy');
  put($('ns-why'), why ?? '');
}

/**
 * ⌘N, + New session, the palette, or a verified terminal hint: the sheet opens on the centre session's folder (C2).
 * `kept`: it reopens on the choice Review re-pin card held (the folder; its remembered model follows), Open focused.
 */
function openNewSessionSheet(kept: KeptChoice | null = null, group: { launch: GroupLaunch; key: string; name: string } | null = null): void {
  if (swin) return; // #session-window: the small window opens no new session
  nsGroup = group?.launch ?? null;
  nsGroupKey = group?.key ?? null;
  nsGroupName = group?.name ?? '';
  nsGroupChecked = false;
  nsField.reset();
  nsField.setStatus(status);
  nsOpening = false;
  $('new-session-dialog').hidden = false;
  if (!hintBox.note.hidden) nsField.setHint(hintBox.note.textContent ?? '', hintBox.input.value || null);
  if (kept) nsField.restore(kept);
  paintNewSession();
  if (kept) void nsField.settled().then(() => ((nsGroupChecked = true), paintNewSession(), $<HTMLButtonElement>('ns-open').focus()));
  if (group) paintSessions(); // its `+` reads pressed while the sheet is open
  modelPicker?.onDialogOpen();
  const centre = focused ? (store.sessions.get(focused)?.cwd ?? null) : null;
  void nsField.loadRecents(centre).then(() => paintNewSession());
  // the status may be older than the kernel's folder support (a fresh attach): read it once more
  if (!status) void refreshStatus().then(() => nsField.setStatus(status));
}

function closeNewSessionSheet(): void {
  $('new-session-dialog').hidden = true;
  nsField.closed();
  nsOpening = false;
  hintBox.input.value = '';
  // #gui-room: a sheet opened from a group's `+` gives focus back to that key (not after a session opened)
  const back = nsGroupKey;
  nsGroup = null;
  nsGroupKey = null;
  $('new-session-dialog').classList.remove('ns-hung');
  if (back) {
    railFocus = `[data-gadd="${CSS.escape(back)}"]`;
    paintSessions();
  }
}
/** #gui-room: `+` on a group: the sheet opens on the folder the page holds for that group, with Open focused once the kernel has checked it. */
function openGroupSheet(key: string): void {
  const g = railView?.groups.find((x) => x.key === key);
  const launch = g ? groupLaunch(g, railSessions) : null;
  if (!g || !launch) return;
  const choice = { real: launch.cwd, display: displayPath(launch.cwd), name: g.name, source: 'value' as const, when: '' };
  openNewSessionSheet({ chosen: choice, extra: [choice] }, { launch, key, name: g.name });
}
/** The group sheet hangs beside its `+` at desktop widths (a tab and a hairline tie it to the key); narrower, it is the centred sheet. */
function placeGroupSheet(): void {
  const dlg = $('new-session-dialog');
  const key = nsGroup && nsGroupKey ? $('session-list').querySelector<HTMLElement>(`[data-gadd="${CSS.escape(nsGroupKey)}"]`) : null;
  const r = key?.getBoundingClientRect();
  const hung = !!r && r.width > 0 && window.innerWidth > 900;
  dlg.classList.toggle('ns-hung', hung);
  if (!hung || !r) return;
  const top = Math.max(8, Math.min(r.top, window.innerHeight - 300));
  dlg.style.setProperty('--ns-top', `${Math.round(top)}px`);
  dlg.style.setProperty('--ns-key-top', `${Math.round(r.top)}px`);
  dlg.style.setProperty('--ns-left', `${Math.round(r.right + 12)}px`);
}

/** Open (a trusted press or Enter): the sheet stays open, busy "Opening…", until session.open answers. */
async function submitNewSession(trusted: boolean): Promise<void> {
  if (!trusted || nsOpening || $('new-session-dialog').hidden) return; // Aegis L2: the human's own submit only
  await nsField.settled();
  const cwd = nsField.value();
  if (cwd === null) return paintNewSession();
  const model = modelPicker ? modelPicker.openModel($<HTMLSelectElement>('ns-model').value) : $<HTMLSelectElement>('ns-model').value;
  if (model === null) return; // #gui-model-picker: an invalid custom id stays in the sheet with its reason
  modelPicker?.remember(cwd, model);
  nsOpening = true;
  nsField.setRefused(null);
  const refused = await openSession(cwd, model);
  nsOpening = false;
  if (refused === null) {
    nsGroupKey = null; // focus goes to the session that opened, not back to the group's key
    closeNewSessionSheet();
    clearCwdHint(hintTarget());
    return;
  }
  nsGroup = null; // #gui-room: a refusal shows in the folder field, in place
  // a refusal shows in place and keeps the choice (design-system folder-field never: a refusal that closes the sheet)
  // only a refusal of the FOLDER marks it ✕ and asks for another one (Open off, focus on the chosen row); any other
  // refusal (no kernel, a changed binary, a limit) keeps the folder as it was and Open enabled, focused for a retry
  const why = refused.why;
  // TD-2026-10-19-063: a changed claude binary is said in plain words; the kernel pre-staged a re-pin card, and the
  // line's one key closes this modal sheet and focuses exactly that card (never another; none when it names none)
  const repin = binaryChangedLine(refused.refusal?.data);
  if (repin) {
    const cardId = repin.cardId;
    nsField.setOpenFailed(repin.text, cardId ? { label: REPIN_COPY.key, title: REPIN_COPY.keyTitle, press: () => reviewRepinCard(cardId) } : undefined);
  } else if (/\bcwd\b/i.test(why)) nsField.setRefused(`${why.split(':')[0]}  ${nsField.state().chosen?.display || 'the folder'} is no longer there · next: choose the folder again`);
  else nsField.setOpenFailed(why);
  if (nsField.state().errorKey) ($('ns-folder').querySelector('[data-ff-act="error-key"]') as HTMLElement | null)?.focus();
  else if (nsField.state().refused) (($('ns-folder').querySelector('.ff-row[aria-checked="true"]') ?? $('ns-folder').querySelector('[data-ff-act="choose"]')) as HTMLElement | null)?.focus();
  else ($('ns-open') as HTMLButtonElement).focus();
}

/**
 * Review re-pin card: hold the sheet's choice against THAT card, close the sheet (it is modal: the stack is behind it)
 * and focus the card. Its allow reopens the sheet on the choice (repinReturn); deny or expiry does not.
 */
const repinReturn = new RepinReturn<KeptChoice>();
function reviewRepinCard(cardId: string): void {
  const k = nsField.keep();
  if (k) repinReturn.hold(cardId, k);
  closeNewSessionSheet();
  focusCard(cardId, 're-pin card');
}
store.onChange((what) => {
  if (repinReturn.cardId === null) return;
  for (const key of what) {
    const o = cardOutcomeOf(key);
    const kept = o ? repinReturn.outcome(o.cardId, o.decision) : null;
    // one Enter opens it: never opened for the human; a sheet they already reopened is left as it is
    if (kept && $('new-session-dialog').hidden) openNewSessionSheet(kept);
  }
});

/** Modal sheets that hide the stack: a card focus closes them first (ui/card-focus.ts uncoverStack). */
const stackCovers: CoveringSheet[] = [{ open: () => !$('new-session-dialog').hidden, close: () => closeNewSessionSheet() }];

/** The card with exactly this cardId in the stack, or null: never another card (ui/card-focus.ts). */
const cardInPile = (cardId: string): Element | null => cardIn($('stack'), cardId);

/**
 * Scroll to the card with exactly this cardId and focus its default key (Deny on a claim-mismatch card), else its
 * first key. Never decides, never focuses a different card: when it has not arrived yet, a warn names it (`what`) and
 * clears when it arrives (checkCardWait).
 */
function focusCard(cardId: string, what: CardLabel = 'card'): void {
  // G-DDL-08 (Aegis ruling 7): no programmatic card focus while a text is being typed on the board, so a card
  // arriving mid-word cannot take the next keystroke. The card stays where it is, in the stack.
  if (boardDock.cardBlocked()) return; // (it says a line: the card waits, the text is finished first)
  uncoverStack(stackCovers);
  const el = cardInPile(cardId);
  if (!el) {
    notice(notArrivedText(what), 'warn');
    if (noticeShown) cardWait = { cardId, toast: noticeShown };
    return;
  }
  el.scrollIntoView({ block: 'nearest' });
  ((el.querySelector('[data-default]') ?? el.querySelector('[data-decision]') ?? el) as HTMLElement).focus();
}

/**
 * #gui-local-model (rule form-says-where-the-card-is): Decide in the stack focuses the card GROUP, never its Allow,
 * so a second Enter cannot allow it.
 */
function focusCardGroup(cardId: string, what: CardLabel = 'grant card'): void {
  if (boardDock.cardBlocked()) return; // G-DDL-08: as focusCard
  uncoverStack(stackCovers);
  const el = cardInPile(cardId) as HTMLElement | null;
  if (!el) {
    notice(notArrivedText(what), 'warn');
    if (noticeShown) cardWait = { cardId, toast: noticeShown };
    return;
  }
  el.setAttribute('tabindex', '-1');
  el.scrollIntoView({ block: 'nearest' });
  el.focus();
}
/** The loops a turned-off local model stops: trusted, runnable, with a model step, while an endpoint serves loops. */
function loopsUsingLocal(): string[] {
  if (!localStatusOf(status).endpoints.some((e) => e.loops)) return [];
  return (loopsOf(status)?.loops ?? []).filter((x) => x.trustedHash && x.state !== 'invalid' && x.state !== 'waiting-trust' && x.shape?.nodes.some((n) => n.type === 'model')).map((x) => x.loopId);
}
/** A local.config card waiting from an earlier load: its request line and the entries it asked for (verified rows). */
function localCardRequest(cardId: string): { at: number; line: string; entries: ReturnType<typeof setupForm> | null } | null {
  const c = store.cards.get(cardId);
  const rr = c ? rootRowsOf(c.card) : null;
  if (!c || !rr || rr.action !== 'local.config') return null;
  const want = rr.detail?.endpoint;
  const local = (rr.rows[0]?.local ?? {}) as { endpoints?: Array<{ id: string; base: string; model: string; compat: string; loops?: boolean }> };
  const e = (local.endpoints ?? []).find((x) => x.id === want);
  if (!e) return null;
  const at = c.raisedAt ? Date.parse(c.raisedAt) : Date.now();
  const ep = { id: e.id, base: e.base, model: e.model, compat: e.compat, loops: e.loops === true };
  const was = localStatusOf(status).endpoints.find((x) => x.id === e.id);
  const entries = was ? { ...changeForm(was), base: ep.base, model: ep.model, compat: ep.compat, loops: ep.loops } : { ...setupForm(), ...ep, baseTyped: true, idTyped: true };
  return { at, line: requestLine(new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), ep), entries };
}

function focus(hsid: string | null): void {
  if (swin) hsid = swin.hsid; // #session-window: the small window's focus is its one session, and no other
  if (width) widths.save(transcriptId(), width, heights);
  focused = hsid;
  boardDock.sessionChanged(); // the board leaf follows the session: the open dimension is left and what it lost is said
  modPanelsFocus(hsid); // K3: the mod panels re-render for the new focus (the host joins it to the repo); first, so a later paint error never skips it
  paintModNotice(); // #gui-mod-setup: the line is the focused session's
  if (hsid) feedView = false;
  closeDrawers();
  closeModeMenu();
  closeVoiceMenu();
  paintMode();
  paintVoice();
  resetTranscript();
  paintSessions();
  void paintStack();
  syncDictationContext();
}

/* ── the growing composer (#gui-composer; core/composer.ts) ─────────── */
/** the ⤢ tall view (24 lines), per viewer */
let composerTall = prefs.get('composerTall') === true;
/** Fit the textarea to its text: it grows to 12 lines (24 in the tall view), then scrolls; the line count follows. */
function fitComposer(): void {
  const ta = $<HTMLTextAreaElement>('composer-text');
  const cs = getComputedStyle(ta);
  const px = (v: string): number => parseFloat(v) || 0;
  const edge = px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth);
  ta.style.height = 'auto';
  // empty, it is one line whatever the placeholder: a long "Reply to <title>…" wrapped at 1024 and made the empty
  // composer two lines tall with a "2 lines" count (Mika 2026-10-23; the placeholder stays on one line in styles.css)
  const own = ta.value === '' ? px(cs.lineHeight) + edge : ta.scrollHeight + px(cs.borderTopWidth) + px(cs.borderBottomWidth);
  // B1 at the caret: while the ghost mirror shows, the composer is as tall as the text WITH the live words
  const ghost = $('composer-ghost');
  if (!ghost.hidden) {
    ghost.style.width = `${ta.clientWidth}px`;
    ghost.style.height = 'auto';
  }
  const content = ghost.hidden ? own : Math.max(own, ghost.scrollHeight + px(cs.borderTopWidth) + px(cs.borderBottomWidth));
  let f = composerFit(content, px(cs.lineHeight), edge, composerTall);
  ta.style.height = `${f.heightPx}px`;
  if (composerTall && Math.min(f.lines, f.cap) > COMPOSER_LINES) {
    // the tall view never pushes send off the pane nor squeezes the conversation below TALL_FEED_MIN_PX (fitTallRoom)
    const pane = $('pane-transcript');
    const feed = pane.querySelector('.feed') as HTMLElement | null;
    const form = $('composer');
    const over = Math.max(0, form.getBoundingClientRect().bottom + px(getComputedStyle(form).marginBottom) - pane.getBoundingClientRect().bottom);
    f = fitTallRoom(f, px(cs.lineHeight), edge, TALL_FEED_MIN_PX - (feed?.clientHeight ?? TALL_FEED_MIN_PX) + over);
    ta.style.height = `${f.heightPx}px`;
  }
  ta.style.overflowY = f.scrolls ? 'auto' : 'hidden';
  // one row at the bottom right: the count only from 2 lines up (design-system composer)
  const lines = $('composer-lines');
  lines.hidden = !lineCountShown(f.lines);
  put(lines, lines.hidden ? '' : lineCountLabel(f.lines));
  $('composer').classList.toggle('tall', composerTall);
  const k = $('composer-tall');
  k.setAttribute('aria-pressed', String(composerTall));
  k.title = composerTall ? 'Tall view: up to 24 lines (again: back to 12)' : 'Tall view: up to 24 lines';
  placeGhost();
}
function toggleComposerTall(): void {
  composerTall = !composerTall;
  prefs.set({ composerTall });
  fitComposer();
}

/* ── voice dictation (TD-2026-10-20-262; core/dictation.ts) ────────── */
/** the stored auto-send delay, a SELECTION only: restoring it starts no countdown; else the default */
const storedDelay = (): number | null => {
  const d = pageDelay(prefs.get('dictationDelayMs'));
  return d === undefined ? parseDelay(null) : d;
};
let dict = initialDictation(storedDelay());
/** a delay restored while a draft is on the page waits until the draft is gone (a restored value starts no countdown) */
let delayWaiting: { ms: number | null } | null = null;
/** TD-2026-10-21-514: the voice preset (per machine) and a pending double-rAF visibility stamp */
let voicePreset = parsePreset(prefs.get('voicePreset') ?? null);
let capturePref = parseCapturePref(prefs.get('voiceCapture') ?? null);
/**
 * #config-prefs "Voice selections": true once a human gesture in THIS page load chose a rung. Until then a restored
 * liability preset (Send word, Pieces) is a selection only and the page acts as Dictate (core/prefs.ts actingPreset).
 */
let voiceChosen = false;
/** TD-2026-10-21-514: the capture kind the voice app is (re)started with, from the preset and the listening choice */
/** the preset the page ACTS on: a restored Send word or Pieces is Dictate until a trusted rung choice in this page load */
const actingVoicePreset = (): typeof voicePreset => actingPreset(voicePreset, { restored: prefs.kernel, chosenThisLoad: voiceChosen });
const currentCapture = (): 'ptt' | 'open' | 'toggle' => captureOf(voicePreset, capturePref);
/** a running voice app is restarted with the new capture kind (the kernel restarts it only when the kind changed) */
async function applyCapture(): Promise<void> {
  if (!client || !canAttach(status) || needsStart(clientOf(status))) return;
  await client.call('log.append', clientRequest('start', currentCapture())).catch((err: unknown) => notice(err instanceof RpcError ? refusalText(err.refusal) : 'the voice app was not restarted with the new listening mode', 'fail'));
}
/** the last ⌃⌥Return count seen (a baseline first: presses before this page never send) */
let sendNowsSeen: { n: number; epoch: string | null } | null = null;

/** TD-2026-10-21-514: the mic on/off from the GUI (palette, in-app `): the voice app toggles on a changed count. */
async function micToggle(trusted: boolean): Promise<void> {
  if (!trusted || !client || !canAttach(status)) return;
  try {
    await client.call('log.append', { kind: 'request.voice.client', payload: { op: 'mic-toggle' } });
    notice(null, 'info', { source: 'mic' }); // a stale "the mic was not toggled" goes once it works
  } catch (err) {
    notice(err instanceof RpcError ? refusalText(err.refusal) : 'the mic was not toggled', 'fail', { source: 'mic' });
  }
}

/** The Mic key switch: ⌃` (default, global) or a bare ` everywhere (opt-in, with its warning). */
async function setMicKey(bare: boolean, trusted: boolean): Promise<void> {
  if (!trusted || !client || !canAttach(status)) return;
  try {
    await client.call('log.append', { kind: 'request.voice.client', payload: { op: 'mic-key', bare } });
    // a bare ` is a warn (it types in no app while voice runs; the Voice settings keys row says so too)
    notice(bare ? 'Mic key: ` everywhere. While Gnomon voice runs, ` will not type in any app.' : 'Mic key: ⌃` (and ` inside Gnomon)', bare ? 'warn' : 'info', { source: 'mic-key' });
    await refreshStatus();
  } catch (err) {
    notice(err instanceof RpcError ? refusalText(err.refusal) : 'the mic key was not changed', 'fail', { source: 'mic-key' });
  }
}
/**
 * Founder request 2026-10-23: the human picks the voice input (null = follow the system default). The kernel keeps the
 * choice across restarts and the voice app moves the mic to it; the sheet's input row shows the result.
 */
/** #voice-reply-mode: Speak and show | Show only, the human's trusted press only; the kernel keeps it per kernel home (Aegis L3). */
async function setReplyMode(mode: ReplyMode, trusted: boolean): Promise<void> {
  if (!trusted) return;
  if (!client) return notice('not connected: the reply mode was not changed', 'fail');
  try {
    await client.call('log.append', replyModeRequest(mode));
    notice(mode === 'show' ? 'Replies: show only. Voice input stays on; replies are written, not spoken.' : 'Replies: spoken and shown.', 'info', { source: 'reply-mode' });
    await refreshStatus();
  } catch (err) {
    notice(err instanceof RpcError ? refusalText(err.refusal) : 'the reply mode was not changed', 'fail', { source: 'reply-mode' });
  }
  voiceSheet.repaint();
  paintVoice();
  paintVoiceMenu();
  // Mika Delta 10: the spoken part's tag says "not played" in Show only; mounted replies repaint with the new mode
  for (const it of items) if (it.said !== undefined) remountItem(it.key);
  paintTranscript();
}
async function selectInput(id: string | null, trusted: boolean): Promise<void> {
  if (!trusted || !client || !canAttach(status)) return;
  const name = id === null ? undefined : clientOf(status).mic.inputs.find((d) => d.id === id)?.name ?? clientOf(status).mic.chosenName ?? undefined;
  try {
    await client.call('log.append', { kind: 'request.voice.client', payload: { op: 'select-input', id, ...(name ? { name } : {}) } });
    await refreshStatus();
  } catch (err) {
    // Mika 2026-10-23: the kernel's plain words, no code (DESIGN.md principle 5, amended 2026-10-23)
    notice(err instanceof RpcError ? `the input was not changed: ${err.refusal.message}${err.refusal.next.length ? `\n  next: ${err.refusal.next.join(' · ')}` : ''}` : 'the input was not changed: the kernel did not answer', 'fail', { source: 'voice-input' });
  }
}
const micKeyBareOf = (st: unknown): boolean => (st as { voice?: { micKeyBare?: unknown } } | null)?.voice?.micKeyBare === true;
/** a bare ` in-app: only while this window is focused and focus is not in an editable field */
function editableFocus(): boolean {
  const a = document.activeElement as HTMLElement | null;
  return !!a && (a.isContentEditable || a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT');
}
let paintStamp = false;
let dictTimer: ReturnType<typeof setInterval> | null = null;
let dictTicks = 0;
let dictLive = '';

/** Only a first-party human connection dictates (a voice connection never gets these controls). */
function dictationOn(): boolean {
  return !!client && canAttach(status);
}

function dispatchDictation(e: DictationEvent): void {
  const prev = dict;
  dict = reduceDictation(dict, e);
  if (delayWaiting && !hasDraft(dict)) {
    dict = { ...dict, delayMs: delayWaiting.ms };
    delayWaiting = null;
  }
  const ta = $<HTMLTextAreaElement>('composer-text');
  // the composer shows the draft while its session is focused (a typed edit is already in it)
  if (dict.focusedHere && dict.text !== prev.text && ta.value !== dict.text && e.type !== 'userEdit') ta.value = dict.text;
  if (e.type === 'context' && !prev.focusedHere && dict.focusedHere && dict.parts.length && !ta.value) ta.value = dict.text; // back on the draft's session
  if (prev.focusedHere && !dict.focusedHere && prev.parts.length && ta.value === prev.text) ta.value = ''; // the draft waits off-screen
  // founder report 2026-10-23: the caret goes just after the words that landed, so continued speech flows on (focus is
  // never taken: an unfocused composer keeps this as its last caret)
  if (e.type === 'turnRow' && dict.caret !== null && dict.text !== prev.text && ta.value === dict.text) ta.setSelectionRange(dict.caret, dict.caret);
  if (dict.sending && !prev.sending) void sendDictation();
  syncDictationTimer();
  paintDictation();
  fitComposer();
  paintGhost();
  stampPainted();
}

/**
 * Founder report 2026-10-23: where dictated words land. Only while the composer shows this draft: the selection when
 * the composer has the focus (the words replace it), else the last caret it had, collapsed (a selection is never
 * replaced unseen: the words go after it). A textarea keeps its selection when it loses the focus, and a value the
 * page sets puts it at the end, so "never placed" is the end. undefined: the end.
 */
function composerCaret(): TextRange | undefined {
  const ta = $<HTMLTextAreaElement>('composer-text');
  if (!dict.focusedHere || ta.value !== dict.text) return undefined;
  const { selectionStart: a, selectionEnd: b } = ta;
  if (document.activeElement === ta) return { start: a, end: b };
  const at = ta.selectionDirection === 'backward' ? a : b;
  return { start: at, end: at };
}

/**
 * TD-2026-10-21-514: the send word may only send a draft that has been VISIBLE ≥ 1 s. Stamped after paint (a double
 * requestAnimationFrame: the frame after the one that painted it), only while the page is visible.
 */
function stampPainted(): void {
  if (paintStamp || dict.policy !== 'word' || dict.visibleSince !== null || !hasDraft(dict) || !dict.focusedHere || document.visibilityState !== 'visible') return;
  paintStamp = true;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      paintStamp = false;
      if (document.visibilityState === 'visible') dispatchDictation({ type: 'painted', now: Date.now() });
    }),
  );
}

/** TD-2026-10-21-514: the preset's send policy and the kernel-held send word reach the reducer. */
function syncVoicePolicy(): void {
  const policy = policyOf(actingVoicePreset());
  const word = sendWordOf(status);
  if (policy !== dict.policy || JSON.stringify(word) !== JSON.stringify(dict.sendWord)) dispatchDictation({ type: 'setPolicy', policy, sendWord: word, now: Date.now() });
}

function myPrincipal(): string | null {
  const p = (status as { principal?: unknown } | null)?.principal;
  return typeof p === 'string' ? p : null;
}

/** The preset a rung sets (per machine); the pill and the ladder follow the kernel's state, not this. */
function applyVoicePreset(p: typeof voicePreset): void {
  const capture = currentCapture();
  voicePreset = p;
  voiceChosen = true; // only chooseRungUi calls this, after its trusted-gesture check
  prefs.set({ voicePreset: p });
  syncVoicePolicy();
  // a paused preset the person chose again is on at once: the pill and the ladder say so even when nothing re-attaches
  paintVoice();
  if (!$('voice-menu').hidden) paintVoiceMenu();
  if (currentCapture() !== capture) void applyCapture();
}

/* ── the voice ladder and the Voice settings sheet (#gui-voice-ladder, #gui-voice-settings; Atelier 2026-10-21) ── */
/** the sheet's one open inline flow */
let vsFlow: 'teach' | 'enrol' | 'risk' | 'keys' | 'input' | null = null;
/** the rung waiting on a setup step (it is applied once the step is done) */
let pendingRung: Rung | null = null;
let riskAck = false;
let teach: TeachState | null = null;
let enrolName = '';
let enrolAgreed = false;
/** when this page last saw a heard voice turn (the pill's "heard Ns ago") */
let lastHeardAt: number | null = null;

/**
 * The voice liability acknowledgement (spec §11.3, a consent record). A kernel with the 8.3 surface (hello feature
 * `prefs`) holds it: the page reads status.voice.liabilityAck{at} and asks for it only from the human's explicit
 * gesture. It is not presence and the page unlocks nothing from it: the kernel checks its own row at attach. An older
 * kernel keeps the per-browser record, as before.
 */
let ackByKernel = false;
const liabilityAcked = (): boolean => (ackByKernel ? liabilityAckOf(status) !== null : acked(localStorage, myPrincipal()));
const liabilityAckedAt = (): string | null => (ackByKernel ? (liabilityAckOf(status)?.at ?? null) : ackedAt(localStorage, myPrincipal()));
/** Record the acknowledgement: ONLY from the human's explicit gesture (the risk check's "I understand", the teach flow's save). */
async function recordLiabilityAck(trusted: boolean): Promise<boolean> {
  if (!trusted) return false;
  if (!ackByKernel) {
    const me = myPrincipal();
    if (!me) return false;
    recordAck(localStorage, me);
    return true;
  }
  if (liabilityAckOf(status) !== null) return true; // the kernel holds it for the current text
  if (!client) return notice('not connected: the acknowledgement was not recorded', 'fail', { source: 'voice' }), false;
  try {
    await client.call('log.append', liabilityAckRequest());
    await refreshStatus();
    return liabilityAckOf(status) !== null;
  } catch (err) {
    notice(err instanceof RpcError ? refusalText(err.refusal) : 'the acknowledgement was not recorded', 'fail', { source: 'voice' });
    return false;
  }
}
const readiness = (): Readiness => ({ acked: liabilityAcked(), sendWord: sendWordOf(status) });
const RUNG_OF_PRESET: Readonly<Record<typeof voicePreset, Rung>> = Object.freeze({ talk: 'talk', dictate: 'dictate', 'send-word': 'word', pieces: 'pieces' });

/**
 * Choose a rung (the ladder, the palette): ready → the preset and the voice state in one gesture; not ready → the
 * sheet opens at the section that makes it ready (the rung waits there and is applied once that is done).
 */
async function chooseRungUi(r: Rung, trusted: boolean): Promise<void> {
  if (!trusted) return;
  const c = chooseRung(r, readiness());
  if (c.kind === 'setup') {
    closeVoiceMenu(false);
    return openVoiceSettings(c.section, r);
  }
  closeVoiceMenu(true);
  const p = presetOfRung(r);
  if (p) applyVoicePreset(p);
  const to = stateOfRung(r);
  await setVoice(to, voiceTargetFor(to), true, sendOfRung(r));
}

/** Open the Voice settings sheet, at a section; a not-ready rung opens that section's inline step. */
function openVoiceSettings(section?: SheetSection, rung: Rung | null = null): void {
  settings.close();
  pendingRung = rung;
  if (section === 'sendword' && rung) startTeachFlow();
  else if (section === 'risk') setFlow('risk');
  voiceSheet.open(section);
}

/** One inline flow at a time: leaving the send-word teaching clears its trial (it never outlives the row). */
function setFlow(f: typeof vsFlow): void {
  if (vsFlow === 'teach' && f !== 'teach') void endTeach();
  if (vsFlow === 'enrol' && f !== 'enrol') void closeEnrol(true);
  vsFlow = f;
  if (f === 'risk') riskAck = liabilityAcked();
  syncEnrolPoll();
}

function sheetView(): SheetView {
  const v = voiceStatusOf(status);
  const c = clientOf(status);
  const r = readiness();
  const rows = sheetRows({ ...r, ackedAt: liabilityAckedAt(), enrolled: c.enrolled, reteach: enrolNudgeOf(c) === 'reteach', micKeyBare: micKeyBareOf(status), capture: capturePref, delayMs: dict.delayMs, hotkey: v.hotkey, attachable: canAttach(status), client: c, replyMode: replyModeOf(status) });
  let flow: FlowView | null = null;
  if (vsFlow === 'teach' && teach) flow = { kind: 'teach', s: teach, attached: v.hsid !== null };
  else if (vsFlow === 'enrol' && store.enrol) flow = { kind: 'enrol', s: store.enrol, name: enrolName, agreed: enrolAgreed, enrolled: c.enrolled, forgetArmed, level: null };
  else if (vsFlow === 'risk') flow = { kind: 'risk', rung: pendingRung === 'word' || pendingRung === 'pieces' ? pendingRung : null, ack: riskAck, word: r.sendWord?.text ?? null };
  else if (vsFlow === 'keys') flow = { kind: 'keys', bare: micKeyBareOf(status) };
  else if (vsFlow === 'input') flow = { kind: 'input', choices: inputChoices(c), on: c.mic.on };
  return { rows, flow, delayMs: dict.delayMs, attachable: canAttach(status) };
}

/** A press in the sheet (trusted gestures only, G-GUI-04). */
function sheetAct(action: string, value: string, trusted: boolean): void {
  if (!trusted) return;
  if (action === 'act') {
    if (value === 'enrol') openEnrolFlow();
    else if (value === 'sendword') {
      pendingRung = null;
      startTeachFlow();
    } else if (value === 'keys') setFlow('keys');
    else if (value === 'input') setFlow('input');
    else if (value === 'risk') {
      pendingRung = null;
      setFlow('risk');
    } else if (value === 'listen.open' || value === 'listen.toggle') {
      capturePref = value === 'listen.toggle' ? 'toggle' : 'open';
      prefs.set({ voiceCapture: capturePref });
      void applyCapture();
    } else if (value === 'reply.show' || value === 'reply.speak') void setReplyMode(value === 'reply.show' ? 'show' : 'speak', trusted);
  } else if (action === 'pick') void teachStep({ type: 'pick', text: value });
  else if (action === 'teach') {
    if (value === 'common-yes' || value === 'common-no') void teachStep({ type: 'confirmCommon', yes: value === 'common-yes' });
    else if (value === 'retry') void retryTeach();
    else if (value === 'other') void endTeach().then(() => ((teach = initialTeach(liabilityAcked(), liabilityAckedAt())), (vsFlow = 'teach'), voiceSheet.repaint()));
    else if (value === 'save') void submitTeach(true);
    else if (value === 'cancel') setFlow(null);
  } else if (action === 'variant') {
    if (teach) teach = reduceTeach(teach, { type: 'keepVariant', variant: value.slice(2), on: value.startsWith('1:') });
  } else if (action === 'ack') {
    const [which, on] = value.split(':');
    if (which === 'teach' && teach) teach = reduceTeach(teach, { type: 'ack', on: on === '1' });
    else if (which === 'risk') riskAck = on === '1';
  } else if (action === 'risk') {
    if (value === 'go') return void submitRisk(trusted);
    setFlow(null);
  } else if (action === 'enrol') {
    if (value === 'go') void submitEnrol(true);
    else setFlow(null);
  } else if (action === 'agree') enrolAgreed = value === '1';
  else if (action === 'forget') void forgetVoice(value, true);
  else if (action === 'mickey') void setMicKey(value === 'bare', true);
  else if (action === 'delay') setDictationDelay(parseDelay(value));
  else if (action === 'keys') setFlow(null);
  else if (action === 'input') void selectInput(value || null, true);
  else if (action === 'input-done') setFlow(null);
  voiceSheet.repaint();
}

/** The risk check (Pieces, or a review): "I understand" records the acknowledgement; a waiting rung then turns on. */
async function submitRisk(trusted: boolean): Promise<void> {
  if (!trusted || !riskAck || !myPrincipal()) return;
  if (!(await recordLiabilityAck(trusted))) return voiceSheet.repaint(); // not recorded: the check stays open, the reason is a toast
  const r = pendingRung;
  pendingRung = null;
  setFlow(null);
  voiceSheet.repaint();
  if (r) {
    voiceSheet.close();
    void chooseRungUi(r, true);
  }
}

/* ── teaching the send word, inline (pick, the kernel's attended trial counts the takes, risk check, save) ── */
function teachOpen(): boolean {
  return teach !== null && vsFlow === 'teach' && voiceSheet.isOpen();
}
function startTeachFlow(): void {
  setFlow('teach');
  teach = initialTeach(liabilityAcked(), liabilityAckedAt());
}
/** Leave the teaching: a trial word never outlives the row (an unsaved 'done' included). */
async function endTeach(): Promise<void> {
  const was = teach;
  teach = null;
  if (vsFlow === 'teach') vsFlow = null;
  if (client && was && was.step !== 'pick' && was.step !== 'confirm-common') await client.call('log.append', { kind: 'request.voice.sendword', payload: { op: 'clear', trial: true } }).catch(() => undefined); // Aegis L-2: only the trial; the held word stays
}
async function teachStep(e: TeachEvent): Promise<void> {
  if (!teach) return;
  const prev = teach;
  teach = reduceTeach(teach, e);
  // entering the takes: the kernel starts the attended trial (it counts every take; status.voice.sendWordTrial)
  if (client && teach.step === 'takes' && prev.step !== 'takes' && e.type !== 'status') await startTrial(teach.word);
  voiceSheet.repaint();
}
async function startTrial(word: string): Promise<void> {
  if (!client) return;
  await client
    .call('log.append', { kind: 'request.voice.sendword', payload: { op: 'start', word, trial: true } })
    .then(() => refreshStatus())
    .catch((err: unknown) => {
      if (teach) teach = { ...(teach as TeachState), hint: err instanceof RpcError ? refusalText(err.refusal) : 'the voice app could not be told the word' };
    });
}
/** A fresh trial of the same word (the kernel keeps a live trial's count, so it is cleared first). */
async function retryTeach(): Promise<void> {
  if (!client || !teach || teach.step !== 'exhausted') return;
  const word = teach.word;
  await client.call('log.append', { kind: 'request.voice.sendword', payload: { op: 'clear', trial: true } }).catch(() => undefined);
  teach = { ...initialTeach(teach.prior, teach.ackedAt), ack: teach.ack, step: 'takes', word };
  voiceSheet.repaint();
  await startTrial(word);
  voiceSheet.repaint();
}
async function submitTeach(trusted: boolean): Promise<void> {
  if (!trusted || !teach || !client) return;
  const commit = teachCommit(teach); // a take heard as the word AND the risk box ticked
  if (!commit) return;
  try {
    await client.call('log.append', { kind: 'request.voice.sendword', payload: commit });
    await recordLiabilityAck(trusted); // the risk check right before save is the acknowledgement (this trusted press)
    teach = null;
    vsFlow = null;
    await refreshStatus();
    const r = pendingRung;
    pendingRung = null;
    if (r) {
      voiceSheet.close();
      void chooseRungUi(r, true);
    } else notice('send word saved');
  } catch (err) {
    if (teach) teach = reduceTeach(teach, { type: 'saveRefused', reason: err instanceof RpcError ? refusalText(err.refusal) : 'the send word was not saved', code: err instanceof RpcError ? err.refusal.reason : null });
  }
  voiceSheet.repaint();
}
/** While the trial listens, a voice turn is a take (never a draft): the kernel counted it; re-read its trial. */
function teachHeard(): void {
  void refreshStatus();
}

/** A live row: a dictated turn for the composer, or the draft session's streaming (resets the ring). */
function dictationRow(r: Row): void {
  // the send-word dialog is listening: this turn is a take (the kernel stamps trialTake), never a draft
  // the send-word row is open: nothing heard becomes a composer draft. Only while the kernel's trial listens is a turn a
  // take (it counts it; the heard text is read from status.voice.sendWordTrial.last, take rows are hash-only); once the
  // trial is ready or exhausted the kernel treats turns as ordinary, and the row still keeps them out of the draft
  if (r.kind === 'voice.turn.user' && teachOpen()) {
    if (r.seq > dict.lastSeq) dict = { ...dict, lastSeq: r.seq };
    if (teach?.step === 'takes') teachHeard();
    return;
  }
  const tp = r.payload && typeof r.payload === 'object' ? (r.payload as Record<string, unknown>) : null;
  if (r.kind === 'voice.turn.user' && tp?.trialTake !== true) lastHeardAt = Date.now(); // the pill's "heard Ns ago"
  if (!dictationOn()) return;
  const now = Date.now();
  if (r.kind === 'voice.turn.user') {
    const p = r.payload && typeof r.payload === 'object' ? (r.payload as Record<string, unknown>) : null;
    // Aegis 2026-10-21 privacy: a draftOnly row is hash-only; its words come from status.voice.unverified (releaseTurnRows)
    voiceRowQueue.push({ seq: r.seq, hsid: r.session ?? (typeof p?.hsid === 'string' ? p.hsid : null), payload: r.payload, at: now });
    flushVoiceRows();
  }
  if (dict.hsid && r.session === dict.hsid) dispatchDictation({ type: 'busy', busy: store.sessions.get(dict.hsid)?.state === 'streaming', now });
}

/** Live voice.turn.user rows waiting for an unverified voice's words (status.voice.unverified), released in order. */
let voiceRowQueue: QueuedTurnRow[] = [];
let voiceRowTimer: ReturnType<typeof setTimeout> | null = null;
function flushVoiceRows(): void {
  const now = Date.now();
  const { ready, rest } = releaseTurnRows(voiceRowQueue, unverifiedTextsOf(status), now);
  voiceRowQueue = rest;
  // founder report 2026-10-23: each turn lands at the composer's caret (read per turn: the last one moved it)
  for (const q of ready) {
    const at = composerCaret();
    dispatchDictation({ type: 'turnRow', seq: q.seq, hsid: q.hsid, payload: q.payload, now, ...(at ? { at } : {}) });
  }
  // a row still waits for its words: re-read status soon (the kernel holds them in memory, human class only)
  if (rest.length && !voiceRowTimer)
    voiceRowTimer = setTimeout(() => {
      voiceRowTimer = null;
      void refreshStatus().then(flushVoiceRows);
    }, 200);
}

/** status.voice: the attached session, the voice app's activity and the ⌃⌥H count; the GUI's focused session. */
function syncDictationContext(): void {
  const now = Date.now();
  const on = dictationOn();
  dispatchDictation({ type: 'context', attached: on ? voiceStatusOf(status).hsid : null, focused, now });
  if (!on) return;
  syncVoicePolicy();
  const d = dictationStatusOf(status);
  if (d.activity !== dict.activity) dispatchDictation({ type: 'activity', activity: d.activity, now });
  if (d.holdToggles !== null && (d.holdToggles !== dict.holdToggles || d.epoch !== dict.holdEpoch)) dispatchDictation({ type: 'holdToggle', count: d.holdToggles, epoch: d.epoch, now });
  // TD-2026-10-21-514: ⌃⌥Return in the voice app sends the draft through the one send path (a hand origin)
  if (d.sendNows !== null) {
    const fresh = sendNowsSeen !== null && sendNowsSeen.epoch === d.epoch && d.sendNows > sendNowsSeen.n;
    sendNowsSeen = { n: d.sendNows, epoch: d.epoch };
    // Aegis M-5: a voice-origin send of an unedited draft; an edited one is held for Enter
    if (fresh && hasDraft(dict) && dict.focusedHere) dispatchDictation({ type: 'sendNowKey', now });
  }
}

function setDictationDelay(d: number | null): void {
  delayWaiting = null;
  prefs.set({ dictationDelayMs: prefDelay(d) });
  dispatchDictation({ type: 'setDelay', delayMs: d, now: Date.now() });
  if (!$('voice-menu').hidden) paintVoiceMenu();
  voiceSheet.repaint();
  // TD-2026-10-20-125: the delay applies to Talk (push-to-talk) only; open-mic speech always waits for Enter / Send
  notice(d === null ? 'dictation: auto-send off (Send or Enter sends)' : `dictation: Talk auto-sends after ${delayLabel(d)} of silence; Dictate waits for Enter`);
}

/** While a draft exists: tick the ring (100 ms) and re-read status about every 300 ms (the ENROL_POLL_MS precedent). */
function syncDictationTimer(): void {
  const want = dict.parts.length > 0 && dictationOn();
  if (want && !dictTimer)
    dictTimer = setInterval(() => {
      dispatchDictation({ type: 'tick', now: Date.now() });
      if (++dictTicks % Math.max(1, Math.round(DICTATION_POLL_MS / 100)) === 0) void refreshStatus();
    }, 100);
  else if (!want && dictTimer) {
    clearInterval(dictTimer);
    dictTimer = null;
  }
}

/** The send the draft asked for: one part per dictated turn (unedited) or the edit as one part, source voice. */
async function sendDictation(): Promise<void> {
  const req = sendRequest(dict);
  if (!client || !req) return dispatchDictation({ type: 'sendFailed', now: Date.now() });
  // an edited draft's words are the human's: this page echoes them (🎙✎); unedited turns become the 🎙 bubbles
  // an edited draft is the human's own text (one part; the kernel attributes nothing, Aegis L1): echoed as typed
  const echo: Row | null = dict.edited ? { seq: store.head + 0.5, kind: 'composer', connId: 'local', session: req.hsid, payload: dict.text, at: new Date().toISOString() } : null;
  if (echo) local.push(echo);
  schedule(new Set([`transcript:${req.hsid}`]));
  try {
    // TD-2026-10-21-514 ($send-by-word): the claim first; the kernel consumes the word and stamps this send voice-origin
    const claim = sendClaim(dict);
    if (claim) await client.call('log.append', { kind: 'request.voice.send.claim', payload: claim });
    const r = await client.call<{ turn?: unknown }>('session.send', req);
    if (echo) stampEcho(echo, r);
    dispatchDictation({ type: 'sent', now: Date.now() });
    // Aegis M3: the composer shows exactly the reducer's text: the in-flight edit (held) or the turns heard in flight
    const ta = $<HTMLTextAreaElement>('composer-text');
    if (dict.focusedHere) ta.value = dict.text;
    fitComposer();
  } catch (err) {
    unsentEcho(echo, err, req.hsid);
    if (!(err instanceof RpcError)) notice('the dictated draft was not sent; it stays in the composer', 'fail');
    dispatchDictation({ type: 'sendFailed', now: Date.now() });
    const ta = $<HTMLTextAreaElement>('composer-text');
    if (dict.focusedHere && !ta.value) ta.value = dict.text; // the draft stays in the composer
    fitComposer();
    schedule(new Set([`transcript:${req.hsid}`]));
  }
}

/** The ring, [Hold]/[Resume] (per draft state), the aria-live countdown and the pill's "draft waiting" note. */
function paintDictation(): void {
  const on = dictationOn() && dict.parts.length > 0;
  const bar = $('dictation');
  bar.hidden = !on || !dict.focusedHere;
  const now = Date.now();
  // $send-by-pieces: the piece ring drains toward the gap that sends the piece
  const frac = draftControls(dict).pieceRing ? pieceFraction(dict, now) : ringFraction(dict, now);
  const rem = ringRemaining(dict, now);
  const controls = draftControls(dict);
  $('dictation-ring').hidden = frac === null || !(controls.ring || controls.pieceRing);
  if (frac !== null) $('dictation-arc').setAttribute('stroke-dashoffset', String(Math.round(frac * 1000) / 10));
  put($('dictation-secs'), rem === null ? '' : `${Math.ceil(rem / 1000)} s`);
  const line = on ? liveLine(dict, now) : '';
  if (line !== dictLive) put($('dictation-live'), (dictLive = line)); // a changed line only: the live region speaks once a second at most
  // Mika: a mixed draft's note quotes the unverified words (truncated); the full words are the title
  const uq = on ? unverifiedQuote(dict) : null;
  const iq = on && !uq ? inheritedQuote(dict) : null; // Aegis H-1: the cut quote's full words, the same way
  const uw = on && dict.policy === 'word' && dict.sendWord ? uncheckedWords(dict) : null; // TD-2026-10-23-496: the note says 'some words'; these are they
  if (uw) $('dictation-live').title = `not checked as you: ${uw}`;
  else if (uq) $('dictation-live').title = `unverified voice: ${uq.full}`;
  else if (iq) $('dictation-live').title = `not checked as you: ${iq.full}`;
  else $('dictation-live').removeAttribute('title');
  // one send control (the composer's send); [Hold] / [Resume] only beside a push-to-talk countdown (DRAFT_CONTROLS)
  const hold = $('dictation-hold');
  hold.hidden = controls.hold === null;
  put(hold, controls.hold === 'resume' ? 'Resume' : 'Hold');
  hold.setAttribute('aria-pressed', String(controls.hold === 'resume'));
  bar.classList.toggle('held', controls.hold === 'resume');
  ($('composer-send') as HTMLButtonElement).disabled = dict.sending;
  // board header-5b: a draft waiting on another session is the pill's fact (never a loose header note)
  if (draftWaitingOf() !== draftWaitingShown) paintVoice();
}
let draftWaitingShown: string | null = null;
/** The session a dictated draft waits on (core/dictation.ts dictationNote 'draft waiting'), by its short name, or null. */
function draftWaitingOf(): string | null {
  const on = dictationOn() && dict.parts.length > 0;
  return on && dict.hsid && dictationNote(dict) === 'draft waiting' ? sessionName(dict.hsid) : null;
}

/** TD-2026-11-29-483: the kernel's notify row for a claude-binary re-pin that passed with no card (repinNoticeOf). */
function repinRow(r: { kind: string; payload?: unknown; principal?: string }): void {
  if (!isKernelPrincipal(r.principal, kernelPrincipalOf(session?.principal))) return;
  const text = repinNoticeOf(r);
  if (!text) return;
  // Aegis #158 (the auto-pass's condition): one key reverts to the previous copy, which stays on disk
  const req = repinRevertRequestOf(r);
  const t = { handle: null as unknown as ToastHandle };
  t.handle = toasts().show(text, {
    kind: 'info',
    ...(req
      ? {
          key: {
            label: REPIN_TOAST.key,
            ariaLabel: REPIN_TOAST.ariaLabel,
            onPress: (e: MouseEvent) => {
              const k = t.handle.keyEl;
              if (!e.isTrusted || !k || k.getAttribute('aria-disabled') === 'true') return; // G-GUI-04; once per press
              if (!client) return void notice('Not reverted: nothing was sent, Gnomon is not connected · next: try again once it is', 'fail', { source: 'repin-revert' });
              k.setAttribute('aria-disabled', 'true');
              k.setAttribute('aria-busy', 'true');
              k.textContent = REPIN_TOAST.reverting;
              client
                .call('log.append', req)
                .then(() => t.handle.update(REPIN_TOAST.reverted, { dropKey: true }))
                .catch((err: unknown) => {
                  k.removeAttribute('aria-disabled');
                  k.removeAttribute('aria-busy');
                  k.textContent = REPIN_TOAST.key;
                  notice(`Not reverted: ${err instanceof RpcError ? err.refusal.message ?? err.message : 'Gnomon did not answer'}`, 'fail', { source: 'repin-revert' });
                });
            },
          },
        }
      : {}),
  });
}

/** #gui-rules-view: rows that change status.rules re-read it; a kernel enabled{cause:'expired'} is a 6 s toast. */
function rulesRow(r: { kind: string; payload?: unknown; principal?: string }): void {
  if (!RULE_ROW_KINDS.has(r.kind)) return;
  if (isKernelPrincipal(r.principal, kernelPrincipalOf(session?.principal))) {
    const text = expiryToastOf(r, rulesStatusOf(status));
    if (text) toasts().show(text, { kind: 'info', key: { label: 'see Rules', onPress: (e: MouseEvent) => e.isTrusted && settings.open('rules') } });
  }
  void refreshStatus();
}

/**
 * C6'b1 (#gui-capability-browser): a kernel-signed session.mcp{state:'failed'} of a running local session this human
 * opened is a fail toast "<server> stopped: <short cause>" whose key "see Tools" opens the drawer at that server.
 */
function mcpFailRow(r: { kind: string; payload?: unknown; principal?: string }): void {
  if (r.kind !== 'session.mcp' || !isKernelPrincipal(r.principal, kernelPrincipalOf(session?.principal))) return;
  const t = mcpFailToastOf(r);
  if (!t || toolsSessionOf(t.hsid)?.access !== 'owner') return;
  toasts().show(t.text, { kind: MCP_FAIL_TOAST.kind, key: { label: MCP_FAIL_TOAST.key, onPress: (e: MouseEvent) => e.isTrusted && toolsDrawer?.openServer(t.hsid, t.server, true) } });
}

/**
 * C6'b2-2 (Mika, toast variant rule-ran): a kernel-signed approval.auto{modeRef:'rule:…'} for an MCP tool of a local
 * session this human opened is a toast "ran by rule · {tool} on {server} · by you from / | by the model" (C6'a2-4: the
 * row's author; a toast that saw both says "by you and the model"): warn
 * for a tool that can't be undone, else info. Its one key, Revoke, removes the rule (request.rules.apply{remove}: it
 * only tightens, no presence). Repeated passes of one rule update ONE toast ("ran 4 times by rule"), never a flood.
 */
const ruleToasts = new Map<string, { n: number; by: RuleRanBy; handle: ToastHandle }>();
function ruleRanRow(r: { kind: string; payload?: unknown; principal?: string }): void {
  if (r.kind !== 'approval.auto' || !isKernelPrincipal(r.principal, kernelPrincipalOf(session?.principal))) return;
  const t = ruleRanOf(r);
  if (!t || toolsSessionOf(t.hsid)?.access !== 'owner') return;
  const had = ruleToasts.get(t.ruleId);
  if (had?.handle.present) {
    had.n++;
    had.by = ruleRanByMerge(had.by, t.by);
    if (had.handle.keyEl) had.handle.update(ruleRanText(t, had.n, had.by), { said: ruleRanText(t, had.n, had.by, { full: true }) }); // a Revoke in flight or done keeps its words
    return;
  }
  const cls = rulesStatusOf(status).rules.find((x) => x.ruleId === t.ruleId)?.class ?? null;
  const entry = { n: 1, by: t.by as RuleRanBy, handle: null as unknown as ToastHandle };
  entry.handle = toasts().show(ruleRanText(t, 1, entry.by), {
    said: ruleRanText(t, 1, entry.by, { full: true }),
    kind: RULE_RAN_TOAST.kind(cls),
    variant: 'rule-ran',
    key: {
      label: RULE_RAN_TOAST.key,
      ariaLabel: RULE_RAN_TOAST.keyName(t),
      onPress: (e: MouseEvent) => {
        const k = entry.handle.keyEl;
        if (!e.isTrusted || !k || k.getAttribute('aria-disabled') === 'true') return; // G-GUI-04; once per press
        if (!client) return void notice('Not removed: nothing was sent, Gnomon is not connected · next: try again once it is', 'fail', { source: 'rule-revoke' });
        k.setAttribute('aria-disabled', 'true');
        k.setAttribute('aria-busy', 'true');
        k.textContent = RULE_RAN_TOAST.removing;
        client
          .call('log.append', ruleRevokeRequest(t.ruleId))
          .then(() => {
            entry.handle.update(RULE_RAN_TOAST.removed, { dropKey: true });
            void refreshStatus();
          })
          .catch((err: unknown) => {
            k.removeAttribute('aria-disabled');
            k.removeAttribute('aria-busy');
            k.textContent = RULE_RAN_TOAST.key;
            notice(ruleRevokeFailWords(err instanceof RpcError ? err.refusal.reason : null, !(err instanceof RpcError)), 'fail', { source: 'rule-revoke' });
          });
      },
    },
  });
  ruleToasts.set(t.ruleId, entry);
}

/** C5'b: a kernel-signed tool.trust{op:'dropped'} (launch or tools changed) is a warn toast; Trust again… opens its row. */
function trustDropRow(r: { kind: string; payload?: unknown; principal?: string }): void {
  if (r.kind !== 'tool.trust' || !isKernelPrincipal(r.principal, kernelPrincipalOf(session?.principal))) return;
  const t = trustDropToastOf(r, status);
  if (!t) return;
  toasts().show(t.text, {
    kind: TRUST_DROP_TOAST.kind,
    key: {
      label: TRUST_DROP_TOAST.key,
      onPress: (e: MouseEvent) => {
        if (!e.isTrusted) return;
        settings.open(MCP_SECTION);
        // the server's own row: its Trust… key (or its first key while trust waits on a new listing)
        const v = t.id.replace(/["\\]/g, '\\$&');
        const sec = document.querySelector(`#settings-body [data-section="${MCP_SECTION}"]`);
        const k = (sec?.querySelector(`[data-lm-act="mcp:trust"][data-lm-value="${v}"]`) ?? sec?.querySelector(`[data-lm-value="${v}"]`)) as HTMLElement | null;
        k?.scrollIntoView({ block: 'center' });
        k?.focus({ preventScroll: true });
      },
    },
  });
}

/** #gui-session-hide (Aegis condition 4): status.sessionsHidden is the authority as of status.log.seq */
function hiddenFromStatus(st: Record<string, unknown> | null): void {
  const lg = st?.log && typeof st.log === 'object' ? (st.log as Record<string, unknown>) : null;
  store.setHiddenStatus(st?.sessionsHidden, lg?.seq);
}

/* ── run mode (§11.4 control, §11.5 ⇧Tab; P8-D86/D87) ─────────────── */
/** #gui-outside-ledger: the focused session's hold as last painted (refreshStatus repaints the transcript when it moves) */
let lastHeld: string | null = null;
/** The control's state is the kernel's status.runModes only (never a guess): re-read on a mode row (store 'modes'). */
async function refreshStatus(): Promise<void> {
  // Aegis L2 (862ef85a): with no connection a status read cannot happen, so every status poll stops here too
  if (!client) return stopStatusPolls();
  try {
    status = await client.call<Record<string, unknown>>('status');
    statusAt = Date.now(); // Aegis L2: the capture overlay ages from here (a failed read keeps the old status)
    hiddenFromStatus(status);
    roomState.setStatus(status.rooms, store.head); // #gui-room: each entry is checked again before use
  } catch {
    /* keep the last status; the control shows what it last knew */
  }
  paintMode();
  paintVoice();
  paintSessions();
  // #gui-outside-ledger (Luna 824 §3): the hold is status-only; the working key repaints when it starts or ends
  const held = heldSince(focused);
  if (held !== lastHeld) {
    lastHeld = held;
    paintTranscript();
  }
  paintClickApprovals();
  if (teach) teach = reduceTeach(teach, { type: 'status', status }); // the kernel's one take counter
  voiceSheet.repaint();
  standingFeed.repaint(); // F6: today's grant (status.standing)
  localModel.statusChanged(); // #gui-local-model: a card waiting from an earlier load; the check after an Allow
  rulesUi = rulesReconcile(rulesUi, rulesStatusOf(status), (cardId) => store.cards.has(cardId)); // #gui-rules-view
  apps.statusChanged(); // #gui-connected-apps: how a pairing ended; its clock and polls
  mcpServers.reconcile(); // #gui-mcp-servers: marks for servers gone, broken or already on drop
  paintModNotice(); // #gui-mod-setup: the session's line for a mod server it does not have
  settings.repaint(); // #gui-settings: the sheet re-reads the same status
  modsPanel.repaint(); // #gui-mods-panel: installed / available / pending
  modPanelsStatus(status); // a mod installed, paused or removed: its views (and the Workshop key) follow
  paintLoopsWord(); // #gui-loops: the header's loops word, the leaf, the edge tab and the stack's loop pieces
  loopsView.repaint();
  roomPanel.repaint(); // #gui-room: the leaf is the kernel's status as of this read
  if (loopStackSig() !== stackLoopSig) void paintStack();
  syncDictationContext();
  foldVoiceReports();
  syncSpeakPoll();
  syncClientPoll();
}

/* ── Stop speaking (T-2026-10-19-026; core/voice.ts) ───────────────── */
let speakPoll: ReturnType<typeof setInterval> | null = null;
let speakWatchUntil: number | null = null;
/** A voice row arrived: re-read status for a short window so a reply that starts speaking shows its ⏹. */
function watchSpeech(): void {
  speakWatchUntil = Date.now() + SPEAK_WATCH_MS;
  syncSpeakPoll();
}
/** One status read in flight at a time: a slow read is never stacked by the poll (Aegis L3). */
let speakReading = false;
async function pollStatusOnce(): Promise<void> {
  if (speakReading) return;
  speakReading = true;
  try {
    await refreshStatus();
  } finally {
    speakReading = false;
  }
}
/** The 300 ms status re-read runs only while the voice app is speaking (or within the watch window). */
function syncSpeakPoll(): void {
  const want = !!client && speakPollWanted(status, speakWatchUntil, Date.now());
  if (want && !speakPoll) speakPoll = setInterval(() => void pollStatusOnce(), SPEAK_POLL_MS);
  else if (!want && speakPoll) {
    clearInterval(speakPoll);
    speakPoll = null;
  }
}
let clientPoll: ReturnType<typeof setInterval> | null = null;
let clientPollMs: number | null = null;
/**
 * T-2026-10-20-002: the kernel logs no row when the voice app's phase or connection changes, so while voice is
 * attached (or the app is setting up, starting or in a backoff restart) status is re-read every CLIENT_POLL_MS
 * (one read in flight, pollStatusOnce) and the pill never goes stale on a crash loop.
 * T-2026-10-20-005 V3 (#gui-voice-capture): attached with the voice app connected, the same poll runs at the capture
 * cadence instead (capturePollMs: ~1 s at rest, ~175 ms while hearing or transcribing); it is re-armed when that changes.
 */
function syncClientPoll(): void {
  const want = !!client && clientPollWanted(clientOf(status), voiceStatusOf(status).state !== 'off', canAttach(status));
  const v = voiceStatusOf(status);
  const ms = want ? (capturePollMs({ attached: v.state !== 'off', clientConnected: v.clientConnected, attachable: canAttach(status), connected: !!client }, captureStatusOf(status)) ?? CLIENT_POLL_MS) : null;
  if (clientPoll && ms !== clientPollMs) {
    clearInterval(clientPoll);
    clientPoll = null;
  }
  if (ms !== null && !clientPoll) {
    clientPollMs = ms;
    clientPoll = setInterval(() => void pollStatusOnce(), ms);
  }
}

/** Disconnect (Aegis L2, 862ef85a): every status poll and the capture flash timer stop; the capture overlay clears. */
function stopStatusPolls(): void {
  if (speakPoll) clearInterval(speakPoll);
  speakPoll = null;
  speakWatchUntil = null;
  if (clientPoll) clearInterval(clientPoll);
  clientPoll = null;
  clientPollMs = null;
  if (enrolPoll) clearInterval(enrolPoll);
  enrolPoll = null;
  if (captureFlash) clearTimeout(captureFlash);
  captureFlash = null;
  captureTrack = null;
  statusAt = null;
}
/** ⏹ / Esc: one log.append request.voice.client{op:'stop-speaking'} on a trusted gesture. */
async function stopSpeaking(trusted: boolean): Promise<void> {
  if (!trusted || !client || !stopSpeakingShown(status)) return;
  $('voice-stop').hidden = true; // the press is seen at once; the next status re-read is the truth
  try {
    await client.call('log.append', stopSpeakingRequest());
  } catch (err) {
    notice(err instanceof RpcError ? refusalText(err.refusal) : 'the voice app was not stopped', 'fail');
  } finally {
    await refreshStatus();
  }
}

let lastNoticeAt: string | null | undefined;
/** V2e (A3/A5): the voice app's relayed enrolment progress and notice live in status.voice; fold them in. */
function foldVoiceReports(): void {
  const n = noticeOf(status);
  if (n && n.at !== lastNoticeAt) {
    lastNoticeAt = n.at;
    store.voiceToast = n;
    showToast();
  }
  if (store.enrol) {
    const next = reduceEnrolStatus(store.enrol, status);
    if (next !== store.enrol) {
      store.enrol = next;
      paintEnrol();
    }
  }
}

let enrolPoll: ReturnType<typeof setInterval> | null = null;
let enrolPollMs: number | null = null;
/** the input picker's meter: the voice app relays the level at most 4 times a second */
const INPUT_METER_POLL_MS = 250;
/** A light status poll only while the enrol dialog waits on the Touch ID card or the voice app. */
function syncEnrolPoll(): void {
  const s = store.enrol;
  // founder request 2026-10-23: the input picker's live meter re-reads status.voice.mic.level while it is open
  const every = vsFlow === 'input' && voiceSheet.isOpen() ? INPUT_METER_POLL_MS : !!s && vsFlow === 'enrol' && voiceSheet.isOpen() && (s.step === 'confirm' || s.step === 'waiting' || s.step === 'phrase') ? ENROL_POLL_MS : null;
  if (enrolPoll && every !== enrolPollMs) {
    clearInterval(enrolPoll);
    enrolPoll = null;
  }
  if (every !== null && !enrolPoll) enrolPoll = setInterval(() => void refreshStatus(), every);
  enrolPollMs = every;
  syncMicMeter();
}

/**
 * Aegis L-2 (2026-10-23): the voice app relays the mic level only while this meter is open. The picker says so
 * (request.voice.client{op:'mic-meter', open:true}), renews it every MIC_METER_RENEW_MS (the kernel lets it lapse after
 * 15 s), and closes it when the picker or the sheet closes.
 */
let micMeterTimer: ReturnType<typeof setInterval> | null = null;
const MIC_METER_RENEW_MS = 10_000;
function micMeter(open: boolean): void {
  if (!client || !canAttach(status)) return;
  void client.call('log.append', { kind: 'request.voice.client', payload: { op: 'mic-meter', open } }).catch(() => undefined);
}
function syncMicMeter(): void {
  const want = vsFlow === 'input' && voiceSheet.isOpen();
  if (want && !micMeterTimer) {
    micMeter(true);
    micMeterTimer = setInterval(() => micMeter(true), MIC_METER_RENEW_MS);
  } else if (!want && micMeterTimer) {
    clearInterval(micMeterTimer);
    micMeterTimer = null;
    micMeter(false);
  }
}


const currentMode = () => sessionModeOf(status, focused);
/** #gui-session-flags (Luna 8.2.4 §4): the focused session's auto-work pause, from its kernel rows */
const focusedPaused = () => (focused ? autoWorkPausedOf(store.transcript(focused)) : null);

/**
 * #gui-session-flags (Luna 8.2.4 §1a, founder T1): the `outside text` chip after `run mode ▾`. Kernel-owned (no preset
 * or mod hides it), plain (not amber: taint raises protection); its words are in title= and the sr-only tail.
 */
function paintTaintChip(): void {
  // #gui-outside-ledger (Luna 824 §4a, N3): the chip became the `outside text ▾` key; it opens the session sheet
  const hsid = focused;
  const o = hsid ? outsideNow(hsid) : null;
  const t = hsid ? sessionTaintOf(status, hsid, store.transcript(hsid)) : null;
  // Luna 825 S6: the consequence follows the run mode now (paused auto-work is still auto-work; unknown reads manual)
  const mode = sessionModeOf(status, hsid)?.effective ?? 'manual';
  const title0 = o?.first[0] ? outsideKeyTitle(o.first[0], mode) : (taintChip(t, mode)?.title ?? '');
  // #gui-net-guard (Luna D9 §1, N1): `outside text · no network ▾` / `outside text · restarting ▾` while the session runs
  const live = !!hsid && isLiveState(store.sessions.get(hsid)?.state ?? 'seen');
  const nk = hsid && o && live ? headKey(guardStateOf(hsid), o.first[0] ? causeSentence(o.first[0]) : null, guardOf(hsid).onAt) : null;
  const title = nk?.title ?? title0;
  const el = $('taint-chip');
  el.hidden = !o;
  el.title = title;
  put(el.querySelector<HTMLElement>('.ok-face') ?? el, nk?.face ?? OUTSIDE_KEY_TEXT);
  el.setAttribute('aria-label', nk?.name ?? OUTSIDE_KEY_NAME);
  const open = !!hsid && sessionSheet?.hsid() === hsid;
  el.setAttribute('aria-expanded', String(open));
  el.classList.toggle('open', open);
  put($('taint-chip-sr'), title);
}

/* ── #gui-outside-ledger (Luna 824 §2–§5, §7b) ─────────────────────────────────────────────────────────────────── */
/** the ledger's Show all state and the full ledger, per session (request.session.outside) */
const outsideUi = new Map<string, { full: OutsideFull | null; showAll: boolean; loading: boolean }>();
/** an outside-text card's key pressed and not yet answered (Luna §2 deciding) */
const outsideBusy = new Map<string, 'continue' | 'rewind' | 'checkpoint'>();
/** the session's intakes from its kernel session.intake rows */
function sessionIntakes(hsid: string): IntakeView[] {
  const out: IntakeView[] = [];
  for (const r of store.transcript(hsid)) {
    const v = intakeRowOf(r);
    if (v) out.push(v);
  }
  return out;
}
/** the small ledger from status; an older kernel's taint alone makes a one-row ledger (no verbs it can't serve) */
function outsideNow(hsid: string): OutsideSmall | null {
  const o = outsideOf(status, hsid);
  if (o) return o;
  const t: SessionTaintView | null = sessionTaintOf(status, hsid, store.transcript(hsid));
  if (!t) return null;
  const ins = sessionIntakes(hsid);
  const first = ins.length ? ins.slice(0, 3) : [{ cause: t.cause, at: t.at, ...(t.src ? { src: t.src } : {}) }];
  return { since: first[0]?.at ?? t.at, intakes: Math.max(ins.length, 1), first, cards: 0, written: 0, steers: 0, choice: null, rewind: 'unavailable', rewindWhy: 'no-anchor', held: null, netGuard: null, contextMarks: 0 };
}
/** Luna 824 §3: when a live session waits on the outside-text choice, the hold's start (the card's raise), else null */
function heldSince(hsid: string | null): string | null {
  if (!hsid) return null;
  // #gui-net-guard (Luna D9 §1a): tool requests wait while it restarts without network; the clock from the hold
  if (guardStateOf(hsid) === 'arming') return guardOf(hsid).armingAt ?? outsideNow(hsid)?.since ?? null;
  const o = outsideNow(hsid);
  if (o?.choice !== 'pending') return null;
  return outsideCardOf(hsid)?.raisedAt ?? o.since ?? null;
}
/** local `hh:mm` of the last row before the first intake (`back to 14:05`) */
function beforeIntake(hsid: string, since: string | null): string {
  const t = since ? Date.parse(since) : NaN;
  if (!Number.isFinite(t)) return '';
  let best: string | null = null;
  for (const r of store.transcript(hsid)) if (r.at && Date.parse(r.at) < t && r.kind !== 'session.intake') best = r.at;
  return best ? hhmm(best) : '';
}
function choiceSeenOf(hsid: string) {
  let c = null;
  for (const r of store.transcript(hsid)) c = choiceRowOf(r) ?? c;
  return c;
}
/** Mika 824 M2: the store's reset feed holds every session.reset and session.open{resetFrom} row, whatever its scope */
function linksOf(hsid: string) {
  return resetLinksOf(hsid, store.transcript(hsid), store.resetFeed);
}
const nameOfHsid = (h0: string): string => {
  const s = store.sessions.get(h0);
  return s ? sessionFullTitle(s) : h0.slice(-10);
};
/** Luna D9 §1c / Mika 824 S11: the session stopped after a failed restart, its restart card still waiting */
function stoppedByGuard(hsid: string): boolean {
  return [...store.cards.values()].some((c) => c.kind === 'netguard-resume' && c.hsid === hsid);
}
/** the outside-text card waiting for this session, or null */
function outsideCardOf(hsid: string) {
  return [...store.cards.values()].find((c) => c.kind === 'outside-text' && c.hsid === hsid) ?? null;
}
/** the item key of the intake's tool line on the page (Show what came in), or null */
function intakeItemKey(hsid: string, index: number): string | null {
  const ins = sessionIntakes(hsid);
  const v = ins[index] ?? ins[0];
  if (!v) return null;
  // Mika 824 M1: intakeRowOf builds new objects on every call, so match on the intake's identity, never the object
  const same = (x: IntakeView): boolean => x.at === v.at && x.cause === v.cause && x.tool === v.tool && x.toolUseId === v.toolUseId && x.src?.host === v.src?.host;
  for (const [k, x] of intakeMarks(hsid)) if (same(x)) return k;
  return null;
}
/** Luna §4d Show what came in: close the sheet, focus the session, unfold the intake's activity line, focus its step */
function showWhatCameIn(hsid: string, index: number): void {
  sessionSheet?.close(false);
  if (focused !== hsid) focus(hsid);
  const k = intakeItemKey(hsid, index);
  if (!k) return notice('that step isn’t on this page any more', 'info', { source: 'outside' });
  const act = items.find((it) => it.role === 'activity' && kidsOf(it).some((c) => c.key === k));
  if (act && !expandedActs.has(act.key)) {
    expandedActs.add(act.key);
    paintTranscript();
  }
  const i = items.findIndex((it) => it.key === k);
  if (i < 0) return;
  const vp = $('viewport');
  vp.scrollTop = Math.max(0, heights.offsetOf(i) - vp.clientHeight / 3);
  vp.dispatchEvent(new Event('scroll'));
  paintTranscript();
  const el = mounted.get(i);
  if (el) {
    el.setAttribute('tabindex', '-1');
    el.focus({ preventScroll: true });
  }
}
const kidsOf = (it: ChatItem): ChatItem[] => (it as ChatItem & { children?: ChatItem[] }).children ?? [];
/** Luna §5: the focused session's tool lines an intake came in with (item key → intake), memoized per paint */
let marksMemo: { items: ChatItem[]; rows: number; hsid: string; out: Map<string, IntakeView> } | null = null;
function intakeMarks(hsid: string): Map<string, IntakeView> {
  if (focused !== hsid) return new Map();
  const rows = store.transcript(hsid).length;
  if (marksMemo && marksMemo.items === items && marksMemo.rows === rows && marksMemo.hsid === hsid) return marksMemo.out;
  const all = items.flatMap((it) => (it.role === 'activity' ? kidsOf(it) : [it])).filter((it, i, a) => a.findIndex((x) => x.key === it.key) === i);
  const out = markIntakeItems(all, sessionIntakes(hsid));
  marksMemo = { items, rows, hsid, out };
  return out;
}
/** the two reset choices (§4d): decide the waiting card; else Restart opens the review, Rewind asks the kernel */
async function resetChoice(hsid: string, via: 'rewind' | 'checkpoint', e: Event): Promise<void> {
  if (!e.isTrusted) return;
  sessionSheet?.close(false);
  const card = outsideCardOf(hsid);
  if (card) {
    outsideBusy.set(card.cardId, via);
    return void decide(card.cardId, via);
  }
  const reset = [...store.cards.values()].find((c) => c.kind === 'session-reset' && c.hsid === hsid);
  if (via === 'checkpoint' || reset) return void openReview(hsid);
  if (!client) return;
  try {
    // C7: an ended (or continued) session's rewind: the preview's sinceHash, then the commit bound to it
    const pv = (await client.call('log.append', { kind: 'request.session.reset', payload: { hsid, via: 'rewind' } })) as { sinceHash?: unknown } | null;
    const shownHash = typeof pv?.sinceHash === 'string' ? pv.sinceHash : null;
    if (!shownHash) return notice('the rewind did not start: the kernel sent no list to bind it to', 'fail', { source: 'outside' });
    const v = (await client.call('log.append', { kind: 'request.session.reset', payload: { hsid, via: 'rewind', shownHash } })) as { hsid?: unknown } | null;
    if (typeof v?.hsid === 'string') focus(v.hsid);
  } catch (err) {
    notice(err instanceof RpcError ? refusalText(err.refusal) : 'the rewind did not start', 'fail', { source: 'outside' });
  }
}
let review: CheckpointReview | null = null;
async function openReview(hsid: string): Promise<void> {
  const s = store.sessions.get(hsid);
  const proj = s?.repo && s.repo !== UNSCOPED ? s.repo : null;
  const g = store.groups().find((x) => x.sessions.some((y) => y.hsid === hsid));
  await review?.open(hsid, s ? sessionFullTitle(s) : '' /* S18d: 'This session' */, proj ? { name: proj, hue: groupHue(s!.repo ?? UNSCOPED, g?.sessions ?? [s!]) } : null);
}
/** the ledger model for the sheet (Luna §4b–§4d) */
function sheetOutside(hsid: string, live: boolean) {
  const o = outsideNow(hsid);
  if (!o) return null;
  const ui = outsideUi.get(hsid) ?? { full: null, showAll: false, loading: false };
  const s = store.sessions.get(hsid);
  const links = linksOf(hsid);
  const t = sessionTaintOf(status, hsid, store.transcript(hsid));
  const noChoice = t?.cause === 'loop-origin' || t?.cause === 'inherited';
  const mv = sessionModeOf(status, hsid);
  // Luna 824 §4b `asks`: the Paradigm read pass (the first-party MCP on) and the session repo's tool-scope Always rules
  const paradigmReads = mcpStatusOf(status).firstParty?.on === true;
  const toolAlways = rulesStatusOf(status).rules.some((r) => r.match === 'tool' && r.state === 'on' && ((!!mv?.repo && r.repoKey === mv.repo) || (!!s?.repo && s.repo !== UNSCOPED && r.repoName === s.repo)));
  // #gui-net-guard (Luna D9 §1): network, with net and refused after choice; §9 file rows name their writer
  const network = networkLines(guardStateOf(hsid), guardOf(hsid), resumedAtOf(hsid));
  const lines = ledgerGroup(o, { full: ui.full, showAll: ui.showAll, loading: ui.loading, local: s?.backend === 'local', runMode: live ? (mv?.effective ?? null) : null, choiceSeen: choiceSeenOf(hsid), noChoice, paradigmReads, toolAlways, network, nameOf: nameOfHsid, reviewable: o.written > 0 || (ui.full?.written.length ?? 0) > 0 });
  const stepFound = focused !== hsid || intakeItemKey(hsid, 0) !== null;
  const verbs = outsideVerbs(o, { live, restarted: links.to !== null, stepFound, before: beforeIntake(hsid, o.since), atStart: false });
  return { lines, verbs, held: o.choice === 'pending' };
}
async function outsideSheetOp(op: 'intake' | 'all' | 'link' | 'review', hsid: string, e: Event, arg: string): Promise<void> {
  if (!e.isTrusted) return;
  if (op === 'intake') return showWhatCameIn(hsid, Number(arg) || 0);
  if (op === 'review') {
    sessionSheet?.close(false);
    return void openFileReview(hsid);
  }
  if (op === 'link') {
    sessionSheet?.close(false);
    return focus(arg);
  }
  const ui = outsideUi.get(hsid) ?? { full: null, showAll: false, loading: false };
  outsideUi.set(hsid, ui);
  if (ui.showAll) {
    ui.showAll = false;
    return sessionSheet?.repaint();
  }
  ui.showAll = true;
  if (ui.full || !client) return sessionSheet?.repaint();
  ui.loading = true;
  sessionSheet?.repaint();
  try {
    ui.full = parseOutsideFull(await client.call('log.append', { kind: 'request.session.outside', payload: { hsid } }));
  } catch (err) {
    ui.showAll = false;
    notice(err instanceof RpcError ? refusalText(err.refusal) : 'the full list did not load', 'fail', { source: 'outside' });
  }
  ui.loading = false;
  sessionSheet?.repaint();
}

/**
 * #gui-session-flags (Mika M1, chat_head_narrow_824): the chip wraps, it never squeezes. When the head's row can't hold
 * the keys and the chip (the left part overflows its floor), the chip goes on its own line under run mode ▾. Measured
 * with the chip in the row each time, synchronously, so no frame shows the overlap and the choice never oscillates.
 */
function fitChatHead(): void {
  const head = document.querySelector<HTMLElement>('.pane-head.chead');
  if (!head) return;
  head.classList.remove('chip-wrap');
  delete head.dataset.fit;
  if ($('taint-chip').hidden) return;
  const l = head.querySelector<HTMLElement>('.chead-l');
  const over = (): boolean => !!l && l.scrollWidth > l.clientWidth + 1;
  if (!over()) return;
  // Mika 824 M3: the wrapped key leaves row 1 (absolute, under run mode ▾); then measure again
  const more = head.querySelector<HTMLElement>('.more-wrap');
  if (more) head.style.setProperty('--more-w', `${more.offsetWidth}px`);
  head.classList.add('chip-wrap');
  head.dataset.fit = over() ? 'over' : 'ok';
}

function paintMode(): void {
  paintTaintChip();
  const v = currentMode();
  const btn = $('mode-btn');
  btn.hidden = !focused || !v; // the kernel feed and an exited session have no mode to set
  const chip = modeChip(v);
  const at = chip.indexOf(EDITS_BY_RULE_CHIP);
  // Luna §4 (founder T2): `auto-work · paused ▾`; ≤1040px `auto-work ‖ ▾`, its words in the title and the name
  const pausedAt = v?.effective === 'auto-work' && focusedPaused() ? chip.lastIndexOf(' ▾') : -1;
  if (pausedAt >= 0) {
    clear(btn);
    btn.append(chip.slice(0, pausedAt), h(doc, 'span', { class: 'mb-full' }, PAUSED_KEY) as unknown as Node, h(doc, 'span', { class: 'mb-narrow' }, h(doc, 'span', { 'aria-hidden': 'true' }, PAUSED_KEY_NARROW), h(doc, 'span', { class: 'sr-only' }, PAUSED_KEY_NARROW_NAME)) as unknown as Node, chip.slice(pausedAt));
  } else if (at < 0) put(btn, chip);
  else {
    // the rule words in two forms; CSS shows one (≤1040px: the narrow one), so the name always matches what is seen
    clear(btn);
    btn.append(chip.slice(0, at), h(doc, 'span', { class: 'mb-full' }, EDITS_BY_RULE_CHIP) as unknown as Node, h(doc, 'span', { class: 'mb-narrow' }, h(doc, 'span', { 'aria-hidden': 'true' }, EDITS_BY_RULE_NARROW), h(doc, 'span', { class: 'sr-only' }, EDITS_BY_RULE_NARROW_NAME)) as unknown as Node, chip.slice(at + EDITS_BY_RULE_CHIP.length));
  }
  btn.title = `Run mode: ${modeLabel(v).replace(/ ▾$/, '')}${pausedAt >= 0 ? PAUSED_KEY : ''} (kernel-owned; ⇧Tab in the composer cycles it)`;
  btn.className = `key quiet mode-btn kernel-owned${v ? ` mode-${v.effective}` : ''}`;
  const to = focused ? `to ${focused.slice(-10)}${v ? ` · mode ${v.effective} · ⇧Tab cycles` : ''}` : 'no session focused';
  put($('composer-mode'), to);
  // fidelity 2: the comp's composer is the input alone; who it goes to and the mode live in its tooltip
  $('composer-text').title = `${to}. Enter sends, Shift+Enter is a newline, Shift+Tab cycles the run mode.`;
  fitChatHead();
  if (!$('mode-menu').hidden) paintModeMenu();
  standingFeed.repaint(); // luna 825: the offer's opt-in key follows the focused folder (renamed or removed)
}

/** Mika 825: the data-* attributes a run mode menu row is keyed by (focus comes back to the same row after a repaint). */
const MODE_ROW_KEYS = ['data-mode', 'data-mode-scope', 'data-revoke-rule', 'data-open-rules', 'data-resume-auto-work', 'data-auto-work-grant'] as const;
function paintModeMenu(): void {
  const menu = $('mode-menu');
  const had = menu.contains(document.activeElement) ? modeRowKey(document.activeElement as HTMLElement) : null;
  paintModeMenuRows(menu);
  if (had) refocusModeRow(menu, had);
}
function modeRowKey(el: HTMLElement): { name: string; value: string } | null {
  const row = el.closest<HTMLElement>(MODE_ROW_KEYS.map((k) => `[${k}]`).join(', '));
  const name = row ? MODE_ROW_KEYS.find((k) => row.hasAttribute(k)) : undefined;
  return row && name ? { name, value: row.getAttribute(name) ?? '' } : null;
}
/** the row with the same data-* value; the auto-work grant row changes its value (offer → asking), so its key alone */
function refocusModeRow(menu: HTMLElement, k: { name: string; value: string }): void {
  const same = [...menu.querySelectorAll<HTMLElement>(`[${k.name}]`)];
  (same.find((x) => x.getAttribute(k.name) === k.value) ?? (same.length === 1 ? same[0] : undefined))?.focus({ preventScroll: true });
}
function paintModeMenuRows(menu: HTMLElement): void {
  clear(menu);
  const v = currentMode();
  if (!v) return closeModeMenu();
  const sc = scopeEntries(v); // F2: the choices apply to this folder by default; the other scope is the secondary entry
  // Luna §4 (founder T2): a paused auto-work's Resume is the menu's top row, above the modes
  const paused = v.effective === 'auto-work' ? focusedPaused() : null;
  if (paused) {
    const r = resumeRow(paused);
    const busy = resumeBusy === focused;
    menu.appendChild(h(doc, 'button', { class: 'mode-item', type: 'button', role: 'menuitem', 'data-resume-auto-work': '', title: r.title, 'aria-disabled': String(busy) }, h(doc, 'span', { class: 'mode-name' }, r.name), h(doc, 'span', { class: 'mode-note' }, busy ? RESUME_ROW_BUSY : r.note)) as unknown as Node);
    // Mika S5: a rule after Resume, so it never reads as one of the folder's choices below it
    menu.appendChild(h(doc, 'div', { class: 'menu-rule', role: 'separator' }) as unknown as Node);
  }
  menu.appendChild(h(doc, 'div', { class: 'mode-note mode-scope-head' }, sc.heading) as unknown as Node);
  const st = standingStatusOf(status);
  const covers = grantCoversFor(st, v.repo);
  for (const e of menuEntries(v, defaultScope(v), { autoWork: autoWorkOffer(v, autoWorkAvailable(status)), grantCovers: covers })) {
    const b = h(doc, 'button', { class: `mode-item${e.current ? ' current' : ''}`, type: 'button', role: 'menuitem', 'data-mode': e.mode, 'aria-disabled': String(e.disabled) }, h(doc, 'span', { class: 'mode-name' }, e.mode), h(doc, 'span', { class: 'mode-note' }, e.note)) as unknown as HTMLButtonElement;
    b.disabled = e.disabled;
    menu.appendChild(b);
  }
  // luna 825 (menu.run_mode_825.auto_work_grant): directly under auto-work, the first secondary row; hidden unless offered
  const gr = autoWorkGrantRow(v, autoWorkAvailable(status), { built: st.built, anyLive: st.active.length > 0, covers, pendingCardId: st.pendingCardId }, standingFeed.asking());
  if (gr.kind !== 'hidden') menu.appendChild(h(doc, 'button', { class: 'mode-item scope', type: 'button', role: 'menuitem', 'data-auto-work-grant': gr.kind, ...(gr.kind === 'waiting' ? { 'data-card': gr.cardId } : {}), 'aria-disabled': String(gr.kind === 'asking') }, h(doc, 'span', { class: 'mode-name' }, gr.name), h(doc, 'span', { class: 'mode-note' }, gr.note)) as unknown as Node);
  if (sc.other) menu.appendChild(h(doc, 'button', { class: 'mode-item scope', type: 'button', role: 'menuitem', 'data-mode-scope': sc.other.scope }, sc.other.label) as unknown as Node);
  // TD-2026-10-23-939 follow-up: an "edits in this repo" always rule stands: revoke it here (narrows: no Touch ID)
  if (v.effective === 'ask' && v.editsByRule) menu.appendChild(h(doc, 'button', { class: 'mode-item scope', type: 'button', role: 'menuitem', 'data-revoke-rule': v.editsByRule }, h(doc, 'span', { class: 'mode-name' }, EDIT_RULE_REVOKE_LABEL), h(doc, 'span', { class: 'mode-note' }, EDIT_RULE_REVOKE_NOTE)) as unknown as Node);
  // #gui-rules-view (Mika C1): every Always rule, from the mode menu
  menu.appendChild(h(doc, 'button', { class: 'mode-item scope', type: 'button', role: 'menuitem', 'data-open-rules': '' }, 'Always rules…') as unknown as Node);
}

function openMoreMenu(): void {
  // #gui-capability-browser (C6'b1): "Tools and memory…" for a local attended session only
  $('tools-open').hidden = !focused || !toolsSessionOf(focused);
  // #gui-board-dock: "Open board"; with no session focused the row is aria-disabled and its title says why
  const bo = $('board-open');
  if (focused) bo.removeAttribute('aria-disabled');
  else bo.setAttribute('aria-disabled', 'true');
  bo.title = focused ? 'Open this session’s board (/board)' : 'Open a session first';
  $('more-menu').hidden = false;
  $('more-btn').setAttribute('aria-expanded', 'true');
}
function closeMoreMenu(): void {
  $('more-menu').hidden = true;
  $('more-btn').setAttribute('aria-expanded', 'false');
}

function openModeMenu(): void {
  if (swin || !currentMode()) return; // #session-window: the run mode menu is not in the small window
  $('mode-menu').hidden = false;
  $('mode-btn').setAttribute('aria-expanded', 'true');
  paintModeMenu();
}
function closeModeMenu(): void {
  $('mode-menu').hidden = true;
  $('mode-btn').setAttribute('aria-expanded', 'false');
}

let modeBusy = false;
/**
 * One gesture changes the mode (G-GUI-04: only on a trusted user event). A tightening applies on the kernel's
 * answer; a loosening comes back as a pending strictness card that this same gesture decides `allow` — the kernel
 * then asks for Touch ID (fresh presence; a cached unlock never carries it). A refusal is shown as given.
 */
async function setMode(to: RunMode, scope: ModeScope, trusted: boolean): Promise<void> {
  if (!trusted) return;
  closeModeMenu();
  if (!client) return notice('not connected: the run mode was not changed', 'fail', { source: 'run-mode' });
  const v = currentMode();
  if (!v) return notice('no live session focused: the run mode was not changed', 'fail', { source: 'run-mode' });
  const plan = planFor(v, to, scope);
  if (plan.kind === 'blocked') return notice(`${to} is not allowed here: ${plan.reason}`, 'fail', { source: 'run-mode' });
  if (plan.kind === 'same') return;
  const req = modeRequest(v, to, scope);
  if (!req) return notice('this session has no repo to set a mode for', 'fail', { source: 'run-mode' });
  if (modeBusy) return;
  modeBusy = true;
  try {
    const r = await client.call<Record<string, unknown>>('log.append', req);
    if (r.pending === true && typeof r.cardId === 'string') {
      notice(`run mode ${String(r.from)} → ${to}: confirm with Touch ID`, 'warn', { held: true, source: 'run-mode' });
      try {
        await client.call('approve', { cardId: r.cardId, decision: 'allow' });
        notice(null, 'info', { source: 'run-mode' });
      } catch (err) {
        notice(err instanceof RpcError ? `the run mode stays ${String(r.from)}: ${refusalText(err.refusal)}` : `the run mode stays ${String(r.from)}`, 'fail', { source: 'run-mode' });
      }
    } else notice(null, 'info', { source: 'run-mode' });
  } catch (err) {
    notice(err instanceof RpcError ? refusalText(err.refusal) : 'the run mode was not changed', 'fail', { source: 'run-mode' });
  } finally {
    modeBusy = false;
    await refreshStatus();
  }
}

/**
 * luna 825: the run mode menu's auto-work grant row. A trusted press files the request (the whole bundle plus auto-work
 * with no grant live, the auto-work tuple only beside a live one) through the standing feed, which focuses the grant
 * card it raises; it never decides it. Card waiting: the press focuses that card and sends nothing. Asking: ignored.
 */
async function autoWorkGrant(b: HTMLButtonElement, trusted: boolean): Promise<void> {
  if (!trusted || b.getAttribute('aria-disabled') === 'true') return;
  const v = currentMode();
  if (!v?.repo) return;
  if (b.dataset.autoWorkGrant === 'waiting') {
    closeModeMenu();
    return focusCard(b.dataset.card ?? '', 'grant card');
  }
  const addOn = standingStatusOf(status).active.length > 0;
  const filed = await standingFeed.request(addOn ? autoWorkGrantRequest(v.repo) : grantRequest(v.repo, { autoWork: true }), trusted);
  closeModeMenu();
  if (!filed) $('mode-btn').focus(); // no card to land on: focus returns to the run mode key
}

/**
 * Luna §4: Resume from the run mode menu. The kernel raised ONE Resume card when it paused; this trusted gesture
 * decides it `allow` (the kernel re-snapshots the protected files and writes auto-work.resumed). Busy while it waits.
 */
let resumeBusy: string | null = null;
async function resumeAutoWork(trusted: boolean): Promise<void> {
  if (!trusted || !focused || resumeBusy === focused) return;
  if (!client) return notice('not connected: auto-work stays paused', 'fail', { source: 'run-mode' });
  const hsid = focused;
  const card = store.stack().find((c) => c.hsid === hsid && objDetail(c.card).op === 'auto-work.resume');
  if (!card) return notice('auto-work stays paused: its Resume card is not in the stack yet', 'fail', { source: 'run-mode' });
  resumeBusy = hsid;
  paintModeMenu();
  try {
    await client.call('approve', { cardId: card.cardId, decision: 'allow' });
    notice(null, 'info', { source: 'run-mode' });
  } catch (err) {
    notice(err instanceof RpcError ? `auto-work stays paused: ${refusalText(err.refusal)}` : 'auto-work stays paused', 'fail', { source: 'run-mode' });
  } finally {
    resumeBusy = null;
    closeModeMenu();
    $('mode-btn').focus();
    await refreshStatus();
  }
}
/** #gui-outside-ledger (Luna §2): the outside-text card's face from status and the card's detail (display only) */
function outsideTextView(hsid: string, cardId: string, card: Record<string, unknown>) {
  const o = outsideNow(hsid);
  const d0 = objDetail(card);
  const at = typeof d0.at === 'string' ? d0.at : (o?.first[0]?.at ?? o?.since ?? null);
  const s = store.sessions.get(hsid);
  return {
    sessionName: s ? sessionTitle(s) : hsid.slice(-10), at, before: beforeIntake(hsid, at), atStart: false,
    rewindWhy: (o?.rewindWhy ?? (d0.rewindWhy === 'off' || d0.rewindWhy === 'no-anchor' || d0.rewindWhy === 'transcript-changed' ? d0.rewindWhy : null)) as OutsideSmall['rewindWhy'],
    since: o?.since ?? at, held: o?.held ?? null, refused: o?.rewind === 'refused', spawnFailed: null, busy: outsideBusy.get(cardId) ?? null,
    by: typeof d0.by === 'string' ? d0.by : null, // Mika 825 S12
  };
}
/** the session-reset card's phase for its short face: `writing` until the kernel's card says notes are ready */
function resetPhaseOf(card: Record<string, unknown>) {
  const lines = JSON.stringify(card.block ?? '');
  return { phase: /ready to review once Claude writes/.test(lines) ? ('writing' as const) : ('ready' as const), flagged: 0 };
}
const objDetail = (card: Record<string, unknown>): Record<string, unknown> => (card.detail && typeof card.detail === 'object' ? (card.detail as Record<string, unknown>) : {});

/* ── #gui-net-guard (Luna D9 §1, §3, §5, §8, §11) ─────────────────────────────────────────────────────────────── */
const guardMemo = new Map<string, { n: number; f: GuardFacts }>();
/** the session's guard facts from its own rows (session.netguard, net.refused, net.run), memoized by row count */
function guardOf(hsid: string): GuardFacts {
  const rows = store.transcript(hsid);
  const m = guardMemo.get(hsid);
  if (m && m.n === rows.length) return m.f;
  const f = guardFactsOf(rows);
  guardMemo.set(hsid, { n: rows.length, f });
  return f;
}
/** status first (outside.netGuard), else the latest session.netguard row */
const guardStateOf = (hsid: string): NetGuardState | null => outsideNow(hsid)?.netGuard ?? guardOf(hsid).state;
const guardCardOf = (hsid: string) => [...store.cards.values()].find((c) => c.kind === 'netguard-resume' && c.hsid === hsid) ?? null;
/** a failed restart's session running again: it resumed with network (the first turn row after the failure) */
function resumedAtOf(hsid: string): string | null {
  const f = guardOf(hsid);
  if (guardStateOf(hsid) !== 'failed' || !f.failedAt || !isLiveState(store.sessions.get(hsid)?.state ?? 'seen')) return null;
  const t = Date.parse(f.failedAt);
  return store.transcript(hsid).find((r) => r.kind === 'turn.event' && r.at && Date.parse(r.at) > t)?.at ?? null;
}
/** the failed-restart card's key in flight */
const ngBusy = new Map<string, string>();
/** Luna D9 §11: per session, when the human last decided a card that showed the refused-network line */
const refusedSeen = new Map<string, string>();
function refusedLineFor(hsid: string, raisedAt: string | null): { text: string; title: string } | null {
  const f = guardOf(hsid);
  if (!f.refused.length) return null;
  const r = raisedAt ? Date.parse(raisedAt) : Infinity;
  return refusedHighlight(f.refused.filter((x) => !x.firstAt || Date.parse(x.firstAt) <= r), refusedSeen.get(hsid) ?? null);
}
/** a command's folder as the card says it: relative to the session's folder */
function relCwdOf(hsid: string | null, cwd: string): string {
  const s = hsid ? store.sessions.get(hsid) : undefined;
  const root = (s as { worktree?: string | null; cwd?: string | null } | undefined)?.worktree ?? (s as { cwd?: string | null } | undefined)?.cwd ?? null;
  if (root && (cwd === root || cwd.startsWith(`${root}/`))) return cwd === root ? '.' : cwd.slice(root.length + 1);
  return cwd.split('/').filter(Boolean).pop() ?? cwd;
}
function netGuardResumeView(hsid: string, cardId: string, card: Record<string, unknown>) {
  const d0 = objDetail(card);
  const o = outsideNow(hsid);
  const s = store.sessions.get(hsid);
  const f = guardOf(hsid);
  const anchorAt = o?.first[0]?.at ?? o?.since ?? null;
  const why = typeof d0.why === 'string' ? d0.why : f.failedWhy;
  const rw = d0.rewindWhy === 'off' || d0.rewindWhy === 'no-anchor' || d0.rewindWhy === 'transcript-changed' ? d0.rewindWhy : null;
  return {
    sessionName: s ? sessionTitle(s) : hsid.slice(-10), at: f.failedAt ?? (typeof card.raisedAt === 'string' ? card.raisedAt : null), why, anchorAt, before: beforeIntake(hsid, anchorAt),
    rewindGone: d0.rewind === 'available' ? null : `Rewind isn’t available here: ${rewindWhyWords(rw, o?.since ?? null)}.`, resumeFailed: null, busy: ngBusy.get(cardId) ?? null,
    by: typeof d0.by === 'string' ? d0.by : null, // Mika 825 S12
  };
}
/** Luna D9 §5 (A2): Rewind or Restart from a checkpoint on the failed-restart card: the page opens the reset review */
async function resetAfterGuard(hsid: string, via: 'rewind' | 'checkpoint'): Promise<void> {
  if (via === 'checkpoint') return openReview(hsid);
  if (!client) return;
  try {
    const pv = (await client.call('log.append', { kind: 'request.session.reset', payload: { hsid, via: 'rewind' } })) as { sinceHash?: unknown } | null;
    const shownHash = typeof pv?.sinceHash === 'string' ? pv.sinceHash : null;
    if (!shownHash) return notice('the rewind did not start: the kernel sent no list to bind it to', 'fail', { source: 'outside' });
    const v = (await client.call('log.append', { kind: 'request.session.reset', payload: { hsid, via: 'rewind', shownHash } })) as { hsid?: unknown } | null;
    if (typeof v?.hsid === 'string') focus(v.hsid);
  } catch (err) {
    notice(err instanceof RpcError ? refusalText(err.refusal) : 'the rewind did not start', 'fail', { source: 'outside' });
  }
}
/**
 * Luna D9 §1 transcript notes (one per session.netguard state row, at its place) and §8 the spawn banner (the first
 * row of a session that started with files written after outside text). Kernel facts only; display only.
 */
function withGuardNotes(hsid: string, items: ChatItem[], rows: readonly Row[]): ChatItem[] {
  // Mika S8: guardNotesOf says "Restarted without network" only after an arming row (a real restart)
  const guardRows = rows
    .filter((r) => r.kind === 'session.netguard' && (r.principal === undefined || /^p:[0-9a-z]{8}\/kernel$/.test(r.principal)))
    .map((r) => {
      const p = (r.payload ?? {}) as Record<string, unknown>;
      return { seq: r.seq, at: r.at ?? null, state: p.state, why: p.why };
    });
  const notes: ChatItem[] = guardNotesOf(guardRows).map((n) => ({ key: `ng:${n.seq}`, seq: n.seq, role: 'system', text: n.text }));
  const resumed = resumedAtOf(hsid);
  if (resumed) notes.push({ key: 'ng:resumed', seq: rows.find((r) => r.at === resumed)?.seq ?? Number.MAX_SAFE_INTEGER, role: 'system', text: resumedNote(resumed) });
  const o = outsideNow(hsid);
  const ctx = sessionIntakes(hsid).filter((v) => v.cause === 'inherited-file' && v.src?.via === 'context');
  const n = Math.max(o?.contextMarks ?? 0, ctx.length);
  const out = notes.length ? [...items, ...notes].sort((a, b) => a.seq - b.seq) : items;
  if (!n) return out;
  const paths = ctx.map((v) => v.src?.path ?? v.src?.id ?? '').filter(Boolean);
  const reviewed = store.kernelFeed.filter((r) => r.kind === 'file.reviewed' || r.kind === 'paradigm.reviewed');
  const done = new Map<string, string>();
  for (const r of reviewed) {
    const p = (r.payload ?? {}) as Record<string, unknown>;
    const k = typeof p.path === 'string' ? p.path : typeof p.id === 'string' ? p.id : null;
    if (k && r.at) done.set(k, r.at);
  }
  const waiting = paths.filter((x) => !done.has(x));
  const at = paths.map((x) => done.get(x)).filter((x): x is string => !!x).sort().pop() ?? null;
  const b = spawnBanner(waiting, paths.length ? paths.length : n, paths.length && !waiting.length ? at : null);
  return [{ key: 'ng:banner', seq: (out[0]?.seq ?? 0) - 1, role: 'system', text: b.text, banner: b }, ...out];
}
let fileReview: FileReview | null = null;
/** Luna D9 §6a: the review view, scoped to the repo of the session it was opened from */
async function openFileReview(hsid: string | null): Promise<void> {
  const s = hsid ? store.sessions.get(hsid) : undefined;
  const proj = s?.repo && s.repo !== UNSCOPED ? s.repo : null;
  const g = s ? store.groups().find((x) => x.sessions.some((y) => y.hsid === s.hsid)) : undefined;
  const repo = hsid ? (sessionModeOf(status, hsid)?.repo ?? null) : null;
  await fileReview?.open({ repo: repo && /^sha256:/.test(repo) ? repo : null, project: proj ? { name: proj, hue: groupHue(s!.repo ?? UNSCOPED, g?.sessions ?? [s!]) } : null });
}

/** ⇧Tab: the next mode in the cycle, skipping one the ceiling does not allow. */
function cycleMode(trusted: boolean): void {
  const v = currentMode();
  if (!v) return notice(focused ? 'this session reports no run mode (it ended, or the kernel is older)' : 'no session focused: ⇧Tab cycles the focused session\'s run mode', 'fail', { source: 'run-mode' });
  const scope = defaultScope(v); // F2: ⇧Tab moves this folder's mode unless the session has its own
  let to = nextRunMode(v.chosen);
  if (planFor(v, to, scope).kind === 'blocked') to = nextRunMode(to);
  void setMode(to, scope, trusted);
}

/* ── voice (V2d, TD-2026-10-19-298; core/voice.ts) ───────────────── */
let voicePresenceDone = false;
let voiceBusy = false;

/**
 * The pill is kernel-owned: its state is status.voice only, re-read on a voice.session.* / voice-app row (store
 * 'voice') and, since the kernel logs no row for a voice-app phase or connection change, by syncClientPoll while
 * attached (T-2026-10-20-002).
 */
function paintVoice(): void {
  const v = voiceStatusOf(status);
  store.voiceIdleMs = v.ambientIdleMs;
  // V2e: with nothing attached, the voice app's lifecycle is the pill's fact (setup phases, crash, the enrol nudge);
  // attached, the live rung stands and the app's real condition is its fact (Aegis M V2d: never under-report)
  const c = clientOf(status);
  const attached = v.state !== 'off';
  const cp = clientPillOf(c, attached, canAttach(status));
  const cap = paintCapture(v, cp.label === null);
  const trouble = cp.label !== null || cp.tail !== null;
  // #gui-prefs: the rung shown is the one the page acts on (a restored Send word or Pieces is shown as Dictate, paused)
  const { rung, paused } = shownRungOf(v, voicePreset, actingVoicePreset());
  const bare = micKeyBareOf(status);
  const pv = voicePillOf({
    rung,
    hotkey: v.hotkey,
    sendWord: sendWordOf(status)?.text ?? null,
    attached,
    target: v.hsid ? sessionName(v.hsid) : '',
    clientConnected: v.clientConnected,
    clientFact: clientFactOf(cp.label, cp.tail),
    // Mika 2026-10-23: a mic fault's whole sentence goes in the accessible name (the pill shows a short cause)
    clientCause: c.micFault ? oneLine(c.micFault.text, ERROR_TITLE_MAX) : crashCauseOf(c, (e) => oneLine(e, ERROR_TITLE_MAX)),
    clientTitle: trouble && cp.title ? cp.title : null,
    capture: cap,
    // Mika 2026-10-23: a mic the voice app turned off is closed: a hollow dot and "mic closed", never "mic open"
    micClosed: attached && (v.micWanted === false || c.micFault !== null),
    micKeyBare: bare,
    heardAgoS: lastHeardAt === null ? null : (Date.now() - lastHeardAt) / 1000,
    draftWaiting: (draftWaitingShown = draftWaitingOf()),
    // Mika Delta 10: Show only is named on the pill while voice is on (the founder's "speak back or not" at a glance)
    replyMode: replyModeOf(status),
    paused,
  });
  // board header-5b: when the voice app can't run (nothing attached), the pill IS the action ("Start voice · app not
  // running"); its accessible name says what a click does, and it opens no menu then
  const pa = pillActionOf(cp, attached, crashCauseOf(c, (e) => oneLine(e, ERROR_TITLE_MAX)));
  const btn = $('voice-pill');
  btn.className = `voice-pill kernel-owned rung-${rung}${pv.live ? ' live' : ''}${trouble ? ` voice-trouble ${cp.className}` : ''}${pa ? ' as-action' : ''}${cap ? ` ${cap.display.className}` : ''}`;
  btn.dataset.state = cp.label !== null ? `client-${c.phase}` : rung;
  if (pa) {
    btn.dataset.action = pa.action;
    btn.removeAttribute('aria-haspopup');
    btn.removeAttribute('aria-expanded');
    if (!$('voice-menu').hidden) closeVoiceMenu(false);
  } else {
    delete btn.dataset.action;
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', String(!$('voice-menu').hidden));
  }
  // founder request 2026-10-23: the mic in use is always named (or that the chosen one is missing)
  // (Mika 2026-10-23: not twice: a missing mic's tail title already names it and the fallback)
  btn.title = `${pa ? pa.title : pv.title}${trouble && c.mic.missing ? '' : micTitleLine(c)}`;
  btn.setAttribute('aria-label', pa ? pa.aria : pv.aria);
  put($('voice-label'), pa ? pa.name : pv.name);
  const fact = $('voice-fact');
  const factText = pa ? pa.fact : pv.fact;
  put(fact, factText ? `· ${factText}` : '');
  fact.className = `voice-fact${pa ? '' : pv.tone === 'fail' ? ' fail' : pv.tone === 'note' ? ' note' : ''}`;
  // "heard Ns ago" counts up once a second until it is gone (a timeout, never an interval; nothing idles)
  if (heardTimer) clearTimeout(heardTimer);
  heardTimer = pv.fact.startsWith('heard ') && pv.fact.endsWith('s ago') ? setTimeout(() => ((heardTimer = null), paintVoice()), 1000) : null;
  const bar = $('voice-progress');
  bar.hidden = cp.progress === null;
  if (cp.progress !== null) {
    bar.style.setProperty('--progress', String(cp.progress));
    bar.setAttribute('aria-valuenow', String(Math.round(cp.progress * 100)));
  }
  $('voice-stop').hidden = !stopSpeakingShown(status);
  const dev = devBannerOf(c);
  $('voice-dev').hidden = dev === null;
  put($('voice-dev'), dev ? `Warning: ${dev}` : '');
  if (!$('voice-menu').hidden) paintVoiceMenu();
  if (voiceSheet.isOpen()) {
    voiceSheet.repaint();
    voiceSheet.level(captureStatusOf(status)?.level ?? v.level ?? c.mic.level);
  }
  paintDictation();
}
let heardTimer: ReturnType<typeof setTimeout> | null = null;

/* ── live capture (T-2026-10-20-005 A1; core/capture.ts, #gui-voice-capture) ── */
let captureTrack: CaptureTrack | null = null;
/** when the page last RECEIVED a status (null: never on this connection) */
let statusAt: number | null = null;
let captureFlash: ReturnType<typeof setTimeout> | null = null;
let captionState: string | null = null;
/**
 * The capture overlay: only while voice is attached and the voice app is connected (`live`). The meter shows only
 * while hearing, drawn from the REAL level (meterShownOf; no decorative motion); the composer ghost line is its own
 * element, never the textarea (B1: the live words, committed solid and the tail dim, or "…"); the polite caption
 * changes on a state change only. Returns what the pill's fact reads (core/voice-ladder.ts voicePillOf), or null.
 */
function paintCapture(v: ReturnType<typeof voiceStatusOf>, pillOwned: boolean): { display: ReturnType<typeof captureDisplayOf>; cap: CaptureTrack['cap'] } | null {
  const live = pillOwned && !!client && v.state !== 'off' && v.clientConnected === true;
  captureTrack = live ? captureStep(captureTrack, freshCapture(captureStatusOf(status), statusAt, Date.now()), Date.now()) : null;
  const d = captureDisplayOf(captureTrack, Date.now(), live);
  const meter = $('voice-meter');
  meter.hidden = !meterShownOf(live, d);
  meter.style.setProperty('--level', String(d.meter));
  ghostOn = d.ghost;
  ghostWords = d.ghost ? d.ghostText : null;
  paintGhost();
  if (d.caption !== captionState) {
    captionState = d.caption;
    put($('voice-caption'), d.caption);
  }
  if (captureFlash) clearTimeout(captureFlash);
  captureFlash = d.flashLeftMs !== null ? setTimeout(() => ((captureFlash = null), paintVoice()), d.flashLeftMs + 20) : null;
  return live ? { display: d, cap: captureTrack?.cap ?? null } : null;
}

let ghostShown: string | null = null;
/** B1: the capture's live words (null: none yet, "…") and whether the ghost shows (hearing or transcribing) */
let ghostOn = false;
let ghostWords: GhostText | null = null;
/** Mika 2026-10-23: an IME composition in the composer shows the textarea itself (its own underline and text), not the mirror */
let composing = false;
/** Mika 2026-10-23: the mirror was rebuilt: bring the words into view once (a later scroll of the human's is theirs) */
let ghostReveal = false;
/**
 * B1 live words, AT THE CARET (founder report 2026-10-23): #composer-ghost is an aria-hidden mirror laid over the
 * textarea (placeGhost), never the textarea itself, so a send can never carry non-final words. While it shows, the
 * textarea's own text is transparent (its caret stays) and the mirror draws the composer text with the words where
 * the turn will land (placeWords, the reducer's own rule): committed solid, the unfixed tail dim, "…" before any
 * words. Text nodes only (put → sanitizeDisplayText); rebuilt only when the words, the text or the caret change.
 */
function paintGhost(): void {
  const el = $('composer-ghost');
  const ta = $<HTMLTextAreaElement>('composer-text');
  const was = !el.hidden;
  const on = ghostOn && !composing;
  el.hidden = !on;
  ta.classList.toggle('ghosting', on);
  if (!on) {
    ghostShown = null;
    if (was) fitComposer();
    return;
  }
  const t = ghostWords;
  const at = composerCaret();
  const key = `${t ? `${t.committed}\u0000${t.tail}` : ''}\u0001${at ? `${at.start}:${at.end}` : '-'}\u0001${dict.edited}\u0001${ta.value}`;
  if (key === ghostShown) return placeGhost();
  ghostShown = key;
  ghostReveal = true;
  clear(el);
  const words = t ? `${t.committed}${t.committed && t.tail ? ' ' : ''}${t.tail}` : '…';
  // the reducer's own rule, so the ghost sits exactly where the turn will land (the end when the composer is not this
  // draft's); the "…" before any words sits there too (Mika 2026-10-23: it went to the end whatever the caret)
  const p = placeWords(ta.value, at, words, !plainAppend({ text: ta.value, edited: dict.edited }, at));
  const core = p.insert.slice(p.lead, p.insert.length - p.trail);
  const before = document.createElement('span');
  put(before, `${p.before}${p.insert.slice(0, p.lead)}`);
  el.append(before);
  if (!t) {
    const wait = document.createElement('span');
    wait.className = 'ghost-wait';
    put(wait, '…');
    el.append(wait);
  } else {
    const committed = document.createElement('span');
    committed.className = 'ghost-committed';
    put(committed, core.slice(0, t.committed.length));
    const tail = document.createElement('span');
    tail.className = 'ghost-tail';
    put(tail, core.slice(t.committed.length));
    el.append(committed, tail);
  }
  const after = document.createElement('span');
  put(after, `${p.insert.slice(p.insert.length - p.trail)}${p.after}`);
  el.append(after);
  fitComposer();
}
/**
 * Lay the ghost mirror exactly over the textarea, scrolled with it. Mika 2026-10-23: the mirror is as wide as the
 * textarea's TEXT box (clientWidth: a shown scrollbar never makes the two wrap differently); after a rebuild the
 * words are brought into view once (the textarea scrolls with the mirror, so its caret stays on the words); when the
 * textarea cannot scroll that far (the words add lines past its end) its caret would float over other text, so it is
 * hidden until the two line up again.
 */
function placeGhost(): void {
  const el = $('composer-ghost');
  if (el.hidden) return;
  const ta = $<HTMLTextAreaElement>('composer-text');
  el.style.top = `${ta.offsetTop}px`;
  el.style.left = `${ta.offsetLeft}px`;
  el.style.width = `${ta.clientWidth}px`;
  el.style.height = `${ta.offsetHeight}px`;
  if (ghostReveal) {
    ghostReveal = false;
    const marks = el.querySelectorAll('.ghost-committed, .ghost-tail, .ghost-wait');
    const first = marks[0] as HTMLElement | undefined;
    const last = marks[marks.length - 1] as HTMLElement | undefined;
    if (first && last) {
      const top = first.offsetTop;
      const bottom = last.offsetTop + last.offsetHeight;
      const view = el.clientHeight;
      const line = parseFloat(getComputedStyle(el).lineHeight) || 0;
      // one line of the human's text above the words when there is room, for context
      let want = ta.scrollTop;
      if (bottom > want + view) want = Math.max(0, Math.min(top - line, bottom - view));
      else if (top < want) want = Math.max(0, top - line);
      ta.scrollTop = want;
      el.scrollTop = want;
    }
  } else el.scrollTop = ta.scrollTop;
  ta.classList.toggle('ghost-offset', Math.abs(el.scrollTop - ta.scrollTop) >= 1);
}

/** The session a rung applies to: Off goes to the attached session; a rung goes to the focused session (else the attached one). */
function voiceTargetFor(to: VoiceState): string | null {
  const v = voiceStatusOf(status);
  if (to === 'off') return v.hsid;
  return focused ?? v.hsid;
}

/** The ladder (the pill's popover): the rungs, the foot line and the settings link. Repainted only when it changes. */
let ladderShown = '';
function paintVoiceMenu(): void {
  const menu = $('voice-menu');
  const v = voiceStatusOf(status);
  const shown = shownRungOf(v, voicePreset, actingVoicePreset());
  const entries = ladderEntries({ ...readiness(), rung: shown.rung, paused: shown.paused, hotkey: v.hotkey, attachable: canAttach(status), target: voiceTargetFor('ptt'), ceiling: v.ceiling });
  const foot = ladderFoot({ micKeyBare: micKeyBareOf(status), capture: capturePref });
  const target = ladderTargetLine(focused, v.hsid, sessionName);
  menu.setAttribute('aria-label', ladderAria(target));
  // board header-5b: attached, the live rung stands on the pill; the voice app's action (Restart, Start voice, Teach)
  // is the ladder's first row instead of a separate header key
  const cp = clientPillOf(clientOf(status), v.state !== 'off', canAttach(status));
  // Mika 2026-10-23: a mic fault's row says the voice app's whole sentence (the pill has only the short cause)
  const mf = clientOf(status).micFault;
  const act = v.state !== 'off' && cp.action !== null ? { action: cp.action, label: cp.actionLabel, fact: mf && cp.className.includes('voice-micfault') ? oneLine(mf.text, ERROR_TITLE_MAX) : (clientFactOf(cp.label, cp.tail) ?? '') } : null;
  const replies = canAttach(status) ? replyModeOf(status) : null;
  const key = JSON.stringify([entries, foot, target, act, replies]);
  if (key === ladderShown && menu.firstChild) return;
  ladderShown = key;
  const had = (document.activeElement as HTMLElement | null)?.closest?.('#voice-menu [data-rung], #voice-menu [data-reply-mode], #voice-menu [data-vs-open]') as HTMLElement | null;
  const fk = had ? (had.dataset.rung ?? (had.dataset.replyMode ? `reply:${had.dataset.replyMode}` : 'settings')) : null;
  clear(menu);
  if (act) menu.appendChild(h(doc, 'div', { class: 'ladder-start' }, h(doc, 'span', { class: 'meta' }, act.fact), h(doc, 'button', { class: 'key', type: 'button', role: 'menuitem', 'data-voice-act': act.action }, act.label)) as unknown as Node);
  for (const el of ladderEls(doc, entries, foot, target, replies)) menu.appendChild(el as unknown as Node);
  if (fk) ((fk === 'settings' ? menu.querySelector('[data-vs-open]') : fk.startsWith('reply:') ? menu.querySelector(`[data-reply-mode="${fk.slice(6)}"]`) : menu.querySelector(`[data-rung="${fk}"]`)) as HTMLElement | null)?.focus();
}
/** The ladder's focusable items, in order (arrow keys move among them). */
const ladderItems = (): HTMLElement[] => [...$('voice-menu').querySelectorAll<HTMLElement>('[data-voice-act], [data-rung]:not([disabled]), [data-reply-mode], [data-vs-open]')];
function openVoiceMenu(): void {
  // voice drops fix: opening the ladder is the human's dismiss of a sticky drop on the pill (core/capture.ts)
  captureTrack = captureDismiss(captureTrack, Date.now());
  $('voice-menu').hidden = false;
  $('voice-pill').setAttribute('aria-expanded', 'true');
  ladderShown = '';
  paintVoiceMenu();
  paintVoice();
  (($('voice-menu').querySelector('[data-rung][aria-checked="true"]:not([disabled])') as HTMLElement | null) ?? ladderItems()[0])?.focus();
}
function closeVoiceMenu(focusPill = false): void {
  if ($('voice-menu').hidden) return;
  $('voice-menu').hidden = true;
  $('voice-pill').setAttribute('aria-expanded', 'false');
  if (focusPill) $('voice-pill').focus();
}

/**
 * One gesture sets voice (G-GUI-04: trusted events only). Off and a narrowing apply on the kernel's answer; the
 * first widening to ambient in this GUI login comes back as a pending presence card this same gesture approves
 * `allow` (the kernel asks for Touch ID), as a run-mode loosening does. A refusal is shown as given.
 */
async function setVoice(to: VoiceState, hsid: string | null, trusted: boolean, send: 'word' | 'pieces' | null = attachSend(actingVoicePreset())): Promise<void> {
  if (!trusted) return;
  closeVoiceMenu();
  if (!client) return notice('not connected: voice was not changed', 'fail', { source: 'voice' });
  if (!canAttach(status)) return notice('only a human connection attaches voice', 'fail', { source: 'voice' });
  const v = voiceStatusOf(status);
  const plan = planVoice(v, to, hsid, voicePresenceDone);
  // the ladder's words in every notice (Off, Talk, Dictate, Send word, Pieces), never "ambient" / "push-to-talk"
  const toName = rungNameOf(to, send);
  if (plan.kind === 'blocked') return notice(`${toName} is not allowed: ${plan.reason}`, 'fail', { source: 'voice' });
  // the ladder: Dictate, Send word and Pieces share the ambient state, so a rung change on the same session re-attaches
  // with the new send ceiling (the kernel reports the current one as status.voice.send)
  if (plan.kind === 'same' && !(to === 'ambient' && v.send !== null && v.send !== (send ?? 'key'))) return;
  const req0 = voiceRequest(v, to, hsid);
  // TD-2026-10-21-514: an ambient attach asks for the rung's send ceiling (word | pieces; pieces takes a presence card)
  const ceil = send;
  // Aegis M-4: the liability acknowledgement (recorded by the dialog) rides the attach; the kernel writes it into the start row
  // 8.3:linked-sessions: a kernel that holds the acknowledgement row takes a hashless attach; only an older kernel is sent the hash
  const ackOk = liabilityAcked();
  const req = req0 && req0.kind === 'voice.session.start' && req0.payload.mode === 'conversation' && ceil && ackOk ? { ...req0, payload: { ...req0.payload, send: ceil, ...(ackByKernel ? {} : { liabilityAck: VOICE_LIABILITY_ACK_HASH }) } } : req0;
  if (!req) return;
  if (voiceBusy) return;
  voiceBusy = true;
  try {
    // V2e seamless: attaching (or choosing an open-mic rung) while the voice app is not running starts it in the same gesture
    if (to !== 'off' && needsStart(clientOf(status))) {
      await client.call('log.append', clientRequest('start', currentCapture()));
      notice('Starting voice…', 'info', { source: 'voice' });
    }
    const r = await client.call<Record<string, unknown>>('log.append', req);
    if (r.pending === true && typeof r.cardId === 'string') {
      // Aegis L (V2d): approve in this gesture ONLY the voice-widen presence card for this session; else the stack decides
      if (!isVoiceWidenCard(store.cards.get(r.cardId), hsid)) {
        focusCard(r.cardId, 'voice card');
        notice(`${toName} for ${sessionName(hsid ?? '')}: decide the pending card in the stack`, 'warn', { held: true, source: 'voice' });
        noticeCard = { cardId: r.cardId, seen: store.cards.has(r.cardId) };
        return;
      }
      notice(`${toName} for ${sessionName(hsid ?? '')}: confirm with Touch ID`, 'warn', { held: true, source: 'voice' });
      try {
        await client.call('approve', { cardId: r.cardId, decision: 'allow' });
        voicePresenceDone = true;
        notice(null, 'info', { source: 'voice' });
      } catch (err) {
        // the widen card (strictness, detail.op voice.widen) stays in the stack: focus it so the human can decide it there
        focusCard(r.cardId, 'voice card');
        const was = rungNameOf(v.state, v.send);
        notice(err instanceof RpcError ? `voice stays ${was}: ${voiceRefusalNote(err.refusal.reason, err.refusal.data) ?? refusalText(err.refusal)}` : `voice stays ${was}`, 'fail', { source: 'voice' });
      }
    } else {
      if (to === 'ambient') voicePresenceDone = true; // the kernel already held this login's presence
      notice(null, 'info', { source: 'voice' });
    }
  } catch (err) {
    notice(err instanceof RpcError ? (voiceRefusalNote(err.refusal.reason, err.refusal.data) ?? refusalText(err.refusal)) : 'voice was not changed', 'fail', { source: 'voice' });
  } finally {
    voiceBusy = false;
    await refreshStatus();
  }
}

/* ── voice app lifecycle, enrolment, notices (V2e; core/voice-client.ts) ─ */
/** Start / Stop the voice app: one log.append request.voice.client{op} on a trusted gesture (human connections only). */
/** The voice app's fix (board header-5b: the pill's own action, or the ladder's first row while attached). */
function voiceAct(a: string, trusted: boolean): void {
  if (a === 'enrol') return openEnrol(trusted);
  if (a === 'start' || a === 'restart') void voiceClientOp('start', trusted);
}
/**
 * S4 (#gui-click-approvals): the Touch ID switch and the per-launch arming. The kernel decides who may (off and arm:
 * the app only); the page sends the human's own press and repaints from status. Off raises one root card (the stack).
 */
async function presenceModeOp(op: 'off' | 'on' | 'arm', trusted: boolean): Promise<boolean> {
  if (!trusted) return false; // G-GUI-04: a script-made press changes nothing
  if (!client) {
    notice(NOT_CONNECTED, 'fail', { source: 'touchid' });
    return false;
  }
  let ok = false;
  try {
    await client.call('log.append', presenceModeRequest(op));
    ok = true;
    notice(DONE_TEXT[op], 'info', { source: 'touchid' });
  } catch (err) {
    notice(err instanceof RpcError ? refusalText(err.refusal) : NOT_CONNECTED, 'fail', { source: 'touchid' });
  } finally {
    await refreshStatus();
  }
  return ok;
}

/**
 * S4: the persistent "Touch ID off" mark (its text and sr-only tail are static in index.html; only the title changes),
 * and the once-per-launch arming toast (ui/click-arm.ts: persistent, never replaced by a notice; busy while asking).
 */
let armToast: ToastHandle | null = null;
let armClosed = false;
function paintClickApprovals(): void {
  const v = clickApprovalsOf(status);
  const mark = $('touchid-off');
  mark.hidden = !v.off || link.state !== 'connected';
  mark.title = markTitle(v);
  if (armNeeded(v)) {
    if (!armClosed && !armToast?.present) armToast = showArmToast(toasts(), () => presenceModeOp('arm', true), () => (armClosed = true));
  } else {
    armToast?.dismiss();
    armToast = null;
    if (!v.off) armClosed = false;
  }
}

async function voiceClientOp(op: 'start' | 'stop', trusted: boolean): Promise<void> {
  if (!trusted) return;
  closeVoiceMenu();
  if (!client) return notice('not connected: the voice app was not changed', 'fail', { source: 'voice-app' });
  if (!canAttach(status)) return notice('only a human connection starts or stops the voice app', 'fail', { source: 'voice-app' });
  try {
    await client.call('log.append', op === 'start' ? clientRequest('start', currentCapture()) : clientRequest(op));
    notice(null, 'info', { source: 'voice-app' });
  } catch (err) {
    notice(err instanceof RpcError ? refusalText(err.refusal) : `the voice app was not ${op === 'start' ? 'started' : 'stopped'}`, 'fail', { source: 'voice-app' });
  } finally {
    await refreshStatus();
  }
}

/** "your voice": the enrolment opens inline under its row in the Voice settings sheet (phrase N of 3, a level meter). */
function openEnrolFlow(): void {
  if (!canAttach(status)) return notice('only a human connection teaches Gnomon a voice', 'fail');
  setFlow('enrol');
  if (!store.enrol || store.enrol.step === 'done' || store.enrol.step === 'failed') {
    store.enrol = enrolStart();
    enrolName = '';
    enrolAgreed = false;
  }
  syncEnrolPoll();
}
/** The pill's [Teach] and the palette: the sheet, at "your voice", teaching. */
function openEnrol(trusted: boolean): void {
  if (!trusted) return;
  closeVoiceMenu();
  openVoiceSettings('voice');
  openEnrolFlow();
  voiceSheet.repaint(true);
}

function paintEnrol(): void {
  syncEnrolPoll();
  voiceSheet.repaint();
}

/** The row's one button: send the request (form), or finish with Touch ID (confirm). Trusted gestures only. */
async function submitEnrol(trusted: boolean): Promise<void> {
  const s = store.enrol;
  if (!trusted || !s) return;
  if (!client) return notice('not connected: no voice was enrolled', 'fail', { source: 'enrol' });
  if (!canAttach(status)) return notice('only a human connection teaches Gnomon a voice', 'fail', { source: 'enrol' });
  if (s.step === 'form' || s.step === 'failed') {
    const v = enrolRequest(enrolName, enrolAgreed);
    if (!v.ok) {
      store.enrol = { ...s, step: 'failed', error: v.reason };
      return paintEnrol();
    }
    try {
      // the voice app records the phrases (it watches for this enrolment); start it first if it is not running
      if (needsStart(clientOf(status))) await client.call('log.append', clientRequest('start', currentCapture()));
      const r = await client.call<Record<string, unknown>>('log.append', v.req);
      store.enrol = enrolSent(s, (v.req.payload as { name: string }).name, typeof r.cardId === 'string' ? r.cardId : null);
    } catch (err) {
      store.enrol = { ...s, step: 'failed', error: err instanceof RpcError ? refusalText(err.refusal) : 'the request was not sent' };
    }
    return paintEnrol();
  }
  if (s.step !== 'confirm') return;
  const cardId = s.cardId ?? [...store.cards.values()].find((c) => isEnrolCard(c, s.name))?.cardId ?? null;
  if (!cardId) return notice(notArrivedText('Touch ID card'), 'warn');
  try {
    await client.call('approve', { cardId, decision: 'allow' });
    // allowed: the kernel asks the voice app to record (status.voice.enrolment 'requested'); progress folds in
    store.enrol = enrolAllowed({ ...s, cardId }, Date.now());
  } catch (err) {
    focusCard(cardId, 'Touch ID card');
    return notice(err instanceof RpcError ? `not enrolled yet: ${refusalText(err.refusal)}` : 'not enrolled yet', 'fail', { source: 'enrol' });
  }
  paintEnrol();
  await refreshStatus();
}

/** Close the enrolment; one whose card is still pending is cancelled by denying it (no Touch ID to say no). */
async function closeEnrol(trusted: boolean): Promise<void> {
  if (!trusted) return;
  const s = store.enrol;
  if (vsFlow === 'enrol') vsFlow = null;
  forgetArmed = null;
  store.enrol = null;
  syncEnrolPoll();
  if (client && s?.cardId && s.step === 'confirm') await client.call('approve', { cardId: s.cardId, decision: 'deny' }).catch(() => undefined);
}

let forgetArmed: string | null = null;
/** [Forget] asks once more in place, then sends request.voice.forget{name} (A2: no card; a forget narrows). */
async function forgetVoice(name: string, trusted: boolean): Promise<void> {
  if (!trusted || !client || !canAttach(status)) return;
  if (forgetArmed !== name) {
    forgetArmed = name;
    return paintEnrol();
  }
  forgetArmed = null;
  try {
    await client.call('log.append', forgetRequest(name));
  } catch (err) {
    notice(err instanceof RpcError ? refusalText(err.refusal) : `${name} was not forgotten`, 'fail');
  }
  await refreshStatus();
}

let voiceToastShown: ToastHandle | null = null;
/**
 * A warn toast (#gui-toast, board gnomon-notices; it leaves by itself): a voice-app notice, or the kernel's idle
 * auto-off in the ladder's words (board header-5b: never a note left in the header); never a decision, never a
 * backlog replay. A newer one replaces the last.
 */
function showToast(): void {
  const t = store.voiceToast;
  store.voiceToast = null;
  if (!t || !toastFresh(t.at, Date.now())) return;
  voiceToastShown?.dismiss();
  voiceToastShown = toasts().show(t.text, { kind: 'warn' });
}

/* ── palette ────────────────────────────────────────────────────── */
/* ── #gui-wordmark-menu (board header-5b): "Gnomon ▾" holds the rare tools: Layout presets (panes and Workshop in
   place), Day / Night / Auto, Mods…, Voice settings…, Settings… ⌘, and who is connected (kernel-owned chrome is never
   a row) ── */
let appPanesOpen = false;
let link: { state: LinkState; who: { principal: string; connId: string } | null } = { state: 'connecting', who: null };
/** The quiet kernel link (core/header.ts linkView): a dot, with its word shown only when not connected. */
function setLink(state: LinkState, who: { principal: string; connId: string } | null = null): void {
  link = { state, who: state === 'connected' ? who : null };
  const lv = linkView(state, link.who);
  const el = $('conn');
  el.classList.toggle('ok', lv.ok);
  el.title = lv.title;
  const w = $('conn-word');
  put(w, lv.word);
  w.className = lv.wordShown ? 'link-word' : 'link-word sr-only';
  if (!$('wordmark-menu').hidden) paintAppMenu();
  paintLoopsWord();
}
/** The Gnomon menu's focusable rows, in order (arrow keys move among them). */
const appMenuItems = (): HTMLElement[] => [...$('wordmark-menu').querySelectorAll<HTMLElement>('[data-run]')];
function appMenuRowEl(r: AppMenuRow): Node {
  if (r.kind === 'head') return h(doc, 'div', { class: 'menu-h', role: 'presentation' }, r.label) as unknown as Node;
  if (r.kind === 'rule') return h(doc, 'div', { class: 'menu-rule', role: 'separator' }) as unknown as Node;
  if (r.kind === 'who') {
    const el = h(doc, 'div', { class: 'menu-who' }, r.text) as unknown as HTMLElement;
    el.id = 'wordmark-who'; // the menu's description (aria-describedby): who is connected
    return el;
  }
  if (r.kind === 'theme')
    return h(doc, 'div', { class: 'menu-theme', role: 'group', 'aria-label': 'Theme' }, ...r.options.map((o) => h(doc, 'button', { class: `key quiet seg-key${o.checked ? ' current' : ''}`, type: 'button', role: 'menuitemradio', 'aria-checked': String(o.checked), 'data-run': o.run, title: o.title }, o.label))) as unknown as Node;
  const attrs: Record<string, string> = { class: `mode-item app-item${r.checked ? ' current' : ''}`, type: 'button', role: r.radio ? 'menuitemradio' : 'menuitem', 'data-run': r.run };
  if (r.radio) attrs['aria-checked'] = String(!!r.checked);
  if (r.expands) attrs['aria-expanded'] = String(!!r.expanded);
  return h(doc, 'button', attrs, h(doc, 'span', { class: 'mode-name' }, r.name), r.note ? h(doc, 'span', { class: 'mode-note' }, r.note) : null, r.kbd ? h(doc, 'kbd', { class: 'mode-kbd' }, r.kbd) : null) as unknown as Node;
}
function paintAppMenu(): void {
  const m = $('wordmark-menu');
  const had = (document.activeElement as HTMLElement | null)?.closest?.('#wordmark-menu [data-run]') as HTMLElement | null;
  const fk = had?.dataset.run ?? null;
  clear(m);
  for (const r of appMenuModel({ layout, panesOpen: appPanesOpen, theme: themeSwitchEntries(theme, darkQ.matches), who: whoLine(link.state, link.who, store.head), loops: loopsMenu() })) m.appendChild(appMenuRowEl(r));
  m.setAttribute('aria-describedby', 'wordmark-who');
  if (fk) (m.querySelector(`[data-run="${fk}"]`) as HTMLElement | null)?.focus();
}
function loopsMenu(): { note: string; paused: boolean; off?: boolean } | null {
  const m = loopsOf(status);
  if (loopsOff(m)) return { note: 'off in this build', paused: false, off: true };
  return m ? { note: leafMeta(m), paused: m.pausedAll } : null;
}
function openAppMenu(focusAt: 'first' | 'last' | null): void {
  if (swin) return; // #session-window: the Gnomon menu (its Settings and layout) is not in the small window
  closeVoiceMenu(false);
  appPanesOpen = false;
  $('wordmark-menu').hidden = false;
  $('wordmark-btn').setAttribute('aria-expanded', 'true');
  paintAppMenu();
  const items = appMenuItems();
  if (focusAt) items[focusAt === 'first' ? 0 : items.length - 1]?.focus();
}
function closeAppMenu(focusTrigger = false): void {
  if ($('wordmark-menu').hidden) return;
  $('wordmark-menu').hidden = true;
  $('wordmark-btn').setAttribute('aria-expanded', 'false');
  if (focusTrigger) $('wordmark-btn').focus();
}

let palSel = 0;
let palItems: Command[] = [];
/** #gui-board-dock: the palette as the Dimensions list (`/boards`, ⌘K "Dimensions: list"); null is the command palette */
let palDims: DimensionRow[] | null = null;
/**
 * Aegis F2: the Dimensions list's order is FROZEN while it is open (the first paint's order, joined by dim; a new
 * dimension joins at the end), and the selection is kept by dim, never by index: an agent's row re-sorts `rows()` by
 * `lastSeq`, and an index would make Enter open (and attach this session to) another board.
 */
let palOrder: string[] | null = null;
let palSelDim: string | null = null;
function openDimensions(): void {
  palSel = 0;
  openPalette('', true);
}
/** what had focus before ⌘K: Esc and a press on the scrim hand focus back to it (design-system sheet: Esc returns focus to whatever opened it) */
let palOpener: HTMLElement | null = null;
function openPalette(prefix = '', dims = false): void {
  if (swin) return; // #session-window: the small window has no palette
  closeAppMenu();
  palDims = dims ? [] : null;
  palOrder = null;
  palSelDim = null;
  $<HTMLInputElement>('palette-input').setAttribute('aria-label', dims ? 'Dimensions' : 'command');
  $<HTMLInputElement>('palette-input').placeholder = dims ? 'find a dimension' : 'command or verb';
  if ($('palette').hidden) palOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  $('palette').hidden = false;
  const i = $<HTMLInputElement>('palette-input');
  i.value = prefix;
  paintPalette();
  i.focus();
}
/** founder 2026-10-23: Esc (wherever focus is inside it) and a press on the scrim close the palette, like every other sheet */
function closePalette(): void {
  if ($('palette').hidden) return;
  palDims = null;
  palOrder = null;
  palSelDim = null;
  $('palette').hidden = true;
  const back = palOpener;
  palOpener = null;
  if (back?.isConnected) back.focus();
}
function paintPalette(): void {
  if (palDims) {
    // the Dimensions list in the palette's pattern: this repo's dimensions, newest first; a press opens one
    const q = $<HTMLInputElement>('palette-input').value.trim().toLowerCase();
    const fresh = boardDock.rows();
    if (!palOrder) palOrder = fresh.map((r) => r.dim);
    for (const r of fresh) if (!palOrder.includes(r.dim)) palOrder.push(r.dim);
    const at = (dim: string): number => palOrder!.indexOf(dim);
    palDims = fresh.sort((a, b) => at(a.dim) - at(b.dim)).filter((r) => !q || r.title.toLowerCase().includes(q));
    const kept = palSelDim ? palDims.findIndex((r) => r.dim === palSelDim) : -1;
    palSel = kept >= 0 ? kept : Math.min(palSel, Math.max(0, palDims.length - 1));
    palSelDim = palDims[palSel]?.dim ?? null;
    const list = $('palette-list');
    clear(list);
    list.appendChild(h(doc, 'div', { class: 'menu-h', role: 'presentation' }, 'Dimensions') as unknown as HTMLElement);
    // (design dimension-list.slash_boards: the palette's rows take the menu's words: the mark, the title, the time, line 2)
    palDims.forEach((r, i) => list.appendChild(h(doc, 'div', { class: `pal-row${i === palSel ? ' sel' : ''}`, role: 'option', 'data-dim': r.dim, ...(r.current ? { 'aria-current': 'true' } : {}) }, h(doc, 'span', { class: 'pal-mark', 'aria-hidden': 'true' }, r.mark), h(doc, 'span', { class: 'pal-title' }, r.title), h(doc, 'span', { class: `pal-kbd${r.bad ? ' bad' : ''}` }, [r.time, `${r.lead}${r.line2}`].filter(Boolean).join(' · '))) as unknown as HTMLElement));
    // none at all, or none that match what was typed: two different things, said as what they are
    if (!palDims.length) list.appendChild(h(doc, 'div', { class: 'pal-row unavailable' }, h(doc, 'span', { class: 'pal-title' }, q ? 'No dimension matches that' : focused ? DIM_LIST_COPY.empty : 'Open a session first')) as unknown as HTMLElement);
    return;
  }
  palItems = filterCommands(paletteEntries(status as never), $<HTMLInputElement>('palette-input').value);
  palSel = Math.min(palSel, Math.max(0, palItems.length - 1));
  const l = $('palette-list');
  clear(l);
  palItems.forEach((c, i) => l.appendChild(h(doc, 'div', { class: `pal-row${i === palSel ? ' sel' : ''}${c.verb && !c.available ? ' unavailable' : ''}`, role: 'option', 'data-id': c.id }, h(doc, 'span', { class: 'pal-title' }, c.title), h(doc, 'kbd', { class: 'pal-kbd' }, c.keys ?? c.why ?? c.id)) as unknown as Node));
}
/** Run a command; `trusted` is the gesture's browser trust flag (Event.isTrusted; Aegis L2/L3): a request-making command needs it. */
function run(id: string, trusted: boolean, event?: Event): void {
  // #session-window: the commands that open or switch a part the small window does not show do nothing there
  if (swin && !sessionWindowRun(id)) return; // M1: the small window runs only what it can show; Settings, boards, the palette and the rest do nothing
  // focus goes back to the opener first, so a sheet the command opens records that (not the hidden palette field) as its own opener
  closePalette();
  if (id.startsWith('theme.')) prefs.set({ theme: (theme = parseTheme(id.slice(6))) });
  else if (id === 'motion.reduce' || id === 'motion.system') prefs.set({ motion: prefMotion((motion = parseMotion(id.slice(7)))) });
  else if (id.startsWith('voice.preset.')) void chooseRungUi(rungOfPresetCommand(id) ?? RUNG_OF_PRESET[parsePreset(id.slice('voice.preset.'.length))], trusted);
  else if (id === 'voice.sendword.teach') {
    openVoiceSettings('sendword');
    startTeachFlow();
    voiceSheet.repaint(true);
  } else if (id === 'voice.settings.open') openVoiceSettings();
  else if (id === 'voice.mic.toggle') void micToggle(trusted);
  else if (id === 'settings.open') settings.open();
  else if (id === 'rules.open') settings.open('rules'); // #gui-rules-view: Settings › Permissions › Rules
  else if (id === 'local.setup') settings.open(LOCAL_SECTION); // #gui-local-model: section-focused
  else if (id === 'mcp.open') settings.open(MCP_SECTION); // #gui-mcp-servers: section-focused
  else if (id === 'apps.open') settings.open(APPS_SECTION); // #gui-connected-apps: section-focused
  else if (id === 'files.review') { if (trusted) void openFileReview(focused); } // #gui-file-review (Luna D9 §6a)
  else if (id === 'tools.open') openTools(trusted); // #gui-capability-browser: the focused local session's drawer
  else if (id === 'slash.open') openSlash(trusted); // #gui-slash-menu: the focused session's "/" menu
  else if (id === 'mods.open') modsPanel.open();
  else if (id === 'loops.open') loopsView.open();
  else if (id === 'board.open') {
    // #gui-board-dock: on the press that ran the command (its key or click), handed in by the caller: it mints the
    // gesture stamp. A caller with no event of its own (the settings sheet, a block button) opens nothing.
    if (trusted && event?.isTrusted) boardDock.command('', event);
  } else if (id === 'dimensions.list') {
    // the list opens only on the person's own press (a synthetic click on its palette row opens nothing)
    if (trusted) openDimensions();
  }
  else if (id === 'loops.pause-all') void pauseAllLoops(trusted);
  else if (id === 'menu.gnomon') openAppMenu('first');
  else if (id.startsWith('layout.')) layout = applyPreset(id.slice(7), layout.workshop);
  else if (id === 'pane.sessions.toggle') layout = togglePane(layout, 'sessions');
  else if (id === 'pane.stack.toggle') layout = togglePane(layout, 'stack');
  else if (id === 'pane.workshop.toggle') layout = togglePane(layout, 'workshop');
  else if (id === 'workshop.footer' || id === 'workshop.right' || id === 'workshop.left') layout = placeWorkshop(layout, id.slice(9) as WorkshopPlace);
  else if (id === 'stack.scope.toggle') {
    stackScoped = !stackScoped;
    void paintStack();
  } else if (id === 'session.new') {
    clearCwdHint(hintTarget()); // Aegis L2: a hint belongs to the launch that verified it, not to a later "+ new"
    openNewSessionSheet();
  }
  else if (id === 'session.rename') startRename(focused, 'head', trusted);
  else if (id === 'session.remove') void removeSession(focused, trusted, false);
  else if (id === 'composer.focus') $('composer-text').focus();
  else if (id === 'view.kernel-feed') {
    // S2.3: the raw kernel feed, on demand only (it is never the default centre)
    if (width) widths.save(transcriptId(), width, heights);
    focused = null;
    boardDock.sessionChanged();
    feedView = true;
    resetTranscript();
    paintSessions();
    void paintStack();
  }
  else if (id.startsWith('mode.repo.') && (RUN_MODES as readonly string[]).includes(id.slice(10))) void setMode(id.slice(10) as RunMode, 'repo', trusted);
  else if (id.startsWith('mode.') && (RUN_MODES as readonly string[]).includes(id.slice(5))) void setMode(id.slice(5) as RunMode, 'session', trusted);
  else if (id === 'voice.client.start') void voiceClientOp('start', trusted);
  else if (id === 'voice.client.stop') void voiceClientOp('stop', trusted);
  else if (id === CLICK_RUNS.off) void presenceModeOp('off', trusted);
  else if (id === CLICK_RUNS.on) void presenceModeOp('on', trusted);
  else if (id === CLICK_RUNS.arm) void presenceModeOp('arm', trusted);
  else if (id === 'voice.enrol') openEnrol(trusted); // the Voice settings sheet, at "your voice" (it closes Settings first)
  else if (id.startsWith('voice.delay.')) setDictationDelay(parseDelay(id.slice(12)));
  else if (id === 'voice.dictation.hold') {
    // Hold belongs beside a countdown only: an ambient draft (or auto-send off) has nothing to hold
    if (hasDraft(dict) && draftControls(dict).hold === null) notice('nothing to hold: this draft never sends itself (Enter sends it)');
    else dispatchDictation({ type: 'hold', hold: !dict.hold, now: Date.now() });
  }
  else if (id === 'gui.reconnect' && trusted) void attach({ reconnect: true }, null);
  else if (id === 'diag.send' && trusted && session) void gnomonPost(fetch, '/diag', session.guiToken, `diag from palette at ${new Date().toISOString()}`);
  else if (id === 'verb.status' && client) void client.call('status').then((s) => (status = s as Record<string, unknown>));
  firstFrameLook = null; // a command the person ran: their choice shows at once
  applyLook();
  applyLayout();
  settings.repaint();
}

/**
 * Mika 2026-10-23: a card's scoped always choices fold under "Always ▾" (per card and zone: the same card pinned and in
 * the pile folds on its own). Opening moves focus to the first choice; Esc folds and returns to the key. The fold
 * decides nothing: each choice is the decision key (data-decision="always" + its scope), pressed as before.
 */
const alwaysOpen = new Set<string>();
const zoneOf = (el: Element): 'pile' | 'pinned' => (el.closest('#pinned') ? 'pinned' : 'pile');
function setAlwaysFold(fold: HTMLElement, open: boolean): void {
  const cardId = fold.dataset.alwaysFold!;
  const card = fold.closest('.card');
  const list = card?.querySelector<HTMLElement>('.always-choices');
  if (!card || !list) return;
  const k = `${zoneOf(card)}|${cardId}`;
  if (open) alwaysOpen.add(k);
  else alwaysOpen.delete(k);
  list.classList.toggle('open', open);
  fold.setAttribute('aria-expanded', String(open));
  fold.textContent = `Always ${open ? '▴' : '▾'}`;
  (open ? list.querySelector<HTMLElement>('[data-decision]') ?? fold : fold).focus();
  if (open) list.scrollIntoView({ block: 'nearest' }); // pinned scrolls past 30vh: show every choice, not just the first
}
/** Before a stack repaint: a function that puts focus back on the same Always fold or choice, or null. */
function alwaysFocusOf(): (() => void) | null {
  const a = document.activeElement as HTMLElement | null;
  const card = a?.closest?.('.card') as HTMLElement | null;
  if (!a || !card || !(a.dataset.alwaysFold || a.closest('.always-choices'))) return null;
  const zone = zoneOf(card);
  const sel = a.dataset.alwaysFold
    ? `[data-always-fold="${CSS.escape(a.dataset.alwaysFold)}"]`
    : `.always-choices [data-card-id="${CSS.escape(a.dataset.cardId ?? '')}"][data-scope="${CSS.escape(a.dataset.scope ?? '')}"]${a.dataset.prefix !== undefined ? `[data-prefix="${CSS.escape(a.dataset.prefix)}"]` : ''}`;
  return () => document.querySelector<HTMLElement>(`#${zone === 'pinned' ? 'pinned' : 'stack'} ${sel}`)?.focus();
}
function onAlwaysKey(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return;
  const list = (e.target as HTMLElement).closest('.always-choices.open');
  const fold = list?.closest('.card')?.querySelector<HTMLElement>('[data-always-fold]');
  if (!fold) return;
  e.preventDefault();
  e.stopPropagation();
  setAlwaysFold(fold, false);
}

/* ── events (every write verb hangs off a user gesture, G-GUI-04) ── */
function onCardPress(e: Event): void {
  const t = e.target as HTMLElement;
  if (t.closest('#stack .card') && pressBegan(e) - stackMovedAt < CARD_ARM_MS) return; // #gui-connected-apps: the cards just moved
  const fold = t.closest('[data-always-fold]') as HTMLElement | null;
  if (fold) return setAlwaysFold(fold, fold.getAttribute('aria-expanded') !== 'true');
  // #gui-connected-apps: the pairing card's own keys (never a data-decision: no generic path reaches them)
  const ap = t.closest<HTMLElement>('.ca-pair [data-lm-act]');
  if (ap) {
    if (!e.isTrusted || ap.getAttribute('aria-disabled') === 'true' || pressBegan(e) - stackLaidOutAt < RELAYOUT_GUARD_MS) return;
    return apps.press(ap.dataset.lmAct!, ap.dataset.lmValue ?? null, true);
  }
  const askOpt = t.closest('.ask-picker [data-ask-opt], .ask-picker [data-ask-other]') as HTMLElement | null;
  if (askOpt) return onAskPress(e, askOpt); // #gui-ask-card
  const b = t.closest('[data-decision]') as HTMLElement | null;
  // #gui-outside-ledger (Luna §2 deciding): the pressed key reads Rewinding… / Writing the checkpoint… / Continuing…
  if (b && e.isTrusted && b.closest('.kind-outside-text')) {
    if (b.getAttribute('aria-disabled') === 'true') return;
    outsideBusy.set(b.dataset.cardId!, b.dataset.decision as 'continue' | 'rewind' | 'checkpoint');
  }
  // #gui-net-guard (Luna D9 §5 deciding): Rewinding… / Writing the checkpoint… / Resuming…
  if (b && e.isTrusted && b.closest('.kind-netguard-resume')) {
    if (b.getAttribute('aria-disabled') === 'true') return;
    ngBusy.set(b.dataset.cardId!, b.dataset.decision!);
  }
  const rv = t.closest('[data-reset-review]') as HTMLElement | null;
  if (rv && e.isTrusted && rv.dataset.resetReview) void openReview(rv.dataset.resetReview);
  // Luna D9 §7 (N9): the F8 line's Review opens the review view; it decides nothing on the card
  const fr = t.closest('[data-file-review]') as HTMLElement | null;
  if (fr && e.isTrusted) return void openFileReview(fr.dataset.fileReview || focused);
  if (b && e.isTrusted) {
    // a card being answered is in use while its request is out (decide counts it): see markAnswering
    void decide(b.dataset.cardId!, b.dataset.decision!, b.closest('[data-card-id].card') as HTMLElement | null, b);
  }
  const k = t.closest('[data-command]') as HTMLElement | null;
  if (k && e.isTrusted && BLOCK_SAFE_COMMANDS.has(k.dataset.command!)) run(k.dataset.command!, e.isTrusted);
  // #gui-loops: Read unfolds a loop-trust card; an alert opens its loop run or is dismissed; the slip raises a card
  const read = t.closest('[data-loop-read]') as HTMLElement | null;
  if (read) loopsView.unfoldTrust(read.dataset.loopRead!);
  const openRun = t.closest('[data-loop-open]') as HTMLElement | null;
  if (openRun) loopsView.open({ key: openRun.dataset.loopOpen!, ...(openRun.dataset.runId ? { runId: openRun.dataset.runId } : {}) });
  // #gui-local-model: a refused-start alert's key opens Settings at the Local model section
  if (t.closest('[data-local-open]')) settings.open(LOCAL_SECTION);
  const dismiss = t.closest('[data-loop-dismiss]') as HTMLElement | null;
  if (dismiss) {
    loopDismissed.add(dismiss.dataset.loopDismiss!);
    void paintStack();
  }
  if (t.closest('[data-loop-review-all]')) loopsView.open({ waiting: true });
  const review = t.closest('[data-loop-review]') as HTMLElement | null;
  const x = review ? loopsOf(status)?.loops.find((y) => y.key === review.dataset.loopReview) : undefined;
  if (x) void loopRequest({ kind: 'request.loop.trust', payload: { loopId: x.loopId, scope: x.scope, repoKey: x.repoKey, contentHash: x.contentHash } }, e.isTrusted, `a loop-trust card for ${x.loopId} is in the stack: Read, then Trust`);
}
/** keys that scroll the transcript when it (or a row in it) has the focus */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
function wire(): void {
  $('viewport').addEventListener(
    'scroll',
    () => {
      const vp = $('viewport');
      const top = vp.scrollTop;
      // founder report 2026-10-23: the page's own write, or a scroll the layout made (WebKit clamps it when the composer
      // re-measures, before the ResizeObserver repaint), leaves stickiness alone; only the user's own scroll changes it
      scrollEvent(follow, { top, selfTop, lastTop, clientHeight: vp.clientHeight, scrollHeight: vp.scrollHeight, byUser: intent.active(performance.now()) });
      lastTop = top;
      paintTranscript();
    },
    { passive: true },
  );
  // intent to read back unsticks BEFORE the next streamed paint can snap the view down
  // Mika 2026-10-23: only when there is something above to read: a wheel tick up on a chat that does not overflow yet (or
  // is already at its top) unstuck it with nothing moved, so it stopped following once the rows outgrew the pane
  const releaseUp = (): void => {
    if (!follow.shouldStick || $('viewport').scrollTop < 1) return;
    follow.release();
    paintTranscript();
  };
  $('viewport').addEventListener('wheel', (e) => {
    if ((e as WheelEvent).deltaY !== 0) intent.mark(performance.now(), INTENT_MS.wheel);
    if ((e as WheelEvent).deltaY < 0) releaseUp();
  }, { passive: true });
  // the user's hand on the transcript (its scrollbar, a drag, a touch) is scroll intent until let go
  $('viewport').addEventListener('pointerdown', () => intent.hold(), { passive: true });
  for (const t of ['pointerup', 'pointercancel']) window.addEventListener(t, () => intent.letGo(performance.now()), { passive: true });
  $('viewport').addEventListener('focusin', () => intent.mark(performance.now(), INTENT_MS.focus));
  let touchY = 0;
  $('viewport').addEventListener('touchstart', (e) => {
    touchY = (e as TouchEvent).touches[0]?.clientY ?? 0;
    intent.hold();
  }, { passive: true });
  for (const t of ['touchend', 'touchcancel']) $('viewport').addEventListener(t, () => intent.letGo(performance.now(), INTENT_MS.touch), { passive: true });
  $('viewport').addEventListener('touchmove', (e) => {
    const y = (e as TouchEvent).touches[0]?.clientY ?? touchY;
    if (y > touchY + 2) releaseUp(); // finger moves down ⇒ content scrolls up
    touchY = y;
  }, { passive: true });
  $('viewport').addEventListener('keydown', (e) => {
    const k = (e as KeyboardEvent).key;
    if (SCROLL_KEYS.has(k)) intent.mark(performance.now(), INTENT_MS.key);
    if (k === 'ArrowUp' || k === 'PageUp' || k === 'Home') releaseUp();
  });
  /**
   * The width the chat's rows are laid out at: the viewport less the edge-tab inset (#gui-board-dock P4b-2 item 4:
   * while a board or Loops edge tab shows, the rows step in from it; styles.css --edge-tab-inset). Heights are kept
   * per row width, so a tab coming or going re-measures the rows (the viewport itself does not change size).
   */
  const rowWidth = (): number => $('viewport').clientWidth - (parseFloat(getComputedStyle($('pane-transcript')).getPropertyValue('--edge-tab-inset')) || 0);
  const relayout = (): void => {
    const w = rowWidth();
    if (w !== width) {
      if (width) widths.save(transcriptId(), width, heights);
      width = w;
      // the re-measure remounts every row: a key that had focus (show chat's working key) gets it back
      const had = (document.activeElement as HTMLElement | null)?.closest?.('#viewport [data-act]') as HTMLElement | null;
      const act = had?.dataset.act ?? null;
      paintTranscript(true);
      if (act !== null) $('viewport').querySelector<HTMLElement>(`[data-act="${CSS.escape(act)}"]`)?.focus({ preventScroll: true });
    } else paintTranscript();
  };
  new ResizeObserver(relayout).observe($('viewport'));
  // Mika M1: the chat head's width moves where the chip fits (its own height change re-measures to the same answer)
  new ResizeObserver(() => fitChatHead()).observe(document.querySelector('.pane-head.chead') as Element);
  // the tab classes are toggled by the dock and the Loops view: a change re-lays the rows (no size change to observe)
  let tabsOn = '';
  new MutationObserver(() => {
    const p = $('pane-transcript').classList;
    const on = `${p.contains('lp-tab-on')}${p.contains('bd-tab-on')}`;
    if (on === tabsOn) return;
    tabsOn = on;
    // next frame: a tab and the strip change with the same fold, and the sizes they change settle first (a relayout
    // inside that layout pass left a ResizeObserver loop undelivered)
    requestAnimationFrame(relayout);
  }).observe($('pane-transcript'), { attributes: true, attributeFilter: ['class'] });
  $('status-line').addEventListener('click', (e) => run('view.kernel-feed', e.isTrusted)); // S5.4: the readout links to the kernel feed
  $('jump-latest').addEventListener('click', () => {
    follow.jump();
    paintTranscript();
    $('composer-text').focus();
  });
  // S2.5: an activity line expands / collapses its steps (click or Enter / Space)
  const toggleAct = (t: EventTarget | null): void => {
    const a = (t as HTMLElement | null)?.closest('[data-act]') as HTMLElement | null;
    if (!a) return;
    const k = a.dataset.act!;
    if (expandedActs.has(k)) expandedActs.delete(k);
    else expandedActs.add(k);
    // the line keeps its key and text: remount it so its ▸ / ▾ and aria-expanded follow, and keep the focus on it
    const had = document.activeElement === a;
    remountItem(a.dataset.item ?? (k.startsWith('raw:') ? k.slice(4) : k));
    paintTranscript();
    // founder report 2026-10-23: unfolding never moves the page (the focus stays on the line without scrolling to it)
    if (had) ($('viewport').querySelector(`[data-act="${CSS.escape(k)}"]`) as HTMLElement | null)?.focus({ preventScroll: true });
  };
  wireOfferSlips($('viewport'), onOfferAct); // #gui-offer-slip: trusted Open (two-step) / not now
  // #gui-host-hints: Copy (the shown command to the clipboard) and open (a Gnomon screen), trusted presses only
  wireHostSlips($('viewport'), { copy: onHostCopy, open: (id, e) => run(id, e.isTrusted, e) });
  $('viewport').addEventListener('click', (e) => {
    const c = (e.target as HTMLElement).closest('.choices.live [data-choice]') as HTMLElement | null;
    if (c) return onChoice(e, c);
    const send = (e.target as HTMLElement).closest('.choices.live [data-choice-send]') as HTMLElement | null;
    if (send) return onChoiceSend(e, send); // #gui-ask-card multi-select
    const rk = (e.target as HTMLElement).closest('[data-run-act]') as HTMLElement | null;
    if (rk) return onRunKey(rk, e);
    toggleAct(e.target);
  });
  // #gui-table-talk: inside the live choices a letter / number picks (only with an empty composer); arrows move
  $('viewport').addEventListener('keydown', (e) => {
    const g = (e.target as HTMLElement).closest('.choices.live') as HTMLElement | null;
    if (!g || e.metaKey || e.ctrlKey || e.altKey) return;
    const bs = [...g.querySelectorAll<HTMLElement>('[data-choice]')];
    // multi-select: the Send key is one more arrow stop after the chips
    const stops = [...g.querySelectorAll<HTMLElement>('[data-choice], [data-choice-send]')];
    const at = stops.indexOf(e.target as HTMLElement);
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      return stops[(at + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : stops.length - 1)) % stops.length]?.focus();
    }
    const ta = $<HTMLTextAreaElement>('composer-text');
    const c = choiceForKey(e.key, bs.map((b) => ({ key: b.dataset.choice ?? '', label: '' })), !ta.value.trim() && !(dictationOn() && dict.focusedHere && hasDraft(dict)));
    const b = c ? bs.find((x) => x.dataset.choice === c.key) : undefined;
    if (b) {
      e.preventDefault();
      b.focus(); // Aegis M1: a key only moves focus; Enter or Space confirms
    }
  });
  $('viewport').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      if (!(e.target as HTMLElement).closest('[data-act]')) return;
      e.preventDefault();
      toggleAct(e.target);
    }
  });
  $('empty-new').addEventListener('click', (e) => run('session.new', e.isTrusted));
  // #gui-wordmark-menu: Enter / Space are the button's own click (the first row takes focus from a key press, which
  // has no pointer: detail 0); ↓ / ↑ open on the first / last row; inside, ↑/↓/Home/End move, Esc closes back to it
  $('wordmark-btn').addEventListener('click', (e) => ($('wordmark-menu').hidden ? openAppMenu(e.detail === 0 ? 'first' : null) : closeAppMenu(true)));
  $('wordmark-btn').addEventListener('keydown', (e) => {
    const at = $('wordmark-menu').hidden ? triggerKey(e.key) : null;
    if (!at) return;
    e.preventDefault();
    openAppMenu(at);
  });
  $('wordmark-menu').addEventListener('keydown', (e) => {
    const items = appMenuItems();
    const step = menuKey(e.key, items.indexOf(document.activeElement as HTMLElement), items.length);
    if (!step) return;
    if (step.kind === 'move') {
      e.preventDefault();
      items[step.to]?.focus();
    } else {
      if (step.focusTrigger) e.preventDefault();
      e.stopPropagation(); // Esc closes this menu only (not a sheet or the speech under it)
      closeAppMenu(step.focusTrigger);
    }
  });
  $('wordmark-menu').addEventListener('click', (e) => {
    if (!e.isTrusted) return; // Aegis L2: the human's own press (a key press on a row is a trusted click too)
    const b = (e.target as HTMLElement).closest('[data-run]') as HTMLElement | null;
    const id = b?.dataset.run;
    if (!id || !APP_MENU_RUNS.has(id)) return;
    if (id === PANES_RUN) {
      appPanesOpen = !appPanesOpen; // the panes and Workshop rows open in place; focus stays on the row
      return paintAppMenu();
    }
    if (id.startsWith('theme.') || id.startsWith('layout.') || id.startsWith('pane.') || id.startsWith('workshop.')) {
      run(id, e.isTrusted, e); // presentation only: the menu stays open on its choice (applyLook / applyLayout repaint it)
      return paintAppMenu();
    }
    closeAppMenu(true); // a sheet returns focus to the wordmark when it closes
    run(id, e.isTrusted, e);
  });
  document.addEventListener('click', (e) => {
    if (!$('wordmark-menu').hidden && !(e.target as HTMLElement).closest('.wm-wrap')) closeAppMenu();
  });
  $('raw-toggle').addEventListener('click', () => {
    if (width) widths.save(transcriptId(), width, heights);
    rawMode = !rawMode;
    resetTranscript();
  });
  $('toggle-sessions').addEventListener('click', () => toggleDrawer('sessions'));
  $('toggle-stack').addEventListener('click', () => toggleDrawer('stack'));
  $('scrim').addEventListener('click', closeDrawers);
  sessionSheet = mountSessionSheet({
    doc: document,
    desk: document.querySelector<HTMLElement>('.desk')!,
    rail: $('session-list'),
    centre: $('pane-transcript'),
    composer: $('composer'),
    model: sheetModel,
    act: sessionSheetAct,
    outside: (op, hsid, e, arg) => void outsideSheetOp(op, hsid, e, arg),
    say: (t) => put($('toast-say'), t),
    now: () => Date.now(),
  });
  // #gui-checkpoint-review (Luna 824 §6): the session-reset card unfolded over the chat
  review = mountCheckpointReview({
    doc: document,
    host: $('pane-transcript'),
    call: async (kind, payload) => {
      if (!client) throw { code: 'NOT_CONNECTED', message: 'not connected' };
      try {
        return await client.call('log.append', { kind, payload });
      } catch (err) {
        throw err instanceof RpcError ? { code: err.refusal.code, message: err.refusal.message, data: err.refusal.data } : { code: 'FAILED', message: 'the kernel did not answer' };
      }
    },
    backByCard: async (hsid) => {
      const c = [...store.cards.values()].find((x) => x.kind === 'session-reset' && x.hsid === hsid);
      if (!c) return false;
      await decide(c.cardId, 'deny');
      return true;
    },
    started: (hsid) => focus(hsid),
    say: (t) => put($('toast-say'), t),
    now: () => Date.now(),
  });
  // #gui-file-review (Luna D9 §6a): the review view over the chat, as the checkpoint review
  fileReview = mountFileReview({
    doc: document,
    host: $('pane-transcript'),
    call: async (kind, payload) => {
      if (!client) throw { code: 'NOT_CONNECTED', message: 'not connected' };
      try {
        return await client.call('log.append', { kind, payload });
      } catch (err) {
        throw err instanceof RpcError ? { code: err.refusal.code, message: err.refusal.message, data: err.refusal.data } : { code: 'FAILED', message: 'the kernel did not answer' };
      }
    },
    nameOf: nameOfHsid,
    known: (h0: string) => store.sessions.has(h0),
    openSession: (hsid) => focus(hsid),
    say: (t) => put($('toast-say'), t),
    toast: (t) => void toasts().show(t, { kind: 'info' }),
    now: () => Date.now(),
  });
  // the transcript's in-text Review keys (the spawn banner, the since note)
  $('viewport').addEventListener('click', (e) => {
    const k = (e.target as HTMLElement).closest('[data-file-review]') as HTMLElement | null;
    if (k && e.isTrusted) void openFileReview(k.dataset.fileReview || focused);
  });
  // #gui-outside-ledger (Luna 824 §7b): the chat head's continues / restarted as key opens that session
  $('chead-meta').addEventListener('click', (e) => {
    const k = (e.target as HTMLElement).closest('[data-open-session]') as HTMLElement | null;
    if (k && e.isTrusted && k.dataset.openSession) focus(k.dataset.openSession);
  });
  // Luna 824 §7b: and so does a link note's name in the transcript
  $('viewport').addEventListener('click', (e) => {
    const k = (e.target as HTMLElement).closest('.link-note [data-open-session]') as HTMLElement | null;
    if (k && e.isTrusted && k.dataset.openSession) focus(k.dataset.openSession);
  });
  // #gui-outside-ledger (Luna 824 §4a): the `outside text ▾` key opens the session sheet, hung from its rail row
  $('taint-chip').addEventListener('click', (e) => {
    if (!e.isTrusted || !focused) return;
    if (sessionSheet?.hsid() === focused) return sessionSheet.close(true);
    sessionSheet?.open(focused, 'opt', 'first');
    // Mika 824 S4 (sheet.section_focused): opened from `outside text ▾`, the readout scrolls to the ledger group
    const g = document.querySelector<HTMLElement>('.sopt-body .rg-outside');
    const body = g?.closest<HTMLElement>('.sopt-body');
    if (g && body) body.scrollTop += g.getBoundingClientRect().top - body.getBoundingClientRect().top;
    paintTaintChip();
  });
  $('session-list').addEventListener('click', (e) => {
    // #gui-room: the group header, its pin and `+`, the idle fold, the unpin undo and the room key
    const gk = (e.target as HTMLElement).closest<HTMLElement>('[data-grp], [data-gpin], [data-gadd], [data-gfold], [data-gundo], [data-groom]');
    if (gk) {
      const d = gk.dataset;
      if (d.grp) return toggleGroup(d.grp);
      if (d.gpin) return togglePin(d.gpin);
      if (d.gundo) return undoUnpin();
      if (d.gfold) {
        if (!unfoldedIdle.delete(d.gfold)) unfoldedIdle.add(d.gfold);
        return paintSessions();
      }
      if (!e.isTrusted || !singlePress((e as MouseEvent).detail)) return;
      if (d.gadd) return openGroupSheet(d.gadd);
      if (d.groom) return openRoomLeaf(d.groom, gk);
      return;
    }
    if ((e.target as HTMLElement).closest('[data-past-toggle]')) {
      pastOpen = !pastOpen;
      prefs.set({ pastOpen });
      return paintSessions();
    }
    // #gui-session-hide: the row's remove control, Undo and Restore, and the "Show removed (N)" toggle
    if ((e.target as HTMLElement).closest('[data-removed-toggle]')) {
      showRemoved = !showRemoved;
      return paintSessions();
    }
    // #gui-session-options: ⋯ opens (or closes) the row's sheet; a double click never opens then closes (Mika fix 3)
    const opt = (e.target as HTMLElement).closest('[data-opt]') as HTMLElement | null;
    if (opt) {
      if (!e.isTrusted || !singlePress((e as MouseEvent).detail)) return;
      if (sessionSheet && sessionSheet.hsid() === opt.dataset.opt) return sessionSheet.close(true);
      return sessionSheet?.open(opt.dataset.opt!, 'opt', 'first');
    }
    // Aegis P-1: one press only on these keys, so a double click never removes and then undoes
    const un = (e.target as HTMLElement).closest('[data-unhide]') as HTMLElement | null;
    if (un) return void (singlePress((e as MouseEvent).detail) && restoreSession(un.dataset.unhide || '', e.isTrusted));
    const b = (e.target as HTMLElement).closest('[data-hsid]') as HTMLElement | null;
    // Aegis P-1: the second click of a double click renames in place (the first one's repaint swallows dblclick)
    if (b && (e as MouseEvent).detail === 2 && !b.closest('.is-removed')) return startRename(b.dataset.hsid || null, 'list', e.isTrusted);
    if (b) focus(b.dataset.hsid || null);
  });
  // #gui-session-options: right-click (Control-click on the Mac) on a row opens its sheet, never the browser's menu
  $('session-list').addEventListener('contextmenu', (e) => {
    const w = (e.target as HTMLElement).closest('.srow') as HTMLElement | null;
    const hsid = w?.querySelector<HTMLElement>('[data-opt]')?.dataset.opt ?? (w?.classList.contains('is-removed') ? w.querySelector<HTMLElement>('button[data-hsid]')?.dataset.hsid : undefined);
    if (!hsid || !e.isTrusted) return;
    e.preventDefault();
    sessionSheet?.open(hsid, 'row', 'first');
  });
  // Mika B4: an undo line holds still while it is pointed at or focused (resumes when both have left it)
  const lineHeld = new Map<string, { hover: boolean; focus: boolean }>();
  const holdLine = (e: Event, what: 'hover' | 'focus', on: boolean): void => {
    if (railPainting || (what === 'focus' && on && placingFocus)) return;
    const l = (e.target as HTMLElement).closest('.removed-line') as HTMLElement | null;
    const hsid = l?.dataset.removed;
    if (!l || !hsid) return;
    const rel = (e as FocusEvent | PointerEvent).relatedTarget as Node | null;
    if (!on && rel && l.contains(rel)) return; // moving inside the line
    const st = lineHeld.get(hsid) ?? { hover: false, focus: false };
    st[what] = on;
    lineHeld.set(hsid, st);
    if (st.hover || st.focus) removedLines.pause(hsid);
    else {
      lineHeld.delete(hsid);
      removedLines.resume(hsid);
      setTimeout(paintSessions, 0); // the repaint timer starts again from what was left (never inside a paint)
    }
  };
  $('session-list').addEventListener('pointerover', (e) => holdLine(e, 'hover', true));
  $('session-list').addEventListener('pointerout', (e) => holdLine(e, 'hover', false));
  $('session-list').addEventListener('focusin', (e) => holdLine(e, 'focus', true));
  $('session-list').addEventListener('focusout', (e) => holdLine(e, 'focus', false));
  $('session-search').addEventListener('input', paintSessions);
  // #gui-session-rename: double-click a row (the click handler above, detail 2) or F2 on it renames it in place
  $('session-list').addEventListener('keydown', (e) => {
    const b = (e.target as HTMLElement).closest('button[data-hsid]') as HTMLElement | null;
    if (b && (e as KeyboardEvent).key === 'F2') {
      e.preventDefault();
      startRename(b.dataset.hsid || null, 'list', e.isTrusted);
    }
    // #gui-session-options: ⇧F10 and the ContextMenu key on a row or its ⋯ open the sheet on its first verb
    const k = e as KeyboardEvent;
    const t0 = e.target as HTMLElement;
    // (a removed row has Restore, not ⋯: its row button opens the sheet too, Restore first)
    const optHsid = t0.dataset?.opt ?? t0.closest('.srow')?.querySelector<HTMLElement>('[data-opt]')?.dataset.opt ?? t0.closest('.srow.is-removed')?.querySelector<HTMLElement>('button[data-hsid]')?.dataset.hsid;
    if (!renaming && optHsid && t0.tagName === 'BUTTON' && ((k.key === 'F10' && k.shiftKey && !k.metaKey && !k.ctrlKey && !k.altKey) || k.key === 'ContextMenu')) {
      e.preventDefault();
      return sessionSheet?.open(optHsid, t0.dataset.opt ? 'opt' : 'row', 'first');
    }
    // #gui-session-hide: Delete or Backspace on the focused row (never while the rename input or a field has focus)
    if (!renaming && isRemoveKey(e as KeyboardEvent, e.target as HTMLElement)) {
      e.preventDefault();
      const t = e.target as HTMLElement;
      if (t.closest('.is-removed')) return;
      const hsid = t.dataset.opt ?? t.dataset.hsid ?? null;
      const st = hsid ? store.sessions.get(hsid)?.state : undefined;
      // Mika B1 (Aegis N-3), kept: on a LIVE row the key opens the sheet on "Stop and remove", which says its name;
      // an ENDED row is removed at once with its undo line (founder 2026-11-29)
      if (hsid && removeKeyPlan(st !== undefined && isLiveState(st)) === 'sheet') return sessionSheet?.open(hsid, t.dataset.opt ? 'opt' : 'row', 'remove');
      void removeSession(hsid, e.isTrusted, true);
    }
  });
  // #gui-session-hide (Mika B2): the transcript's "removed from the sidebar" line carries Restore
  $('viewport').addEventListener('click', (e) => {
    const un = (e.target as HTMLElement).closest('[data-unhide]') as HTMLElement | null;
    if (un && singlePress((e as MouseEvent).detail)) void restoreSession(un.dataset.unhide || '', e.isTrusted, false);
  });
  $('transcript-title').addEventListener('dblclick', (e) => startRename(focused, 'head', e.isTrusted));
  $('rename-btn').addEventListener('click', (e) => startRename(focused, 'head', e.isTrusted));
  const onCard = onCardPress;
  $('stack').addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('[data-pile-more]')) {
      pileOpen = true;
      return void paintStack();
    }
    onCard(e);
  });
  $('pinned').addEventListener('click', onCard);
  // #session-window: Open in Gnomon (the card's one key that approves nothing) and the head's Stop; the press gate has
  // already decided whether these clicks count
  $('pinned').addEventListener('click', (e) => {
    const om = swin && e.isTrusted ? (e.target as HTMLElement).closest<HTMLElement>('[data-open-main]') : null;
    if (om) openMainWindow(om.dataset.cardId ?? null);
  });
  $('sw-stop').addEventListener('click', (e) => {
    if (swin && e.isTrusted) void stopFromSheet(swin.hsid);
  });
  $('stack').addEventListener('keydown', onAlwaysKey);
  $('stack').addEventListener('keydown', (e) => void appsKey(e, (id) => apps.enter(id))); // #gui-connected-apps: no Enter accepts
  watchStackPress();
  $('pinned').addEventListener('keydown', onAlwaysKey);
  // #gui-ask-card: the question card's keys, typed Other answers and the focused option's preview, in both zones
  for (const z of ['stack', 'pinned']) {
    $(z).addEventListener('keydown', onAskKey);
    $(z).addEventListener('input', onAskInput);
    $(z).addEventListener('focusin', onAskFocus);
  }
  $('stack-scope').addEventListener('click', (e) => run('stack.scope.toggle', e.isTrusted));
  $('loops-word').addEventListener('click', () => loopsView.open());
  // #gui-board-dock: `/board` sent with the SEND key runs on that key's own click (a submit event mints no stamp;
  // the text used to go to the agent as a message and cost a turn)
  $('composer-send').addEventListener('click', (e) => {
    const ta = $<HTMLTextAreaElement>('composer-text');
    if (swin && blockedCommandOf(ta.value)) {
      e.preventDefault(); // M1: a command the small window does not run is not a message either: the text stays
      if (e.isTrusted) notice(COMMANDS_HERE, 'info', { source: 'slash' });
      return;
    }
    const bc = parseBoardCommand(ta.value);
    if (!bc) return;
    e.preventDefault(); // no submit: the command is not a message
    if (!e.isTrusted) return;
    if (swin) return notice(BOARDS_HERE, 'info', { source: 'board' }); // M1: the text stays
    ta.value = '';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    if (bc.cmd === 'board') boardDock.command(bc.arg, e, true); // typed, as with Enter (`command`)
    else openDimensions();
  });
  $('composer').addEventListener('submit', (e) => {
    e.preventDefault();
    const t = $<HTMLTextAreaElement>('composer-text');
    // a board command never goes to the agent as text, whatever submitted the form
    if (parseBoardCommand(t.value)) return notice('Press Enter or send to run that command', 'info', { source: 'board' });
    // Aegis M3: a dictated draft stays shown until the kernel took it (the reducer then sets what remains)
    const viaDictation = dictationOn() && dict.focusedHere && dict.parts.length > 0 && hasDraft(dict);
    // L2: a chip pick is marked picked only once the kernel took it; the composer clears only when the message went out
    const pp = pendingPick;
    pendingPick = null;
    const pm = pendingMulti;
    pendingMulti = null;
    void send(t.value, () => {
      if (!viaDictation) t.value = '';
      fitComposer();
    }).then((ok) => {
      if (pm && ok) {
        // #gui-ask-card multi-select: the sent options are marked once the kernel took the message
        pickedMulti.set(pm.item, pm.keys);
        toggledChoices.delete(pm.item);
        remountItem(pm.item);
        paintTranscript();
        // Mika Delta 11: the Send key was rebuilt inert under the focus; the conversation goes on in the composer
        if (!document.activeElement || document.activeElement === document.body) t.focus();
      }
      if (!pp || !ok) return;
      pickedChoices.set(pp.item, pp.key);
      remountItem(pp.item);
      paintTranscript();
    });
  });
  // dictation: typing in the composer, or clicking into a draft, holds it (never auto-send mid-edit)
  $('composer-tall').addEventListener('click', () => toggleComposerTall());
  window.addEventListener('resize', () => fitComposer());
  // #gui-slash-menu: "/" and one word opens the menu on the focused session (the human's own typing only)
  $('composer-text').addEventListener('input', (e) => slashMenu?.input($<HTMLTextAreaElement>('composer-text').value, focused, e.isTrusted));
  $('composer-text').addEventListener('input', () => {
    fitComposer();
    if (dictationOn() && dict.focusedHere) dispatchDictation({ type: 'userEdit', text: $<HTMLTextAreaElement>('composer-text').value, now: Date.now() });
  });
  $('composer-text').addEventListener('pointerdown', () => {
    if (dictationOn() && dict.focusedHere) dispatchDictation({ type: 'focusComposer', now: Date.now() });
  });
  $('composer-text').addEventListener('blur', () => dispatchDictation({ type: 'blurComposer', now: Date.now() }));
  // B1 at the caret: the ghost follows the caret and the composer's own scroll
  for (const t of ['select', 'keyup', 'pointerup', 'focus', 'input']) $('composer-text').addEventListener(t, () => paintGhost());
  $('composer-text').addEventListener('scroll', () => placeGhost(), { passive: true });
  // an IME composition shows in the textarea itself while it lasts (its underline and candidates sit on real text)
  $('composer-text').addEventListener('compositionstart', () => {
    composing = true;
    paintGhost();
  });
  $('composer-text').addEventListener('compositionend', () => {
    composing = false;
    paintGhost();
  });
  document.addEventListener('selectionchange', () => {
    if (ghostOn && document.activeElement === $('composer-text')) paintGhost();
  });
  $('dictation-hold').addEventListener('click', () => dispatchDictation({ type: 'hold', hold: !dict.hold, now: Date.now() }));
  $('composer-text').addEventListener('keydown', (e) => {
    if (slashMenu?.key(e)) return; // #gui-slash-menu: ↑/↓, Enter and Esc belong to the open "/" menu
    if (e.key === 'Tab' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !swin) {
      e.preventDefault(); // ⇧Tab cycles the run mode, as in Claude Code (§11.5)
      cycleMode(e.isTrusted);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      // #gui-board-dock: `/board`, `/board <title>` and `/boards` typed in the composer run on this Enter (its stamp)
      const ta = $<HTMLTextAreaElement>('composer-text');
      const bc = parseBoardCommand(ta.value);
      if (bc) {
        if (e.repeat || !e.isTrusted) return;
        if (swin) return notice(BOARDS_HERE, 'info', { source: 'board' }); // M1: the text stays
        ta.value = '';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return bc.cmd === 'board' ? boardDock.command(bc.arg, e) : openDimensions();
      }
      if (swin && blockedCommandOf(ta.value)) {
        if (!e.repeat && e.isTrusted) notice(COMMANDS_HERE, 'info', { source: 'slash' }); // M1: never sent as a message; the text stays
        return;
      }
      $<HTMLFormElement>('composer').requestSubmit();
    }
  });
  // W2: only what the person types counts (the page's own input events do not): the in-use facts of a show
  // A2: the person typed since the press: a card landing (landOnCard) stops, and the focus stays where they put it
  document.addEventListener('beforeinput', (e) => {
    if (e.isTrusted) landTyped = true;
  }, { capture: true });
  $('composer-text').addEventListener('input', (e) => {
    if (e.isTrusted) mainTyping = true;
  });
  $('composer-text').addEventListener('blur', () => {
    mainTyping = false;
  });
  $('new-session').addEventListener('click', (e) => run('session.new', e.isTrusted));
  $('mode-btn').addEventListener('click', () => ($('mode-menu').hidden ? openModeMenu() : closeModeMenu()));
  $('mode-menu').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('[data-mode], [data-mode-scope], [data-revoke-rule], [data-open-rules], [data-resume-auto-work], [data-auto-work-grant]') as HTMLButtonElement | null;
    if (!b || b.disabled) return;
    if (b.dataset.resumeAutoWork !== undefined) return void resumeAutoWork(e.isTrusted);
    if (b.dataset.autoWorkGrant !== undefined) return void autoWorkGrant(b, e.isTrusted);
    if (b.dataset.openRules !== undefined) {
      closeModeMenu();
      return settings.open('rules');
    }
    if (b.dataset.revokeRule) {
      closeModeMenu();
      $('mode-btn').focus(); // the entry is gone with the menu: focus returns to the run mode key (Mika 2026-10-23)
      const ruleId = b.dataset.revokeRule;
      if (!client) return;
      void client.call('log.append', { kind: 'request.rules.revoke', payload: { ruleId } }).then(
        () => notice('Edits by rule stopped: edits ask again in this repo', 'info'),
        (err: unknown) => notice(`Could not revoke the rule: ${err instanceof Error ? err.message : String(err)}`, 'fail'),
      );
      return;
    }
    if (b.dataset.modeScope) {
      // the secondary scope (F2): the same three choices in the palette — mode.* for this session only, mode.repo.* for the folder
      closeModeMenu();
      $('mode-btn').focus(); // the menu row is hidden now: the palette's opener (Esc returns there) is the mode key
      return openPalette(b.dataset.modeScope === 'repo' ? 'mode.repo.' : 'mode.');
    }
    void setMode(b.dataset.mode as RunMode, defaultScope(currentMode()), e.isTrusted);
  });
  // board header-5b: while the voice app can't run the pill IS its action (data-action); otherwise it opens the ladder
  $('voice-pill').addEventListener('click', (e) => {
    const a = $('voice-pill').dataset.action;
    if (a) return voiceAct(a, e.isTrusted);
    if ($('voice-menu').hidden) openVoiceMenu();
    else closeVoiceMenu(true);
  });
  // #gui-voice-ladder: ↓ on the pill opens the ladder; inside it ↑/↓/Home/End move, Esc closes back to the pill
  $('voice-pill').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && $('voice-menu').hidden && !$('voice-pill').dataset.action) {
      e.preventDefault();
      openVoiceMenu();
    }
  });
  $('voice-menu').addEventListener('keydown', (e) => {
    const items = ladderItems();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const go = (n: number): void => {
      e.preventDefault();
      items[(n + items.length) % items.length]?.focus();
    };
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(items.length - 1);
    else if (e.key === 'Tab') closeVoiceMenu(false);
  });
  $('voice-stop').addEventListener('click', (e) => void stopSpeaking(e.isTrusted));
  $('voice-menu').addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const act = t.closest('[data-voice-act]') as HTMLElement | null;
    if (act) {
      closeVoiceMenu(true);
      return voiceAct(act.dataset.voiceAct!, e.isTrusted);
    }
    if (t.closest('[data-vs-open]')) {
      closeVoiceMenu(false);
      return openVoiceSettings();
    }
    const rm = t.closest('[data-reply-mode]') as HTMLElement | null;
    if (rm) return void setReplyMode(rm.dataset.replyMode === 'show' ? 'show' : 'speak', e.isTrusted);
    const b = t.closest('[data-rung]') as HTMLButtonElement | null;
    if (!b || b.disabled) return;
    void chooseRungUi(b.dataset.rung as Rung, e.isTrusted);
  });
  document.addEventListener('click', (e) => {
    if (!$('voice-menu').hidden && !(e.target as HTMLElement).closest('.voice-wrap')) closeVoiceMenu();
  });
  // fidelity 2: the ⋯ menu holds the item counts and the raw toggle (the comp's header has neither)
  $('more-btn').addEventListener('click', () => ($('more-menu').hidden ? openMoreMenu() : closeMoreMenu()));
  $('board-open').addEventListener('click', (e) => {
    if ($('board-open').getAttribute('aria-disabled') === 'true') return;
    closeMoreMenu();
    boardDock.menu(e); // the row's own click: a pointer entry (`menu`)
  });
  $('tools-open').addEventListener('click', (e) => {
    closeMoreMenu();
    openTools(e.isTrusted, $('more-btn'));
  });
  document.addEventListener('click', (e) => {
    if (!$('more-menu').hidden && !(e.target as HTMLElement).closest('.more-wrap')) closeMoreMenu();
  });
  document.addEventListener('click', (e) => {
    if ($('mode-menu').hidden) return;
    // the path is fixed at dispatch: a row repainted by its own click is still inside the menu (Mika 825)
    if (!e.composedPath().some((n) => n instanceof Element && n.classList.contains('mode-wrap'))) closeModeMenu();
  });
  // #gui-folder-field: the New session sheet is aria-modal, so Tab stays inside it (the voice drawer's trapNext)
  document.addEventListener('keydown', (e) => {
    const dlg = $('new-session-dialog');
    if (e.key !== 'Tab' || dlg.hidden || e.metaKey || e.ctrlKey || e.altKey) return;
    const form = dlg.querySelector('form') as HTMLElement;
    const items = [...form.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((x) => x.offsetParent !== null && x.tabIndex >= 0);
    const a = document.activeElement as HTMLElement | null;
    // the recents are one tab stop: only the row that holds tabindex 0 counts
    const to = trapNext(items, a && form.contains(a) ? a : null, e.shiftKey);
    if (to) {
      e.preventDefault();
      to.focus();
    }
  });
  $('ns-cancel').addEventListener('click', () => {
    closeNewSessionSheet();
    clearCwdHint(hintTarget());
  });
  $('new-session-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!e.isTrusted) return; // Aegis L2: a session opens on the human's own submit only, like the card handlers
    void submitNewSession(true);
  });
  $('reconnect-btn').addEventListener('click', () => void attach({ reconnect: true }, null));
  $('palette-btn').addEventListener('click', () => openPalette());
  $('repin-ack').addEventListener('click', (e) => {
    if (e.isTrusted) $('repin').hidden = true; // only a user click clears the re-pin notice
  });
  $('palette-input').addEventListener('input', () => {
    palSel = 0;
    palSelDim = null;
    paintPalette();
  });
  $('palette-input').addEventListener('keydown', (e) => {
    // (one else-chain: the arrows of BOTH palettes reach the preventDefault and the repaint below; the Dimensions
    // list also keeps its selection by dim, aegis F2 and its re-check)
    if (e.key === 'ArrowDown') {
      palSel = Math.min(palSel + 1, (palDims ?? palItems).length - 1);
      if (palDims) palSelDim = palDims[palSel]?.dim ?? null;
    } else if (e.key === 'ArrowUp') {
      palSel = Math.max(palSel - 1, 0);
      if (palDims) palSelDim = palDims[palSel]?.dim ?? null;
    } else if (e.key === 'Enter' && palDims) {
      // a row of the Dimensions list opens on THIS press (attach then open when it is not this session's)
      const row = palDims[palSel];
      e.preventDefault();
      // never on a key REPEAT (Aegis, review of PR #123): the Enter that opened the list from the head's key, still
      // held, arrived here and chose row 0, which could leave the open board for one nobody picked
      if (e.repeat) return;
      if (!row) return;
      closePalette();
      return void boardDock.choose(row.dim, e, row.seen);
    } else if (e.key === 'Enter' && palItems[palSel]) return run(palItems[palSel]!.id, e.isTrusted, e);
    else if (e.key === 'Escape') {
      if (dict.grace) return; // "Sending… Esc keeps it" wins: the document handler keeps the draft, the palette stays
      e.stopPropagation(); // the document handler would close it a second time
      return closePalette();
    }
    else return;
    e.preventDefault();
    paintPalette();
  });
  $('palette-list').addEventListener('click', (e) => {
    const dimRow = (e.target as HTMLElement).closest('[data-dim]') as HTMLElement | null;
    if (dimRow) {
      const dim = dimRow.dataset.dim!;
      const seen = palDims?.find((r) => r.dim === dim)?.seen;
      closePalette();
      return void boardDock.choose(dim, e, seen);
    }
    const r = (e.target as HTMLElement).closest('[data-id]') as HTMLElement | null;
    if (r) run(r.dataset.id!, e.isTrusted, e);
  });
  $('palette').addEventListener('click', (e) => {
    if (e.target === $('palette')) closePalette(); // a press on the scrim closes it
  });
  // TD-2026-10-21-514: a hidden page never counts toward the send word's visibility
  document.addEventListener('visibilitychange', () => dispatchDictation({ type: 'pageVisible', visible: document.visibilityState === 'visible', now: Date.now() }));
  document.addEventListener('keydown', (e) => {
    // TD-2026-10-21-514: a bare ` toggles the mic inside Gnomon (window focused, not typing in a field)
    if (e.key === '`' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && document.hasFocus() && !editableFocus() && canAttach(status)) {
      e.preventDefault();
      return void micToggle(e.isTrusted);
    }
    // #gui-board-dock (Aegis ruling 7): ⌥B, by the key's place (on a Mac its `key` is ∫), Alt alone. It only folds
    // the open board or reopens the one this session has; it never types into the composer and never makes a board
    if (e.code === 'KeyB' && e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) boardDock.key(e);
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openPalette();
    } else if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === ',') {
      e.preventDefault(); // #gui-settings: ⌘, as in every Mac app
      closePalette();
      settings.open();
    } else if (e.key === 'Escape' && !$('palette').hidden && dict.grace) {
      // TD-2026-10-21-514 over the palette (Mika 2026-10-23): the countdown is about to send, a promise on screen; a
      // missed close costs one more Esc, a missed keep sends the draft. The first Esc keeps it, the next closes the palette
      e.preventDefault();
      dispatchDictation({ type: 'graceCancel', now: Date.now() });
    } else if (e.key === 'Escape' && !$('palette').hidden) {
      e.preventDefault(); // focus left the field (a row, the scrim): Esc still closes the palette
      closePalette();
    } else if (e.key === 'Escape' && !$('new-session-dialog').hidden) {
      e.preventDefault(); // #gui-folder-field: Esc closes the New session sheet (and the macOS chooser, if it is open)
      closeNewSessionSheet();
      clearCwdHint(hintTarget());
    } else if (e.key === 'Escape' && !$('wordmark-menu').hidden) {
      closeAppMenu(true); // #gui-wordmark-menu: back to the wordmark (a pointer opened it, so focus was not inside)
    } else if (e.key === 'Escape' && sessionSheet?.isOpen()) {
      sessionSheet.close(true); // #gui-session-options: focus outside the sheet (its own keydown takes Esc inside it)
    } else if (e.key === 'Escape' && !$('voice-menu').hidden) {
      closeVoiceMenu(true); // #gui-voice-ladder: back to the pill
    } else if (e.key === 'Escape' && voiceSheet.isOpen()) {
      voiceSheet.close(); // #gui-voice-settings: an inline step ends with the sheet (a trial never outlives it)
    } else if (e.key === 'Escape' && toolsDrawer?.isOpen()) {
      e.preventDefault();
      toolsDrawer.close(); // #gui-capability-browser: focus returns to the opener
    } else if (e.key === 'Escape' && dict.grace) {
      e.preventDefault(); // TD-2026-10-21-514: "Sending… Esc keeps it"
      dispatchDictation({ type: 'graceCancel', now: Date.now() });
    } else if (e.key === 'Escape' && settings.isOpen()) {
      settings.escape(); // #gui-local-model: an open form (or the turn-off confirm) closes first, then the sheet
    } else if (e.key === 'Escape' && modsPanel.isOpen()) {
      modsPanel.close();
    } else if (e.key === 'Escape' && !e.repeat && !editableFocus() && $('palette').hidden && roomPanel.escape()) {
      e.preventDefault();
    } else if (e.key === 'Escape' && !editableFocus() && $('palette').hidden && loopsView.escape()) {
      e.preventDefault(); // #gui-loops: an unfolded trust card folds first, then the Loops leaf folds to its edge tab
    } else if (e.key === 'Escape' && !editableFocus() && !cardHasFocus(document) && $('palette').hidden && !e.repeat && boardDock.escape(e)) {
      e.preventDefault(); // #gui-board-dock: Esc from outside the leaf folds it (held still too: the link down, out of date)
    } else if (e.key === 'Escape' && !$('mode-menu').hidden) {
      closeModeMenu();
    } else if (e.key === 'Escape' && escStopsSpeaking({ shown: stopSpeakingShown(status), menuOpen: !$('mode-menu').hidden || !$('voice-menu').hidden, dialogOpen: !$('palette').hidden || !!document.querySelector('.overlay:not([hidden])') || !!(document.activeElement as HTMLElement | null)?.closest?.('[role="dialog"]'), inComposer: !!(document.activeElement as HTMLElement | null)?.closest?.('#composer') || document.activeElement === $('composer-text') })) {
      e.preventDefault();
      void stopSpeaking(e.isTrusted);
    } else if (escFoldsFromComposer(e, { inComposer: document.activeElement === $('composer-text'), cardFocused: cardHasFocus(document) }) && boardDock.escape(e)) {
      e.preventDefault(); // #gui-board-turn (Luna ruling 4): Esc in the composer folds the board; focus stays in the composer
    } else if (e.key === 'Escape' && !editableFocus() && toasts().dismissNewestFail()) {
      e.preventDefault(); // #gui-toast: a fail stays until closed (its close key, or Esc)
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      run('session.new', e.isTrusted);
    }
  });
  window.addEventListener('error', (e) => {
    if (session) void gnomonPost(fetch, '/diag', session.guiToken, `error ${String(e.message).slice(0, 2000)}`).catch(() => undefined);
  });
}

/* ── boot ───────────────────────────────────────────────────────── */
/** DEV ONLY (#gui-preview offer-armed): paint the next live slip armed. src/main.ts never calls it; in-page code could
 * already call the kernel client directly, so this widens nothing (the send still needs a trusted press). */
export function devArmOfferOnce(): void {
  if (__GNOMON_PREVIEW__) devArmOffer = true; // L1: false in scripts/build.mjs, so the served bundle drops it
}

/** DEV ONLY (#gui-preview `?dim=1`): the dock, the sessions and the programmatic card focus, for the real-engine tests of the mounted board. */
export function devBoard(): { dock: typeof boardDock; sessions: DimSessions; focusCard: (cardId: string) => void } | null {
  return __GNOMON_PREVIEW__ ? { dock: boardDock, sessions: dimSessions, focusCard: (cardId) => focusCard(cardId) } : null; // false in scripts/build.mjs: the served bundle drops it
}

/** DEV ONLY (#gui-preview rules-*): open Settings › Rules in a staged state for the reference shots (presses need trust). */
/** #gui-mod-setup DEV ONLY: open the Mods sheet for a preview fixture (its menu item takes a trusted press). */
export function devOpenMods(): void {
  if (!__GNOMON_PREVIEW__) return; // false in scripts/build.mjs: the served bundle drops it
  modsPanel.open();
}

export function devRulesState(kind: string): void {
  if (!__GNOMON_PREVIEW__) return; // false in scripts/build.mjs: the served bundle drops it
  const rs = rulesStatusOf(status);
  const ids = rs.rules.map((r) => r.ruleId);
  let ui = emptyRulesUi();
  if (kind === 'off-open' && ids[0]) ui = toggleOffMenu(ui, ids[0]);
  else if (kind !== 'none' && ids.length > 1) {
    ui = stageRemove(stageOff(ui, ids[0]!, 'hour', rs), ids[1]!);
    const off = rs.rules.find((r) => r.state === 'off');
    if (off && kind !== 'tighten') ui = stageOn(ui, off.ruleId);
  }
  if (kind === 'close') ui = rulesBeforeClose(ui).ui;
  if (kind === 'refused') ui = { ...ui, result: refusedResult({ code: 'NOT_FOUND', reason: 'not-found', message: '#approval-broker: no standing always rule card:01JPREVIEWRULE000000000002 (unknown, or removed meanwhile)', next: [], data: { hint: 'the list has changed: look again, then save' } }) };
  if (kind === 'waiting') ui = afterSave(ui, { cardId: 'card:01JPREVIEWRULESCARD00000001', decided: false });
  rulesUi = ui;
  settings.open('rules');
}

/* ── #session-window (design 4b, screen F): the small window is this page in session mode ─────────────────── */
/**
 * Session mode: the page is the small window of one session. The shell hides the parts the small window does not show
 * (session-mode CSS), the focus is locked to that session (focus), and the openers do nothing (openPalette and the
 * others). The page's own connection, store, feed, transcript and cards are the main app's. The small window's record
 * (sessionStorage, one per tab) keeps the session and the opened-by-an-app mark across a reload.
 */
function enterSessionWindow(first: { hsid: string; openedAt: number; openedByApp: boolean }): void {
  const shell = $('gnomon');
  shell.classList.add('session-mode');
  shell.dataset.swLive = 'false';
  $('sw-strip').hidden = false;
  $('sw-stop').hidden = false;
  swin = mountSessionGate({
    doc: document,
    shell,
    strip: $<HTMLButtonElement>('sw-strip'),
    stripTitle: $('sw-strip-title'),
    stripMeta: $('sw-strip-meta'),
    stop: $('sw-stop'),
    composer: $<HTMLTextAreaElement>('composer-text'),
    say: $('toast-say'),
    now: () => Date.now(),
    titleOf: (hsid) => {
      const s = store.sessions.get(hsid);
      return s ? sessionTitle(s) : '';
    },
    first: { hsid: first.hsid, openedAt: first.openedAt, mark: { openedByApp: first.openedByApp, appWindowApprove: false }, appIdentifier: null, showWait: DEFAULT_SHOW_WAIT_MS },
    connected: false,
  });
  sessionStorage.setItem(SESSION_RECORD_KEY, JSON.stringify({ window: 'session', hsid: first.hsid, openedAt: first.openedAt, openedByApp: first.openedByApp }));
  focus(first.hsid);
  swin.announce();
}

/** The session's ended state and the strip, from the store (the head paints this on every session change). */
function paintSessionWindow(): void {
  if (!swin) return;
  const s = store.sessions.get(swin.hsid);
  swin.setEnded(!!s && !isLiveState(s.state));
}

/**
 * gui.show (design 2.8): validated, then answered. The window swaps to the new session only when it is not in use, and
 * answers `shown` after the swap, or `in-use` when it did not move. The approving mark comes from the show; a reload
 * keeps the narrowest (approving off) until a show says otherwise.
 */
function onGuiShow(c: GnomonClient, params: unknown): void {
  const s = parseGuiShow(params);
  if (!s) return;
  if (!swin) return showMainWindow(c, s);
  if (s.window !== 'small') return;
  const next: SessionSwap = { hsid: s.hsid, openedAt: s.openedAt, mark: { openedByApp: true, appWindowApprove: s.appWindowApprove }, appIdentifier: s.app.identifier, showWait: s.showWait };
  const plan = swin.planShow(s.hsid);
  if (plan.swap) {
    swin.swapped(next, s.keyboard);
    sessionStorage.setItem(SESSION_RECORD_KEY, JSON.stringify(sessionRecordFor(s.hsid, s.openedAt)));
    focus(s.hsid);
  } else if (plan.answer === 'shown') {
    // the same session, not in use (or the first show, which names the app): the whole show takes effect, no swap
    swin.marked(next);
    sessionStorage.setItem(SESSION_RECORD_KEY, JSON.stringify(sessionRecordFor(s.hsid, s.openedAt)));
    void paintStack();
  }
  void c.call('log.append', { kind: 'request.app.window', payload: showAnswer(plan.answer, s.showId, s.hsid) }).catch(() => undefined);
}

/**
 * gui.show for the main window (window 'main', the "Show opens the main window" setting). In use is the same rule: the
 * person is in the window (focus in its work area), has a draft, and then nothing moves. Otherwise the window lands on
 * the session and its wait is the show's. The strip and the card landing need fields the show does not carry (see the report).
 */
function showMainWindow(c: GnomonClient, s: GuiShow): void {
  // in use: the person has used this window since the last shown answer (a press, a key, a wheel, or Open in Gnomon),
  // the window has focus, and a strip that is still up is not yet passed
  const active = document.hasFocus() && mainUsed && (!mainSwin || mainSwin.live());
  const draft = $<HTMLTextAreaElement>('composer-text').value.trim() !== '';
  const plan = planShow(focused, s.hsid, { active, draft, cardPressed: mainCardPressed, typing: mainTyping });
  if (plan.swap) focus(s.hsid);
  if (plan.answer === 'shown') {
    mainUsed = false; // the next show finds the window in use only once the person has used it again
    mainRaiseGuard.arm(Date.now(), s.showWait);
    paintArmed();
    showMainStrip(s);
  }
  void c.call('log.append', { kind: 'request.app.window', payload: showAnswer(plan.answer, s.showId, s.hsid) }).catch(() => undefined);
}

/** Open in Gnomon: the main window comes up on the small window's session (no showId: a request, not an answer). */
function openMainWindow(cardId: string | null = null): void {
  if (!swin || !client) return;
  void client.call('log.append', { kind: 'request.app.window', payload: { op: 'open-main', hsid: swin.hsid, ...(cardId ? { cardId } : {}) } }).catch(() => undefined);
}

/**
 * gui.open (the main window only, the person's own Open in Gnomon press): the session is focused, the card is focused
 * (never its Allow), the wait is armed with the person's showWait, and the keys are held. It always lands: no in-use
 * check. An unknown or answered card lands on the session only (the card is looked for for a moment, then given up).
 */
function onGuiOpen(params: unknown): void {
  if (swin) return;
  const o = parseGuiOpen(params);
  if (!o) return;
  // the person's own press always lands: an earlier show's strip is passed, the palette and Settings give way to the
  // session, and the card is focused only when it can be seen (Settings that keeps unsaved rules stays open)
  hideMainStrip();
  mainUsed = true; // the person's own press: the window is in use
  closePalette();
  settings.close();
  focus(o.hsid);
  mainRaiseGuard.arm(Date.now(), showWaitNow());
  paintArmed();
  landTyped = false; // A2: typing counts from this press on
  if (o.cardId && !settings.isOpen()) landOnCard(o.cardId, 40, o.hsid);
}
/** A2: a trusted edit (beforeinput) since the last press: the landing of that press stops (landingHolds). */
let landTyped = false;
function landOnCard(cardId: string, tries: number, hsid: string): void {
  // F13 (A2): the landing stops once the person has moved on: another session is shown, or they typed since the press
  if (!landingHolds(focused, hsid, landTyped)) return;
  const card = document.querySelector<HTMLElement>(`#pinned [data-card-id="${CSS.escape(cardId)}"]`);
  if (!card) {
    if (tries > 0) setTimeout(() => landOnCard(cardId, tries - 1, hsid), 25); // the session's cards paint after the focus
    return;
  }
  card.setAttribute('tabindex', '-1');
  card.setAttribute('data-landed', ''); // its ring shows after a click too: the browser's :focus-visible does not (A4)
  card.scrollIntoView({ block: 'center' });
  card.focus({ preventScroll: true }); // the card itself, never its Allow
  landedCardId = cardId;
}
/** The card Open in Gnomon landed on (until it is gone): a repaint that rebuilds it puts its focus back (landFocusOf). */
let landedCardId: string | null = null;
/** #session-window: when another card arrives and the stack repaints, the landed card keeps the focus, not the page body. */
function landFocusOf(): (() => void) | null {
  const a = document.activeElement as HTMLElement | null;
  const id = landedCardId;
  if (!a || id === null || a.dataset.cardId !== id || !a.closest('#pinned')) return null;
  // after the arriving card's own focus (a microtask queued while the cards were built), so the landed card wins
  return () =>
    queueMicrotask(() => {
      const card = document.querySelector<HTMLElement>(`#pinned [data-card-id="${CSS.escape(id)}"]`);
      if (!card) return;
      card.setAttribute('tabindex', '-1');
      card.setAttribute('data-landed', '');
      card.focus({ preventScroll: true });
    });
}

/**
 * The wrapper's raise hook (window.gnomonRaised, packages/gnomon-wrapper/src/session.rs): a raised small window runs its
 * press wait again; a raised main window arms its R3 guard. Nothing else calls it, so a person working in Gnomon with no
 * app show gets no wait. main.ts and the preview entry install it.
 */
export function windowRaised(d: unknown): void {
  const w = (d as { window?: unknown } | null)?.window;
  if (w === 'small') swin?.raised();
  else if (w === 'main') {
    mainRaiseGuard.arm(Date.now(), showWaitNow());
    paintArmed();
  }
}

/** The main window's own strip (screen F, "Show opens the main window"): the same component as the small window's. */
let mainSwin: SessionGate | null = null;
let mainCardPressed = false;
let mainTyping = false;
function showMainStrip(s: GuiShow): void {
  const next: SessionSwap = { hsid: s.hsid, openedAt: s.openedAt, mark: { openedByApp: true, appWindowApprove: s.appWindowApprove }, appIdentifier: s.app.identifier, showWait: s.showWait };
  if (mainSwin) {
    mainSwin.swapped(next, s.keyboard);
    return;
  }
  const shell = $('gnomon');
  $('sw-strip').hidden = false;
  mainSwin = mountSessionGate({
    doc: document,
    shell,
    strip: $<HTMLButtonElement>('sw-strip'),
    stripTitle: $('sw-strip-title'),
    stripMeta: $('sw-strip-meta'),
    stop: $('sw-stop'),
    composer: $<HTMLTextAreaElement>('composer-text'),
    say: $('toast-say'),
    now: () => Date.now(),
    titleOf: (hsid) => {
      const st = store.sessions.get(hsid);
      return st ? sessionTitle(st) : '';
    },
    first: next,
    connected: true,
    onPaint: paintArmed,
  });
  paintArmed(); // the gate painted before mainSwin was set: the held marks follow the strip now
  mainSwin.announce();
  if (s.keyboard) $('sw-strip').focus();
}
/** The strip is passed (the first press that counts) or the window is shown again: the gate lets go, the page's own marks come back. */
function hideMainStrip(): void {
  mainSwin?.release();
  mainSwin = null;
  $('sw-strip').hidden = true;
  paintArmed();
  paintChatHead(); // the composer's placeholder is the page's own again
}

/** The person's press wait (status.apps.settings, shared value; the default until the status says). */
function showWaitNow(): number {
  return showWaitOf(sharedValue({ st: appsStatusOf(status) }, 'showWait'));
}

/** a: the approving keys of the main window look held while its raise waits, while the cards settle after a move, and while the strip is up. */
let armedEdge: ReturnType<typeof setTimeout> | null = null;
function paintArmed(): void {
  if (swin) return; // the small window's held marks belong to its gate (paint); this is the main window's raise and strip only
  if (armedEdge !== null) clearTimeout(armedEdge);
  armedEdge = null;
  // the same predicate as the stack's press guard (onCardPress: a press on a card that just moved is held CARD_ARM_MS):
  // the keys are held while the raise waits OR the cards are still settling, so the look and the refusal agree and the
  // two waits do not stack. stackMovedAt is on the performance clock: epochOfPerf puts it on the Date.now() clock of the raise.
  const now = Date.now();
  const settled = epochOfPerf(stackMovedAt, now, performance.now()) + CARD_ARM_MS;
  const raiseHeld = mainRaiseGuard.armed && (!mainRaiseGuard.counts(now) || now < settled);
  const stripHeld = mainSwin !== null && !mainSwin.live(); // the gate's own look, drawn here too so the two never disagree
  for (const el of document.querySelectorAll<HTMLElement>(HELD_KEYS)) markHeld(el, raiseHeld || stripHeld);
  // a timer only for a wait that ends at a known instant (the strip's own edge comes from its gate)
  if (raiseHeld) armedEdge = setTimeout(paintArmed, Math.max(0, Math.max(mainRaiseGuard.liveAt ?? 0, settled) - now));
}

/** M1: the commands the small window runs. Every other command (Settings, boards, the palette, the new session) does nothing there. */
const sessionWindowRun = (id: string): boolean => id === 'composer.focus' || id.startsWith('theme.') || id.startsWith('motion.');
/** M1: a board command typed in the small window keeps its text and says where it runs. */
const BOARDS_HERE = 'Boards open in Gnomon’s own window.';
/** M1: the small window's line for a command it does not run (the text stays; the command is not sent to the agent). */
const COMMANDS_HERE = 'This command opens in Gnomon’s own window.';
/** A composer text that is exactly one command of the menu, which the small window does not run. */
function blockedCommandOf(text: string): boolean {
  const m = /^\/([a-z][\w-]*)$/i.exec(text.trim());
  return !!m && SLASH_COMMANDS.some((c) => c.name === m[1]!.toLowerCase() && !sessionWindowRun(c.id));
}

/**
 * The one press policy of the page, for the capture gate (ui/session-window.ts installPressGate). The small window's
 * gate decides in session mode; the main window's R3 guard decides otherwise, and does nothing until an app raised it.
 */
/** The main window is in use once the person has used it (a press, a key, a wheel, Open in Gnomon) since its last shown answer. */
let mainUsed = false;
function pressDecision(kind: PressKind, e: Event): boolean {
  if (swin) return swin.decide(kind, e);
  if (kind !== 'click') mainUsed = true;
  // the main window's strip after a show, until it is passed: its press wakes the window, and every press and key waits for the wait
  if (mainSwin && !mainSwin.live()) return mainSwin.decide(kind, e);
  const now = Date.now();
  let ok: boolean;
  if (kind === 'pointerdown') ok = mainRaiseGuard.press(now, pressCountOf(e as PointerEvent));
  else if (kind === 'key') ok = (e as KeyboardEvent).key === 'Tab' || mainRaiseGuard.counts(now);
  else ok = (e as MouseEvent).detail > 0 || mainRaiseGuard.counts(now);
  // the first press that counts passes the strip: a click after its pointerdown counted (once the click is delivered, so
  // nothing moves under the pointer), or a key other than Tab (a shortcut is never refused by the strip)
  if (ok && mainSwin && (kind === 'click' || (kind === 'key' && (e as KeyboardEvent).key !== 'Tab'))) {
    const passing = mainSwin;
    setTimeout(() => mainSwin === passing && hideMainStrip(), 0);
  }
  return ok;
}

export function main(raw?: string): void {
  const take = (globalThis as { gnomonTakeLaunch?: () => string }).gnomonTakeLaunch;
  const frag = parseLaunchFragment(raw ?? (take ? take() : ''));
  // #gui-prefs: the first frame comes from the same-origin cache (read at start, not at import), else the OS colour
  // scheme; the kernel's values replace it in attach, before the held shell is shown (static/boot.js data-boot)
  prefs.reload();
  pullPrefs();
  prefs.subscribe((keys, source) => void (source === 'kernel' && kernelPrefs(keys)));
  // the look hint of this launch keeps the first frames' ground until the auth result is applied (releaseBoot)
  firstFrameLook = frag?.look ?? null;
  // counted from page start, not from here: boot.js started its 800 ms release at page start, and the hint must be
  // gone before the shell can be shown by that timer (Aegis look-hint review)
  if (firstFrameLook !== null) setTimeout(dropFirstFrameLook, Math.max(0, FIRST_FRAME_LOOK_MS - performance.now()));
  applyLook();
  applyLayout();
  wire();
  fitComposer(); // #gui-composer: the saved tall view and the line count from the start
  paintChatHead(); // S2.3: the quiet empty centre until a session is focused
  paintSessions(); // the ACTIVE / PAST heads show before the first row arrives
  // #bare-entry: the folder hint is decoded here but applied by attach only after the token verified (Aegis M1)
  // TD-2026-10-19-063: the page that accepted an upgrade reloads once and reattaches with the single-use resume form
  // #session-window: a launch with window=session is the small window; a reload of it has no launch and keeps its record
  // (the mark survives), and stays in session mode whatever the connection does next
  installPressGate(document, pressDecision);
  // the wheel (a trackpad too) is a use of the main window, as a key is; a scrollbar drag and a text selection are pointer presses
  document.addEventListener('wheel', () => { if (!swin) mainUsed = true; }, { capture: true, passive: true });
  const swRec = frag ? null : readSessionRecord(sessionStorage.getItem(SESSION_RECORD_KEY));
  if (frag?.window === 'session' && frag.hsid) enterSessionWindow({ hsid: frag.hsid, openedAt: Date.now(), openedByApp: true });
  else if (swRec) enterSessionWindow({ hsid: swRec.hsid, openedAt: swRec.openedAt ?? Date.now(), openedByApp: swRec.openedByApp !== false });
  const resumed = frag ? (clearRestarting(sessionStorage), null) : takeRestart(sessionStorage);
  if (frag) void attach({ launchToken: frag.launchToken }, frag.kernelPublicKey, frag.cwd !== undefined ? cwdHintOf(frag.cwd) : null);
  else if (resumed) void attach({ resumeToken: resumed.resumeToken }, resumed.kernelPublicKey);
  else showReconnect('This page has no GUI session (a reload, a restart or a token-less launch). Reconnect asks for your presence.');
}
