import { describe, expect, test } from "vitest";
import { InMemoryGameStore } from "./store.js";

function startChaos() {
  const store = new InMemoryGameStore();
  const host = store.createRoom("Host", 4, 1, { authoringSeconds: 60, secondsPerList: 30 }, "chaos");
  const { code } = host.room;
  const guest = store.joinRoom(code, "Guest");
  const tokens = [host.playerToken!, guest.playerToken!];
  const room = store.startGame(code, tokens[0]);
  const phaseId = room.round!.phaseId;
  const session = (index = 0) => store.getSession(code, tokens[index]);
  const contribute = (index: number, ideas: string[]) => store.submitConcepts(code, tokens[index], phaseId, ideas);
  const draw = (index: number) => {
    const { view } = session(index);
    if (view.kind !== "authoring") {
      throw new Error("Expected a draw");
    }
    return view.draft;
  };
  return { store, room, code, tokens, phaseId, session, contribute, draw };
}

describe("Chaos Mode", () => {
  test("keeps submissions private, merges duplicates and requires five distinct ideas from each player", () => {
    const { session, contribute, room, draw, store, code, tokens, phaseId } = startChaos();
    expect(session().room.timer).toBeNull();
    const five = ["A goose", "The moon", "Cold pizza", "Sand", "Bigfoot"];
    contribute(0, five);
    expect(session(1).view).toMatchObject({ kind: "concepts", ready: false, poolSize: 5, concepts: [] });
    expect(session().view).toMatchObject({ readyCount: 1, ready: true, concepts: five });
    expect(() => contribute(1, [])).toThrow(/at least 5/);
    expect(() => contribute(1, ["  A goose  ", "The   moon", "a GOOSE", "Cold pizza", "Sand"])).toThrow(/at least 5/);
    expect(session(1).view).toMatchObject({ readyCount: 1, ready: false, concepts: [] });
    expect(() => store.submitConcepts(code, tokens[0], "stale", ["Late"])).toThrow();
    contribute(1, five);
    expect(room.phase).toBe("authoring");
    expect(session().room.timer?.deadline).toBeGreaterThan(Date.now());
    for (const i of [0, 1]) {
      expect(draw(i).options).toHaveLength(5);
      expect(new Set(draw(i).options.map(value => value.toLowerCase())).size).toBe(5);
      expect(draw(i).tiers).toHaveLength(5);
      expect(draw(i).placements).toEqual([null, null, null, null, null]);
    }
    expect(() => store.submitConcepts(code, tokens[1], phaseId, ["Late"])).toThrow();
    expect(() => store.joinRoom(code, "Late")).toThrow();
  });

  test.each([[12, 6], [27, 10]])("deals %i distinct ideas without overlapping hands when possible", (size, count) => {
    const { store, code, tokens, session, contribute, draw } = startChaos();
    const pool = Array.from({ length: size }, (_, i) => `Idea ${i}`);
    contribute(0, pool.slice(5));
    expect(session().view.kind).toBe("concepts");
    contribute(1, pool.slice(0, 5));
    const first = draw(0);
    const second = draw(1);
    expect(first.options).toHaveLength(count);
    expect(second.options).toHaveLength(count);
    expect(new Set([...first.options, ...second.options]).size).toBe(count * 2);
    expect(first.options.every(item => pool.includes(item))).toBe(true);
    expect(store.getSession(code, tokens[0]).view).toMatchObject({ draft: first });
    expect(() => store.saveOwnList(code, tokens[0], { ...first, options: first.options.slice().reverse() }, false)).toThrow();
    expect(() => store.saveOwnList(code, tokens[0], {
      ...first, title: "Food", placements: first.options.map(() => 0), options: first.options.map(() => "Fake")
    }, true)).toThrow();
    store.saveOwnList(code, tokens[0], { ...first, title: "Movie villains" }, false);
    expect(draw(0).title).toBe("Movie villains");
    expect(draw(0).options).toEqual(first.options);
  });

  test("accepts new players before the deal, and restores the same hand after reconnect", () => {
    const { store, code, tokens, session, contribute, draw } = startChaos();
    contribute(0, ["Socks", "Cows", "Keys", "Soap", "Pears", "Dip"]);
    const late = store.joinRoom(code, "Late");
    tokens.push(late.playerToken!);
    contribute(1, ["Snow", "Rain", "Fog", "Ice", "Clouds"]);
    expect(session().view).toMatchObject({ kind: "concepts", readyCount: 2 });
    contribute(2, ["Moon", "Sun", "Mars", "Venus", "Earth"]);
    const original = draw(2);
    store.subscribePlayer(code, tokens[2], "late-socket");
    store.disconnectSocket("late-socket");
    const returned = store.rejoinRoom(code, "Late");
    tokens[2] = returned.playerToken!;
    expect(draw(2)).toEqual(original);
  });

  test("continues through peer answers, predictions, review, awards and a fresh replay", () => {
    const { store, code, tokens, room, session, contribute, draw, phaseId } = startChaos();
    contribute(0, ["Beanie", "Cheese", "Volcano", "Hat", "Pickles"]);
    contribute(1, ["Hat", "Pickles", "Elevator", "Cheese", "Beanie"]);
    const hands = [draw(0), draw(1)];
    for (const [i, token] of tokens.entries()) {
      const draft = { ...hands[i], placements: [0, 1, 2, 3, 4] };
      expect(() => store.saveOwnList(code, token, draft, true)).toThrow();
      store.saveOwnList(code, token, { ...draft, title: `Would I take it camping? ${i}` }, true);
    }
    for (const [i, token] of tokens.entries()) {
      const other = room.players[1 - i];
      expect(session(i).view).toMatchObject({ kind: "peerAnswering", currentList: { options: hands[1 - i].options } });
      store.savePeerAnswer(code, token, other.id, { placements: [4, 3, 2, 1, 0], starRating: 4 }, true);
    }
    for (const [i, token] of tokens.entries()) {
      const { view } = session(i);
      if (view.kind !== "predictions" || !view.prompt) {
        throw new Error("Expected prediction");
      }
      expect(hands[1 - i].options).toContain(view.prompt.item);
      store.submitPrediction(code, token, view.prompt.id, 0);
    }
    for (const hand of hands) {
      expect(session().view).toMatchObject({ kind: "review", currentList: { options: hand.options } });
      store.advanceReview(code, tokens[0]);
    }
    expect(session().view.kind).toBe("awards");
    store.playAgain(code, tokens[0]);
    store.startGame(code, tokens[0]);
    expect(session().view).toMatchObject({ kind: "concepts", readyCount: 0, poolSize: 0, concepts: [] });
    expect(() => store.submitConcepts(code, tokens[0], phaseId, ["Old idea"])).toThrow();
  });
});
