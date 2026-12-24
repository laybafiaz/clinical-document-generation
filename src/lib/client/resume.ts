// A stopped generation names the section it stopped at (the error event's nextSectionId). A retry asks for that
// section and every one after it, in the skill's order, rather than starting over from the first.
export function sectionsFrom(sectionIds: readonly string[], nextSectionId: string | undefined): string[] {
  const at = nextSectionId ? sectionIds.indexOf(nextSectionId) : -1;
  return at < 0 ? [...sectionIds] : sectionIds.slice(at);
}

// The sections a retry asks for: the run that stopped asked for `requested` (all of the skill's sections when it
// was a whole-document run), so the retry covers that set from the pending section on, never sections the run did
// not ask for. Ids the skill no longer has are dropped.
export function retrySections(skillSectionIds: readonly string[], requested: readonly string[] | undefined, nextSectionId: string | undefined): string[] {
  const asked = requested ? skillSectionIds.filter((id) => requested.includes(id)) : skillSectionIds;
  return sectionsFrom(asked, nextSectionId);
}
