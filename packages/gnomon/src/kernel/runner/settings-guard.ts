/**
 * @symbol #session-runner
 * @symbol #net-guard
 *
 * G-TNT-41 (8.2.4 D4, arky-d4-plan §1 C3 + Addendum 3): Claude Code's own Bash sandbox is dead under Gnomon. It
 * applies Seatbelt per command, nested under the session profile, and nested sandbox_apply is refused (P-B1); it fails
 * even earlier, on listen of its srt-mux unix socket under $TMPDIR (p-cc-sandbox). Without `failIfUnavailable` it
 * tells the model "Sandboxing is disabled for the rest of this session" and runs every command UNSANDBOXED by its own
 * rules (curl got 200), and the kernel gets no signal. So:
 *   - Gnomon never writes `sandbox.enabled` (the generated policy.json is scanned like every other layer, so a
 *     regression in Gnomon's own composer refuses the spawn too);
 *   - a settings layer the child reads that sets it (any value but absent or `false`, a non-object `sandbox`
 *     included: fail closed) is a hit, refused at spawn and by the mid-session watch beside the law-7 hits.
 * Reports WHERE and WHICH KEY, never a value (as billing.ts).
 */
import type { BillingHit, SettingsLayer } from '../budget/billing.js';

/** The settings key Gnomon never writes and refuses in any layer. */
export const CC_SANDBOX_KEY = 'sandbox.enabled';

/** One hit per settings layer that turns Claude Code's own sandbox on (mcp layers carry no settings). */
export function sandboxSettingHits(layers: readonly SettingsLayer[]): BillingHit[] {
  const hits: BillingHit[] = [];
  for (const l of layers) {
    if (l.kind !== 'settings' || l.json === null || typeof l.json !== 'object') continue; // unreadable layers are law-7 hits already
    const j = l.json as Record<string, unknown>;
    if (!('sandbox' in j) || j.sandbox === undefined || j.sandbox === null) continue;
    const sb = j.sandbox;
    if (typeof sb !== 'object' || Array.isArray(sb)) {
      hits.push({ where: l.where, key: CC_SANDBOX_KEY });
      continue;
    }
    const en = (sb as Record<string, unknown>).enabled;
    if (en !== undefined && en !== false) hits.push({ where: l.where, key: CC_SANDBOX_KEY });
  }
  return hits;
}

/** A settings object Gnomon is about to write: true when it would turn Claude Code's sandbox on (assert before writing). */
export function writesCcSandbox(settings: unknown): boolean {
  return sandboxSettingHits([{ where: 'gnomon', json: settings, kind: 'settings' }]).length > 0;
}
