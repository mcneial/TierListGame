import request from "supertest";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { createApp } from "./app.js";

vi.mock("./env.js", () => ({
  env: {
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
  const phaseId = state.body.view.phaseId;
  const submit = (token: string, concepts: string[]) =>
    request(app).post(`${url}/concepts`).set("x-player-token", token).send({ phaseId, concepts });
  await submit(hostToken, ["x".repeat(121)]).expect(400);
  await submit(hostToken, ["Tea", "Moon", "Honey"]).expect(200);
  await submit(guest.playerToken, ["Rain", "Peaches"]).expect(200);
  const next = await request(app).get(`${url}/session`).set("x-player-token", hostToken).expect(200);
  expect(next.body.view.kind).toBe("authoring");
  expect(next.body.view.draft.options).toHaveLength(5);
});
