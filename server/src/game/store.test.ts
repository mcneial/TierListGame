import { describe, expect, test, vi } from "vitest";
import { InMemoryGameStore } from "./store.js";

function createStartedRoom() {
  const store = new InMemoryGameStore();
  const host = store.createRoom("Host", 3);
  const second = store.joinRoom(host.room.code, "Blair");
  const third = store.joinRoom(host.room.code, "Casey");
  store.startGame(host.room.code, host.playerToken!);
  return { store, host, second, third };
}

describe("InMemoryGameStore", () => {
  test("requires host auth separately but creates room codes without ambiguous characters", () => {
    const store = new InMemoryGameStore();
    const result = store.createRoom("Host", 4);
    expect(result.room.code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/);
  });

  test("moves from authoring to peer answering once all self lists are submitted", () => {
    const { store, host, second, third } = createStartedRoom();
    const payload = {
      title: "Snacks",
      tiers: ["S", "A", "B"],
      options: ["Chips", "Pretzels", "Popcorn"],
      placements: [0, 1, 2]
    };

    store.saveOwnList(host.room.code, host.playerToken!, payload, true);
    store.saveOwnList(host.room.code, second.playerToken!, { ...payload, title: "Movies" }, true);
    const room = store.saveOwnList(host.room.code, third.playerToken!, { ...payload, title: "Songs" }, true);

    expect(room.phase).toBe("peerAnswering");
  });

  test("saves partial authoring drafts before submission", () => {
    const { store, host } = createStartedRoom();
    const room = store.saveOwnList(
      host.room.code,
      host.playerToken!,
      {
        title: "Half-finished list",
        tiers: ["S", "A", "B"],
        options: ["One", "", ""],
        placements: [0, null, null]
      },
      false
    );

    expect(room.round?.draftsByPlayerId[room.hostPlayerId].title).toBe("Half-finished list");
    expect(room.phase).toBe("authoring");
  });

  test("expires abandoned rooms and gives reconnecting players a fresh grace period", () => {
    vi.useFakeTimers();
    try {
      const store = new InMemoryGameStore();
      const host = store.createRoom("Host", 4);
      const code = host.room.code;
      const grace = 30 * 60 * 1000;
      vi.advanceTimersByTime(grace - 1);
      store.subscribePlayer(code, host.playerToken!, "first");
      vi.advanceTimersByTime(grace);
      store.disconnectSocket("first");
      vi.advanceTimersByTime(grace - 1);
      store.subscribePlayer(code, host.playerToken!, "second");
      vi.advanceTimersByTime(grace);
      store.disconnectSocket("second");
      vi.advanceTimersByTime(grace);
      expect(() => store.getSession(code, host.playerToken!)).toThrow("Room not found");
    } finally {
      vi.useRealTimers();
    }
  });

  test("supports rejoining a disconnected player by username", () => {
    const store = new InMemoryGameStore();
    const host = store.createRoom("Host", 4);
    const join = store.joinRoom(host.room.code, "Alex");
    const room = store.subscribePlayer(host.room.code, join.playerToken!, "socket-1");
    expect(room.players.find((player) => player.username === "Alex")?.connected).toBe(true);

    store.disconnectSocket("socket-1");
    const rejoin = store.rejoinRoom(host.room.code, "Alex");
    expect(rejoin.playerToken).toBeTruthy();
    expect(rejoin.room.players.find((player) => player.username === "Alex")?.connected).toBe(true);
  });

  test.each([0, 1, 5])("handles %i guesses per list with only two players", (count) => {
    const store = new InMemoryGameStore();
    const host = store.createRoom("Host", 4, count);
    const code = host.room.code;
    const guest = store.joinRoom(code, "Guest");
    const tokens = [host.playerToken!, guest.playerToken!];
    const list = { title: "Fruit", tiers: ["Yes", "No"], options: ["Apple", "Pear"], placements: [0, 1] };
    store.startGame(code, tokens[0]);
    for (const token of tokens) {
      store.saveOwnList(code, token, list, true);
    }
    for (const [index, token] of tokens.entries()) {
      store.savePeerAnswer(code, token, host.room.players[1 - index].id, { placements: [1, 0], starRating: 4 }, true);
    }

    for (const [index, token] of tokens.entries()) {
      const items = new Set<string>();
      for (let turn = 0; turn < Math.min(count, 2); turn++) {
        const { view } = store.getSession(code, token);
        if (view.kind !== "predictions" || !view.prompt) {
          throw new Error("Expected a prediction");
        }
        expect(view.prompt.target).toBe(host.room.players[1 - index].username);
        expect(view.total).toBe(Math.min(count, 2));
        items.add(view.prompt.item);
        store.submitPrediction(code, token, view.prompt.id, list.options.indexOf(view.prompt.item));
      }
      expect(items.size).toBe(Math.min(count, 2));
    }

    for (const token of tokens) {
      const { view } = store.getSession(code, tokens[0]);
      if (view.kind !== "review") {
        throw new Error("Expected review");
      }
      store.saveReviewAnswer(code, token, { reviewId: view.reviewId, placements: [1, 0], starRating: null });
      store.advanceReview(code, tokens[0]);
    }
    const { view } = store.getSession(code, tokens[0]);
    if (view.kind !== "awards") {
      throw new Error("Expected awards");
    }
    expect(view.awards.bestPredictors).toHaveLength(count ? 2 : 0);
    expect(view.predictions).toHaveLength(Math.min(count, 2));
    expect(view.predictionScore?.score ?? null).toBe(count ? 100 : null);
    expect(view.predictions.every(result => result.actual === result.guess)).toBe(true);
  });

  test("computes awards after the review phase finishes", () => {
    const { store, host, second, third } = createStartedRoom();
    const payload = {
      title: "Snacks",
      tiers: ["S", "A", "B"],
      options: ["Chips", "Pretzels", "Popcorn"],
      placements: [0, 1, 2]
    };

    store.saveOwnList(host.room.code, host.playerToken!, payload, true);
    store.saveOwnList(host.room.code, second.playerToken!, { ...payload, title: "Movies" }, true);
    store.saveOwnList(host.room.code, third.playerToken!, { ...payload, title: "Games" }, true);

    for (const [playerToken, authorId, placements, stars] of [
      [host.playerToken!, second.room.players[1].id, [0, 1, 2], 4],
      [host.playerToken!, third.room.players[2].id, [0, 1, 2], 5],
      [second.playerToken!, host.room.players[0].id, [0, 1, 2], 3],
      [second.playerToken!, third.room.players[2].id, [0, 1, 2], 5],
      [third.playerToken!, host.room.players[0].id, [0, 1, 2], 5],
      [third.playerToken!, second.room.players[1].id, [0, 1, 2], 4]
    ] as const) {
      store.savePeerAnswer(host.room.code, playerToken, authorId, { placements, starRating: stars }, true);
    }

    const players = [host, second, third];
    for (const [index, participant] of players.entries()) {
      const token = participant.playerToken!;
      const me = host.room.players[index];
      const authors = new Set<string>();
      for (let turn = 0; turn < 2; turn++) {
        const { view } = store.getSession(host.room.code, token);
        if (view.kind !== "predictions" || !view.prompt) {
          throw new Error("Expected an active prediction");
        }
        const prompt = view.prompt;
        expect(view.completed).toBe(turn);
        expect(view.total).toBe(2);
        expect(prompt).not.toHaveProperty("actualTier");
        expect(prompt.target).not.toBe(me.username);
        expect(prompt.author).not.toBe(me.username);
        authors.add(prompt.author);
        expect(() => store.submitPrediction(host.room.code, token, prompt.id, 3)).toThrow();
        expect(() => store.submitPrediction(host.room.code, players[(index + 1) % 3].playerToken!, prompt.id, 0)).toThrow();
        const answer = payload.options.indexOf(prompt.item);
        store.submitPrediction(host.room.code, token, prompt.id, index === 0 ? answer : (answer + 1) % 3);
        expect(() => store.submitPrediction(host.room.code, token, prompt.id, 0)).toThrow();
      }
      expect(authors.size).toBe(2);
      if (index < 2) {
        expect(store.getSession(host.room.code, token).view).toMatchObject({
          kind: "predictions", prompt: null, ready: index + 1
        });
      }
    }

    for (let index = 0; index < 3; index += 1) {
      const currentSession = store.getSession(host.room.code, host.playerToken!);
      if (currentSession.view.kind !== "review") {
        throw new Error("Expected review phase.");
      }
      const currentAuthorId = currentSession.view.currentList.authorId;

      store.saveReviewAnswer(host.room.code, host.playerToken!, {
        reviewId: currentSession.view.reviewId,
        placements: [0, 1, 2],
        starRating: host.room.players[0].id === currentAuthorId ? null : 4
      });
      store.saveReviewAnswer(host.room.code, second.playerToken!, {
        reviewId: currentSession.view.reviewId,
        placements: [0, 1, 2],
        starRating: second.room.players[1].id === currentAuthorId ? null : 4
      });
      store.saveReviewAnswer(host.room.code, third.playerToken!, {
        reviewId: currentSession.view.reviewId,
        placements: [0, 1, 2],
        starRating: third.room.players[2].id === currentAuthorId ? null : 5
      });
      store.advanceReview(host.room.code, host.playerToken!);
      if (index === 0) {
        const reviewId = currentSession.view.reviewId;
        expect(() => store.saveReviewAnswer(host.room.code, host.playerToken!, {
          reviewId,
          placements: [2, 2, 2],
          starRating: 1
        })).toThrow("Review has moved on");
      }
    }

    const session = store.getSession(host.room.code, host.playerToken!);
    expect(session.view.kind).toBe("awards");
    if (session.view.kind === "awards") {
      expect(session.view.predictions).toHaveLength(2);
      expect(session.view.predictionScore).toMatchObject({ exact: 2, score: 100 });
      expect(session.view.awards.bestPredictors.map(winner => winner.username)).toEqual(["Host"]);
      expect(session.view.awards.mostLikedTierList).not.toBeNull();
    }
  });
});
