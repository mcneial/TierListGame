import { describe, expect, test } from "vitest";
import { computeAwards } from "./scoring.js";
import type { Room } from "./types.js";

function createRoomForScoring(): Room {
  return {
    code: "TEST",
    hostPlayerId: "a",
    maxPlayers: 3,
    gameMode: "classic",
    predictionsPerList: 1,
    authoringSeconds: 0,
    secondsPerList: 0,
    phase: "awards",
    createdAt: 0,
    players: [
      { id: "a", username: "Alex", isHost: true, connected: true, playerToken: "a-token", joinedAt: 1 },
      { id: "b", username: "Blair", isHost: false, connected: true, playerToken: "b-token", joinedAt: 2 },
      { id: "c", username: "Casey", isHost: false, connected: true, playerToken: "c-token", joinedAt: 3 }
    ],
    round: {
      draftsByPlayerId: {},
      conceptsByPlayerId: {},
      phaseId: "phase",
      authoringDeadline: null,
      answerDeadlines: {},
      predictions: {},
      reviewOrder: ["a", "b"],
      reviewId: "review",
      currentReviewIndex: 1,
      authoredListsByPlayerId: {
        a: {
          authorId: "a",
          title: "Alpha List",
          tiers: ["S", "A", "B"],
          options: ["One", "Two"],
          submittedAt: 1,
          selfAnswer: {
            playerId: "a",
            authorId: "a",
            placements: [0, 0],
            starRating: null,
            submitted: true,
            finalized: true,
            updatedAt: 1
          }
        },
        b: {
          authorId: "b",
          title: "Beta List",
          tiers: ["S", "A", "B"],
          options: ["Three", "Four"],
          submittedAt: 2,
          selfAnswer: {
            playerId: "b",
            authorId: "b",
            placements: [1, 1],
            starRating: null,
            submitted: true,
            finalized: true,
            updatedAt: 1
          }
        }
      },
      answersByAuthorId: {
        a: {
          a: {
            playerId: "a",
            authorId: "a",
            placements: [0, 0],
            starRating: 5,
            submitted: true,
            finalized: true,
            updatedAt: 1
          },
          b: {
            playerId: "b",
            authorId: "a",
            placements: [0, 1],
            starRating: 2,
            submitted: true,
            finalized: true,
            updatedAt: 1
          },
          c: {
            playerId: "c",
            authorId: "a",
            placements: [2, 1],
            starRating: 4,
            submitted: true,
            finalized: true,
            updatedAt: 1
          }
        },
        b: {
          a: {
            playerId: "a",
            authorId: "b",
            placements: [1, 1],
            starRating: 5,
            submitted: true,
            finalized: true,
            updatedAt: 1
          },
          b: {
            playerId: "b",
            authorId: "b",
            placements: [1, 1],
            starRating: 5,
            submitted: true,
            finalized: true,
            updatedAt: 1
          },
          c: {
            playerId: "c",
            authorId: "b",
            placements: [1, 1],
            starRating: 4,
            submitted: true,
            finalized: true,
            updatedAt: 1
          }
        }
      },
      awards: undefined
    }
  };
}

describe("computeAwards", () => {
  test("matches the intended disagreement and agreement math", () => {
    const awards = computeAwards(createRoomForScoring());

    expect(awards.mostLikedTierList).toEqual({
      authorId: "b",
      authorUsername: "Blair",
      title: "Beta List",
      averageStars: 4.5
    });

    expect(awards.mostControversialTierList?.authorId).toBe("a");
    expect(awards.mostControversialTierList?.title).toBe("Alpha List");
    expect(awards.mostControversialTierList?.score).toBeCloseTo(0.5, 6);

    expect(awards.mostAgreeableTierList?.authorId).toBe("b");
    expect(awards.mostAgreeableTierList?.score).toBeCloseTo(0, 6);

    expect(awards.mostAlignedPairs).toEqual([
      {
        playerAId: "a",
        playerAUsername: "Alex",
        playerBId: "b",
        playerBUsername: "Blair",
        score: 0.875
      },
      {
        playerAId: "b",
        playerAUsername: "Blair",
        playerBId: "c",
        playerBUsername: "Casey",
        score: 0.75
      },
      {
        playerAId: "a",
        playerAUsername: "Alex",
        playerBId: "c",
        playerBUsername: "Casey",
        score: 0.625
      }
    ]);

    expect(awards.mostDifferentPairs).toEqual([
      {
        playerAId: "a",
        playerAUsername: "Alex",
        playerBId: "c",
        playerBUsername: "Casey",
        score: 0.375
      },
      {
        playerAId: "b",
        playerAUsername: "Blair",
        playerBId: "c",
        playerBUsername: "Casey",
        score: 0.25
      },
      {
        playerAId: "a",
        playerAUsername: "Alex",
        playerBId: "b",
        playerBUsername: "Blair",
        score: 0.125
      }
    ]);
  });

  test("ignores an author's own star rating when picking most liked", () => {
    const room = createRoomForScoring();
    room.round!.answersByAuthorId.a.a.starRating = 5;
    room.round!.answersByAuthorId.a.b.starRating = 1;
    room.round!.answersByAuthorId.a.c.starRating = 1;
    room.round!.answersByAuthorId.b.a.starRating = 2;
    room.round!.answersByAuthorId.b.c.starRating = 2;

    const awards = computeAwards(room);
    expect(awards.mostLikedTierList?.authorId).toBe("b");
    expect(awards.mostLikedTierList?.averageStars).toBe(2);
  });
});


test("normalizes distances, then breaks prediction ties by exact hits and worst score", () => {
  const room = createRoomForScoring();
  const round = room.round!;
  const [a, b] = room.players;
  const guess = (distance: number, tierCount = 5) => ({
    id: "test", title: "List", item: "Item", author: "Author", target: "Target",
    tiers: Array.from({ length: tierCount }, (_, index) => String(index)),
    actualTier: 0, guess: distance
  });

  round.predictions[a.id] = [guess(0), guess(1, 3)];
  round.predictions[b.id] = [guess(1), guess(1)];
  expect(computeAwards(room).bestPredictors).toEqual([
    { username: a.username, score: 75, exact: 1, worst: 50 }
  ]);

  round.predictions[a.id] = [guess(1), guess(3)];
  round.predictions[b.id] = [guess(2), guess(2)];
  expect(computeAwards(room).bestPredictors).toEqual([
    { username: b.username, score: 50, exact: 0, worst: 50 }
  ]);

  round.predictions[a.id] = [guess(1, 3), guess(1, 3)];
  expect(computeAwards(room).bestPredictors).toHaveLength(2);
});

describe("round awards", () => {
  test("uses normalized disagreement, placement shares, and raw center counts across lists", () => {
    const awards = computeAwards(createRoomForScoring());
    expect(awards.contrarian).toEqual({ usernames: ["Casey"], value: 0.3125 });
    expect(awards.certifiedHater).toEqual({ usernames: ["Casey"], value: 0.25 });
    expect(awards.goldenRetriever).toEqual({ usernames: ["Alex"], value: 0.5 });
    expect(awards.fenceSitter).toEqual({ usernames: ["Blair", "Casey"], value: 3 });
    expect(awards.soulmates).toEqual([{
      title: "Beta List", authorUsername: "Blair", usernames: ["Alex", "Blair", "Casey"]
    }]);
    expect(awards.oracle).toBeNull();
    expect(awards.unpredictable).toBeNull();
  });

  test("counts both middle rows on even boards and neither extreme on a two-tier board", () => {
    const room = createRoomForScoring();
    const round = room.round!;
    round.authoredListsByPlayerId.a.tiers = ["Yum", "Good", "Okay", "Pass"];
    round.authoredListsByPlayerId.b.tiers = ["Yes", "No"];
    round.answersByAuthorId.a.c.placements = [1, 2];
    round.answersByAuthorId.b.b.placements = [0, 1];
    round.answersByAuthorId.b.c.placements = [0, 0];
    delete round.answersByAuthorId.b.a;
    const awards = computeAwards(room);
    expect(awards.fenceSitter).toEqual({ usernames: ["Casey"], value: 2 });
    expect(awards.goldenRetriever).toEqual({ usernames: ["Alex"], value: 1 });
    expect(awards.certifiedHater).toEqual({ usernames: ["Blair"], value: 0.25 });
    expect(awards.soulmates).toEqual([]);
    delete round.answersByAuthorId.a;
    delete round.authoredListsByPlayerId.a;
    expect(computeAwards(room).fenceSitter).toBeNull();
  });

  test("only matches entire submitted boards on the same list and ignores rating differences", () => {
    const room = createRoomForScoring();
    const answers = room.round!.answersByAuthorId;
    answers.b.c.submitted = false;
    expect(computeAwards(room).soulmates).toEqual([
      { title: "Beta List", authorUsername: "Blair", usernames: ["Alex", "Blair"] }
    ]);
    answers.b.a.placements = [0, 0];
    expect(computeAwards(room).soulmates).toEqual([]);
    answers.a.b.placements = [0, 0];
    expect(computeAwards(room).soulmates).toEqual([
      { title: "Alpha List", authorUsername: "Alex", usernames: ["Alex", "Blair"] }
    ]);
  });

  test("tracks consecutive exact hits and the lowest average received prediction score", () => {
    const room = createRoomForScoring();
    const guess = (target: string, distance: number) => ({
      id: "test", title: "Example", author: "Alex", item: "Item", tiers: ["S", "A", "B"],
      target, actualTier: 0, guess: distance
    });
    const queues = room.round!.predictions;
    queues.a = [guess("Blair", 0), guess("Casey", 1), guess("Blair", 0), guess("Blair", 0)];
    queues.b = [guess("Alex", 0), guess("Casey", 0), guess("Alex", 0), guess("Casey", 2)];
    queues.c = [guess("Alex", 1), guess("Alex", 0)];
    const awards = computeAwards(room);
    expect(awards.oracle).toEqual({ usernames: ["Blair"], value: 3 });
    expect(awards.unpredictable).toEqual({ usernames: ["Casey"], value: 50 });
    queues.b = [guess("Alex", 0), guess("Casey", 0)];
    expect(computeAwards(room).oracle).toEqual({ usernames: ["Alex", "Blair"], value: 2 });
    queues.a = [guess("Blair", 2)];
    queues.b = [guess("Alex", 2)];
    queues.c = [];
    expect(computeAwards(room).oracle).toBeNull();
    expect(computeAwards(room).unpredictable).toEqual({ usernames: ["Blair", "Alex"], value: 0 });
  });
});
