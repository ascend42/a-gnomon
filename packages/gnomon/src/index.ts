/**
 * @a-company/gnomon — the Paradigm 8.0 kernel (docs/specs/gnomon.md).
 * PR-0 scaffold (research 29 §4): layout, bins, fences; no behaviour yet.
 */
export { GNOMON_VERSION } from './version.js';
export { KERNEL_MODULES, KERNEL_ALLOWED_PACKAGE, type KernelModule } from './kernel/index.js';
export * as kernelLog from './kernel/log/index.js';
export * as manifestLoader from './kernel/manifest/index.js';
// M1.7 slice 1: the session profile + adapter, for the p10m-claude-compat re-run against the GENERATED profile
export * as sessionSandbox from './kernel/sandbox/session.js';
export * as claudeAdapter from './adapters/claude-code/adapter.js';
export { binaryDenies } from './kernel/supervisor/supervisor.js';
export { CLAUDE_CODE_PLATFORMS } from './platform/claude-code.js';
// P8-D97: the kernel's repo-context staging and hook extract, for the p10m-repo-context re-run under the production policy
export * as repoContext from './kernel/supervisor/repo-context.js';
export * as repoHooks from './kernel/supervisor/repo-hooks.js';
// T-2026-10-21-028 (#release-pins): the requirements and floors scripts/write-release-manifest.mjs records and checks
export { HELPER_REQUIREMENT, MIN_HELPER_VERSION } from './kernel/identity/helper.js';
export { VOICE_IO_REQUIREMENT, MIN_VOICE_IO_VERSION } from './kernel/voice/voice-install.js';
export * as releasePins from './kernel/lifecycle/release-pins.js';
// Aegis F2.2 (#gate-gnomon-publish): the publish gate hashes the PACKED gnomon-mods with this build's own hasher
// (manifestLoader.hashSourceTree) and asks this build whether each hash is a current first-party pin. A predicate,
// never the pin table (test/pin-tables.test.ts).
export { isCurrentFirstPartyPin } from './kernel/manifest/install.js';
// TD-2026-10-24-447 (#loops-gate): scripts/release-darwin.mjs probes a staged bundle's gate (loops must be off in a release)
export * as loopsGate from './kernel/loops/gate.js';
export { releaseHelperSha256 } from './kernel/identity/helper.js';
export { releaseVoiceIoSha256 } from './kernel/voice/voice-install.js';
export { pinHelper } from './kernel/identity/helper.js';
// T-2026-10-21-030 (#gnomon-npm-packaging, Aegis M3 high 2): the published Gnomon.app.zip is checked against the
// sha256 compiled into this build (release-manifest:v1 appZips), never the .sha256 shipped beside it
export * as appZip from './kernel/lifecycle/app-zip.js';
// TD-2026-10-22-769 (#local-config-request): the gnomon-local runner that ships with this build, verified against the
// tree hash compiled in (prepack, the release scripts and test/local-config-request.test.ts read it from dist)
export * as bundledRunner from './kernel/local/bundled-runner.js';
// 8.2.5 (arky-825 §1): the work-check runner, the #auto-work classifier and the offered families, for the measurement
// probe probes/p-work-check-families (it runs the BUILT kernel's classifyAutoWork + runWorkCheck)
export * as workCheck from './kernel/sandbox/work-check.js';
export * as autoWork from './kernel/supervisor/auto-work.js';
export { AUTO_WORK_OFFERED, workCheckToolchain } from './kernel/supervisor/work-check-verb.js';
