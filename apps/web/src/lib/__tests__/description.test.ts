import { describe, expect, it } from 'vitest';

import { descriptionToText, textToDescription } from '../description';

describe('descriptions', () => {
  it.each(['a < b && c > d', 'Q&A', '1\n2\n\n3', '<script>alert(1)</script>', ''])(
    'keeps %j through saving and loading',
    (text) => {
      expect(descriptionToText(textToDescription(text))).toBe(text);
    },
  );

  it('shows stored markup as lines of text', () => {
    expect(descriptionToText('<p>One</p><p>Two<br>Three</p><ul><li>Four</li></ul>')).toBe(
      'One\nTwo\nThree\nFour',
    );
    expect(descriptionToText(null)).toBe('');
  });
});
