import type { Player, RoundState, SessionResponse, TitleFightResult } from "./types.js";

export function titleKey(title: string) {
  return title.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

type Fight = NonNullable<RoundState["titleFight"]>;

function scoreFight({ entries, votes }: Fight, players: Player[], judgeId: string): TitleFightResult[] {
  const original = entries.find(entry => entry.playerId === judgeId)!;
  return entries.map(entry => {
    const author = players.find(player => player.id === entry.playerId)!;
    const voters = players.filter(player => votes[player.id] === entry.id).map(player => player.username);
    const correct = votes[entry.playerId] === original.id;
    // A vote pays the title writer, and a correct guess also pays the voter.
    return {
      playerId: author.id, username: author.username, title: entry.title,
      real: entry.id === original.id, voters, correct,
      points: 100 * (voters.length + Number(correct))
    };
  }).sort((a, b) => b.points - a.points || a.username.localeCompare(b.username));
}

export function titleFightView(round: RoundState, players: Player[], judgeId: string,
  playerId: string, phase: string): SessionResponse["view"] {
  const fight = round.titleFight!;
  const list = round.authoredListsByPlayerId[judgeId];
  const board = {
    tiers: [...list.tiers], options: [...list.options], placements: [...list.selfAnswer.placements]
  };
  if (phase === "review" || phase === "awards") {
    return { kind: "titleFightResults", board, standings: scoreFight(fight, players, judgeId) };
  }

  // Never serialize the authored list, entry ownership or vote totals before the reveal.
  const voting = phase === "voting";
  const mine = fight.entries.find(entry => entry.playerId === playerId);
  return {
    kind: "titleFight", phaseId: round.phaseId, board,
    readyIds: voting ? Object.keys(fight.votes) :
      fight.entries.filter(entry => entry.playerId !== judgeId).map(entry => entry.playerId),
    draft: playerId === judgeId ? "" : mine?.title ?? fight.drafts[playerId] ?? "",
    choices: voting && playerId !== judgeId
      ? fight.entries.filter(entry => entry.playerId !== playerId).map(({ id, title }) => ({ id, title }))
      : [],
    vote: fight.votes[playerId] ?? null
  };
}
