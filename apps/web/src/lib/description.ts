/*
 * Descriptions are stored as a small subset of HTML but edited in a plain text box.
 * Without converting between the two, "a < b" lost everything after the "<" on save
 * and "Q&A" came back as "Q&amp;A".
 */

const LINE_BREAKS = /<br\s*\/?>|<\/(?:p|li|ul|ol)>/gi;

/** What a stored description says, as plain text. */
export function descriptionToText(html: string | null): string {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(html.replace(LINE_BREAKS, '$&\n'), 'text/html');
  return (doc.body.textContent ?? '').replace(/\n+$/, '');
}

/** Plain text in the form the API stores. */
export function textToDescription(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
