import { randomUUID } from "node:crypto";
import type { Prediction, PredictorScore, Room, RoundState } from "./types.js";

function shuffle<T>(items: T[]) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

export function createPredictions(room: Room, round: RoundState) {
  const { players, predictionsPerList } = room;
  // Use the same count on every list, even when the shortest list has just two items.
  const lists = Object.values(round.authoredListsByPlayerId);
  const count = Math.min(predictionsPerList, ...lists.map(list => {
    const targetCount = Object.keys(round.answersByAuthorId[list.authorId]).length;
    return list.options.length * Math.max(1, targetCount - 1);
  }));
  const queues: Record<string, Prediction[]> = {};
  for (const player of players) {
    queues[player.id] = [];
  }

  // Players whose own draft was skipped still get the same number of guesses.
  const listsPerPlayer = Math.max(0, lists.length - 1);
  for (const list of shuffle(lists)) {
    const author = players.find(player => player.id === list.authorId)!;
    const answers = round.answersByAuthorId[list.authorId];
    // Share the draw across players. Cycle through targets before repeating one.
    const targets = shuffle(players.filter(target => answers[target.id]?.submitted));
    const items = targets.map(() => shuffle(list.options.map((_, index) => index)));
    for (const player of players) {
      if (player.id === author.id || queues[player.id].length >= listsPerPlayer * count) {
        continue;
      }
      const eligible = targets.filter(target => target.id !== player.id);
      for (let i = 0; i < count; i++) {
        const target = eligible[i % eligible.length];
        const itemIndex = items[targets.indexOf(target)][Math.floor(i / eligible.length)];
        const actualTier = answers[target.id].placements[itemIndex];
        if (actualTier === null) {
          throw new Error("Predictions require submitted answers.");
        }
        queues[player.id].push({
          id: randomUUID(),
          title: list.title,
          author: author.username,
          target: target.username,
          item: list.options[itemIndex],
          tiers: list.tiers,
          actualTier,
          guess: null
        });
      }
    }
  }
  return queues;
}

export function predictionResults(queue: Prediction[]) {
  return queue.map(({ title, author, target, item, tiers, actualTier, guess }) => {
    if (guess === null) {
      throw new Error("Missing prediction.");
    }
    const distance = Math.abs(guess - actualTier);
    return {
      title, author, target, item, distance,
      guess: tiers[guess],
      actual: tiers[actualTier],
      score: 100 * (1 - distance / (tiers.length - 1))
    };
  });
}

export function scorePredictions(username: string, queue: Prediction[]): PredictorScore {
  const results = predictionResults(queue);
  return {
    username,
    score: results.reduce((sum, result) => sum + result.score, 0) / results.length,
    exact: results.filter(result => result.distance === 0).length,
    worst: Math.min(...results.map(result => result.score))
  };
}

export function bestPredictors(room: Room) {
  const winners: PredictorScore[] = [];
  for (const player of room.players) {
    const queue = room.round?.predictions[player.id];
    if (!queue?.length) {
      continue;
    }
    const score = scorePredictions(player.username, queue);
    const best = winners[0];
    // Ignore floating-point noise when two sums of fractions are equal.
    const difference = best ? score.score - best.score : 1;
    const comparison = Math.abs(difference) > 1e-10
      ? difference
      : score.exact - best.exact || score.worst - best.worst;
    if (comparison > 0) {
      winners.length = 0;
    }
    if (comparison >= 0) {
      winners.push(score);
    }
  }
  return winners;
}
