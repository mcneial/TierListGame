import { bestPredictors, predictionResults } from "./predictions.js";
import type { AwardsPayload, PairScore, PlayerAward, Room, RoundState, SoulmateMatch } from "./types.js";

function normalizedPlacementDistance(a: number, b: number, tierCount: number) {
  if (tierCount <= 1) {
    return 0;
  }
  return Math.abs(a - b) / (tierCount - 1);
}

function average(values: number[]) {
  if (values.length === 0) {
    return 0;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function comparePairScoresDescending(a: PairScore, b: PairScore) {
  if (b.score !== a.score) {
    return b.score - a.score;
  }
  return `${a.playerAUsername}-${a.playerBUsername}`.localeCompare(`${b.playerAUsername}-${b.playerBUsername}`);
}

function getAverageReceivedStars(room: Room, authorId: string) {
  const answers = Object.values(room.round!.answersByAuthorId[authorId]).filter(
    (answer) => answer.playerId !== authorId && answer.starRating !== null
  );
  return average(answers.map((answer) => answer.starRating ?? 0));
}

function getTierListDisagreementScore(room: Room, authorId: string) {
  const authoredList = room.round!.authoredListsByPlayerId[authorId];
  const answers = Object.values(room.round!.answersByAuthorId[authorId]);
  const distances: number[] = [];

  for (let optionIndex = 0; optionIndex < authoredList.options.length; optionIndex += 1) {
    for (let i = 0; i < answers.length; i += 1) {
      for (let j = i + 1; j < answers.length; j += 1) {
        const firstPlacement = answers[i].placements[optionIndex];
        const secondPlacement = answers[j].placements[optionIndex];
        if (firstPlacement === null || secondPlacement === null) {
          continue;
        }
        distances.push(normalizedPlacementDistance(firstPlacement, secondPlacement, authoredList.tiers.length));
      }
    }
  }

  return average(distances);
}

// Snapshot exact matches before review, when players can still edit their answers.
// A group of identical boards represents all matching pairs on that list.
export function submittedMatches(round: RoundState, players: Room["players"]): SoulmateMatch[] {
  const matches: SoulmateMatch[] = [];
  for (const list of Object.values(round.authoredListsByPlayerId)) {
    const groups = new Map<string, string[]>();
    for (const player of players) {
      const answer = round.answersByAuthorId[list.authorId]?.[player.id];
      if (!answer?.submitted || answer.placements.length !== list.options.length || answer.placements.includes(null)) continue;
      const signature = answer.placements.join(",");
      const group = groups.get(signature) ?? [];
      group.push(player.username);
      groups.set(signature, group);
    }
    for (const usernames of groups.values()) {
      if (usernames.length > 1) {
        const authorUsername = players.find(player => player.id === list.authorId)!.username;
        matches.push({ title: list.title, authorUsername, usernames });
      }
    }
  }
  return matches;
}

function leaders(values: Map<string, number>, lowest = false): PlayerAward | null {
  if (!values.size) return null;
  const value = lowest ? Math.min(...values.values()) : Math.max(...values.values());
  if (!lowest && value === 0) return null;
  const usernames = [...values].filter(([, score]) => Math.abs(score - value) < 1e-10).map(([name]) => name);
  return { usernames, value };
}

function placementAwards(round: RoundState, players: Room["players"]) {
  const bottom = new Map<string, number>();
  const top = new Map<string, number>();
  const middle = new Map<string, number>();
  for (const player of players) {
    let total = 0, high = 0, low = 0, center = 0;
    for (const list of Object.values(round.authoredListsByPlayerId)) {
      const answer = round.answersByAuthorId[list.authorId]?.[player.id];
      if (!answer?.submitted) continue;
      const last = list.tiers.length - 1;
      for (const tier of answer.placements) {
        if (tier === null) continue;
        total++;
        if (tier === 0) high++;
        else if (tier === last) low++;
        else if (Math.abs(tier - last / 2) <= 0.5) center++;
      }
    }
    if (total) {
      bottom.set(player.username, low / total);
      top.set(player.username, high / total);
      middle.set(player.username, center);
    }
  }
  return { certifiedHater: leaders(bottom), goldenRetriever: leaders(top), fenceSitter: leaders(middle) };
}

function predictionAwards(round: RoundState, players: Room["players"]) {
  const streaks = new Map<string, number>();
  const scoresByTarget = new Map<string, number[]>();
  for (const player of players) {
    let streak = 0, longest = 0;
    for (const result of predictionResults(round.predictions[player.id] ?? [])) {
      streak = result.distance === 0 ? streak + 1 : 0;
      longest = Math.max(longest, streak);
      const scores = scoresByTarget.get(result.target) ?? [];
      scores.push(result.score);
      scoresByTarget.set(result.target, scores);
    }
    streaks.set(player.username, longest);
  }
  const averages = new Map<string, number>();
  for (const [target, scores] of scoresByTarget) averages.set(target, average(scores));
  return { oracle: leaders(streaks), unpredictable: leaders(averages, true) };
}

export function computeAwards(room: Room): AwardsPayload {
  if (!room.round) {
    throw new Error("Cannot compute awards without an active round.");
  }

  const playersById = new Map(room.players.map((player) => [player.id, player]));
  const listEntries = Object.values(room.round.authoredListsByPlayerId);
  const ratedLists = listEntries.filter(list =>
    Object.values(room.round!.answersByAuthorId[list.authorId]).some(answer => answer.playerId !== list.authorId)
  );

  const likedCandidates = ratedLists.map((list) => {
    const author = playersById.get(list.authorId)!;
    return {
      authorId: author.id,
      authorUsername: author.username,
      title: list.title,
      averageStars: getAverageReceivedStars(room, list.authorId)
    };
  });

  const controversyCandidates = ratedLists.map((list) => {
    const author = playersById.get(list.authorId)!;
    return {
      authorId: author.id,
      authorUsername: author.username,
      title: list.title,
      score: getTierListDisagreementScore(room, list.authorId),
      averageStars: getAverageReceivedStars(room, list.authorId)
    };
  });

  const pairDifferences: PairScore[] = [];
  const disagreement = new Map(room.players.map(player => [player.username, { sum: 0, count: 0 }]));
  for (let i = 0; i < room.players.length; i += 1) {
    for (let j = i + 1; j < room.players.length; j += 1) {
      const playerA = room.players[i];
      const playerB = room.players[j];
      const distances: number[] = [];

      for (const list of listEntries) {
        const answerA = room.round.answersByAuthorId[list.authorId]?.[playerA.id];
        const answerB = room.round.answersByAuthorId[list.authorId]?.[playerB.id];
        if (!answerA?.submitted || !answerB?.submitted) {
          continue;
        }

        for (let index = 0; index < list.options.length; index += 1) {
          const placementA = answerA.placements[index];
          const placementB = answerB.placements[index];
          if (placementA === null || placementB === null) {
            continue;
          }
          distances.push(normalizedPlacementDistance(placementA, placementB, list.tiers.length));
        }
      }

      if (!distances.length) {
        continue;
      }
      const sum = distances.reduce((total, distance) => total + distance, 0);
      for (const player of [playerA, playerB]) {
        const stats = disagreement.get(player.username)!;
        stats.sum += sum;
        stats.count += distances.length;
      }
      pairDifferences.push({
        playerAId: playerA.id,
        playerAUsername: playerA.username,
        playerBId: playerB.id,
        playerBUsername: playerB.username,
        score: sum / distances.length
      });
    }
  }

  const disagreementScores = new Map<string, number>();
  for (const [name, stats] of disagreement) {
    if (stats.count) disagreementScores.set(name, stats.sum / stats.count);
  }

  const mostDifferentPairs = [...pairDifferences].sort(comparePairScoresDescending).slice(0, 5);
  const mostAlignedPairs = [...pairDifferences]
    .map((pair) => ({
      ...pair,
      score: 1 - pair.score
    }))
    .sort(comparePairScoresDescending)
    .slice(0, 5);

  const byStarsThenTitle = (
    a: { averageStars?: number; title: string; score?: number; authorUsername: string },
    b: { averageStars?: number; title: string; score?: number; authorUsername: string }
  ) => {
    if ((b.averageStars ?? b.score ?? 0) !== (a.averageStars ?? a.score ?? 0)) {
      return (b.averageStars ?? b.score ?? 0) - (a.averageStars ?? a.score ?? 0);
    }
    return `${a.authorUsername}-${a.title}`.localeCompare(`${b.authorUsername}-${b.title}`);
  };

  const controversySorter = (
    a: { score: number; averageStars: number; title: string; authorUsername: string },
    b: { score: number; averageStars: number; title: string; authorUsername: string }
  ) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    if (b.averageStars !== a.averageStars) {
      return b.averageStars - a.averageStars;
    }
    return `${a.authorUsername}-${a.title}`.localeCompare(`${b.authorUsername}-${b.title}`);
  };

  const agreeableSorter = (
    a: { score: number; averageStars: number; title: string; authorUsername: string },
    b: { score: number; averageStars: number; title: string; authorUsername: string }
  ) => {
    if (a.score !== b.score) {
      return a.score - b.score;
    }
    if (b.averageStars !== a.averageStars) {
      return b.averageStars - a.averageStars;
    }
    return `${a.authorUsername}-${a.title}`.localeCompare(`${b.authorUsername}-${b.title}`);
  };

  const mostControversialTierList = [...controversyCandidates].sort(controversySorter)[0] ?? null;
  const agreeable = [...controversyCandidates].sort(agreeableSorter)[0] ?? null;

  return {
    ...placementAwards(room.round, room.players),
    ...predictionAwards(room.round, room.players),
    contrarian: leaders(disagreementScores),
    soulmates: room.round.submittedMatches ?? submittedMatches(room.round, room.players),
    bestPredictors: bestPredictors(room),
    mostLikedTierList: likedCandidates.sort(byStarsThenTitle)[0] ?? null,
    mostControversialTierList: mostControversialTierList
      ? {
          authorId: mostControversialTierList.authorId,
          authorUsername: mostControversialTierList.authorUsername,
          title: mostControversialTierList.title,
          score: mostControversialTierList.score
        }
      : null,
    mostAgreeableTierList: agreeable,
    mostAlignedPairs,
    mostDifferentPairs
  };
}
