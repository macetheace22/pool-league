// Detect whether the Events listing appears to be a complete, single-page catalogue.
// If pagination is present, seen events can be refreshed but absent events must not
// be marked removed until every page has been scanned.
export function isIbaEventCatalogueComplete(html = "") {
  const source = String(html);
  const hasNextRel = /<a\\b[^>]*rel\\s*=\\s*["'][^"']*next[^"']*["'][^>]*>/i.test(source);
  const hasNextText = /<a\\b[^>]*href=["'][^"']+["'][^>]*>\\s*(?:next|›|»|→)\\s*<\\/a>/i.test(source);
  const hasPagerNext = /class=["'][^"']*(?:pagination|pager)[^"']*["'][^>]*>[\\s\\S]{0,1200}?(?:next|›|»|→)/i.test(source);
  return !hasNextRel && !hasNextText && !hasPagerNext;
}
