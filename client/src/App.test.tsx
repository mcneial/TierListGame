import { act, fireEvent, render, screen } from "@testing-library/react";
import { App } from "./App";

import { loadStoredSession, saveStoredSession } from "./storage";
import { createDefaultDraft } from "./draftUtils";

const socketOn = vi.hoisted(() => vi.fn());
vi.mock("socket.io-client", () => ({
  io: () => ({ on: socketOn, disconnect: vi.fn() })
}));

afterEach(() => {
  socketOn.mockClear();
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

test("lets players paste concepts and shows the locked draw after everyone is ready", async () => {
  saveStoredSession(session);
  const room = { ...snapshot.room, gameMode: "chaos", phase: "concepts" };
  const view = {
    kind: "concepts", phaseId: "round", ready: false,
    readyCount: 1, poolSize: 6, concepts: []
  };
  const draft = {
    ...createDefaultDraft(),
    tiers: ["S", "A", "B", "C", "D"],
    options: ["Pear", "A goose", "Moon", "Soup", "A tiny wizard"],
    placements: [null, null, null, null, null]
  };
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ ...snapshot, room, view }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ...snapshot, room: { ...room, phase: "authoring" }, view: { ...snapshot.view, draft } }));
  vi.stubGlobal("fetch", request);
  render(<App />);
  const input = await screen.findByRole("textbox", { name: /One idea per line/ });
  const ready = screen.getByRole("button", { name: /Submit ideas/ });
  expect(ready).toBeDisabled();
  fireEvent.change(input, { target: { value: "A goose\nA   GOOSE\nPear\nMoon\nSoup" } });
  expect(ready).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent("Add 1 more distinct idea");
  fireEvent.change(input, { target: { value: "  A goose  \n\nA tiny wizard\nPear\nMoon\nSoup" } });
  expect(ready).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: /Submit ideas/ }));
  expect(await screen.findByText("A goose", { selector: "li" })).toBeInTheDocument();
  expect(screen.getAllByRole("listitem")).toHaveLength(draft.options.length);
  expect(screen.getByLabelText("Tier list title")).toBeEnabled();
  expect(screen.queryByText("Add option")).not.toBeInTheDocument();
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ phaseId: "round", concepts: ["A goose", "A tiny wizard", "Pear", "Moon", "Soup"] });
  expect(request.mock.calls[1][0]).toBe(`/api/rooms/${session.roomCode}/concepts`);
});

test("previews guided items before filling blanks and unlocks title guidance at five items", async () => {
  saveStoredSession(session);
  const draft = { ...createDefaultDraft(), title: "Pets", options: ["Dog", "", "Cat", "Rat", "", ""], placements: [1, null, 2, null, null, null] };
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ ...snapshot, aiEnabled: true, view: { ...snapshot.view, draft } }))
    .mockResolvedValueOnce(Response.json({ suggestions: ["Goose", "Finch"] }))
    .mockResolvedValueOnce(Response.json({ suggestions: ["Best travel buddies"] }));
  vi.stubGlobal("fetch", request);
  render(<App />);
  fireEvent.click(await screen.findByText("Generate a title with AI"));
  expect(screen.getByRole("checkbox", { name: /at least 5/ })).toBeDisabled();
  fireEvent.click(screen.getByText("Generate items with AI"));
  fireEvent.change(screen.getByLabelText("Number of items"), { target: { value: "2" } });
  fireEvent.change(screen.getByLabelText("Min words per item"), { target: { value: "2" } });
  fireEvent.change(screen.getByLabelText("Max words per item"), { target: { value: "1" } });
  expect(screen.getAllByText("Generate")[1]).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Min words per item"), { target: { value: "1" } });
  fireEvent.click(screen.getByLabelText("Use my list title"));
  fireEvent.click(screen.getAllByText("Generate")[1]);
  const preview = await screen.findByDisplayValue("Goose Finch");
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ kind: "items", count: 2, minWords: 1, maxWords: 1, title: "Pets", prompt: "" });
  expect(screen.getByLabelText("Option 2")).toHaveValue("");
  fireEvent.change(preview, { target: { value: "Duck\nFinch" } });
  fireEvent.click(screen.getByText("Add items"));
  expect(screen.getByLabelText("Option 2")).toHaveValue("Duck");
  expect(screen.getByLabelText("Option 3")).toHaveValue("Cat");
  fireEvent.click(screen.getByLabelText("Use my 5 items"));
  fireEvent.click(screen.getAllByText("Generate")[0]);
  fireEvent.click(await screen.findByText("Use title"));
  expect(screen.getByLabelText("Tier list title")).toHaveValue("Best travel buddies");
  expect(JSON.parse(request.mock.calls[2][1].body).options).toEqual(["Dog", "Duck", "Cat", "Rat", "Finch"]);
});

test("coalesces room updates and ignores a session read that predates a private save", async () => {
  saveStoredSession(session);
  let finishRead!: (response: Response) => void;
  const staleRead = new Promise<Response>(resolve => { finishRead = resolve; });
  let finishLatest!: (response: Response) => void;
  const latestRead = new Promise<Response>(resolve => { finishLatest = resolve; });
  const draft = { ...snapshot.view.draft, title: "New title" };
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json(snapshot))
    .mockReturnValueOnce(staleRead)
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockReturnValueOnce(latestRead);
  vi.stubGlobal("fetch", request);
  render(<App />);
  const title = await screen.findByLabelText("Tier list title");
  const update = socketOn.mock.calls.find(([event]) => event === "room:state")![1];
  vi.useFakeTimers();
  fireEvent.change(title, { target: { value: "New title" } });
  for (let i = 0; i < 10; i++) update();
  expect(request).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(600));
  expect(request.mock.calls[2][1].method).toBe("PUT");
  await act(async () => { finishRead(Response.json(snapshot)); });
  expect(request).toHaveBeenCalledTimes(4);
  expect(title).toHaveValue("New title");
  await act(async () => {
    finishLatest(Response.json({ ...snapshot, view: { ...snapshot.view, draft, readyCount: 1 } }));
  });
  expect(screen.getByText(/1.*2.*submitted/)).toBeInTheDocument();
});

test("Telephone shows a locked board, credits all three players and reveals the title on the host’s cue", async () => {
  saveStoredSession(session);
  const room = { ...snapshot.room, phase: "titling", gameMode: "telephone", canAdvanceReview: false };
  const board = { tiers: ["S", "A", "B", "C", "D", "F"], options: ["Soap", "Fog", "Clock", "Pies", "Dogs"], placements: [0, 1, 2, 3, 4] };
  const turn = { ...board, kind: "titling", phaseId: "turn", title: "", ready: false, readyCount: 0 };
  const review = {
    ...board, kind: "telephoneReview", reviewIndex: 0, totalReviews: 3, reviewId: "hidden",
    itemWriter: "Alex", ranker: "Maya", titleWriter: "Host", title: null
  };
  const reviewRoom = { ...room, phase: "review", canAdvanceReview: true };
  const title = "Things I would take to the moon";
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ ...snapshot, room, view: turn }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ...snapshot, room: reviewRoom, view: review }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ...snapshot, room: reviewRoom, view: { ...review, reviewId: "shown", title } }));
  vi.stubGlobal("fetch", request);
  render(<App />);
  const input = await screen.findByLabelText("Tier list title");
  expect(screen.getByText("1. Soap")).toBeInTheDocument();
  expect(screen.queryByText("All options")).not.toBeInTheDocument();
  expect(screen.getByText("Submit title")).toBeDisabled();
  fireEvent.change(input, { target: { value: title } });
  fireEvent.click(screen.getByText("Submit title"));
  const reveal = await screen.findByRole("button", { name: "Reveal title" });
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ phaseId: "turn", draft: { title }, submit: true });
  expect(screen.queryByText(title)).not.toBeInTheDocument();
  expect(screen.getByText("Items by").nextElementSibling).toHaveTextContent("Alex");
  expect(screen.getByText("Ranked by").nextElementSibling).toHaveTextContent("Maya");
  expect(screen.getByText("Title by").nextElementSibling).toHaveTextContent("Host");
  fireEvent.click(reveal);
  expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
  expect(JSON.parse(request.mock.calls[3][1].body)).toEqual({ reviewId: "hidden" });
  expect(screen.getByText("Next Tier List")).toBeEnabled();
});

test("Answer Key compares submitted guesses and only shows the two mode awards", async () => {
  saveStoredSession(session);
  const players = [
    { id: "host", username: "Host", isHost: true, connected: true },
    { id: "judge", username: "Maya", connected: true },
    { id: "creator", username: "Alex", connected: true }
  ];
  const room = {
    ...snapshot.room, gameMode: "answerKey", phase: "review", canAdvanceReview: true,
    answerKey: { judgeId: "judge", creatorId: "creator" }
  };
  const view = {
    kind: "answerKeyResults", title: "Snacks", tiers: ["Best", "Worst"], options: ["Chips", "Pears"], key: [0, 1],
    standings: [
      { playerId: "creator", username: "Alex", elapsedMs: 1240, score: 100, exact: 2, placements: [0, 1], points: [100, 100] },
      { playerId: "host", username: "Host", elapsedMs: 1000, score: 50, exact: 1, placements: [0, 0], points: [100, 0] }
    ]
  };
  const data = { ...snapshot, room, players, view };
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json(data))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ...data, room: { ...room, phase: "awards" } }));
  vi.stubGlobal("fetch", request);
  render(<App />);
  const select = await screen.findByRole("combobox", { name: "Compare guesses" });
  expect(select).toHaveValue("host");
  expect(screen.getByText("1/2 exact")).toBeInTheDocument();
  fireEvent.change(select, { target: { value: "creator" } });
  expect(screen.getByText("2/2 exact")).toBeInTheDocument();
  expect(screen.queryByRole("radiogroup", { name: "Star rating" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByText("Show awards"));
  expect((await screen.findByText("Closest to the judge")).nextElementSibling).toHaveTextContent("Alex");
  expect(screen.getByText("Farthest off").nextElementSibling).toHaveTextContent("Host");
  expect(screen.getAllByRole("article", { name: /.+/ })).toHaveLength(2);
  expect(screen.getByText("Return to Lobby")).toBeEnabled();
});

test("Answer Key keeps a random judge selected when the host also randomizes the creator", async () => {
  saveStoredSession(session);
  const players = [
    { id: "host", username: "Host", isHost: true, connected: true },
    { id: "guest", username: "Guest", connected: true }
  ];
  const state = (creatorId: string | null) => Response.json({
    ...snapshot, players, view: { kind: "lobby" },
    room: { ...snapshot.room, phase: "lobby", gameMode: "answerKey", canStart: true,
      answerKey: { judgeId: "random", creatorId } }
  });
  const request = vi.fn()
    .mockResolvedValueOnce(state(null))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(state("random"));
  vi.stubGlobal("fetch", request);
  render(<App />);
  expect(await screen.findByRole("combobox", { name: "Judge" })).toHaveValue("random");
  const creator = screen.getByRole("combobox", { name: "List creator" });
  expect(creator).toHaveDisplayValue("Same as judge");
  fireEvent.change(creator, { target: { value: "random" } });
  expect(await screen.findByText(/different people/)).toBeInTheDocument();
  expect(creator).toHaveDisplayValue("Random");
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ judgeId: "random", creatorId: "random" });
});

test("the lobby keeps host edits during a join and blocks saving fewer seats than players", async () => {
  saveStoredSession(session);
  const players = ["Host", "Sam", "Lee"].map((username, i) => ({
    id: i === 0 ? "host" : username, username, isHost: !i, connected: true
  }));
  const original = { gameMode: "classic", maxPlayers: 4, authoringSeconds: 0, secondsPerList: 0, predictionsPerList: 1 };
  const changed = { ...original, gameMode: "chaos", maxPlayers: 5, authoringSeconds: 60 };
  const lobby = (count: number, settings = original) => Response.json({
    ...snapshot, view: { kind: "lobby" }, players: players.slice(0, count),
    room: { ...snapshot.room, ...settings, phase: "lobby", canStart: true }
  });
  const request = vi.fn()
    .mockResolvedValueOnce(lobby(2))
    .mockResolvedValueOnce(lobby(3))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(lobby(3, changed));
  vi.stubGlobal("fetch", request);
  render(<App />);
  fireEvent.click(await screen.findByText("Edit settings"));
  fireEvent.change(screen.getByLabelText("Maximum players"), { target: { value: "2" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Game mode" }), { target: { value: "chaos" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Creation timer" }), { target: { value: "60" } });
  expect(screen.getByText("Save settings")).toBeEnabled();
  const update = socketOn.mock.calls.find(([event]) => event === "room:state")![1];
  await act(async () => { update(); });
  expect(await screen.findByText("Lee")).toBeInTheDocument();
  expect(screen.getByText("Save settings")).toBeDisabled();
  expect(screen.queryByText("Start Game")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Maximum players"), { target: { value: "5" } });
  fireEvent.click(screen.getByText("Save settings"));
  expect(await screen.findByText("Chaos Mode", { selector: "h3" })).toBeInTheDocument();
  expect(screen.getByText("Start Game")).toBeEnabled();
  expect(request.mock.calls[2][0]).toBe("/api/rooms/ABCD/settings");
  expect(JSON.parse(request.mock.calls[2][1].body)).toEqual(changed);
});

test("lobby guests see the current settings without host controls", async () => {
  saveStoredSession(session);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({
    ...snapshot, currentPlayer: { id: "guest", username: "Sam", isHost: false }, view: { kind: "lobby" },
    room: { ...snapshot.room, phase: "lobby", gameMode: "classic", authoringSeconds: 90, secondsPerList: 45, predictionsPerList: 2 }
  })));
  render(<App />);
  expect(await screen.findByText("Classic")).toBeInTheDocument();
  expect(screen.getByText(/Answer timer per list · 45 sec/)).toBeInTheDocument();
  expect(screen.queryByText("Edit settings")).not.toBeInTheDocument();
  expect(screen.queryByText("Start Game")).not.toBeInTheDocument();
});
