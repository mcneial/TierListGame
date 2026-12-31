import type { AuthoringDraft, TierListDraftPayload } from "./types";

export const MIN_OPTIONS = 5;

export function createDefaultDraft(): AuthoringDraft {
  const options = Array<string>(MIN_OPTIONS).fill("");
  return {
    title: "",
    tiers: ["S", "A", "B", "C", "D", "F"],
    options,
    placements: options.map(() => null),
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

export function getSubmissionIssues(list: TierListDraftPayload, requiresRanking: boolean): string[] {
  const issues: string[] = [];
  if (!list.title) issues.push("Enter a title for your tier list.");
  if (list.tiers.length < 2) issues.push("Name at least 2 tiers.");
  if (new Set(list.tiers.map(tier => tier.toLowerCase())).size !== list.tiers.length) {
    issues.push("Give each tier a different name.");
  }
  if (list.options.length < MIN_OPTIONS) {
    issues.push(`Enter at least ${MIN_OPTIONS} options. You have ${list.options.length}.`);
  }
  if (requiresRanking && list.tiers.length >= 2) {
    const remaining = list.placements.filter(tier => tier === null).length;
    if (remaining) issues.push(`Place ${remaining} more ${remaining === 1 ? "option" : "options"} in a named tier.`);
  }
  return issues;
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
