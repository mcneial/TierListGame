import type { AuthoringDraft, TierListDraftPayload } from "./types";

export function createDefaultDraft(): AuthoringDraft {
  return {
    title: "",
    tiers: ["S", "A", "B", "C", "D", "F"],
    options: ["", "", "", "", "", ""],
    placements: [null, null, null, null, null, null],
    submitted: false,
    updatedAt: Date.now()
  };
}

export function normalizeDraft(draft: TierListDraftPayload): TierListDraftPayload {
  // Remove blank rows without changing which item belongs to which tier.
  const tiers: string[] = [];
  const tierIndices = draft.tiers.map(tier => {
    if (!tier.trim()) return null;
    tiers.push(tier.trim());
    return tiers.length - 1;
  });
  const options: string[] = [];
  const placements: Array<number | null> = [];
  draft.options.forEach((option, index) => {
    if (!option.trim()) return;
    options.push(option.trim());
    const tier = draft.placements[index];
    placements.push(tier == null ? null : tierIndices[tier] ?? null);
  });
  return { title: draft.title.trim(), tiers, options, placements };
}

export function serializeDraftForAutosave(draft: TierListDraftPayload): TierListDraftPayload {
  const options = draft.options.map((option) => option.trim());
  return {
    title: draft.title.trim(),
    tiers: draft.tiers.map((tier) => tier.trim()),
    options,
    placements: ensurePlacementLength(draft.placements, options.length)
  };
}

export function ensurePlacementLength(placements: Array<number | null>, optionCount: number) {
  return Array.from({ length: optionCount }, (_, index) => placements[index] ?? null);
}
