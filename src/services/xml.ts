const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };
const decode = (value: string) => value.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => ENTITIES[name]!);

/**
 * Reads double-quoted XML attributes from a bounded tag slice into a null-prototype map, decoding
 * the five standard XML entities. Overlong slices return an empty map so a garbled response cannot
 * make the attribute scan crawl.
 */
export function xmlAttributes(tag: string, maxLength = 1000): Record<string, string> {
  const found = Object.create(null) as Record<string, string>;
  if (tag.length > maxLength) return found;
  for (const [, key, value] of tag.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)) found[key!] = decode(value!);
  return found;
}
