/**
 * #app-link (step 3, item 9): the permission path never imports or calls the app kernel code (src/kernel/apps/).
 * A static scan of the broker and approval files; a failure names the file and the import.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../src/kernel');
const PERMISSION_FILES = [
  'broker/broker.ts',
  'broker/classes.ts',
  'broker/port.ts',
  'broker/standing-grant.ts',
  'broker/install-card.ts',
  'identity/decision-batch.ts',
];

describe('#app-link permission path isolation', () => {
  for (const rel of PERMISSION_FILES) {
    it(`${rel} does not import or call kernel/apps`, () => {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      expect(src).not.toMatch(/from\s+['"][^'"]*\/apps\//);
      expect(src).not.toMatch(/import\(\s*['"][^'"]*\/apps\//);
    });
  }
});
