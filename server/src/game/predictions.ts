import { shuffle } from "./shuffle.js";
import { randomUUID } from "node:crypto";
import type { AnswerKeyScore, Player, Prediction, PredictorScore, Room, RoundState } from "./types.js";

export function createPredictions(room: Room, round: RoundState) {
  const { players, predictionsPerList } = room;
  // Use the same prediction count on every list.
  // Quick Classic can have just one list. Include its creator as a predictor,
  // but skip lists where a timer left no other submitted answer to predict.
  const quick = room.gameMode === "quickClassic";
  const lists = Object.values(round.authoredListsByPlayerId).filter(list =>
    !quick || Object.keys(round.answersByAuthorId[list.authorId]).length > 1);
  const count = Math.min(predictionsPerList, ...lists.map(list => {
    const targetCount = Object.keys(round.answersByAuthorId[list.authorId]).length;
    return list.options.length * Math.max(1, targetCount - 1);
  }));
  const queues: Record<string, Prediction[]> = {};
  for (const player of players) {
    queues[player.id] = [];
  }

  // Players whose own draft was skipped still get the same number of guesses.
  const listsPerPlayer = quick ? lists.length : Math.max(0, lists.length - 1);
  for (const list of shuffle(lists)) {
    const author = players.find(player => player.id === list.authorId)!;
    const answers = round.answersByAuthorId[list.authorId];
    // Share the draw across players. Cycle through targets before repeating one.
    const targets = shuffle(players.filter(target => answers[target.id]?.submitted));
    const items = targets.map(() => shuffle(list.options.map((_, index) => index)));
    for (const player of players) {
      if ((!quick && player.id === author.id) || queues[player.id].length >= listsPerPlayer * count) {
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

function predictionPoints(distance: number, tierCount: number) {
  return 100 * (1 - distance / (tierCount - 1));
}

function completePlacements(placements: Array<number | null>): number[] {
  return placements.map(tier => {
    if (tier === null) throw new Error("Cannot score an incomplete answer.");
    return tier;
  });
}

export function answerKeyResults(round: RoundState, players: Player[], judgeId: string) {
  const list = round.authoredListsByPlayerId[judgeId];
  const key = completePlacements(list.selfAnswer.placements);
  // Stable sorting preserves server submission order on equal distances,
  // including submissions that arrived in the same millisecond.
  const entries = (round.guessOrder ?? []).map(playerId => {
    const answer = round.answersByAuthorId[judgeId][playerId];
    const placements = completePlacements(answer.placements);
    const distances = placements.map((tier, i) => Math.abs(tier - key[i]));
    const points = distances.map(distance => predictionPoints(distance, list.tiers.length));
    const totalDistance = distances.reduce((sum, distance) => sum + distance, 0);
    const result: AnswerKeyScore = {
      playerId,
      username: players.find(player => player.id === playerId)!.username,
      elapsedMs: answer.elapsedMs ?? Math.max(0, answer.updatedAt - list.submittedAt),
      score: predictionPoints(totalDistance / key.length, list.tiers.length),
      exact: distances.filter(distance => distance === 0).length,
      placements,
      points
    };
    return { totalDistance, result };
  });
  entries.sort((a, b) => a.totalDistance - b.totalDistance);
  return {
    kind: "answerKeyResults" as const,
    title: list.title,
    tiers: [...list.tiers],
    options: [...list.options],
    key,
    standings: entries.map(entry => entry.result)
  };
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
      score: predictionPoints(distance, tiers.length)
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
