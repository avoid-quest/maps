const months = new Set('gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre'.split(' '));
const days = new Map<string, number>([['uno', 1]]);
for (const spellings of [
  'primo due tre quattro cinque sei sette otto nove dieci undici dodici tredici quattordici quindici sedici diciassette ' +
    'diciotto diciannove venti ventuno ventidue ventitre ventiquattro venticinque ventisei ventisette ventotto ventinove trenta trentuno',
  'i ii iii iv v vi vii viii ix x xi xii xiii xiv xv xvi xvii xviii xix xx xxi xxii xxiii xxiv xxv xxvi xxvii xxviii xxix xxx xxxi',
]) {
  for (const [index, word] of spellings.split(' ').entries()) days.set(word, index + 1);
}
for (let day = 1; day <= 31; day++) days.set(String(day), day);

/** Only the complete name between the road type and civic can be a date.
 * Initials, monarchs' numerals, years and house numbers keep their spelling. */
export function streetDay(words: readonly string[]) {
  return words.length === 2 && months.has(words[1]!) ? days.get(words[0]!) : undefined;
}
