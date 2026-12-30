import { act, fireEvent, render, screen } from "@testing-library/react";
import { App } from "./App";

import { loadStoredSession, saveStoredSession } from "./storage";
import { createDefaultDraft } from "./draftUtils";

vi.mock("socket.io-client", () => ({
  io: () => ({ on: vi.fn(), disconnect: vi.fn() })
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const session = { roomCode: "ABCD", playerToken: "token" };
const snapshot = {
  room: { code: "ABCD", phase: "authoring", hostConnected: true, maxPlayers: 4 },
  currentPlayer: { id: "host", username: "Host", isHost: true },
  players: [],
  view: { kind: "authoring", submitted: false, readyCount: 0, totalCount: 2, draft: createDefaultDraft() }
};

test("keeps the session after a network failure and retries with the saved token", async () => {
  saveStoredSession(session);
  const request = vi.fn().mockRejectedValueOnce(new TypeError("Offline")).mockResolvedValueOnce(Response.json(snapshot));
  vi.stubGlobal("fetch", request);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  expect(await screen.findByLabelText("Tier list title")).toBeInTheDocument();
  expect(loadStoredSession()).toEqual(session);
  expect(request.mock.calls[1][1].headers["x-player-token"]).toBe(session.playerToken);
});

test("only autosaves local edits and keeps edits made during a save", async () => {
  saveStoredSession(session);
  let finishSave!: (response: Response) => void;
  const firstSave = new Promise<Response>((resolve) => { finishSave = resolve; });
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json(snapshot))
    .mockReturnValueOnce(firstSave)
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", request);
  render(<App />);
  const title = await screen.findByLabelText("Tier list title");
  vi.useFakeTimers();
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.change(title, { target: { value: "First" } });
  await act(() => vi.advanceTimersByTimeAsync(600));
  expect(request).toHaveBeenCalledTimes(2);
  fireEvent.change(title, { target: { value: "Second" } });
  finishSave(Response.json({ ok: true }));
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(request).toHaveBeenCalledTimes(3);
  expect(JSON.parse(request.mock.calls[2][1].body).title).toBe("Second");
});

describe("App landing flow", () => {
  test("moves to the host password step", async () => {
    window.localStorage.clear();
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "Host Game" }));

    expect(await screen.findByLabelText("Password")).toBeInTheDocument();
  });
});

test("sends only the current prediction and shows the waiting state", async () => {
  saveStoredSession(session);
  const prompt = {
    id: "current", title: "Fruit", author: "Alex", target: "Sam",
    item: "Apple", tiers: ["Top", "Middle", "Bottom"]
  };
  const view = { kind: "predictions", completed: 0, total: 1, ready: 0, prompt };
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ ...snapshot, view }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ...snapshot, view: { ...view, completed: 1, ready: 1, prompt: null } }));
  vi.stubGlobal("fetch", request);
  render(<App />);
  expect(await screen.findByRole("heading", { name: /Sam.*Apple/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Middle" }));
  expect(await screen.findByText(/Review starts/)).toBeInTheDocument();
  expect(request.mock.calls[1][0]).toBe(`/api/rooms/${session.roomCode}/predictions`);
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ promptId: "current", tier: 1 });
});

test("keeps an expired list editable without showing guests host controls", async () => {
  saveStoredSession(session);
  const timer = {
    id: "phase",
    serverNow: 10_000,
    deadline: 10_000,
    active: [{ username: "Guest", deadline: 10_000 }]
  };
  const data = {
    ...snapshot,
    room: { ...snapshot.room, timer },
    currentPlayer: { ...snapshot.currentPlayer, isHost: false }
  };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(data)));
  render(<App />);
  expect(await screen.findByRole("timer")).toHaveTextContent("0:00");
  expect(screen.getByRole("status")).toHaveTextContent(/keep editing/);
  expect(screen.queryByRole("button", { name: "End phase" })).toBeNull();
  expect(screen.getByLabelText("Tier list title")).toBeEnabled();
});
