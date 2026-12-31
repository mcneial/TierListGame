import { expect, test } from "vitest";
import { InMemoryGameStore } from "./store.js";

const list = {
  title: "Fruit", options: ["Apple", "Pear", "Peach", "Lime", "Plum"],
  tiers: ["Yes", "No"], placements: [0, 1, 0, 0, 1]
};
const answer = { placements: [1, 0, 0, 1, 0], starRating: 4 };
const timers = { authoringSeconds: 60, secondsPerList: 30 };

function lobby(maxLists?: number, predictions = 1) {
  const store = new InMemoryGameStore();
  const { room, playerToken } = store.createRoom("Host", 6, predictions, timers, "quickClassic", maxLists);
  const { code } = room;
  const tokens = [playerToken!, ...["Sam", "Lee"].map(name => store.joinRoom(code, name).playerToken!)];
  const ids = room.players.map(player => player.id);
  const session = (i = 0) => store.getSession(code, tokens[i]);
  const pick = (...indices: number[]) => store.setQuickCreators(code, tokens[0], indices.map(i => ids[i]));
  const start = () => store.startGame(code, tokens[0]);
  const submit = (i: number) => store.saveOwnList(code, tokens[i], list, true);
  return { store, room, code, tokens, ids, session, pick, start, submit };
}

test("one random creator by default, everyone ranks and predicts, then review, awards and a fresh lobby", () => {
  const { store, room, code, tokens, ids, session, start, submit } = lobby();
  expect(session().room).toMatchObject({ maxLists: 1, quickCreatorIds: [], canStart: true });
  start();
  const drawn = session().room.quickCreatorIds!;
  expect(drawn).toHaveLength(1);
  const author = ids.indexOf(drawn[0]);
  expect(session(author).view).toMatchObject({ kind: "authoring", totalCount: 1 });
  submit(author);
  expect(session(author).view).toMatchObject({ kind: "peerAnswering", waiting: true, totalCount: 0 });
  for (const [i, token] of tokens.entries()) {
    if (i === author) continue;
    expect(session(i).view).toMatchObject({ currentList: { authorId: drawn[0] }, totalCount: 1 });
    store.savePeerAnswer(code, token, drawn[0], answer, true);
  }
  for (const [i, token] of tokens.entries()) {
    const { view, currentPlayer } = session(i);
    if (view.kind !== "predictions" || !view.prompt) throw Error("Missing prediction");
    expect(view.total).toBe(1);
    expect(view.prompt.target).not.toBe(currentPlayer.username);
    store.submitPrediction(code, token, view.prompt.id, 0);
  }
  const { view } = session();
  if (view.kind !== "review") throw Error("Missing review");
  expect(view.totalReviews).toBe(1);
  expect(view.answerOptions).toHaveLength(3);
  expect(view.answerOptions.find(entry => entry.playerId === ids[author])?.placements).toEqual(list.placements);
  store.advanceReview(code, tokens[0], view.reviewId);
  expect(session().view).toMatchObject({ kind: "awards", predictions: [expect.anything()] });
  store.playAgain(code, tokens[0]);
  expect(room.phase).toBe("lobby");
  expect(session().room.quickCreatorIds).toEqual([]);
});

test("named creators alone can edit, and a late joiner ranks both lists without changing the draw", () => {
  const { store, code, room, tokens, ids, session, pick, start, submit } = lobby(2, 0);
  pick(1, 2);
  start();
  tokens.push(store.joinRoom(code, "Late").playerToken!);
  store.saveOwnList(code, tokens[1], list, false);
  for (const i of [0, 3]) {
    expect(session(i).view).toEqual({ kind: "quickClassicWaiting" });
    expect(() => store.saveOwnList(code, tokens[i], list, false)).toThrow(/selected creators/);
    expect(() => submit(i)).toThrow(/selected creators/);
  }
  expect(session().room.timer?.active.map(p => p.username)).toEqual(["Sam", "Lee"]);
  submit(1);
  expect(session(2).view).toMatchObject({ readyCount: 1, totalCount: 2 });
  submit(2);
  for (const [i, token] of tokens.entries()) {
    const others = ids.slice(1).filter(id => id !== ids[i]);
    expect(session(i).view).toMatchObject({ kind: "peerAnswering", totalCount: others.length });
    for (const id of others) store.savePeerAnswer(code, token, id, answer, true);
  }
  expect(room.phase).toBe("review");
  expect(session().view).toMatchObject({ totalReviews: 2 });
  for (const id of ids.slice(1)) {
    expect(Object.keys(room.round!.answersByAuthorId[id])).toHaveLength(4);
    store.advanceReview(code, tokens[0]);
  }
  store.playAgain(code, tokens[0]);
  expect(session().room.quickCreatorIds).toEqual(ids.slice(1));
});

test("the host can reserve one spot and fill remaining slots from distinct connected players", () => {
  const { store, code, room, tokens, ids, session, pick, start } = lobby(4);
  expect(() => store.setQuickCreators(code, tokens[1], [ids[0]])).toThrow(/host/);
  expect(() => pick(1, 1)).toThrow();
  expect(() => store.setQuickCreators(code, tokens[0], ["unknown"])).toThrow();
  pick(1);
  store.subscribePlayer(code, tokens[1], "guest");
  store.disconnectSocket("guest");
  expect(session().room.canStart).toBe(false);
  expect(() => start()).toThrow(/online/);
  pick();
  expect(() => pick(1)).toThrow();
  pick(2);
  start();
  expect(session().room.quickCreatorIds).toEqual([ids[0], ids[2]]);
  expect(() => pick(0)).toThrow(/lobby/);
  store.subscribePlayer(code, tokens[1], "back");
  expect(session(1).view.kind).toBe("quickClassicWaiting");
  const restored = new InMemoryGameStore();
  restored.restoreRoom(structuredClone(room), Date.now() + 60_000);
  expect(restored.getSession(code, tokens[0]).room.quickCreatorIds).toEqual([ids[0], ids[2]]);
});

test("multiple offline creators can be deselected independently", () => {
  const { store, code, tokens, pick, session } = lobby(2);
  pick(1, 2);
  for (const i of [1, 2]) {
    store.subscribePlayer(code, tokens[i], `guest-${i}`);
    store.disconnectSocket(`guest-${i}`);
  }
  pick(2);
  expect(session().room.canStart).toBe(false);
  expect(() => pick(1, 2)).toThrow();
  pick();
  expect(session().room.quickCreatorIds).toEqual([]);
});

test("changing the cap and switching to Classic clears obsolete creator choices", () => {
  const { store, code, tokens, ids, session, pick, start } = lobby(2);
  const update = (maxLists: number, gameMode: "quickClassic" | "classic" = "quickClassic") =>
    store.updateRoomSettings(code, tokens[0], { ...timers, gameMode, maxPlayers: 4, maxLists, predictionsPerList: 1 });
  pick(2, 1);
  for (const n of [0, 1.5, 5]) expect(() => update(n)).toThrow();
  update(1);
  expect(session().room.quickCreatorIds).toEqual([ids[2]]);
  expect(() => pick(1, 2)).toThrow();
  update(1, "classic");
  expect(session().room.quickCreatorIds).toBeUndefined();
  expect(session().room.maxLists).toBeUndefined();
  expect(() => pick(1)).toThrow();
  start();
  expect(session().view).toMatchObject({ kind: "authoring", totalCount: 3 });
});

test("a waiting host can end timers, requiring one complete list and skipping impossible predictions", () => {
  const { store, code, room, tokens, session, pick, start } = lobby(2);
  pick(1, 2);
  start();
  const end = () => store.controlTimer(code, tokens[0], session().room.timer!.id, "end");
  expect(() => end()).toThrow(/At least one/);
  store.saveOwnList(code, tokens[1], list, false);
  end();
  expect(session(2).view).toMatchObject({ kind: "peerAnswering", totalCount: 1 });
  end();
  expect(room.phase).toBe("review");
  expect(session().view).toMatchObject({ totalReviews: 1 });
});
