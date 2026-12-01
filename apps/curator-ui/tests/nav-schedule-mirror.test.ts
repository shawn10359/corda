import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// corda-rr owns the schedule's tests; this copy only has to stay identical.
describe('navSchedule', () => {
  it("matches the investor app's copy", () => {
    const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
    expect(read('../src/curator/components/settlement/navSchedule.ts')).toBe(read('../../corda-rr/src/lib/navSchedule.ts'));
  });
});
