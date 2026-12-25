/**
 * @symbol #web-endpoint
 *
 * The monotonic clock of the web endpoint's limits (Aegis N3): a launch token's age, the launch cap and the attempt limit.
 * It never steps when the Mac's wall clock is set, so a limit cannot be held or emptied by a clock change. On macOS it is
 * backed by the machine's absolute time, which does not advance while the Mac sleeps; a token's age is therefore also
 * checked on the wall clock (launch.ts GuiAccess), so a token cannot stay valid across a night of sleep. The wall clock
 * stays for what is shown (an expiresAt) and for the sessions' own times.
 */
import { performance } from 'node:perf_hooks';

/** Milliseconds on the monotonic clock. Only differences mean anything. */
export const monotonicMs = (): number => performance.now();
