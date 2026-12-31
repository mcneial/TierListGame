import { act, fireEvent, render, screen, within } from "@testing-library/react";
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

test("retains and retries an edit made while reconnecting to the same room", async () => {
  saveStoredSession(session);
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json(snapshot))
    .mockResolvedValueOnce(Response.json(snapshot))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", request);
  render(<App />);
  const title = await screen.findByLabelText("Tier list title");
  vi.useFakeTimers();
  const emit = (name: string) => socketOn.mock.calls.find(([event]) => event === name)![1]();
  act(() => emit("disconnect"));
  expect(screen.getByText(/Reconnecting to your room/)).toBeVisible();
  fireEvent.change(title, { target: { value: "Still here" } });
  await act(() => vi.advanceTimersByTimeAsync(700));
  expect(request).toHaveBeenCalledTimes(1);
  await act(async () => emit("room:state"));
  expect(screen.queryByText(/Reconnecting to your room/)).not.toBeInTheDocument();
  expect(title).toHaveValue("Still here");
  await act(() => vi.advanceTimersByTimeAsync(700));
  expect(JSON.parse(request.mock.calls[2][1].body).title).toBe("Still here");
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

test("starts with five option fields and lets the author add a sixth", async () => {
  saveStoredSession(session);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(snapshot)));
  render(<App />);
  const add = await screen.findByRole("button", { name: "Add option" });
  expect(screen.getAllByLabelText(/^Option \d+$/)).toHaveLength(5);
  expect(screen.getAllByLabelText(/^Tier \d+$/)).toHaveLength(6);
  fireEvent.click(add);
  expect(screen.getByLabelText("Option 6")).toHaveValue("");
});

test("only named options can be ranked and clearing an option removes its selection and saved rank", async () => {
  saveStoredSession(session);
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json(snapshot))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", request);
  render(<App />);
  const second = await screen.findByLabelText("Option 2");
  vi.useFakeTimers();
  expect(screen.getByText("Enter options above to start ranking.")).toBeVisible();
  expect(screen.queryByText(/Untitled option/)).not.toBeInTheDocument();
  fireEvent.change(second, { target: { value: "Tea" } });
  fireEvent.change(screen.getByLabelText("Option 4"), { target: { value: "Coffee" } });
  expect(screen.getByText("0 of 2 ranked")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /2\. Tea Unranked/ }));
  fireEvent.click(screen.getAllByRole("button", { name: "A" })[0]);
  fireEvent.click(screen.getByRole("button", { name: "2. Tea" }));
  fireEvent.change(second, { target: { value: "   " } });
  expect(screen.queryByText("Close")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "A" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: /2\./ })).not.toBeInTheDocument();
  expect(screen.getByText("0 of 1 ranked")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /4\. Coffee Unranked/ }));
  fireEvent.click(screen.getAllByRole("button", { name: "F" })[0]);
  fireEvent.change(second, { target: { value: "Tea" } });
  expect(screen.getByRole("button", { name: /2\. Tea Unranked/ })).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(600));
  expect(JSON.parse(request.mock.calls[1][1].body).placements).toEqual([null, null, null, 5, null]);
});

test("submit lists the missing fields and updates the feedback as each problem is fixed", async () => {
  saveStoredSession(session);
  const request = vi.fn().mockResolvedValueOnce(Response.json(snapshot));
  vi.stubGlobal("fetch", request);
  render(<App />);
  const submit = await screen.findByRole("button", { name: "Submit Tier List" });
  vi.useFakeTimers();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  fireEvent.click(submit);
  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent("Enter a title");
  expect(alert).toHaveTextContent("Enter at least 5 options. You have 0.");
  fireEvent.change(screen.getByLabelText("Tier list title"), { target: { value: "Fruit" } });
  fireEvent.change(screen.getByLabelText("Tier 2"), { target: { value: " s " } });
  fireEvent.change(screen.getByLabelText("Option 1"), { target: { value: " Pear " } });
  expect(alert).not.toHaveTextContent("Enter a title");
  expect(alert).toHaveTextContent("Give each tier a different name.");
  expect(alert).toHaveTextContent("You have 1.");
  expect(alert).toHaveTextContent("Place 1 more option");
  fireEvent.change(screen.getByLabelText("Tier 2"), { target: { value: "A" } });
  fireEvent.click(screen.getByRole("button", { name: /Pear Unranked/ }));
  fireEvent.click(screen.getAllByRole("button", { name: "S" })[0]);
  expect(within(alert).getAllByRole("listitem")).toHaveLength(1);
  expect(request).toHaveBeenCalledTimes(1);
});

test("removes the sixth option, keeps six tiers and stops at five options", async () => {
  saveStoredSession(session);
  const draft = {
    ...createDefaultDraft(), title: "Fruit", options: ["Apple", "Pear", "Plum", "Lime", "Fig", "Peach"],
    placements: [0, 1, 2, 3, 5, 4]
  };
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ ...snapshot, view: { ...snapshot.view, draft } }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", request);
  render(<App />);
  const option = await screen.findByLabelText("Option 6");
  vi.useFakeTimers();
  fireEvent.click(within(option.parentElement!).getByRole("button", { name: "Remove" }));
  expect(screen.queryByLabelText("Option 6")).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "All 5 ranked" })).toBeVisible();
  expect(within(screen.getByLabelText("Option 5").parentElement!).getByRole("button", { name: "Remove" })).toBeDisabled();
  await act(() => vi.advanceTimersByTimeAsync(600));
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({
    title: draft.title, tiers: draft.tiers, options: draft.options.slice(0, 5), placements: [0, 1, 2, 3, 5]
  });
});

describe("App landing flow", () => {
  test("moves to the host password step", async () => {
    window.localStorage.clear();
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "Host Game" }));

    expect(await screen.findByLabelText("Password")).toBeInTheDocument();
  });
});

test("includes the list title in the prediction question and sends only the current guess", async () => {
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
  expect(await screen.findByRole("heading", {
    name: "Where did Sam rank “Apple” on the “Fruit” tier list?"
  })).toBeVisible();
  expect(screen.getByText("List by Alex")).toBeVisible();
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

test("offers AI generation without guidance for a blank title and fewer than five filled options", async () => {
  saveStoredSession(session);
  const draft = { ...createDefaultDraft(), title: "  ", options: ["Dog", "Cat", "Rat", "Goose", "  "] };
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ ...snapshot, aiEnabled: true, view: { ...snapshot.view, draft } }))
    .mockResolvedValueOnce(Response.json({ suggestions: ["Travel buddies"] }))
    .mockResolvedValueOnce(Response.json({ suggestions: ["Duck"] }));
  vi.stubGlobal("fetch", request);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Create a title for me" }));
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  expect(await screen.findByDisplayValue("Travel buddies")).toBeVisible();
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ kind: "title", prompt: "" });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  fireEvent.click(screen.getByRole("button", { name: "Create options for me" }));
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(screen.getByText("Default if unset is 1-4 words")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  expect(await screen.findByDisplayValue("Duck")).toBeVisible();
  expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({ kind: "items", prompt: "", count: 5 });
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
  const titleButton = await screen.findByRole("button", { name: "Create a title for me" });
  const optionsButton = screen.getByRole("button", { name: "Create options for me" });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  fireEvent.click(titleButton);
  expect(screen.getByRole("dialog", { name: "Create a title for me" })).toBeVisible();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(optionsButton);
  expect(screen.getByRole("dialog", { name: "Create options for me" })).toBeVisible();
  fireEvent.change(screen.getByLabelText("Number of items"), { target: { value: "2" } });
  fireEvent.change(screen.getByLabelText("Min words per item"), { target: { value: "2" } });
  fireEvent.change(screen.getByLabelText("Max words per item"), { target: { value: "1" } });
  expect(screen.getByRole("button", { name: "Generate" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Min words per item"), { target: { value: "1" } });
  fireEvent.click(screen.getByLabelText("Use my list title"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  const preview = await screen.findByDisplayValue("Goose Finch");
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ kind: "items", count: 2, minWords: 1, maxWords: 1, title: "Pets", prompt: "" });
  expect(screen.getByLabelText("Option 2")).toHaveValue("");
  fireEvent.change(preview, { target: { value: "Duck\nFinch" } });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Option 2")).toHaveValue("");
  fireEvent.click(optionsButton);
  expect(screen.getByRole("textbox", { name: /Suggested items/ })).toHaveValue("Duck\nFinch");
  fireEvent.click(screen.getByRole("button", { name: "Add items" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Option 2")).toHaveValue("Duck");
  expect(screen.getByLabelText("Option 3")).toHaveValue("Cat");
  fireEvent.click(titleButton);
  fireEvent.click(screen.getByLabelText("Use my 5 items"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  fireEvent.click(await screen.findByRole("button", { name: "Use title" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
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
  act(() => {
    for (let i = 0; i < 10; i++) update();
  });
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

test("Telephone requires a temporary title with the items and shows the next list’s prompt for ranking", async () => {
  saveStoredSession(session);
  const room = { ...snapshot.room, phase: "concepts", gameMode: "telephone" };
  const concepts = ["Tent", "Book", "Phone", "Hat", "Shoes"];
  const view = { kind: "concepts", phaseId: "start", ready: false, readyCount: 0, poolSize: 0, concepts: [] };
  const ranking = {
    kind: "ranking", phaseId: "rank", ready: false, readyCount: 0, title: "Best picnic snacks",
    options: ["Apple", "Kiwi", "Pie", "Grapes", "Nuts"], tiers: ["S", "A"], placements: Array(5).fill(null)
  };
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ ...snapshot, room, view, aiEnabled: true }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ...snapshot, room: { ...room, phase: "ranking" }, view: ranking }));
  vi.stubGlobal("fetch", request);
  render(<App />);
  const title = await screen.findByLabelText("Temporary title");
  const send = screen.getByRole("button", { name: "Pass my list" });
  fireEvent.change(screen.getByLabelText(/One idea per line/), { target: { value: concepts.join("\n") } });
  fireEvent.change(title, { target: { value: "   " } });
  expect(send).toBeDisabled();
  fireEvent.change(title, { target: { value: "  Useful for camping  " } });
  expect(send).toBeEnabled();
  fireEvent.click(send);
  expect(await screen.findByRole("heading", { name: ranking.title })).toBeVisible();
  expect(screen.queryByText(/Useful for camping/)).not.toBeInTheDocument();
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ phaseId: "start", concepts, temporaryTitle: "Useful for camping" });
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
    .mockResolvedValueOnce(Response.json({ ...snapshot, room: reviewRoom, view: { ...review, reviewId: "shown", title, originalTitle: null } }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ...snapshot, room: reviewRoom, view: { ...review, reviewId: "original", title, originalTitle: "Original prompt" } }));
  vi.stubGlobal("fetch", request);
  render(<App />);
  const input = await screen.findByLabelText("Tier list title");
  expect(screen.getByText("1. Soap")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Write a funny tier list title" })).toBeVisible();
  expect(screen.queryByText("Unassign")).not.toBeInTheDocument();
  expect(screen.getByText("Submit title")).toBeDisabled();
  fireEvent.change(input, { target: { value: title } });
  fireEvent.click(screen.getByText("Submit title"));
  const reveal = await screen.findByRole("button", { name: "Reveal title" });
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ phaseId: "turn", draft: { title }, submit: true });
  expect(screen.queryByText(title)).not.toBeInTheDocument();
  expect(screen.getByText("Items by").nextElementSibling).toHaveTextContent("Alex");
  expect(screen.getByText("Ranked by").nextElementSibling).toHaveTextContent("Maya");
  expect(screen.getByText("Title by").nextElementSibling).toHaveTextContent("Host");
  expect(screen.queryByText("Reveal original title")).not.toBeInTheDocument();
  fireEvent.click(reveal);
  expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
  expect(JSON.parse(request.mock.calls[3][1].body)).toEqual({ reviewId: "hidden" });
  expect(screen.getByText("Next Tier List")).toBeEnabled();
  expect(screen.queryByText("Original prompt")).not.toBeInTheDocument();
  fireEvent.click(screen.getByText("Reveal original title"));
  expect(await screen.findByText("Original prompt")).toBeVisible();
  expect(screen.getByText("Original title by Alex")).toBeVisible();
  expect(screen.getByRole("heading", { name: title })).toBeVisible();
  expect(screen.queryByText("Reveal original title")).not.toBeInTheDocument();
  expect(request.mock.calls[5][0]).toBe("/api/rooms/ABCD/telephone/reveal-original");
  expect(JSON.parse(request.mock.calls[5][1].body)).toEqual({ reviewId: "shown" });
  expect(screen.getByText("Next Tier List")).toBeEnabled();
});

const fightPlayers = ["Host", "Maya", "Lee"].map((username, index) => ({
  id: username.toLowerCase(), username, isHost: !index, connected: true
}));
const fightBoard = { tiers: ["Yes", "No"], options: ["Pear", "Plum", "Lime", "Apple", "Melon"], placements: [0, 1, 0, 1, 0] };
function fightPage(phase: string, view: object) {
  return Response.json({
    ...snapshot, players: fightPlayers, view,
    room: { ...snapshot.room, gameMode: "titleFight", phase, canStart: true, answerKey: { judgeId: "maya", creatorId: null } }
  });
}

test("Title Fight uses a single judge picker with random selection and no separate creator", async () => {
  saveStoredSession(session);
  const request = vi.fn().mockResolvedValueOnce(fightPage("lobby", { kind: "lobby" }))
    .mockResolvedValueOnce(Response.json({ ok: true })).mockResolvedValueOnce(fightPage("lobby", { kind: "lobby" }));
  vi.stubGlobal("fetch", request);
  render(<App />);
  const judge = await screen.findByRole("combobox", { name: "Judge" });
  expect(screen.queryByLabelText("List creator")).not.toBeInTheDocument();
  expect(screen.queryByText(/Guessing timer/)).not.toBeInTheDocument();
  await act(async () => fireEvent.change(judge, { target: { value: "random" } }));
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ judgeId: "random", creatorId: null });
});

test("Title Fight keeps rejected decoys editable, votes anonymously and reveals the scoring breakdown", async () => {
  saveStoredSession(session);
  const writing = { kind: "titleFight", board: fightBoard, phaseId: "write", draft: "", readyIds: [], choices: [], vote: null };
  const ballot = { ...writing, phaseId: "vote", choices: [{ id: "a", title: "Summer fruit" }, { id: "b", title: "Best jam" }] };
  const results = { kind: "titleFightResults", board: fightBoard, standings: [
    { playerId: "host", username: "Host", title: "Best juice", real: false, voters: ["Lee"], correct: true, points: 200 },
    { playerId: "maya", username: "Maya", title: "Best jam", real: true, voters: ["Host"], correct: false, points: 100 },
    { playerId: "lee", username: "Lee", title: "Summer fruit", real: false, voters: [], correct: false, points: 0 }
  ] };
  const request = vi.fn().mockResolvedValueOnce(fightPage("bluffing", writing))
    .mockResolvedValueOnce(Response.json({ error: "too close to the real answer" }, { status: 400 }));
  for (const page of [fightPage("voting", ballot), fightPage("review", results), fightPage("awards", results)]) {
    request.mockResolvedValueOnce(Response.json({ ok: true })).mockResolvedValueOnce(page);
  }
  vi.stubGlobal("fetch", request);
  render(<App />);
  const input = await screen.findByLabelText("Your decoy title");
  expect(screen.queryByText("Best jam")).not.toBeInTheDocument();
  expect(screen.queryByText("Unassign")).not.toBeInTheDocument();
  fireEvent.change(input, { target: { value: "Best jam" } });
  fireEvent.click(screen.getByText("Submit decoy"));
  expect(await screen.findByRole("alert")).toHaveTextContent("too close to the real answer");
  expect(input).toHaveValue("Best jam");
  fireEvent.change(input, { target: { value: "Best juice" } });
  fireEvent.click(screen.getByText("Submit decoy"));
  const vote = await screen.findByText("Lock in vote");
  expect(vote).toBeDisabled();
  expect(screen.getAllByRole("radio")).toHaveLength(2);
  expect(screen.queryByText("Best juice")).not.toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("Best jam"));
  fireEvent.click(vote);
  expect(await screen.findByText("Real title · Maya")).toBeVisible();
  expect(JSON.parse(request.mock.calls[4][1].body)).toEqual({ phaseId: "vote", action: "vote", choiceId: "b" });
  expect(screen.getByText("Guessed by Host")).toBeVisible();
  expect(screen.getByText("Fooled Lee")).toBeVisible();
  fireEvent.click(screen.getByText("Show awards"));
  expect(await screen.findByText("Title Fight champion")).toBeVisible();
  expect(screen.getByText("Best bluff")).toBeVisible();
  expect(screen.getByText("200 points")).toBeVisible();
  expect(screen.getByText("Return to Lobby")).toBeEnabled();
});

test("Title Fight shares ties and omits Best bluff when no decoy drew a vote", async () => {
  saveStoredSession(session);
  const standings = fightPlayers.map((player, i) => ({
    playerId: player.id, username: player.username, real: i === 1, correct: i !== 1,
    points: i === 1 ? 200 : 100, voters: i === 1 ? ["Host", "Lee"] : []
  }));
  const page = (entries: object[]) => fightPage("awards", { kind: "titleFightResults", board: fightBoard, standings: entries });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(page([standings[1], standings[0], standings[2]]))
    .mockResolvedValueOnce(page(standings.map(entry => ({ ...entry, correct: false, voters: entry.real ? [] : ["Other"], points: entry.real ? 0 : 100 })).sort((a,b) => b.points - a.points))));
  render(<App />);
  expect(await screen.findByText("Title Fight champion")).toBeVisible();
  expect(screen.queryByText("Best bluff")).not.toBeInTheDocument();
  await act(async () => socketOn.mock.calls.find(([event]) => event === "room:state")![1]());
  expect(screen.getByText("Co-champions").nextElementSibling).toHaveTextContent("Host, Lee");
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

test("Quick Classic defaults to one list and supports named or random creators in the lobby", async () => {
  saveStoredSession(session);
  const players = ["Host", "Lee", "Max"].map((username, i) => ({
    id: i ? username : "host", username, isHost: !i, connected: true
  }));
  const lobby = (quickCreatorIds?: string[]) => Response.json({
    ...snapshot, players, view: { kind: "lobby" },
    room: { ...snapshot.room, phase: "lobby", canStart: true, predictionsPerList: 1,
      gameMode: quickCreatorIds ? "quickClassic" : "classic", maxLists: quickCreatorIds && 2, quickCreatorIds }
  });
  const request = vi.fn().mockResolvedValueOnce(lobby());
  for (const ids of [[], ["Lee"], ["Lee", "Max"], []]) {
    request.mockResolvedValueOnce(Response.json({ ok: true })).mockResolvedValueOnce(lobby(ids));
  }
  vi.stubGlobal("fetch", request);
  render(<App />);
  fireEvent.click(await screen.findByText("Edit settings"));
  fireEvent.change(screen.getByLabelText("Game mode"), { target: { value: "quickClassic" } });
  const cap = screen.getByRole("combobox", { name: /Maximum tier lists/ });
  expect(cap).toHaveValue("1");
  expect(within(cap).getAllByRole("option")).toHaveLength(4);
  fireEvent.change(cap, { target: { value: "2" } });
  fireEvent.click(screen.getByText("Save settings"));
  const picker = within(await screen.findByRole("group", { name: "List creators" }));
  expect(JSON.parse(request.mock.calls[1][1].body)).toMatchObject({ gameMode: "quickClassic", maxLists: 2 });
  expect(picker.getByRole("button", { name: "All random", pressed: true })).toBeInTheDocument();
  fireEvent.click(picker.getByRole("button", { name: "Lee" }));
  expect(await screen.findByText(/Lee, 1 random creator/)).toBeVisible();
  expect(request.mock.calls[3][0]).toBe("/api/rooms/ABCD/quick-classic/creators");
  fireEvent.click(picker.getByRole("button", { name: "Max" }));
  expect(await screen.findByText(/Lee, Max/)).toBeVisible();
  expect(picker.getByRole("button", { name: "Host" })).toBeDisabled();
  expect(JSON.parse(request.mock.calls[5][1].body)).toEqual({ creatorIds: ["Lee", "Max"] });
  fireEvent.click(picker.getByRole("button", { name: "All random" }));
  expect(await screen.findByText(/2 random creators/)).toBeVisible();
  expect(JSON.parse(request.mock.calls[7][1].body)).toEqual({ creatorIds: [] });
});

test("Quick Classic shows a waiting host the creator and timer controls without the editor", async () => {
  saveStoredSession(session);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({
    ...snapshot,
    room: { ...snapshot.room, gameMode: "quickClassic", maxLists: 1, quickCreatorIds: ["lee"],
      timer: { id: "phase", serverNow: 1000, deadline: 61000, active: [{ username: "Lee", deadline: 61000 }] } },
    players: [{ id: "host", username: "Host", connected: true }, { id: "lee", username: "Lee", connected: true }],
    view: { kind: "quickClassicWaiting" }
  })));
  render(<App />);
  expect(await screen.findByText("Lee is creating the list")).toBeVisible();
  expect(screen.getByRole("timer", { name: "List creation" })).toBeVisible();
  expect(screen.getByRole("button", { name: "+1 min" })).toBeEnabled();
  expect(screen.queryByLabelText("Tier list title")).not.toBeInTheDocument();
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

describe("Classic and Chaos results", () => {
  function renderAwards(predictionsOn: boolean) {
    saveStoredSession(session);
    const predictionScore = { username: "Chris", score: 100, exact: 7, worst: 100 };
    const predictions = Array.from({ length: 7 }, (_, i) => ({
      title: "Snacks", author: "Chris", item: "Snack " + i, target: "Alex",
      score: 100, distance: 0, guess: "S", actual: "S"
    }));
    const awards = {
      contrarian: { usernames: ["Alex"], value: 0.45 },
      certifiedHater: { usernames: ["Pat"], value: 0.25 },
      goldenRetriever: { usernames: ["Sam"], value: 0.65 },
      fenceSitter: { usernames: ["Jo", "Jordan", "Chris"], value: 5 },
      mostLikedTierList: { title: "Snacks", authorUsername: "Chris", averageStars: 4 },
      mostAlignedPairs: [{ playerAUsername: "Sam", playerBUsername: "Jo", score: 0.9 }],
      mostDifferentPairs: [],
      soulmates: predictionsOn ? [{ title: "Snacks", authorUsername: "Chris", usernames: ["Sam", "Jo"] }] : [],
      bestPredictors: predictionsOn ? [predictionScore] : [],
      oracle: predictionsOn ? { usernames: ["Chris"], value: 7 } : null,
      unpredictable: predictionsOn ? { usernames: ["Pat"], value: 30 } : null
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({
      ...snapshot, room: { ...snapshot.room, phase: "awards", gameMode: predictionsOn ? "classic" : "chaos" },
      view: { kind: "awards", awards, predictions: predictionsOn ? predictions : [], predictionScore: predictionsOn ? predictionScore : null }
    })));
    render(<App />);
  }

  test("shows one category at a time, expands ties, and paginates the optional recap", async () => {
    renderAwards(true);
    expect(await screen.findByText("Contrarian")).toBeVisible();
    expect(screen.getByText("Certified Hater")).toBeVisible();
    expect(screen.getByText("Golden Retriever")).toBeVisible();
    expect(screen.getByText("Fence Sitter")).toBeVisible();
    expect(screen.queryByText("Soulmates")).not.toBeInTheDocument();
    expect(screen.getByText("Jo · Jordan · Chris")).not.toBeVisible();
    fireEvent.click(screen.getByText("Jo + 2 more"));
    expect(screen.getByText("Jo · Jordan · Chris")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Lists" }));
    expect(screen.getByText("Most Liked Tier List")).toBeVisible();
    expect(screen.queryByText("Contrarian")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Pairs" }));
    expect(screen.getByText("Soulmates")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Predictions" }));
    expect(screen.getByText("Unpredictable")).toBeVisible();
    expect(screen.getByText("The Oracle")).toBeVisible();
    expect(screen.getByText("Snack 0")).not.toBeVisible();
    fireEvent.click(screen.getByText(/Your prediction recap/));
    expect(screen.getByText("Snack 0")).toBeVisible();
    expect(screen.queryByText("Snack 6")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Next"));
    expect(screen.getByText("Snack 6")).toBeVisible();
    expect(screen.getByText("Return to Lobby")).toBeEnabled();
  });

  test("omits unavailable predictions and unmatched Soulmates without hiding pair rankings", async () => {
    renderAwards(false);
    fireEvent.click(await screen.findByRole("button", { name: "Pairs" }));
    expect(screen.getByText("Most agreement")).toBeVisible();
    expect(screen.queryByText("Soulmates")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Predictions" })).not.toBeInTheDocument();
  });
});

test("ranking cards distinguish pending, selected and ranked items and update after reassignment", async () => {
  saveStoredSession(session);
  const view = {
    kind: "ranking", phaseId: "turn", tiers: ["Favorite", "Pass"],
    options: ["Tea", "Coffee", "Juice"], placements: [null, 1, 0], ready: false, readyCount: 0
  };
  const state = { ...snapshot, room: { ...snapshot.room, gameMode: "telephone", phase: "ranking" }, view };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(state)));
  render(<App />);
  const tea = await screen.findByRole("button", { name: /Tea Unranked/ });
  const coffee = screen.getByRole("button", { name: /Coffee Ranked · Pass/ });
  expect(tea).toHaveClass("unranked");
  expect(coffee).toHaveClass("ranked");
  expect(screen.getByRole("heading", { name: "2 of 3 ranked · 1 left" })).toBeVisible();
  fireEvent.click(tea);
  expect(tea).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("Unassign")).toBeDisabled();
  fireEvent.click(screen.getAllByRole("button", { name: "Favorite" })[0]);
  expect(tea).toHaveClass("ranked");
  expect(tea).toHaveTextContent("Ranked · Favorite");
  expect(tea).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByText("All 3 ranked")).toBeVisible();
  fireEvent.click(tea);
  fireEvent.click(screen.getAllByRole("button", { name: "Pass" })[0]);
  expect(tea).toHaveTextContent("Ranked · Pass");
  expect(screen.getByText("All 3 ranked")).toBeVisible();
  fireEvent.click(coffee);
  fireEvent.click(screen.getByText("Unassign"));
  expect(coffee).toHaveClass("unranked");
  expect(screen.getByRole("heading", { name: "2 of 3 ranked · 1 left" })).toBeVisible();
  expect(screen.getByText("Pass my rankings")).toBeDisabled();
});

test("touch swipes scroll, a short hold drags a card, and the grip drags immediately", async () => {
  saveStoredSession(session);
  const draft = { ...createDefaultDraft(), tiers: ["Good", "Bad"], options: ["Tea", "Coffee"], placements: [null, null] };
  const state = { ...snapshot, view: { ...snapshot.view, draft } };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(state)));
  render(<App />);
  const tea = await screen.findByRole("button", { name: /Tea Unranked/ });
  // jsdom has no native pointer capture or layout hit testing.
  const originalHitTest = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  const hitTest = vi.fn();
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: hitTest });
  const pointer = (element: HTMLElement, type: string, y: number, pointerType: "mouse" | "touch") => {
    const event = new MouseEvent(type, { bubbles: true, clientX: 100, clientY: y });
    Object.assign(event, { pointerId: 1, pointerType, isPrimary: true });
    fireEvent(element, event);
  };
  const start = (element: HTMLElement, target: HTMLElement, type: "mouse" | "touch", origin = element) => {
    element.setPointerCapture = vi.fn();
    hitTest.mockReturnValue(target);
    pointer(origin, "pointerdown", 300, type);
    pointer(element, "pointermove", 150, type);
  };
  vi.useFakeTimers();
  try {
    const text = within(tea).getByText("Tea");
    start(tea, screen.getByText("Good"), "touch", text);
    act(() => vi.advanceTimersByTime(250));
    pointer(tea, "pointerup", 150, "touch");
    expect(tea).toHaveTextContent("Unranked");

    pointer(text, "pointerdown", 300, "touch");
    act(() => vi.advanceTimersByTime(219));
    expect(tea).toHaveAttribute("aria-pressed", "false");
    act(() => vi.advanceTimersByTime(1));
    pointer(tea, "pointermove", 150, "touch");
    expect(screen.getByText("Good").parentElement).toHaveClass("drop-target");
    pointer(tea, "pointerup", 150, "touch");
    fireEvent.click(tea, { detail: 1 });
    expect(tea).toHaveTextContent("Ranked · Good");
    expect(screen.queryByText("Close")).not.toBeInTheDocument();
    const chip = screen.getByRole("button", { name: "1. Tea" });
    start(chip, screen.getByText("Bad"), "mouse");
    fireEvent.keyDown(window, { key: "Escape" });
    pointer(chip, "pointerup", 150, "mouse");
    expect(tea).toHaveTextContent("Ranked · Good");
    start(chip, screen.getByText("Unassign"), "touch", chip.querySelector<HTMLElement>(".drag-grip")!);
    pointer(chip, "pointerup", 150, "touch");
    expect(tea).toHaveTextContent("Unranked");
    expect(screen.getByRole("heading", { name: /0 of 2 ranked/ })).toBeVisible();

    // A tap still opens the picker when the browser omits the synthetic click.
    pointer(tea, "pointerdown", 300, "touch");
    pointer(tea, "pointerup", 300, "touch");
    expect(screen.getByRole("button", { name: "Close" })).toBeVisible();
  } finally {
    if (originalHitTest) Object.defineProperty(document, "elementFromPoint", originalHitTest);
    else Reflect.deleteProperty(document, "elementFromPoint");
  }
});
