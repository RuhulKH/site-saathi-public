const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Avatar initials: the first grapheme of each of the first two words, uppercased, so Devanagari
 * and Gujarati names work. One word gives one letter; an empty name gives `""` (show an icon).
 */
export function initials(name: string | null | undefined) {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 2);
  return words
    .map((word) => graphemes.segment(word)[Symbol.iterator]().next().value?.segment ?? "")
    .join("")
    .toLocaleUpperCase();
}
