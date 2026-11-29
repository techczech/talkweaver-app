import { accentForSectionIndex, accentForSectionName, accentForDeckColour, extraHuesForAccent, deckLookForPalette, lookPaletteFor, companionLevelForPalette, deepStrengthOf } from "./02-triggers-layout.mjs";

export function slideAccentsBySection(slides, palette) {
  const accents = new Map();
  for (const slide of slides) {
    const key = slide.section || "";
    if (!accents.has(key)) {
      accents.set(key, accentForSectionName(slide.sectionAccent, palette) || accentForSectionIndex(accents.size, palette));
    }
  }
  return accents;
}

export function slideAccentDeclarations(slide, palette, accents) {
  // A title poster or a statement can pin its own accent. Other slides take the section's accent.
  const title = accentForDeckColour(slide.titleAccent, palette);
  const statement = slide.layout === "statement" ? accentForDeckColour(slide.statementOptions?.accent, palette) : null;
  const skin = title || statement || accents.get(slide.section || "");
  if (!skin) return [];
  const [second, third] = extraHuesForAccent(skin, palette);
  return [
    `--accent: ${skin.accent}`, `--sec-accent: ${skin.accent}`, `--sec-tint: ${skin.tint}`,
    `--sec-hue-2: ${second.accent}`, `--sec-hue-2-tint: ${second.tint}`,
    `--sec-hue-3: ${third.accent}`, `--sec-hue-3-tint: ${third.tint}`,
    ...(deckLookForPalette(palette) === "ocean" ? [`--sec-deep: ${skin.deep || deepStrengthOf(skin.accent)}`] : []),
  ];
}

/** Context a single chart or diagram needs to use the same slide stylesheet as the deck. */
export function slideObjectPaint(slide, palette, accents) {
  return {
    look: deckLookForPalette(palette),
    palette: lookPaletteFor(palette),
    companion: companionLevelForPalette(palette),
    lead: slide.sectionLead || "blue",
    noValues: slide.noValues === true,
    style: slideAccentDeclarations(slide, palette, accents).join("; "),
  };
}
