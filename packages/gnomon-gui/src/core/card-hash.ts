/**
 * #gui-card-render: a card's contentHash exactly as the kernel's broker computes it (card.ts contentHashOf), in a leaf
 * module so every verified-node reader (render.ts, net-guard.ts) checks a node against it without an import cycle.
 */
import { canonicalJson, hex, sha256 } from '@a-company/gnomon-contracts';

/** sha256 over canonical {kind, requestedBy, hsid, detail, flags} (flags sorted). */
export function cardContentHash(card: { kind?: unknown; requestedBy?: unknown; hsid?: unknown; flags?: unknown }, detail: unknown): string {
  const flags = Array.isArray(card.flags) ? [...(card.flags as string[])].sort() : [];
  return `sha256:${hex(sha256(canonicalJson({ kind: card.kind, requestedBy: card.requestedBy, hsid: card.hsid ?? null, detail, flags })))}`;
}
