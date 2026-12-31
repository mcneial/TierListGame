import { ensurePlacementLength, getSubmissionIssues, normalizeDraft, serializeDraftForAutosave } from "./draftUtils";

describe("draftUtils", () => {
  test("normalizes blank options away and matches placements", () => {
    const result = normalizeDraft({
      title: " Snacks ",
      tiers: [" S ", "", "A"],
      options: [" Chips ", "", " Popcorn "],
      placements: [0, null, 2]
    });

    expect(result).toEqual({
      title: "Snacks",
      tiers: ["S", "A"],
      options: ["Chips", "Popcorn"],
      placements: [0, 1]
    });
  });

  test("validates named tiers and only requires rankings from the person answering", () => {
    const list = {
      title: "Fruit", tiers: ["Best", "Worst"], options: ["Apple", "Pear", "Orange", "Kiwi", "Fig"],
      placements: [null, null, null, null, null]
    };
    expect(getSubmissionIssues(list, false)).toEqual([]);
    expect(getSubmissionIssues(list, true)).toEqual(["Place 5 more options in a named tier."]);
    expect(getSubmissionIssues({ ...list, tiers: ["Only"] }, false)).toEqual(["Name at least 2 tiers."]);
  });

  test("extends placement arrays with null values", () => {
    expect(ensurePlacementLength([0], 3)).toEqual([0, null, null]);
  });

  test("preserves blank draft rows for autosave", () => {
    expect(
      serializeDraftForAutosave({
        title: " Snacks ",
        tiers: [" S ", "A", ""],
        options: [" Chips ", "", " Popcorn "],
        placements: [0, null, 1]
      })
    ).toEqual({
      title: "Snacks",
      tiers: ["S", "A", ""],
      options: ["Chips", "", "Popcorn"],
      placements: [0, null, 1]
    });
  });
});
