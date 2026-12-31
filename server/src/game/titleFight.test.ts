import { expect, test } from "vitest";
import { InMemoryGameStore } from "./store.js";

const list = {
  title: "Best road snacks", options: ["Grapes", "Chips", "Pears", "Carrots", "Trail mix"],
  tiers: ["Always", "Never"], placements: [0, 0, 1, 1, 0]
};

function lobby() {
  const store = new InMemoryGameStore();
  const { room, playerToken } = store.createRoom("Host", 5, 4, { authoringSeconds: 60, secondsPerList: 90 }, "titleFight");
  const { code } = room;
  const tokens = [playerToken!, ...["Maya", "Ash", "Bo"].map(name => store.joinRoom(code, name).playerToken!)];
  const ids = room.players.map(p => p.id);
  const session = (i: number) => store.getSession(code, tokens[i]);
  const start = (judgeId = ids[1]) => {
    store.setAnswerKeyRoles(code, tokens[0], { judgeId, creatorId: null });
    store.startGame(code, tokens[0]);
  };
  const phase = () => room.round!.phaseId;
  const bluff = (i: number, title: string, phaseId = phase()) =>
    store.playTitleFight(code, tokens[i], { action: "bluff", title, phaseId });
  const vote = (i: number, target: number) => store.playTitleFight(code, tokens[i], {
    action: "vote", phaseId: phase(), choiceId: room.round!.titleFight!.entries.find(e => e.playerId === ids[target])!.id
  });
  const submit = (i = 1) => store.saveOwnList(code, tokens[i], list, true);
  return { store, room, code, tokens, ids, session, phase, start, submit, bluff, vote };
}

test("Title Fight needs three online players and a single judge, chosen by the host or drawn once", () => {
  const { store, room, code, ids, tokens, session, start, submit } = lobby();
  expect(() => store.createRoom("Host", 2, 0, undefined, "titleFight")).toThrow(/three/);
  expect(session(0).room).toMatchObject({ canStart: false, authoringSeconds: 0, secondsPerList: 0, predictionsPerList: 0 });
  const roles = { judgeId: ids[1], creatorId: ids[2] };
  expect(() => store.setAnswerKeyRoles(code, tokens[0], roles)).toThrow(/judge must create/);
  expect(() => store.setAnswerKeyRoles(code, tokens[2], { ...roles, creatorId: null })).toThrow(/host/);
  for (const i of [2, 3]) {
    store.subscribePlayer(code, tokens[i], ids[i]);
    store.disconnectSocket(ids[i]);
  }
  expect(() => start("random")).toThrow(/three online/);
  store.subscribePlayer(code, tokens[2], "back");
  start("random");
  const judge = ids.indexOf(room.answerKey!.judgeId!);
  expect([0, 1, 2]).toContain(judge);
  expect(Object.keys(room.round!.draftsByPlayerId)).toEqual([ids[judge]]);
  expect(session(judge).view.kind).toBe("authoring");
  expect(() => submit((judge + 1) % 3)).toThrow(/assigned player/);
  expect(() => store.setAnswerKeyRoles(code, tokens[0], roles)).toThrow(/lobby/);
  expect(() => store.joinRoom(code, "Extra")).toThrow();
});

test("rankings are public, drafts are private and neither duplicates nor the real title can be submitted", () => {
  const { store, code, session, tokens, phase, start, submit, bluff } = lobby();
  start();
  store.saveOwnList(code, tokens[1], list, false);
  expect(session(0).view).toEqual({ kind: "answerKeyWaiting" });
  expect(JSON.stringify(session(0))).not.toContain(list.title);
  submit();
  expect(session(0).view).toMatchObject({
    kind: "titleFight", board: { tiers: list.tiers, options: list.options, placements: list.placements },
    choices: [], readyIds: []
  });
  expect(() => bluff(1, "Judge bluff")).toThrow(/judge sits out/);
  for (const title of [list.title, "  BEST  road Snacks "]) {
    expect(() => bluff(0, title)).toThrow(/^too close to the real answer$/);
  }
  expect(() => bluff(0, "   ")).toThrow();
  expect(() => bluff(0, "x".repeat(81))).toThrow();
  store.playTitleFight(code, tokens[0], { phaseId: phase(), action: "draft", title: "Unfinished idea" });
  expect(session(0).view).toMatchObject({ draft: "Unfinished idea" });
  expect(JSON.stringify(session(2))).not.toContain("Unfinished idea");
  bluff(0, "Desk snacks");
  expect(() => bluff(0, "Changed")).toThrow(/locked/);
  expect(() => bluff(3, "desk  snacks")).toThrow(/already submitted/);
  expect(JSON.stringify(session(2))).not.toContain("Desk snacks");
  expect(JSON.stringify(session(2))).not.toContain(list.title);
});

test("ballots hide ownership, exclude self, reject stale or repeated moves and score both kinds of points", () => {
  const { store, room, code, ids, session, tokens, phase, start, submit, bluff, vote } = lobby();
  start();
  submit();
  const writing = phase();
  bluff(0, "Best in cereal");
  bluff(2, "Crunchiest");
  expect(room.phase).toBe("bluffing");
  bluff(3, "Good in soup");
  expect(room.phase).toBe("voting");
  expect(() => bluff(2, "Old", writing)).toThrow(/ended/);
  expect(session(1).view).toMatchObject({ choices: [], draft: "" });
  const ballot = session(0).view;
  if (ballot.kind !== "titleFight") throw Error("No ballot");
  expect(ballot.choices.map(c => c.title).sort()).toEqual([list.title, "Crunchiest", "Good in soup"].sort());
  for (const choice of ballot.choices) {
    expect(Object.keys(choice).sort()).toEqual(["id", "title"]);
    expect(ids).not.toContain(choice.id);
  }
  expect(() => vote(1, 0)).toThrow(/judge sits out/);
  expect(() => vote(0, 0)).toThrow(/ballot/);
  expect(() => store.playTitleFight(code, tokens[0], { phaseId: phase(), action: "vote", choiceId: ids[1] })).toThrow(/ballot/);
  vote(0, 1);
  expect(() => vote(0, 2)).toThrow(/locked/);
  expect(session(2).view).toMatchObject({ vote: null, readyIds: [ids[0]] });
  expect(session(2).view).not.toHaveProperty("standings");
  vote(2, 0);
  expect(room.phase).toBe("voting");
  vote(3, 0);
  expect(room.phase).toBe("review");
  expect(() => vote(3, 1)).toThrow(/ended/);
  const results = session(3).view;
  if (results.kind !== "titleFightResults") throw Error("No results");
  expect(results.standings).toMatchObject([
    { username: "Host", real: false, voters: ["Ash", "Bo"], correct: true, points: 300 },
    { username: "Maya", real: true, voters: ["Host"], title: list.title, points: 100 },
    { username: "Ash", points: 0 }, { username: "Bo", points: 0 }
  ]);
  expect(() => store.advanceReview(code, tokens[1])).toThrow(/host/);
  store.advanceReview(code, tokens[0]);
  expect(session(0).room.phase).toBe("awards");
  expect(session(0).view).toEqual(results);
  store.playAgain(code, tokens[0]);
  expect(room.round).toBeNull();
  expect(session(0).view.kind).toBe("lobby");
  expect(JSON.stringify(session(0))).not.toContain(list.title);
});

test("all correct guesses pay the judge, and random roles reset for replay", () => {
  const { room, store, tokens, ids, start, submit, bluff, vote, session, code } = lobby();
  start("random");
  const judge = ids.indexOf(room.answerKey!.judgeId!);
  const others = ids.map((_, i) => i).filter(i => i !== judge);
  submit(judge);
  for (const i of others) bluff(i, `Idea ${i}`);
  for (const i of others) vote(i, judge);
  expect(session(0).view).toMatchObject({ standings: [
    { real: true, points: 300 }, ...others.map(() => ({ correct: true, points: 100 }))
  ] });
  store.advanceReview(code, tokens[0]);
  store.playAgain(code, tokens[0]);
  expect(session(0).room.answerKey).toEqual({ judgeId: "random", creatorId: null });
});

test("a host whose socket timed out during confirmation can return and reconnect to the same lobby", () => {
  const { store, code, tokens, session, start, submit, bluff, vote } = lobby();
  store.subscribePlayer(code, tokens[0], "host");
  start();
  submit();
  for (const i of [0, 2, 3]) bluff(i, `Idea ${i}`);
  for (const i of [0, 2, 3]) vote(i, 1);
  store.advanceReview(code, tokens[0]);
  store.disconnectSocket("host");
  store.playAgain(code, tokens[0]);
  expect(session(0).room).toMatchObject({ phase: "lobby", hostConnected: false });
  store.subscribePlayer(code, tokens[0], "back");
  expect(session(0).room).toMatchObject({ code, hostConnected: true });
  expect(session(0).currentPlayer.isHost).toBe(true);
});
