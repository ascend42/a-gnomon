/** T-2026-11-28-004: a deterministic session policy input (paths that do not exist: realpathLoose keeps them) for the golden SBPL test. */
import type { SessionPolicyInput } from '../../src/kernel/manifest/policy.js';
import type { DarwinSessionExtras } from '../../src/platform/darwin/session-sbpl.js';

const G = '/gnomon-golden-nonexistent';
export const GOLDEN_INPUT: SessionPolicyInput = {
  home: `${G}/home/.gnomon`,
  cwd: `${G}/repo`,
  worktree: `${G}/repo/.gnomon/worktrees/w1`,
  userClaudeDir: `${G}/home/.claude`,
  userClaudeJson: `${G}/home/.claude.json`,
  userHome: `${G}/home`,
  managedSettingsPaths: ['/Library/Application Support/ClaudeCode/managed-settings.json'],
  linkedFolders: [`${G}/linked`],
  endpointPort: 4123,
  extraDenyWrite: [{ path: `${G}/bin/claude`, match: 'literal', class: 'binary' }],
  localRunner: { node: `${G}/node/bin/node`, dir: `${G}/runner` },
  homeReadable: [{ path: `${G}/home/.gnomon/sessions/abc`, match: 'subpath' }],
  kernelWorktrees: true,
  memoryDirs: [`${G}/home`],
  memorySubtree: `${G}/home`,
  memoryImports: [`${G}/home/notes.md`],
  claudeTranscripts: true,
  claudeTranscriptScope: { uuid: '01234567-89ab-cdef-0123-456789abcdef', cwds: [`${G}/repo`] }, // v13 (T-2026-10-21-013): the darwin supervisor's shape
  claudeSessionEnv: '01234567-89ab-cdef-0123-456789abcdef',
  claudeTasks: '01234567-89ab-cdef-0123-456789abcdef', // v14 (p-tasks-writes): the darwin supervisor's shape
  tmpdir: `${G}/tmp/T`,
  sessionCache: `${G}/cache`,
  claudeTmp: { uid: 501, uuid: '01234567-89ab-cdef-0123-456789abcdef', cwds: [`${G}/repo`] },
};
export const GOLDEN_EXTRAS: DarwinSessionExtras = { uid: 501, tmpdir: `${G}/tmp/T`, home: `${G}/home`, roots: [`${G}/repo`, `${G}/repo/.gnomon/worktrees/w1`], agentSockets: [`${G}/agent.sock`] };
