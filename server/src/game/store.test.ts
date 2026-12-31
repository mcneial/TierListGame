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
  test("allows 20 players including the host and rejects player 21", () => {
    const store = new InMemoryGameStore();
    const { room } = store.createRoom("Host", 20);
    for (let i = 1; i < 20; i++) {
      store.joinRoom(room.code, `Player ${i}`);
    }
    expect(room.players).toHaveLength(20);
    expect(() => store.joinRoom(room.code, "One more")).toThrow(/full/i);
    expect(() => store.createRoom("Host", 21)).toThrow();
  });

  test("requires host auth separately but creates room codes without ambiguous characters", () => {
    const store = new InMemoryGameStore();
    const result = store.createRoom("Host", 4);
    expect(result.room.code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/);
  });

  test("starts new lists with five blank options and matching placements", () => {
    const { store, host } = createStartedRoom();
    expect(store.getSession(host.room.code, host.playerToken!).view).toMatchObject({
      kind: "authoring",
      draft: { options: ["", "", "", "", ""], placements: [null, null, null, null, null] }
    });
  });

  test("requires five options on submission even when the author uses only two tiers", () => {
    const { store, host } = createStartedRoom();
    const list = {
      title: "Fruit", tiers: ["Yes", "No"], options: ["Apple", "Pear", "Peach", "Fig"], placements: [0, 1, 1, 0]
    };
    expect(() => store.saveOwnList(host.room.code, host.playerToken!, list, true)).toThrow(/at least 5 options/);
  });

  test("moves from authoring to peer answering once all self lists are submitted", () => {
    const { store, host, second, third } = createStartedRoom();
    const payload = {
      title: "Snacks",
      tiers: ["S", "A", "B"],
      options: ["Chips", "Pretzels", "Popcorn", "Nuts", "Crackers"],
      placements: [0, 1, 2, 0, 1]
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
        options: ["One", " ", ""],
        placements: [0, 1, 2]
      },
      false
    );

    expect(room.round?.draftsByPlayerId[room.hostPlayerId]).toMatchObject({
      title: "Half-finished list", placements: [0, null, null]
    });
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
    const list = { title: "Fruit", tiers: ["Yes", "No"], options: ["Apple", "Pear", "Plum", "Fig", "Lime"], placements: [0, 1, 1, 0, 0] };
    store.startGame(code, tokens[0]);
    for (const token of tokens) {
      store.saveOwnList(code, token, list, true);
    }
    for (const [index, token] of tokens.entries()) {
      store.savePeerAnswer(code, token, host.room.players[1 - index].id, { placements: [1, 0, 0, 1, 1], starRating: 4 }, true);
    }

    for (const [index, token] of tokens.entries()) {
      const items = new Set<string>();
      for (let turn = 0; turn < count; turn++) {
        const { view } = store.getSession(code, token);
        if (view.kind !== "predictions" || !view.prompt) {
          throw new Error("Expected a prediction");
        }
        expect(view.prompt.target).toBe(host.room.players[1 - index].username);
        expect(view.total).toBe(count);
        items.add(view.prompt.item);
        store.submitPrediction(code, token, view.prompt.id, list.placements[list.options.indexOf(view.prompt.item)]);
      }
      expect(items.size).toBe(count);
    }

    for (const token of tokens) {
      const { view } = store.getSession(code, tokens[0]);
      if (view.kind !== "review") {
        throw new Error("Expected review");
      }
      store.saveReviewAnswer(code, token, { reviewId: view.reviewId, placements: [1, 0, 0, 1, 1], starRating: null });
      store.advanceReview(code, tokens[0]);
    }
    const { view } = store.getSession(code, tokens[0]);
    if (view.kind !== "awards") {
      throw new Error("Expected awards");
    }
    // The two boards now match only because both authors changed their answers during review.
    expect(view.awards.soulmates).toEqual([]);
    expect(view.awards.bestPredictors).toHaveLength(count ? 2 : 0);
    expect(view.predictions).toHaveLength(count);
    expect(view.predictionScore?.score ?? null).toBe(count ? 100 : null);
    expect(view.predictions.every(result => result.actual === result.guess)).toBe(true);
  });

  test("computes awards after the review phase finishes", () => {
    const { store, host, second, third } = createStartedRoom();
    const payload = {
      title: "Snacks",
      tiers: ["S", "A", "B"],
      options: ["Chips", "Pretzels", "Popcorn", "Nuts", "Crackers"],
      placements: [0, 1, 2, 0, 1]
    };

    store.saveOwnList(host.room.code, host.playerToken!, payload, true);
    store.saveOwnList(host.room.code, second.playerToken!, { ...payload, title: "Movies" }, true);
    store.saveOwnList(host.room.code, third.playerToken!, { ...payload, title: "Games" }, true);

    for (const [playerToken, authorId, placements, stars] of [
      [host.playerToken!, second.room.players[1].id, [0, 1, 2, 0, 1], 4],
      [host.playerToken!, third.room.players[2].id, [0, 1, 2, 0, 1], 5],
      [second.playerToken!, host.room.players[0].id, [0, 1, 2, 0, 1], 3],
      [second.playerToken!, third.room.players[2].id, [0, 1, 2, 0, 1], 5],
      [third.playerToken!, host.room.players[0].id, [0, 1, 2, 0, 1], 5],
      [third.playerToken!, second.room.players[1].id, [0, 1, 2, 0, 1], 4]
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
        const answer = payload.placements[payload.options.indexOf(prompt.item)];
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
        placements: [0, 1, 2, 0, 1],
        starRating: host.room.players[0].id === currentAuthorId ? null : 4
      });
      store.saveReviewAnswer(host.room.code, second.playerToken!, {
        reviewId: currentSession.view.reviewId,
        placements: [0, 1, 2, 0, 1],
        starRating: second.room.players[1].id === currentAuthorId ? null : 4
      });
      store.saveReviewAnswer(host.room.code, third.playerToken!, {
        reviewId: currentSession.view.reviewId,
        placements: [0, 1, 2, 0, 1],
        starRating: third.room.players[2].id === currentAuthorId ? null : 5
      });
      store.advanceReview(host.room.code, host.playerToken!);
      if (index === 0) {
        const reviewId = currentSession.view.reviewId;
        expect(() => store.saveReviewAnswer(host.room.code, host.playerToken!, {
          reviewId,
          placements: [2, 2, 2, 2, 2],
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


describe("phase timers", () => {
  function setup(authoringSeconds: number, secondsPerList: number, predictions = 0) {
    const store = new InMemoryGameStore();
    const host = store.createRoom("Alex", 4, predictions, { authoringSeconds, secondsPerList });
    const { code } = host.room;
    const guest = store.joinRoom(code, "Blair");
    const other = store.joinRoom(code, "Casey");
    const tokens = [host.playerToken!, guest.playerToken!, other.playerToken!];
    const room = store.startGame(code, tokens[0]);
    const timer = (index = 0) => store.getSession(code, tokens[index]).room.timer!;
    const list = { title: "Fruit", tiers: ["Top", "Bottom"], options: ["Apple", "Pear", "Plum", "Fig", "Lime"], placements: [0, 1, 1, 0, 0] };
    return { room, store, code, timer, tokens, list };
  }

  test("timers are optional and a room without timers cannot be forced ahead", () => {
    const { store, timer, tokens, code, room } = setup(0, 0);
    expect(timer()).toBeNull();
    expect(() => store.controlTimer(code, tokens[0], room.round!.phaseId, "end")).toThrow();
  });

  test("uses a shared deadline, allows overtime, and keeps completed drafts only", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
    try {
      const { store, timer, room, code, tokens, list } = setup(20, 30);
      const id = timer().id;
      expect(timer(1).deadline).toBe(120_000);
      expect(() => store.controlTimer(code, tokens[1], id, "extend")).toThrow();
      expect(() => store.controlTimer(code, tokens[0], id, "end")).toThrow(/complete list/);
      clock.mockReturnValue(124_000);
      expect(room.phase).toBe("authoring");
      store.controlTimer(code, tokens[0], id, "extend");
      expect(timer(1).deadline).toBe(184_000);
      store.saveOwnList(code, tokens[0], list, false);
      store.saveOwnList(code, tokens[1], { ...list, placements: [0, null, 1, 0, 0] }, false);
      store.controlTimer(code, tokens[0], id, "end");
      expect(room.phase).toBe("peerAnswering");
      expect(timer().deadline).toBeNull();
      expect(timer(1).deadline).toBe(154_000);
      expect(timer().active).toHaveLength(2);
      expect(() => store.controlTimer(code, tokens[0], id, "end")).toThrow();
      store.controlTimer(code, tokens[0], timer().id, "end");
      expect(room.phase).toBe("review");
      const { view } = store.getSession(code, tokens[1]);
      expect(view).toMatchObject({ kind: "review", totalReviews: 1, editablePlayerId: "" });
      store.advanceReview(code, tokens[0]);
      expect(room.phase).toBe("awards");
      expect(room.round?.awards?.mostLikedTierList).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });

  test("starts each player's next list independently and never resets time on autosave", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(100_000);
    try {
      const { store, timer, room, code, tokens, list } = setup(0, 45, 1);
      for (const token of tokens) {
        store.saveOwnList(code, token, list, true);
      }
      const id = timer().id;
      const input = { placements: [1, 0, 0, 1, 1], starRating: 4 };
      const [host, second, third] = room.players;
      clock.mockReturnValue(110_000);
      store.savePeerAnswer(code, tokens[0], second.id, input, false);
      expect(timer().deadline).toBe(145_000);
      expect(() => store.savePeerAnswer(code, tokens[0], third.id, input, true)).toThrow();
      store.savePeerAnswer(code, tokens[0], second.id, input, true);
      expect(timer().deadline).toBe(155_000);
      expect(timer(1).deadline).toBe(145_000);
      clock.mockReturnValue(150_000);
      store.controlTimer(code, tokens[0], id, "extend");
      expect(timer().deadline).toBe(215_000);
      expect(timer(1).deadline).toBe(210_000);
      store.savePeerAnswer(code, tokens[1], host.id, input, true);
      expect(timer(1).deadline).toBe(195_000);
      store.savePeerAnswer(code, tokens[0], third.id, input, true);
      expect(timer().deadline).toBeNull();
      store.savePeerAnswer(code, tokens[2], host.id, input, false);
      store.controlTimer(code, tokens[0], id, "end");
      expect(timer()).toBeNull();
      expect(room.phase).toBe("predictions");
      expect(room.round!.answersByAuthorId[host.id][third.id].submitted).toBe(true);
      expect(room.round!.answersByAuthorId[second.id][third.id]).toBeUndefined();
      for (const token of tokens) {
        const { view } = store.getSession(code, token);
        expect(view).toMatchObject({ kind: "predictions", total: 2 });
      }
    } finally {
      clock.mockRestore();
    }
  });
});

describe("lobby settings", () => {
  test("keeps players and room code across a completed round and switches modes without leaking roles or timers", () => {
    const store = new InMemoryGameStore();
    const { room, playerToken } = store.createRoom("Host", 4, 0);
    const { code } = room;
    const tokens = [playerToken!, store.joinRoom(code, "Guest").playerToken!];
    const ids = room.players.map(player => player.id);
    const state = (i = 0) => store.getSession(code, tokens[i]);
    store.startGame(code, tokens[0]);
    const list = { title: "Pets", tiers: ["Yes", "No"], options: ["Cat", "Dog", "Mouse", "Fish", "Rabbit"], placements: [0, 1, 1, 0, 0] };
    for (const token of tokens) store.saveOwnList(code, token, list, true);
    tokens.forEach((token, i) => store.savePeerAnswer(code, token, ids[1 - i], { placements: [1, 0, 0, 1, 1], starRating: 4 }, true));
    for (let i = 0; i < tokens.length; i++) store.advanceReview(code, tokens[0]);
    expect(state().view.kind).toBe("awards");
    expect(() => store.playAgain(code, tokens[1])).toThrow();
    store.playAgain(code, tokens[0]);
    const settings = { maxPlayers: 3, predictionsPerList: 2, authoringSeconds: 60, secondsPerList: 30 };
    store.updateRoomSettings(code, tokens[0], { ...settings, gameMode: "telephone" });
    expect(state().room).toMatchObject({ gameMode: "telephone", canStart: false, authoringSeconds: 0, secondsPerList: 0, predictionsPerList: 0 });
    tokens.push(store.joinRoom(code, "New").playerToken!);
    expect(state().room.canStart).toBe(true);
    expect(() => store.updateRoomSettings(code, tokens[0], { ...settings, gameMode: "classic", maxPlayers: 2 })).toThrow();
    expect(state().room.gameMode).toBe("telephone");
    store.updateRoomSettings(code, tokens[0], { ...settings, gameMode: "answerKey" });
    expect(state().room).toMatchObject({ canStart: false, secondsPerList: 30, authoringSeconds: 0, predictionsPerList: 0 });
    const roles = { judgeId: ids[1], creatorId: "random" };
    store.setAnswerKeyRoles(code, tokens[0], roles);
    store.updateRoomSettings(code, tokens[0], { ...settings, gameMode: "answerKey", secondsPerList: 45 });
    expect(state(1).room.answerKey).toEqual(roles);
    store.updateRoomSettings(code, tokens[0], { ...settings, gameMode: "chaos" });
    expect(state(1).room.answerKey).toBeUndefined();
    expect(state(1).room).toMatchObject({ ...settings, code, gameMode: "chaos", phase: "lobby" });
    expect(state(0).currentPlayer.id).toBe(ids[0]);
    expect(state(1).currentPlayer.id).toBe(ids[1]);
    store.startGame(code, tokens[0]);
    for (const [i, token] of tokens.entries()) {
      const view = state(i).view;
      if (view.kind !== "concepts") throw new Error("Expected new chaos round");
      store.submitConcepts(code, token, view.phaseId, ["Dog", "Cat", "Fox", "Goat", "Bee"]);
    }
    expect(state().room.timer?.deadline).toBeGreaterThan(Date.now());
    expect(state().view).toMatchObject({ kind: "authoring", draft: { title: "", submitted: false } });
  });
});
