import { describe, expect, test } from "vitest";
import { InMemoryGameStore } from "./store.js";
import type { TelephoneInput } from "./validation.js";

function startTelephone(count: number) {
  const store = new InMemoryGameStore();
  const names = Array.from({ length: count }, (_, i) => "Player " + i);
  const host = store.createRoom(names[0], 20, 5, { authoringSeconds: 30, secondsPerList: 30 }, "telephone");
  const { code } = host.room;
  const tokens = [host.playerToken!, ...names.slice(1).map(name => store.joinRoom(code, name).playerToken!)];
  const room = store.startGame(code, tokens[0]);
  const phase = room.round!.phaseId;
  const view = (i = 0) => store.getSession(code, tokens[i]).view;
  const items = names.map((_, i) => ["Shared item", "Moon", "Cactus", "Taxi", "Item " + i, ...Array.from({ length: i }, (_, j) => "Extra " + j)]);
  for (const [i, token] of tokens.entries()) {
    store.submitConcepts(code, token, phase, items[i]);
  }
  const save = (i: number, draft: TelephoneInput["draft"], submit = true) =>
    store.saveTelephone(code, tokens[i], { phaseId: room.round!.phaseId, draft, submit });
  return { store, room, names, items, code, tokens, view, save };
}

describe("Telephone", () => {
  test("requires three players in both room setup and start", () => {
    const store = new InMemoryGameStore();
    expect(() => store.createRoom("A", 2, 0, undefined, "telephone")).toThrow();
    const { room, playerToken } = store.createRoom("A", 3, 0, undefined, "telephone");
    store.joinRoom(room.code, "B");
    expect(store.getSession(room.code, playerToken!).room.canStart).toBe(false);
    expect(() => store.startGame(room.code, playerToken!)).toThrow(/three/);
    store.joinRoom(room.code, "C");
    expect(store.getSession(room.code, playerToken!).room.canStart).toBe(true);
  });

  test.each([3, 4, 7, 20])("passes intact lists to two distinct players and reveals one at a time for %i players", count => {
    const { store, room, names, items, code, tokens, view, save } = startTelephone(count);
    expect(room).toMatchObject({ phase: "ranking", predictionsPerList: 0, authoringSeconds: 0, secondsPerList: 0 });
    const chains = items.map(options => ({ options, ranker: "", titleWriter: "", title: "", placements: [] as number[] }));
    for (const [i, name] of names.entries()) {
      const turn = view(i);
      if (turn.kind !== "ranking") throw new Error("Expected blind ranking");
      expect(turn).not.toHaveProperty("itemWriter");
      expect(turn.title).toBe("");
      const writer = items.findIndex(list => list[4] === turn.options[4]);
      expect(writer).not.toBe(i);
      const chain = chains[writer];
      expect(turn.options).toEqual(chain.options);
      expect(chain.ranker).toBe("");
      chain.ranker = name;
      chain.placements = turn.options.map((_, index) => (index + i) % 6);
      save(i, { placements: chain.placements });
    }

    for (const [i, name] of names.entries()) {
      const turn = view(i);
      if (turn.kind !== "titling") throw new Error("Expected a ranked list");
      expect(turn).not.toHaveProperty("ranker");
      const writer = items.findIndex(list => list[4] === turn.options[4]);
      const chain = chains[writer];
      expect(new Set([names[writer], chain.ranker, name]).size).toBe(3);
      expect(turn.options).toEqual(chain.options);
      expect(turn.placements).toEqual(chain.placements);
      expect(turn.title).toBe("");
      expect(chain.titleWriter).toBe("");
      chain.titleWriter = name;
      chain.title = "Punchline " + i;
      save(i, { title: chain.title });
    }

    const seen = new Set<string>();
    for (let i = 0; i < count; i++) {
      const hidden = view();
      if (hidden.kind !== "telephoneReview") throw new Error("Expected review");
      expect(hidden).toMatchObject({ reviewIndex: i, totalReviews: count, title: null });
      const chain = chains[names.indexOf(hidden.itemWriter)];
      seen.add(hidden.itemWriter);
      expect(JSON.stringify(store.getSession(code, tokens[1]))).not.toContain("Punchline");
      expect(() => store.playAgain(code, tokens[0])).toThrow();
      expect(() => store.advanceReview(code, tokens[1], hidden.reviewId)).toThrow();
      expect(() => store.saveReviewAnswer(code, tokens[0], {
        reviewId: hidden.reviewId, placements: chain.placements, starRating: 4
      })).toThrow();
      store.advanceReview(code, tokens[0], hidden.reviewId);
      expect(() => store.advanceReview(code, tokens[0], hidden.reviewId)).toThrow();
      const revealed = view(1);
      if (revealed.kind !== "telephoneReview") throw new Error("Expected title");
      expect(revealed).toMatchObject(chain);
      if (i < count - 1) store.advanceReview(code, tokens[0], revealed.reviewId);
    }
    expect(seen.size).toBe(count);
    store.playAgain(code, tokens[0]);
    expect(view().kind).toBe("lobby");
    store.startGame(code, tokens[0]);
    expect(view()).toMatchObject({ kind: "concepts", readyCount: 0, concepts: [] });
  });

  test("restores private drafts on rejoin and locks submissions across phase changes", () => {
    const { store, tokens, names, code, view, save } = startTelephone(3);
    const turn = view();
    if (turn.kind !== "ranking") throw new Error("Expected ranking");
    const partial = turn.placements.map((_, i) => i ? null : 1);
    expect(() => save(0, { placements: partial })).toThrow();
    expect(() => save(0, { placements: [1] })).toThrow();
    expect(() => save(0, { placements: turn.options.map(() => 6) })).toThrow();
    expect(() => save(0, { title: "Early title" })).toThrow();
    save(0, { placements: partial }, false);
    store.subscribePlayer(code, tokens[0], "host");
    store.disconnectSocket("host");
    tokens[0] = store.rejoinRoom(code, names[0]).playerToken!;
    expect(view()).toMatchObject({ placements: partial, options: turn.options, ready: false });
    const final = turn.options.map(() => 2);
    save(0, { placements: final });
    save(0, { placements: partial }, false);
    expect(view()).toMatchObject({ ready: true, placements: final });
    for (const i of [1, 2]) {
      const other = view(i);
      if (other.kind !== "ranking") throw new Error("Expected ranking");
      save(i, { placements: other.options.map(() => 3) });
    }
    expect(() => store.saveTelephone(code, tokens[0], {
      phaseId: turn.phaseId, draft: { placements: final }, submit: true
    })).toThrow();
    expect(() => save(0, { placements: final })).toThrow();
    expect(() => save(0, { title: " " })).toThrow();
    expect(() => save(0, { title: "x".repeat(81) })).toThrow();
    save(0, { title: "Private draft" }, false);
    expect(view()).toMatchObject({ title: "Private draft", ready: false });
    expect(view(1)).toMatchObject({ title: "" });
    save(0, { title: "Final" });
    save(0, { title: "Late edit" }, false);
    expect(view()).toMatchObject({ title: "Final", ready: true });
  });
});
