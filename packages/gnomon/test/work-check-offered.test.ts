/**
 * 8.2.5 (arky-825 §1): AUTO_WORK_OFFERED claims only what the measurement passed. The probe
 * probes/p-work-check-families runs the BUILT kernel (classifyAutoWork + runWorkCheck, profile v4) and records
 * evidence.passes; every offered npx tool and family must have passed there, under the profile version the kernel ships.
 * Pure: reads a committed JSON file, runs on every OS.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AUTO_WORK_OFFERED } from '../src/kernel/supervisor/work-check-verb.js';
import { WORK_CHECK_PROFILE_VERSION } from '../src/platform/darwin/work-check-sbpl.js';

const RESULTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'probes', 'results', 'p-work-check-families.darwin.json');
const r = JSON.parse(fs.readFileSync(RESULTS, 'utf8')) as { evidence: { profileVersion: number; passes: Record<string, boolean>; claims: { refused: Record<string, boolean> }; cargo: { developerDir?: { pinned?: string | null }; passes?: { id: string; targetInRepo?: boolean }[] } } };

// the probe's pass ids that prove each offer
const PROOF: Readonly<Record<string, readonly string[]>> = {
  'npx:tsc': ['npx-tsc'],
  'npx:vitest': ['npx-vitest'],
  'npx:eslint': ['npx-eslint'],
  'family:js': ['npm-vitest-nocache'],
  'family:npx': ['npx-tsc'],
  // 8.2.5 B4 (Aegis 825 addendum (b)): every cargo pass under the shipped linker choice (the CLT first, never Xcode's dir)
  'family:cargo': ['cargo-test-zero', 'cargo-check-zero', 'cargo-clippy-zero', 'cargo-test-buildrs', 'cargo-test-dep'],
};

describe('AUTO_WORK_OFFERED ⊆ the measured passes', () => {
  it('was measured under the profile version the kernel ships', () => {
    expect(r.evidence.profileVersion).toBe(WORK_CHECK_PROFILE_VERSION);
  });
  it('every offered npx tool and family passed in results/p-work-check-families.darwin.json', () => {
    const offers = [...AUTO_WORK_OFFERED.npx.map((t) => `npx:${t}`), ...AUTO_WORK_OFFERED.families.map((f) => `family:${f}`)];
    for (const o of offers) {
      const proof = PROOF[o];
      expect(proof, `${o} has no probe case`).toBeDefined();
      for (const id of proof!) expect(r.evidence.passes[id], `${o}: ${id}`).toBe(true);
    }
  });
  it('the carve-out negatives were all refused in the same run', () => {
    for (const k of ['vite_temp_depth2', 'claude_commands_vite_temp', 'git_vite_temp', 'vite_deps_write', 'node_modules_pkg_write', 'rename_dir_onto_vite_deps', 'rename_symlink_onto_vite_temp', 'rename_symlink_onto_vite_temp_child', 'symlink_as_vite_temp', 'symlink_in_vite_temp', 'hardlink_root_into_vite_temp', 'hardlink_vite_temp_out_to_root', 'tcp_localhost_listener', 'tcp_1_1_1_1_443',
      // v4 (Aegis 825 must-fix A): the nearest node_modules only, .vite-temp/node_modules denied, planted trees cleared at run end
      'nested_non_nearest_vite_temp_write', 'nested_non_nearest_vite_temp_rename_onto', 'vite_temp_node_modules_mkdir', 'rename_populated_onto_vite_temp_node_modules', 'rename_populated_onto_vite_temp_child', 'rename_populated_onto_absent_vite_temp', 'rename_vite_temp_away_and_back']) {
      expect(r.evidence.claims.refused[k], k).toBe(true);
    }
  });
  it('8.2.5 B2 (Aegis 825 §2-3): every cargo, linker, build.rs and proc-macro negative was refused in the same run', () => {
    const cargoNeg = Object.keys(r.evidence.claims.refused).filter((k) => /^(cargo_|js_write_cargo|js_exec_developer|js_read_xcode|kernel_cargo|buildrs_|proc_macro_)/.test(k));
    expect(cargoNeg.length).toBeGreaterThanOrEqual(30);
    for (const k of cargoNeg) expect(r.evidence.claims.refused[k], k).toBe(true);
  });
  it('cargo is offered only when every cargo pass held', () => {
    const all = PROOF['family:cargo']!.every((id) => r.evidence.passes[id] === true);
    expect(AUTO_WORK_OFFERED.families.includes('cargo')).toBe(AUTO_WORK_OFFERED.families.includes('cargo') && all);
  });
  it('8.2.5 B4 (Aegis 825 addendum ship gate): cargo offered on the measurement through the shipped CLT-first choice, 39/39 negatives refused', () => {
    if (!AUTO_WORK_OFFERED.families.includes('cargo')) return;
    // the run's DEVELOPER_DIR was the Command Line Tools (never an Xcode app's dir, never a seam)
    expect(r.evidence.cargo.developerDir?.pinned).toBe('/Library/Developer/CommandLineTools');
    for (const p of r.evidence.cargo.passes ?? []) expect(p.targetInRepo, p.id).toBe(false);
    const cargoNeg = Object.keys(r.evidence.claims.refused).filter((k) => /^(cargo_|js_write_cargo|js_exec_developer|js_read_xcode|js_exec_rustup|kernel_cargo|buildrs_|proc_macro_)/.test(k));
    expect(cargoNeg.length).toBe(39);
    for (const k of cargoNeg) expect(r.evidence.claims.refused[k], k).toBe(true);
  });
});
