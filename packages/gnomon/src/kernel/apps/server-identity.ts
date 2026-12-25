/**
 * @symbol #app-server-sign
 *
 * #app-server-sign (app key design 2.2 and 2.3, coordinator decision 1; step 3, slice A): the kernel's identity for the
 * app handshake. The Ed25519 signature over S is the kernel key's `appServer` domain: S already begins with the line
 * `gnomon:app-server:v1`, which is the domain line, so the signed preimage is exactly S. The identity takes only S: any
 * bytes whose first line is not that line are refused, and only the kernel key class can sign (log/signer.ts).
 */
import { APP_DOMAINS } from '@a-company/gnomon-contracts';
import type { Signer } from '../log/signer.js';
import type { AppServerIdentity } from './channel.js';
import type { KernelCertRecord } from '../identity/kernel-custody.js';

const SERVER_LINE = `${APP_DOMAINS.server}\n`;

/**
 * The identity a certificate and the kernel key make. `signer` must be the kernel key (it refuses any other class for the
 * appServer domain). `record` is the helper's kernel.cert answer, as recorded.
 */
export function appServerIdentity(signer: Signer, record: KernelCertRecord): AppServerIdentity {
  const publicKey = (signer as Signer & { publicKeyPem?: string }).publicKeyPem;
  if (typeof publicKey !== 'string') throw new Error('#app-server-sign: the kernel key has no public PEM');
  return {
    publicKey,
    server: { cert: record.cert, sig: record.sig, certKey: record.certKey },
    sign: (bytes: Uint8Array): Uint8Array => {
      const text = Buffer.from(bytes).toString('utf8');
      if (!text.startsWith(SERVER_LINE)) throw new Error('#app-server-sign: the bytes do not begin with the app-server line');
      return signer.sign('appServer', text.slice(SERVER_LINE.length));
    },
  };
}
