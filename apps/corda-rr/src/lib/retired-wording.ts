/// Test helper. Wording from the superseded J.P. Morgan-based drafts, checked
/// against the offering documents and the Structure tab's generic copy. The LEI
/// is that draft's issuer; add any other retired identifier here.
const RETIRED_WORDING: Record<string, RegExp> = {
  'J.P. Morgan': /J\.?\s*P\.?\s*Morgan/i,
  JPM: /JPM/i,
  'old issuer LEI': /XZYUUT6IYN31D9K77X08/i,
};

/// Visible text only, so a name split by a tag or `&nbsp;` is still matched.
function visibleText(html: string): string {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/\s+/g, ' ');
}

export function retiredWordingIn(html: string): string[] {
  const text = visibleText(html);
  return Object.entries(RETIRED_WORDING)
    .filter(([, pattern]) => pattern.test(text))
    .map(([name]) => name);
}
