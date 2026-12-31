import { EventEmitter } from "node:events";
import type { Redis } from "ioredis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { EMPTY_ROOM_TTL, InMemoryGameStore } from "./store.js";
import { RoomRecovery, startRoomRecovery } from "./roomRecovery.js";

class TestCache extends EventEmitter {
  status = "wait";
  failWrites = false;
  constructor(readonly values = new Map<string, Buffer>()) { super(); }
  async connect() {
    this.status = "ready";
    this.emit("ready");
  }
  disconnect() {
    this.status = "end";
    this.emit("close");
  }
  async scan() { return ["0", [...this.values.keys()]]; }
  async getBuffer(name: string) { return this.values.get(name); }
  async set(name: string, data: Buffer, mode: string, ttl: number) {
    if (this.failWrites) throw new Error("Cache full");
    this.values.set(name, data);
    return "OK";
  }
}

const list = {
  title: "Hidden answer", tiers: ["Yes", "No"],
  options: ["One", "Two", "Three", "Four", "Five"], placements: [0, 1, 1, 1, 0]
};

async function boot(cache = new TestCache()) {
  const store = new InMemoryGameStore();
  const recovery = new RoomRecovery(store, cache as unknown as Redis, "private test key");
  await recovery.start();
  return { store, recovery, cache };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("missing and malformed configuration leave the normal in-memory store available", async () => {
  const store = new InMemoryGameStore();
  for (const url of [undefined, "", "invalid", "https://example.com"]) {
    expect(await startRoomRecovery(store, url, "secret")).toBeUndefined();
  }
  const { room, playerToken } = store.createRoom("Host", 2);
  expect(store.getSession(room.code, playerToken!).room.phase).toBe("lobby");
});

test("an unresponsive Redis connection cannot hold startup or overwrite a new room when it recovers", async () => {
  const cache = new TestCache();
  const connect = vi.spyOn(cache, "connect").mockImplementationOnce(() => new Promise(() => {}));
  const starting = boot(cache);
  await vi.advanceTimersByTimeAsync(2000);
  const { store, recovery } = await starting;
  const host = store.createRoom("Host", 3);
  const stale = structuredClone(host.room);
  store.joinRoom(host.room.code, "Guest");
  expect(store.restoreRoom(stale, Date.now() + EMPTY_ROOM_TTL)).toBe(false);
  connect.mockRestore();
  await cache.connect();
  await vi.advanceTimersByTimeAsync(0);
  expect(cache.values.size).toBe(1);
  expect(store.getSession(host.room.code, host.playerToken!).players).toHaveLength(2);
  await recovery.stop();
});

test("restores private drafts and host identity without old sockets, and pauses a release timer", async () => {
  const { store, cache, recovery } = await boot();
  const { room, playerToken } = store.createRoom("Host", 3, 1, { authoringSeconds: 60, secondsPerList: 30 });
  const guest = store.joinRoom(room.code, "Guest");
  store.subscribePlayer(room.code, playerToken!, "old");
  store.startGame(room.code, playerToken!);
  store.saveOwnList(room.code, playerToken!, list, false);
  await vi.advanceTimersByTimeAsync(5_000);
  const [name, bytes] = [...cache.values][0];
  expect(bytes.includes(playerToken!)).toBe(false);
  expect(bytes.includes(list.title)).toBe(false);
  cache.values.set(name + "bad", Buffer.from("corrupt"));
  await recovery.stop();
  await vi.advanceTimersByTimeAsync(7_000);
  const next = await boot(new TestCache(cache.values));
  const session = next.store.getSession(room.code, playerToken!);
  expect(session.view).toMatchObject({ draft: list });
  expect(session.currentPlayer.isHost).toBe(true);
  expect(session.players.every(player => !player.connected)).toBe(true);
  expect(session.room.timer!.deadline! - Date.now()).toBe(55_000);
  expect(next.store.disconnectSocket("old")).toBeNull();
  expect(next.store.getSession(room.code, guest.playerToken!).view).toMatchObject({ draft: { title: "" } });
  next.store.subscribePlayer(room.code, playerToken!, "new");
  expect(next.store.getSession(room.code, guest.playerToken!).room.hostConnected).toBe(true);
  await next.recovery.stop();
});

test("disconnections, failed writes and stale backups never roll back live rooms", async () => {
  const { store, cache, recovery } = await boot();
  const { room, playerToken } = store.createRoom("Host", 3);
  store.joinRoom(room.code, "Guest");
  store.startGame(room.code, playerToken!);
  await vi.advanceTimersByTimeAsync(0);
  const stale = new Map(cache.values);
  cache.disconnect();
  store.saveOwnList(room.code, playerToken!, list, false);
  cache.failWrites = true;
  await cache.connect();
  await vi.advanceTimersByTimeAsync(0);
  store.saveOwnList(room.code, playerToken!, list, true);
  await vi.advanceTimersByTimeAsync(0);
  expect(store.getSession(room.code, playerToken!).view).toMatchObject({ submitted: true });
  expect(cache.values).toEqual(stale);
  cache.disconnect();
  cache.failWrites = false;
  await cache.connect();
  await vi.advanceTimersByTimeAsync(0);
  const next = await boot(new TestCache(cache.values));
  expect(next.store.getSession(room.code, playerToken!).view).toMatchObject({ submitted: true, draft: list });
  await recovery.stop();
  await next.recovery.stop();
});

test("restart does not extend the empty room lifetime and connected rooms stay recoverable", async () => {
  const { store, cache, recovery } = await boot();
  const { room, playerToken } = store.createRoom("Host", 2);
  store.subscribePlayer(room.code, playerToken!, "one");
  await vi.advanceTimersByTimeAsync(EMPTY_ROOM_TTL + 1);
  const active = await boot(new TestCache(new Map(cache.values)));
  expect(active.store.getSession(room.code, playerToken!).room.phase).toBe("lobby");
  await active.recovery.stop();
  store.disconnectSocket("one");
  await vi.advanceTimersByTimeAsync(EMPTY_ROOM_TTL - 1);
  await recovery.stop();
  const next = await boot(new TestCache(cache.values));
  expect(next.store.getSession(room.code, playerToken!).room.phase).toBe("lobby");
  await vi.advanceTimersByTimeAsync(1);
  expect(() => next.store.getSession(room.code, playerToken!)).toThrow(/Room not found/);
  await next.recovery.stop();
});

test.each(["telephone", "chaos"] as const)("resumes a shuffled %s round with its original assignments", async mode => {
  const { store, cache, recovery } = await boot();
  const { room, playerToken } = store.createRoom("Host", 3, 1, undefined, mode);
  const tokens = [playerToken!, ...["Alex", "Blair"].map(name => store.joinRoom(room.code, name).playerToken!)];
  store.startGame(room.code, tokens[0]);
  const phase = room.round!.phaseId;
  for (const [i, token] of tokens.entries()) {
    store.submitConcepts(room.code, token, phase, list.options.map(item => item + i),
      mode === "telephone" ? `Prompt ${i}` : undefined);
  }
  if (mode === "telephone") store.saveTelephone(room.code, tokens[0], {
    phaseId: room.round!.phaseId, draft: { placements: [1, 2, null, 0, 3] }, submit: false
  });
  const before = tokens.map(token => store.getSession(room.code, token).view);
  await vi.advanceTimersByTimeAsync(0);
  const next = await boot(new TestCache(cache.values));
  expect(tokens.map(token => next.store.getSession(room.code, token).view)).toEqual(before);
  await recovery.stop();
  await next.recovery.stop();
});

test("resuming Answer Key preserves submitted times and excludes restart downtime from new guesses", async () => {
  const { store, cache, recovery } = await boot();
  const { room, playerToken } = store.createRoom("Host", 3, 0, { authoringSeconds: 0, secondsPerList: 60 }, "answerKey");
  const { code, hostPlayerId } = room;
  const first = store.joinRoom(code, "First").playerToken!;
  const last = store.joinRoom(code, "Last").playerToken!;
  store.subscribePlayer(code, playerToken!, "connection");
  store.setAnswerKeyRoles(code, playerToken!, { judgeId: hostPlayerId, creatorId: null });
  store.startGame(code, playerToken!);
  store.saveOwnList(code, playerToken!, list, true);
  const answer = { placements: list.placements, starRating: null };
  await vi.advanceTimersByTimeAsync(1000);
  store.savePeerAnswer(code, first, hostPlayerId, answer, true);
  await recovery.stop();
  await vi.advanceTimersByTimeAsync(4000);
  const next = await boot(new TestCache(cache.values));
  await vi.advanceTimersByTimeAsync(1000);
  expect(next.store.getSession(code, last).room.timer!.deadline! - Date.now()).toBe(58_000);
  next.store.savePeerAnswer(code, last, hostPlayerId, answer, true);
  expect(next.store.getSession(code, playerToken!).view).toMatchObject({
    kind: "answerKeyResults", standings: [{ elapsedMs: 1000 }, { elapsedMs: 2000 }]
  });
  await next.recovery.stop();
});

test("Title Fight restores the same anonymous ballots and locked votes after a restart", async () => {
  const { store, recovery, cache } = await boot();
  const { room, playerToken } = store.createRoom("Host", 3, 0, undefined, "titleFight");
  const { code, hostPlayerId } = room;
  const guests = ["Alex", "Sam"].map(name => store.joinRoom(code, name).playerToken!);
  store.setAnswerKeyRoles(code, playerToken!, { judgeId: hostPlayerId, creatorId: null });
  store.startGame(code, playerToken!);
  store.saveOwnList(code, playerToken!, list, true);
  for (const [i, token] of guests.entries()) {
    store.playTitleFight(code, token, { action: "bluff", title: `Idea ${i}`, phaseId: room.round!.phaseId });
  }
  const view = store.getSession(code, guests[0]).view;
  if (view.kind !== "titleFight") throw Error("Expected ballot");
  store.playTitleFight(code, guests[0], { action: "vote", phaseId: view.phaseId, choiceId: view.choices[0].id });
  const before = guests.map(token => store.getSession(code, token).view);
  await recovery.stop();
  const next = await boot(new TestCache(cache.values));
  expect(guests.map(token => next.store.getSession(code, token).view)).toEqual(before);
  await next.recovery.stop();
});
