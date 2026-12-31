import { env } from "./env.js";
import request from "supertest";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { createApp } from "./app.js";

vi.mock("./env.js", () => ({
  env: {
    openaiModel: "gpt-6-luna",
    hostGamePassword: "letmein",
    sessionSecret: "test-secret",
    port: 3001,
    nodeEnv: "test"
  }
}));

describe("app host authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("rejects room creation without host authorization", async () => {
    const { app } = createApp();
    const response = await request(app).post("/api/rooms").send({ username: "Host", maxPlayers: 4 });
    expect(response.status).toBe(401);
  });

  test("authorizes host and creates room with cookie", async () => {
    const { app } = createApp();
    const agent = request.agent(app);
    const authResponse = await agent.post("/api/host/authorize").send({ password: "letmein" });
    expect(authResponse.status).toBe(200);

    const createResponse = await agent.post("/api/rooms").send({ username: "Host", maxPlayers: 4 });
    expect(createResponse.status).toBe(201);
    expect(createResponse.body.roomCode).toHaveLength(4);
  });
});

test("supports Chaos Mode via the authenticated room API and rejects invalid modes", async () => {
  const { app } = createApp();
  const agent = request.agent(app);
  await agent.post("/api/host/authorize").send({ password: "letmein" }).expect(200);
  const room = { username: "Alex", maxPlayers: 4, gameMode: "chaos" };
  await agent.post("/api/rooms").send({ ...room, gameMode: "unknown" }).expect(400);
  const { body } = await agent.post("/api/rooms").send(room).expect(201);
  const url = `/api/rooms/${body.roomCode}`;
  const { body: guest } = await request(app).post(`${url}/join`).send({ username: "Guest" }).expect(201);
  const hostToken = body.playerToken;
  await request(app).post(`${url}/start`).set("x-player-token", hostToken).expect(200);
  const state = await request(app).get(`${url}/session`).set("x-player-token", hostToken).expect(200);
  expect(state.body.room.gameMode).toBe("chaos");
  expect(state.body.view.kind).toBe("concepts");
  expect(state.body.aiEnabled).toBe(false);
  const suggest = (data: object) => request(app).post(`${url}/suggestions`).set("x-player-token", hostToken).send(data);
  await suggest({ kind: "items", count: 5 }).expect(503);
  await suggest({ kind: "items", count: 5, title: "Pets" }).expect(403);
  const phaseId = state.body.view.phaseId;
  const submit = (token: string, concepts: string[]) =>
    request(app).post(`${url}/concepts`).set("x-player-token", token).send({ phaseId, concepts });
  await submit(hostToken, ["x".repeat(121)]).expect(400);
  const five = ["Tea", "Moon", "Honey", "Rain", "Peaches"];
  await submit(hostToken, five.slice(0, 4)).expect(400);
  await submit(hostToken, five).expect(200);
  await submit(guest.playerToken, []).expect(400);
  await submit(guest.playerToken, five).expect(200);
  const next = await request(app).get(`${url}/session`).set("x-player-token", hostToken).expect(200);
  expect(next.body.view.kind).toBe("authoring");
  expect(next.body.view.draft.options).toHaveLength(5);
  await suggest({ kind: "items", count: 5 }).expect(403);
  await suggest({ kind: "title", options: next.body.view.draft.options }).expect(503);
});

test("restricts generation to players and sends only selected guidance to OpenAI", async () => {
  const { app } = createApp();
  const host = request.agent(app);
  await host.post("/api/host/authorize").send({ password: "letmein" }).expect(200);
  const { body } = await host.post("/api/rooms").send({ username: "Alex", maxPlayers: 4 }).expect(201);
  const url = `/api/rooms/${body.roomCode}`;
  const suggest = (data: object) => request(app).post(`${url}/suggestions`).set("x-player-token", body.playerToken).send(data);
  const input = { kind: "items", count: 2, title: "Pets", prompt: "Only birds" };
  await request(app).post(`${url}/suggestions`).send(input).expect(401);
  await suggest(input).expect(403);
  await request(app).post(`${url}/join`).send({ username: "Sam" }).expect(201);
  await host.post(`${url}/start`).set("x-player-token", body.playerToken).expect(200);
  await suggest(input).expect(503);
  const mock = vi.fn().mockImplementation((_, init) => {
    const data = JSON.parse(JSON.parse(init.body).input);
    const suggestions = data.kind === "items" ? ["Finch", "Goose"] : ["Best pets"];
    return Response.json({ status: "completed", output: [
      { type: "message", content: [{ type: "output_text", text: JSON.stringify({ suggestions }) }] }
    ] });
  });
  vi.stubGlobal("fetch", mock);
  const original = env.openaiApiKey;
  env.openaiApiKey = "test-only";
  try {
    await suggest({ ...input, minWords: 4, maxWords: 3 }).expect(400);
    await suggest({ ...input, minWords: 1.5 }).expect(400);
    await suggest({ ...input, maxWords: 0 }).expect(400);
    await suggest({ ...input, count: 101 }).expect(400);
    const options = ["Duck", "Pig", "Cow", "Bat", "Rat"];
    await suggest({ kind: "title", options: options.slice(1) }).expect(400);
    expect(mock).not.toHaveBeenCalled();
    await suggest(input).expect(200, { suggestions: ["Finch", "Goose"] });
    await suggest({ kind: "title", options }).expect(200, { suggestions: ["Best pets"] });
    await suggest({ kind: "items", count: 2 }).expect(200);
    for (const [, init] of mock.mock.calls) {
      expect(JSON.parse(init.body)).toMatchObject({ model: "gpt-6-luna", reasoning: { effort: "high" } });
    }
    expect(mock.mock.calls.map(call => JSON.parse(JSON.parse(call[1].body).input))).toEqual([
      input, { kind: "title", options, prompt: "" }, { kind: "items", count: 2, prompt: "" }
    ]);
    await suggest({ ...input, minWords: 1, maxWords: 1 }).expect(200);
    await suggest({ ...input, maxWords: 1 }).expect(200);
    const beforeRetry = mock.mock.calls.length;
    await suggest({ ...input, minWords: 2 }).expect(502);
    expect(mock).toHaveBeenCalledTimes(beforeRetry + 2);
    mock.mockResolvedValueOnce(Response.json({ status: "incomplete" }));
    await suggest(input).expect(502);
  } finally {
    env.openaiApiKey = original;
    vi.unstubAllGlobals();
  }
});

test("restores private autosaves without broadcasting and publishes submissions and review edits", async () => {
  const { app, setRoomUpdateListener } = createApp();
  const host = request.agent(app);
  await host.post("/api/host/authorize").send({ password: "letmein" }).expect(200);
  const { body } = await host.post("/api/rooms").send({ username: "Alex", maxPlayers: 4, predictionsPerList: 0 }).expect(201);
  const url = `/api/rooms/${body.roomCode}`;
  const { body: guest } = await request(app).post(`${url}/join`).send({ username: "Sam" }).expect(201);
  const tokens = [body.playerToken, guest.playerToken];
  const read = async (token: string) => (await request(app).get(`${url}/session`).set("x-player-token", token).expect(200)).body.view;
  await host.post(`${url}/start`).set("x-player-token", tokens[0]).expect(200);
  const notify = vi.fn();
  setRoomUpdateListener(notify);
  const invalid = await request(app).post(`${url}/my-list/submit`).set("x-player-token", tokens[0])
    .send({ title: " ", tiers: ["High", "high"], options: [], placements: [] }).expect(400);
  expect(invalid.body.error).toContain("Tier list title is required.");
  expect(invalid.body.error).toContain("at least 5 options");
  expect(invalid.body.error).toContain("Tier names must be unique.");
  const list = { title: "Fruit", tiers: ["S", "A", "B", "C", "D", "F"], options: ["Pear", "Peach", "Apple", "Fig", "Lime"], placements: [0, 1, 2, 3, 5] };
  await request(app).put(`${url}/my-list`).set("x-player-token", tokens[0]).send(list).expect(200, { ok: true });
  expect(await read(tokens[0])).toMatchObject({ draft: list, readyCount: 0 });
  expect((await read(tokens[1])).draft.title).toBe("");
  expect(notify).not.toHaveBeenCalled();

  for (const token of tokens) {
    await request(app).post(`${url}/my-list/submit`).set("x-player-token", token).send(list).expect(200);
    expect(notify).toHaveBeenLastCalledWith(body.roomCode, "tierlist:submitted");
  }
  const answer = { placements: [1, 0, 3, 2, 5], starRating: 4 };
  for (const token of tokens) {
    const { currentList } = await read(token);
    const path = `${url}/peer-answers/${currentList.authorId}`;
    notify.mockClear();
    await request(app).put(path).set("x-player-token", token).send(answer).expect(200, { ok: true });
    expect(await read(token)).toMatchObject({ answer, completedCount: 0 });
    expect(notify).not.toHaveBeenCalled();
    await request(app).post(`${path}/submit`).set("x-player-token", token).send(answer).expect(200);
    expect(notify).toHaveBeenCalledWith(body.roomCode, "peer:submitted");
  }
  const { reviewId } = await read(tokens[0]);
  await request(app).put(`${url}/review/current-answer`).set("x-player-token", tokens[0])
    .send({ ...answer, reviewId }).expect(200);
  expect(notify).toHaveBeenLastCalledWith(body.roomCode, "review:updated");
});

test("Telephone keeps the original title private until the host reveals it for the current list", async () => {
  const { app, store, setRoomUpdateListener } = createApp();
  const notify = vi.fn();
  setRoomUpdateListener(notify);
  const { room, playerToken } = store.createRoom("Alex", 3, 0, undefined, "telephone");
  const { code } = room;
  const tokens = [playerToken!, ...["Bo", "Cam"].map(name => store.joinRoom(code, name).playerToken!)];
  const url = `/api/rooms/${code}`;
  const send = (i: number, path: string, body: object) =>
    request(app).post(`${url}/${path}`).set("x-player-token", tokens[i]).send(body);
  const read = async (i: number) =>
    (await request(app).get(`${url}/session`).set("x-player-token", tokens[i]).expect(200)).body.view;

  store.startGame(code, tokens[0]);
  const items = { phaseId: room.round!.phaseId, concepts: ["Tent", "Soup", "Boat", "Radio", "Socks"] };
  await send(0, "concepts", items).expect(400);
  for (const i of tokens.keys()) {
    await send(i, "concepts", { ...items, temporaryTitle: `Original by ${room.players[i].username}` }).expect(200);
  }
  for (const i of tokens.keys()) {
    const turn = await read(i);
    expect(turn.title).toMatch(/^Original by /);
    await send(i, "telephone", { phaseId: turn.phaseId, submit: true, draft: { placements: [0, 1, 2, 3, 4] } }).expect(200);
  }
  for (const i of tokens.keys()) {
    const turn = await read(i);
    expect(JSON.stringify(turn)).not.toContain("Original by");
    await send(i, "telephone", { phaseId: turn.phaseId, submit: true, draft: { title: "The punchline" } }).expect(200);
  }
  const hidden = await read(0);
  await send(0, "review/advance", { reviewId: hidden.reviewId }).expect(200);
  const final = await read(0);
  expect(final).toMatchObject({ title: "The punchline", originalTitle: null });
  const reveal = (i: number) => send(i, "telephone/reveal-original", { reviewId: final.reviewId });
  await reveal(1).expect(403);
  await reveal(0).expect(200);
  expect(notify).toHaveBeenLastCalledWith(code, "review:updated");
  await reveal(0).expect(409);
  const both = await read(2);
  expect(both).toMatchObject({ reviewIndex: 0, title: final.title, originalTitle: `Original by ${final.itemWriter}` });
  await send(0, "review/advance", { reviewId: both.reviewId }).expect(200);
  expect(await read(1)).toMatchObject({ reviewIndex: 1, title: null });
});

test("Quick Classic limits host picks and AI suggestions to the correct players", async () => {
  const { app, setRoomUpdateListener } = createApp();
  const notify = vi.fn();
  setRoomUpdateListener(notify);
  const host = request.agent(app);
  await host.post("/api/host/authorize").send({ password: "letmein" }).expect(200);
  const settings = { username: "Host", maxPlayers: 3, gameMode: "quickClassic" };
  await host.post("/api/rooms").send({ ...settings, maxLists: 0 }).expect(400);
  const { body } = await host.post("/api/rooms").send({ ...settings, maxLists: 2 }).expect(201);
  const url = `/api/rooms/${body.roomCode}`;
  const { body: guest } = await request(app).post(`${url}/join`).send({ username: "Guest" }).expect(201);
  await request(app).post(`${url}/join`).send({ username: "Third" }).expect(201);
  const { body: lobby } = await request(app).get(`${url}/session`).set("x-player-token", body.playerToken).expect(200);
  expect(lobby.room.maxLists).toBe(2);
  const creatorIds = [lobby.players[1].id, lobby.players[2].id];
  const pick = (token: string) => request(app).put(`${url}/quick-classic/creators`)
    .set("x-player-token", token).send({ creatorIds });
  await pick(guest.playerToken).expect(403);
  await pick(body.playerToken).expect(200);
  expect(notify).toHaveBeenLastCalledWith(body.roomCode, "quickClassic:creators");
  await host.post(`${url}/start`).set("x-player-token", body.playerToken).expect(200);
  for (const data of [{ kind: "items", count: 3 }, { kind: "title" }]) {
    const suggest = (token: string) => request(app).post(`${url}/suggestions`).set("x-player-token", token).send(data);
    await suggest(body.playerToken).expect(403);
    await suggest(guest.playerToken).expect(503); // Only authorized creators reach the missing-key check.
  }
});

test("Answer Key grants item and title suggestions only to the current creator", async () => {
  const { app } = createApp();
  const host = request.agent(app);
  await host.post("/api/host/authorize").send({ password: "letmein" }).expect(200);
  const { body } = await host.post("/api/rooms").send({
    username: "Host", maxPlayers: 3, gameMode: "answerKey"
  }).expect(201);
  const url = `/api/rooms/${body.roomCode}`;
  const { body: guest } = await request(app).post(`${url}/join`).send({ username: "Guest" }).expect(201);
  const { body: lobby } = await request(app).get(`${url}/session`).set("x-player-token", body.playerToken).expect(200);
  const roles = { judgeId: lobby.players[0].id, creatorId: lobby.players[1].id };
  const assign = (token: string) => request(app).put(`${url}/answer-key/roles`).set("x-player-token", token).send(roles);
  await host.put(`${url}/answer-key/roles`).set("x-player-token", body.playerToken)
    .send({ judgeId: "random", creatorId: "random" }).expect(200);
  await assign(guest.playerToken).expect(403);
  await assign(body.playerToken).expect(200);
  await host.post(`${url}/start`).set("x-player-token", body.playerToken).expect(200);
  const suggest = (token: string, data: object) =>
    request(app).post(`${url}/suggestions`).set("x-player-token", token).send(data);
  for (const data of [{ kind: "items", count: 3 }, { kind: "title" }]) {
    await suggest(body.playerToken, data).expect(403);
    // This test server has no API key. Authorized requests reach the configuration check.
    await suggest(guest.playerToken, data).expect(503);
  }
  await request(app).post(`${url}/my-list/submit`).set("x-player-token", guest.playerToken).send({
    title: "Breakfast", tiers: ["Yes", "No"], options: ["Toast", "Eggs", "Oats", "Waffles", "Bagels"], placements: Array(5).fill(null)
  }).expect(200);
  await suggest(body.playerToken, { kind: "title" }).expect(403);
  await suggest(guest.playerToken, { kind: "items", count: 3 }).expect(403);
});

test("lobby settings require the host, validate the whole update, and broadcast only successful changes", async () => {
  const { app, setRoomUpdateListener } = createApp();
  const agent = request.agent(app);
  await agent.post("/api/host/authorize").send({ password: "letmein" }).expect(200);
  const { body } = await agent.post("/api/rooms").send({ username: "Alex", maxPlayers: 4 }).expect(201);
  const url = `/api/rooms/${body.roomCode}`;
  const { body: guest } = await request(app).post(`${url}/join`).send({ username: "Sam" }).expect(201);
  const change = (token: string, settings: object) => request(app).put(`${url}/settings`)
    .set("x-player-token", token).send(settings);
  const settings = { gameMode: "chaos", maxPlayers: 5, predictionsPerList: 3, authoringSeconds: 60, secondsPerList: 30 };
  const notify = vi.fn();
  setRoomUpdateListener(notify);
  await change(guest.playerToken, settings).expect(403);
  await change(body.playerToken, { gameMode: "classic" }).expect(400);
  for (const invalid of [{ gameMode: "other" }, { maxPlayers: 21 }, { predictionsPerList: 6 },
    { authoringSeconds: -1 }, { secondsPerList: 3601 }, { maxPlayers: 2, gameMode: "telephone" }]) {
    await change(body.playerToken, { ...settings, ...invalid }).expect(400);
  }
  expect(notify).not.toHaveBeenCalled();
  await change(body.playerToken, { ...settings, hostPlayerId: "other", phase: "review" }).expect(200);
  expect(notify).toHaveBeenCalledExactlyOnceWith(body.roomCode, "room:settings");
  const response = await request(app).get(`${url}/session`).set("x-player-token", guest.playerToken).expect(200);
  expect(response.body.room).toMatchObject({ ...settings, code: body.roomCode, phase: "lobby" });
  await agent.post(`${url}/start`).set("x-player-token", body.playerToken).expect(200);
  await change(body.playerToken, { ...settings, gameMode: "classic" }).expect(409);
});
