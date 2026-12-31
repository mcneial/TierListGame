import { afterEach, describe, expect, test, vi } from "vitest";
import { InMemoryGameStore } from "./store.js";

const key = {
  title: "Snacks",
  tiers: ["Love", "Like", "Okay", "Pass"],
  options: ["Chips", "Apples", "Carrots", "Pears", "Nuts"],
  placements: [0, 1, 2, 3, 0]
};

function lobby(secondsPerList = 0) {
  const store = new InMemoryGameStore();
  const host = store.createRoom("Host", 6, 5, { authoringSeconds: 30, secondsPerList }, "answerKey");
  const { room } = host;
  const { code } = room;
  const tokens = [host.playerToken!, ...["Judge", "Creator", "Guest"].map(name => store.joinRoom(code, name).playerToken!)];
  const ids = room.players.map(player => player.id);
  const session = (i = 0) => store.getSession(code, tokens[i]);
  const setRoles = (judge = 1, creator?: number) => store.setAnswerKeyRoles(code, tokens[0], {
    judgeId: ids[judge], creatorId: creator === undefined ? null : ids[creator]
  });
  const guess = (i: number, placements: Array<number | null>, submit = true) =>
    store.savePeerAnswer(code, tokens[i], ids[1], { placements, starRating: null }, submit);
  const start = () => store.startGame(code, tokens[0]);
  return { store, code, room, tokens, ids, session, setRoles, start, guess };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Answer Key", () => {
  test("draws two distinct connected players once per round and restores random choices for replay", () => {
    const { store, code, session, tokens, ids, start } = lobby();
    const random = { judgeId: "random", creatorId: "random" };
    store.setAnswerKeyRoles(code, tokens[0], random);
    for (const i of [1, 2, 3]) {
      store.subscribePlayer(code, tokens[i], "socket" + i);
      store.disconnectSocket("socket" + i);
    }
    expect(session().room.canStart).toBe(false);
    expect(start).toThrow();
    tokens[2] = store.rejoinRoom(code, "Creator").playerToken!;
    expect(session().room.canStart).toBe(true);
    expect(session(2).room.answerKey).toEqual(random);
    start();
    const roles = session().room.answerKey!;
    expect(new Set([roles.judgeId, roles.creatorId])).toEqual(new Set([ids[0], ids[2]]));
    expect(session(2).room.answerKey).toEqual(roles);
    const creator = ids.indexOf(roles.creatorId!);
    const judge = ids.indexOf(roles.judgeId!);
    expect(session(creator).view.kind).toBe("authoring");
    store.saveOwnList(code, tokens[creator], key, true);
    expect(session(judge).view.kind).toBe("authoring");
    store.saveOwnList(code, tokens[judge], key, true);
    expect(session(creator).room.answerKey).toEqual(roles);
    const turn = session(creator).view;
    if (turn.kind !== "peerAnswering") throw new Error("Expected guesses");
    store.controlTimer(code, tokens[0], turn.phaseId, "end");
    store.advanceReview(code, tokens[0]);
    store.playAgain(code, tokens[0]);
    expect(session().room.answerKey).toEqual(random);
    start();
    const next = session().room.answerKey!;
    expect(new Set([next.judgeId, next.creatorId])).toEqual(new Set([ids[0], ids[2]]));
  });

  test("reserves a named player when drawing either role and supports a single random judge and creator", () => {
    for (const mode of ["randomJudge", "randomCreator", "same"]) {
      const { store, code, session, tokens, ids, start } = lobby();
      store.setAnswerKeyRoles(code, tokens[0], {
        judgeId: mode === "randomCreator" ? ids[1] : "random",
        creatorId: mode === "same" ? null : mode === "randomCreator" ? "random" : ids[1]
      });
      start();
      const roles = session().room.answerKey!;
      expect(ids).toContain(roles.judgeId);
      if (mode === "same") {
        expect(roles.creatorId).toBeNull();
        const judge = ids.indexOf(roles.judgeId!);
        store.saveOwnList(code, tokens[judge], key, true);
        expect(session().room.phase).toBe("peerAnswering");
      } else {
        expect(ids).toContain(roles.creatorId);
        expect(roles.judgeId).not.toBe(roles.creatorId);
        expect(mode === "randomCreator" ? roles.judgeId : roles.creatorId).toBe(ids[1]);
      }
    }
  });

  test("only the host can assign roles, and only to connected players before starting", () => {
    const { store, code, session, tokens, ids, setRoles, start } = lobby();
    expect(session().room.canStart).toBe(false);
    expect(start).toThrow(/judge/);
    expect(() => store.setAnswerKeyRoles(code, tokens[1], { judgeId: ids[1], creatorId: null })).toThrow(/host/i);
    expect(() => setRoles(1, 15)).toThrow();
    setRoles(1, 2);
    expect(session(2).room.answerKey).toEqual({ judgeId: ids[1], creatorId: ids[2] });
    store.subscribePlayer(code, tokens[2], "socket");
    store.disconnectSocket("socket");
    expect(session().room.canStart).toBe(false);
    expect(start).toThrow();
    setRoles(0);
    expect(session().room.canStart).toBe(true);
    start();
    expect(session().view.kind).toBe("authoring");
    expect(() => setRoles(1)).toThrow();
  });

  test("passes only a locked list from the creator to the judge, then lets the creator guess", () => {
    const { store, code, session, tokens, setRoles, start, guess } = lobby();
    setRoles(1, 2);
    start();
    const create = (i: number) => store.saveOwnList(code, tokens[i], key, true);
    expect(session(2).view.kind).toBe("authoring");
    expect(session(1).view).toEqual({ kind: "answerKeyWaiting" });
    expect(() => create(0)).toThrow();
    expect(() => create(1)).toThrow();
    create(2);
    expect(session(2).view).toEqual({ kind: "answerKeyWaiting" });
    expect(session(1).view).toMatchObject({ kind: "authoring", draft: { ...key, placements: key.options.map(() => null) } });
    expect(() => create(2)).toThrow();
    for (const change of [{ title: "Changed" }, { tiers: [...key.tiers].reverse() }, { options: [...key.options].reverse() }]) {
      expect(() => store.saveOwnList(code, tokens[1], { ...key, ...change }, false)).toThrow(/creator/);
    }
    store.saveOwnList(code, tokens[1], key, false);
    expect(session(1).view).toMatchObject({ draft: key });
    expect(session(0).view).toEqual({ kind: "answerKeyWaiting" });
    create(1);
    expect(session(1).view).toMatchObject({ kind: "peerAnswering", waiting: true, currentList: null });
    expect(session(2).view).toMatchObject({
      kind: "peerAnswering",
      currentList: { options: key.options, tiers: key.tiers, title: key.title },
      answer: { placements: key.options.map(() => null) }
    });
    expect(JSON.stringify(session(2))).not.toContain(JSON.stringify(key.placements));
    expect(() => guess(1, key.placements)).toThrow();
    expect(() => guess(2, [null, 1, 2, 3, 0])).toThrow();
    guess(2, key.placements);
    expect(session(2).view).toMatchObject({ waiting: true });
    expect(session(0).view.kind).toBe("peerAnswering");
    guess(0, [3, 2, 1, 0, 3]);
    guess(3, [0, 0, 0, 0, 0]);
    expect(session().view).toMatchObject({ kind: "answerKeyResults", key: key.placements });
  });

  test("scores the full list, breaks equal distances by submission time and freezes results through awards", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const { store, code, room, tokens, setRoles, start, session, guess } = lobby();
    setRoles();
    start();
    expect(session(1).view).toMatchObject({ kind: "authoring", totalCount: 1 });
    expect(session().view).toEqual({ kind: "answerKeyWaiting" });
    store.saveOwnList(code, tokens[1], key, true);
    expect(session().room.predictionsPerList).toBe(0);
    vi.setSystemTime(1050);
    guess(0, key.placements, false);
    vi.setSystemTime(1500);
    guess(3, [1, 0, 2, 3, 0]);
    vi.setSystemTime(1700);
    guess(3, key.placements);
    guess(0, [2, 1, 2, 3, 0]);
    guess(2, [3, 3, 0, 0, 3]);
    expect(room.phase).toBe("review");
    const { view } = session();
    if (view.kind !== "answerKeyResults") throw new Error("Expected Answer Key review");
    expect(view.standings.map(result => result.username)).toEqual(["Guest", "Host", "Creator"]);
    expect(view.standings[0]).toMatchObject({ elapsedMs: 500, exact: 3 });
    expect(view.standings[1]).toMatchObject({ elapsedMs: 700, exact: 4 });
    expect(view.standings[0].score).toBeCloseTo(86.66667);
    expect(view.standings[1].score).toBe(view.standings[0].score);
    expect(view.standings[2].score).toBeCloseTo(13.33333);
    expect(view.standings[2].points[0]).toBe(0);
    expect(() => store.saveReviewAnswer(code, tokens[1], {
      reviewId: room.round!.reviewId, placements: key.placements, starRating: null
    })).toThrow();
    expect(() => store.advanceReview(code, tokens[2])).toThrow();
    store.advanceReview(code, tokens[0]);
    expect(room.phase).toBe("awards");
    expect(session(3).view).toEqual(view);
    store.playAgain(code, tokens[0]);
    expect(session().room.answerKey).toEqual({ judgeId: null, creatorId: null });
    expect(session().room.canStart).toBe(false);
  });

  test.each([0, 30])("closing guessing excludes unsubmitted drafts with timer set to %i", seconds => {
    const { store, code, room, tokens, session, start, setRoles, guess } = lobby(seconds);
    setRoles();
    start();
    store.saveOwnList(code, tokens[1], key, true);
    const phaseId = room.round!.phaseId;
    if (seconds) expect(session(1).room.timer?.active).toHaveLength(3);
    guess(0, [null, 2, 1, 3, 0], false);
    guess(2, key.placements, false);
    guess(3, [3, 3, 3, 3, 3]);
    expect(() => store.controlTimer(code, tokens[2], phaseId, "end")).toThrow();
    expect(() => store.controlTimer(code, tokens[0], "stale", "end")).toThrow();
    store.controlTimer(code, tokens[0], phaseId, "end");
    expect(session().view).toMatchObject({ kind: "answerKeyResults", standings: [{ username: "Guest" }] });
    expect(() => guess(2, key.placements)).toThrow();
  });

  test("empty results are safe when the host ends before anyone submits", () => {
    const { store, code, room, tokens, session, start, setRoles } = lobby();
    setRoles();
    start();
    store.saveOwnList(code, tokens[1], key, true);
    store.controlTimer(code, tokens[0], room.round!.phaseId, "end");
    store.advanceReview(code, tokens[0]);
    expect(session().view).toMatchObject({ kind: "answerKeyResults", standings: [] });
  });
});
