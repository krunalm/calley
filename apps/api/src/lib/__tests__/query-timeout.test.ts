import { describe, expect, it } from 'vitest';

import { parseQueryTimeout } from '../query-timeout';

describe('parseQueryTimeout', () => {
  it.each([
    [undefined, 30],
    ['', 30],
    ['abc', 30],
    ['-5', 30],
    ['45', 45],
    ['0', 0],
    ['30000', 30], // milliseconds, as the example files used to have it
  ])('%s → %s seconds', (raw, seconds) => {
    expect(parseQueryTimeout(raw)).toBe(seconds);
  });
});
