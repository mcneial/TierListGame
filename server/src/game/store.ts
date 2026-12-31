import { titleFightView, titleKey } from "./titleFight.js";
import { shuffle } from "./shuffle.js";
import { randomUUID } from "node:crypto";
import { answerKeyResults, createPredictions, predictionResults, scorePredictions } from "./predictions.js";
import { computeAwards, submittedMatches } from "./scoring.js";
import {
  DEFAULT_TIERS,
  MAX_OPTIONS,
  type GameMode,
  MIN_ROOM_PLAYERS,
  ROOM_CODE_ALPHABET,
  type Answer,
  type AnswerInput,
  type AnswerKeyRoles,
  type AuthoredTierList,
  type AuthoringDraft,
  type Room,
  type RoomMutationResult,
  type SessionResponse,
  type TelephoneList,
  type TierListInput
} from "./types.js";
import {
  answerSchema, createInitialDraft, roomSettingsSchema, telephoneSchema, temporaryTitleSchema, tierListDraftSchema, tierListSchema,
  titleFightSchema, type TitleFightInput, type RoomSettings, type TelephoneInput
} from "./validation.js";

interface TimerSettings {
  authoringSeconds: number;
  secondsPerList: number;
}

export interface GameStore {
  playTitleFight(code: string, playerToken: string, input: TitleFightInput): Room;
  saveTelephone(code: string, playerToken: string, input: TelephoneInput): Room;
  submitConcepts(code: string, playerToken: string, phaseId: string, concepts: string[], temporaryTitle?: string): Room;
  controlTimer(code: string, playerToken: string, phaseId: string, action: "extend" | "end"): Room;
  createRoom(hostUsername: string, maxPlayers: number, predictionsPerList?: number, timers?: TimerSettings, gameMode?: GameMode, maxLists?: number): RoomMutationResult;
  joinRoom(code: string, username: string): RoomMutationResult;
  rejoinRoom(code: string, username: string): RoomMutationResult;
  subscribePlayer(code: string, playerToken: string, socketId: string): Room;
  disconnectSocket(socketId: string): Room | null;
  getSession(code: string, playerToken: string): SessionResponse;
  updateRoomSettings(code: string, playerToken: string, input: RoomSettings): Room;
  setQuickCreators(code: string, playerToken: string, creatorIds: string[]): Room;
  setAnswerKeyRoles(code: string, playerToken: string, roles: AnswerKeyRoles): Room;
  startGame(code: string, playerToken: string): Room;
  saveOwnList(code: string, playerToken: string, draft: TierListInput, submit: boolean): Room;
  savePeerAnswer(code: string, playerToken: string, authorId: string, input: AnswerInput, submit: boolean): Room;
  submitPrediction(code: string, playerToken: string, promptId: string, tier: number): Room;
  saveReviewAnswer(code: string, playerToken: string, input: AnswerInput & { reviewId: string }): Room;
  advanceReview(code: string, playerToken: string, reviewId?: string): Room;
  revealOriginalTitle(code: string, playerToken: string, reviewId: string): Room;
  playAgain(code: string, playerToken: string): Room;
}

class HttpError extends Error {
  statusCode: number;
  code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function createError(statusCode: number, code: string, message: string) {
  return new HttpError(statusCode, code, message);
}

function normalizeCode(code: string) {
  return code.trim().toUpperCase();
}

function canJoin(room: Room) {
  return room.phase === "lobby" || room.phase === "concepts" ||
    (room.phase === "authoring" && (room.gameMode === "classic" || room.gameMode === "quickClassic"));
}

function distinctConcepts(items: string[]) {
  const unique = new Map<string, string>();
  for (const item of items) {
    const text = item.trim().replace(/\s+/g, " ");
    if (text) {
      unique.set(text.toLowerCase(), text);
    }
  }
  return [...unique.values()];
}

function validRoleChoice(room: Room, id: string | null) {
  return id === null || id === "random" || room.players.some(player => player.id === id && player.connected);
}

function rolesReady(room: Room) {
  if (room.quickCreatorIds) {
    return room.players.filter(player => player.connected).length >= MIN_ROOM_PLAYERS
      && room.quickCreatorIds.every(id => validRoleChoice(room, id));
  }
  if (!room.answerKey) return true;
  const { judgeId, creatorId } = room.answerKey;
  return judgeId !== null && validRoleChoice(room, judgeId) && validRoleChoice(room, creatorId)
    && room.players.filter(player => player.connected).length >= minimumPlayers(room.gameMode);
}

function drawQuickCreators(room: Room) {
  const chosen = new Set(room.quickCreatorIds);
  const pool = room.players.filter(player => player.connected && !chosen.has(player.id));
  for (const player of shuffle(pool).slice(0, (room.maxLists ?? 1) - chosen.size)) {
    chosen.add(player.id);
  }
  return room.players.filter(player => chosen.has(player.id));
}

function drawAnswerKeyRoles(room: Room) {
  const settings = room.answerKey;
  if (!settings || (settings.judgeId !== "random" && settings.creatorId !== "random")) return;

  // Reserve any named player and draw without replacement. A null creator follows the judge.
  const pool = shuffle(room.players
    .filter(player => player.connected && player.id !== settings.judgeId && player.id !== settings.creatorId)
    .map(player => player.id));
  room.answerKey = {
    judgeId: settings.judgeId === "random" ? pool.pop()! : settings.judgeId,
    creatorId: settings.creatorId === "random" ? pool.pop()! : settings.creatorId
  };
  return settings;
}

function minimumPlayers(mode: GameMode) {
  return mode === "telephone" || mode === "titleFight" ? 3 : MIN_ROOM_PLAYERS;
}

function initialRoles(mode: GameMode) {
  return mode === "answerKey" || mode === "titleFight" ? { judgeId: null, creatorId: null } : undefined;
}

function normalizeRoomSettings(input: RoomSettings, playerCount = 0): RoomSettings {
  const settings = roomSettingsSchema.parse(input);
  if (settings.maxPlayers < playerCount) {
    throw createError(400, "ROOM_TOO_SMALL", `There are already ${playerCount} players in this room.`);
  }
  if (settings.maxPlayers < minimumPlayers(settings.gameMode)) {
    throw createError(400, "INVALID_ROOM_SIZE", settings.gameMode === "titleFight"
      ? "Title Fight needs at least three seats." : "Telephone needs at least three seats.");
  }
  if (settings.gameMode === "quickClassic") {
    settings.maxLists ??= 1;
    if (settings.maxLists > settings.maxPlayers) {
      throw createError(400, "TOO_MANY_LISTS", "Choose at most one list per seat.");
    }
  } else {
    settings.maxLists = undefined;
  }
  if (settings.gameMode === "telephone" || settings.gameMode === "answerKey" || settings.gameMode === "titleFight") {
    settings.predictionsPerList = 0;
    settings.authoringSeconds = 0;
  }
  if (settings.gameMode === "telephone" || settings.gameMode === "titleFight") settings.secondsPerList = 0;
  return settings;
}

function telephoneTurn(lists: TelephoneList[], phase: "ranking" | "titling", playerId: string) {
  return lists.find(list => (phase === "ranking" ? list.rankerId : list.titleWriterId) === playerId)!;
}

const MIN_CONCEPTS = 5;
const MAX_CHAOS_ITEMS = 10;

function normalizeUsername(username: string) {
  return username.trim();
}

function cloneDraftWithTimestamps(draft: AuthoringDraft): AuthoringDraft {
  return {
    ...draft,
    tiers: [...draft.tiers],
    options: [...draft.options],
    placements: [...draft.placements]
  };
}

export const EMPTY_ROOM_TTL = 30 * 60 * 1000;

export class InMemoryGameStore implements GameStore {
  private readonly roomsByCode = new Map<string, Room>();

  private readonly roomsBySocket = new Map<string, Room>();
  private readonly expiryTimers = new Map<Room, NodeJS.Timeout>();

  onRoomChange?: (room: Room) => void;

  rooms() {
    return this.roomsByCode.values();
  }

  restoreRoom(room: Room, expiresAt: number) {
    if (this.roomsByCode.has(room.code) || !(expiresAt > Date.now())) return false;
    for (const player of room.players) {
      player.connected = false;
      delete player.socketId;
    }
    this.roomsByCode.set(room.code, room);
    this.updateExpiry(room, expiresAt);
    return true;
  }

  private changed(room: Room) {
    this.onRoomChange?.(room);
    return room;
  }

  private updateExpiry(room: Room, expiresAt = Date.now() + EMPTY_ROOM_TTL) {
    clearTimeout(this.expiryTimers.get(room));
    this.expiryTimers.delete(room);
    if (room.players.some((player) => player.socketId)) {
      delete room.expiresAt;
      return;
    }

    // Also cover rooms created over HTTP where no socket ever connects.
    room.expiresAt = expiresAt;
    const timer = setTimeout(() => {
      this.roomsByCode.delete(room.code);
      this.expiryTimers.delete(room);
    }, expiresAt - Date.now());
    this.expiryTimers.set(room, timer.unref());
  }

  createRoom(
    hostUsername: string,
    maxPlayers: number,
    predictionsPerList = 1,
    timers: TimerSettings = { authoringSeconds: 0, secondsPerList: 0 },
    gameMode: GameMode = "classic",
    maxLists?: number
  ): RoomMutationResult {
    const settings = normalizeRoomSettings({ gameMode, maxPlayers, maxLists, predictionsPerList, ...timers });
    const code = this.generateRoomCode();
    const hostId = randomUUID();
    const playerToken = randomUUID();
    const room: Room = {
      code,
      hostPlayerId: hostId,
      ...settings,
      quickCreatorIds: gameMode === "quickClassic" ? [] : undefined,
      answerKey: initialRoles(gameMode),
      phase: "lobby",
      players: [
        {
          id: hostId,
          username: normalizeUsername(hostUsername),
          isHost: true,
          connected: true,
          playerToken,
          joinedAt: Date.now()
        }
      ],
      round: null,
      createdAt: Date.now()
    };

    this.roomsByCode.set(code, room);
    this.updateExpiry(room);
    this.changed(room);
    return { room, playerToken };
  }

  joinRoom(code: string, username: string): RoomMutationResult {
    const room = this.requireRoom(code);
    const normalizedUsername = normalizeUsername(username);
    const existingPlayer = room.players.find(
      (player) => player.username.toLowerCase() === normalizedUsername.toLowerCase()
    );

    if (existingPlayer) {
      if (!existingPlayer.connected) {
        throw createError(409, "PLAYER_CAN_REJOIN", "That username belongs to a disconnected player. Rejoin instead.");
      }
      throw createError(409, "USERNAME_TAKEN", "That username is already in the room.");
    }

    if (room.players.length >= room.maxPlayers) {
      throw createError(400, "ROOM_FULL", "The room is already full.");
    }

    if (!canJoin(room)) {
      throw createError(400, "JOIN_CLOSED", "This room is no longer accepting new players.");
    }

    const playerToken = randomUUID();
    const playerId = randomUUID();
    room.players.push({
      id: playerId,
      username: normalizedUsername,
      isHost: false,
      connected: true,
      playerToken,
      joinedAt: Date.now()
    });

    if (room.phase === "authoring" && room.gameMode === "classic" && room.round) {
      room.round.draftsByPlayerId[playerId] = createInitialDraft();
    }

    this.updateExpiry(room);
    this.changed(room);
    return { room, playerToken };
  }

  rejoinRoom(code: string, username: string): RoomMutationResult {
    const room = this.requireRoom(code);
    const normalizedUsername = normalizeUsername(username);
    const player = room.players.find(
      (candidate) => candidate.username.toLowerCase() === normalizedUsername.toLowerCase()
    );

    if (!player) {
      throw createError(404, "PLAYER_NOT_FOUND", "No disconnected player matches that username.");
    }

    if (player.connected) {
      throw createError(409, "PLAYER_ACTIVE", "That player is already connected.");
    }

    player.connected = true;
    player.playerToken = randomUUID();
    player.socketId = undefined;
    this.updateExpiry(room);
    this.changed(room);
    return { room, playerToken: player.playerToken };
  }

  subscribePlayer(code: string, playerToken: string, socketId: string) {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    if (player.socketId) {
      this.roomsBySocket.delete(player.socketId);
    }
    this.disconnectSocket(socketId);
    player.connected = true;
    player.socketId = socketId;
    this.roomsBySocket.set(socketId, room);
    this.updateExpiry(room);
    return this.changed(room);
  }

  disconnectSocket(socketId: string) {
    const room = this.roomsBySocket.get(socketId);
    if (!room) {
      return null;
    }
    this.roomsBySocket.delete(socketId);
    const player = room.players.find((candidate) => candidate.socketId === socketId);
    if (player) {
      player.connected = false;
      player.socketId = undefined;
    }
    this.updateExpiry(room);
    return this.changed(room);
  }

  getSession(code: string, playerToken: string): SessionResponse {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    return serializeSession(room, player.id);
  }

  updateRoomSettings(code: string, playerToken: string, input: RoomSettings) {
    const room = this.requireRoom(code);
    this.assertHost(room, this.requirePlayer(room, playerToken).id);
    if (room.phase !== "lobby") {
      throw createError(409, "SETTINGS_LOCKED", "Room settings can only change in the lobby.");
    }

    const settings = normalizeRoomSettings(input, room.players.length);
    if (settings.gameMode !== room.gameMode) {
      room.answerKey = initialRoles(settings.gameMode);
    }
    room.quickCreatorIds = settings.gameMode === "quickClassic"
      ? (room.quickCreatorIds ?? []).slice(0, settings.maxLists)
      : undefined;
    Object.assign(room, settings);
    return this.changed(room);
  }

  setQuickCreators(code: string, playerToken: string, creatorIds: string[]) {
    const room = this.requireRoom(code);
    this.assertHost(room, this.requirePlayer(room, playerToken).id);
    if (room.phase !== "lobby" || !room.quickCreatorIds || !room.maxLists) {
      throw createError(409, "CREATORS_LOCKED", "Choose creators in the Quick Classic lobby.");
    }
    // Allow removing offline picks one at a time. New picks must be online.
    const selectable = new Set([...room.quickCreatorIds, ...room.players.filter(p => p.connected).map(p => p.id)]);
    if (creatorIds.length > room.maxLists || new Set(creatorIds).size !== creatorIds.length ||
        creatorIds.some(id => !selectable.has(id))) {
      throw createError(400, "INVALID_CREATORS", "Choose different online players within the list limit.");
    }
    room.quickCreatorIds = [...creatorIds];
    return this.changed(room);
  }

  setAnswerKeyRoles(code: string, playerToken: string, roles: AnswerKeyRoles) {
    const room = this.requireRoom(code);
    this.assertHost(room, this.requirePlayer(room, playerToken).id);
    if (!room.answerKey || room.phase !== "lobby") {
      throw createError(409, "ROLES_LOCKED", "Choose roles in the lobby.");
    }
    for (const id of [roles.judgeId, roles.creatorId]) {
      if (!validRoleChoice(room, id)) {
        throw createError(400, "INVALID_ROLE", "Choose a connected player for each role.");
      }
    }
    if (room.gameMode === "titleFight" && roles.creatorId !== null && roles.creatorId !== roles.judgeId) {
      throw createError(400, "INVALID_ROLE", "The judge must create the list in Title Fight.");
    }
    room.answerKey = room.gameMode === "titleFight" ? { judgeId: roles.judgeId, creatorId: null } : { ...roles };
    return this.changed(room);
  }

  startGame(code: string, playerToken: string) {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    this.assertHost(room, player.id);

    if (room.phase !== "lobby") {
      throw createError(400, "ROOM_ALREADY_STARTED", "The game has already started.");
    }

    if (room.players.length < minimumPlayers(room.gameMode)) {
      throw createError(400, "NOT_ENOUGH_PLAYERS", room.gameMode === "telephone"
        ? "Telephone needs at least three players."
        : room.gameMode === "titleFight" ? "Title Fight needs a judge and at least two other players."
        : "You need at least two players to start.");
    }

    if (!rolesReady(room)) {
      throw createError(400, "ROLES_REQUIRED", room.quickCreatorIds
        ? "You need two online players and all selected creators must be online."
        : room.gameMode === "titleFight" ? "Choose a judge and wait for three online players."
        : "Choose a connected judge and list creator to start.");
    }
    const randomRoleSettings = drawAnswerKeyRoles(room);
    const creatorId = room.answerKey?.creatorId ?? room.answerKey?.judgeId;
    const authors = room.quickCreatorIds ? drawQuickCreators(room)
      : creatorId ? room.players.filter(player => player.id === creatorId) : room.players;
    room.phase = room.gameMode === "chaos" || room.gameMode === "telephone" ? "concepts" : "authoring";
    room.round = {
      randomRoleSettings,
      conceptsByPlayerId: {},
      phaseId: randomUUID(),
      authoringDeadline: room.phase === "authoring" && room.authoringSeconds ? Date.now() + room.authoringSeconds * 1000 : null,
      answerDeadlines: {},
      draftsByPlayerId: room.phase === "concepts"
        ? {}
        : Object.fromEntries(authors.map(candidate => [candidate.id, createInitialDraft()])),
      authoredListsByPlayerId: {},
      answersByAuthorId: {},
      reviewId: randomUUID(),
      predictions: {},
      reviewOrder: [],
      currentReviewIndex: 0
    };

    return this.changed(room);
  }

  submitConcepts(code: string, playerToken: string, phaseId: string, concepts: string[], temporaryTitle?: string) {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    const round = this.requireRound(room);
    if (room.phase !== "concepts" || round.phaseId !== phaseId) {
      throw createError(409, "STALE_CONCEPTS", "That idea round has already ended.");
    }

    if (room.gameMode === "telephone" && round.conceptsByPlayerId[player.id]) {
      return room;
    }
    const ideas = distinctConcepts([...(round.conceptsByPlayerId[player.id] ?? []), ...concepts]);
    if (ideas.length < MIN_CONCEPTS) {
      throw createError(400, "TOO_FEW_CONCEPTS", "Add at least 5 distinct ideas before marking ready.");
    }
    if (ideas.length > MAX_OPTIONS) {
      throw createError(400, "TOO_MANY_CONCEPTS", `Each player can add up to ${MAX_OPTIONS} ideas.`);
    }
    if (room.gameMode === "telephone") {
      const title = temporaryTitleSchema.parse(temporaryTitle ?? "");
      round.telephoneTitles ??= {};
      round.telephoneTitles[player.id] = title;
    }
    round.conceptsByPlayerId[player.id] = ideas;
    if (Object.keys(round.conceptsByPlayerId).length < room.players.length) {
      return this.changed(room);
    }

    if (room.gameMode === "telephone") {
      // Pass each intact list twice around a shuffled circle. Every player gets
      // one turn per phase, and each list has three distinct contributors.
      const ids = shuffle(room.players.map(candidate => candidate.id));
      const lists = ids.map((itemWriterId, index) => ({
        itemWriterId,
        rankerId: ids[(index + 1) % ids.length],
        titleWriterId: ids[(index + 2) % ids.length],
        placements: round.conceptsByPlayerId[itemWriterId].map(() => null),
        ranked: false,
        title: "",
        titled: false
      }));
      round.telephone = { lists: shuffle(lists), revealed: false };
      room.phase = "ranking";
      round.phaseId = randomUUID();
      return this.changed(room);
    }

    const pool = distinctConcepts(Object.values(round.conceptsByPlayerId).flat());

    // Cycle through one shuffled pool so nobody gets the same item twice.
    shuffle(pool);
    const perPlayer = Math.floor(pool.length / room.players.length);
    const count = Math.max(MIN_CONCEPTS, Math.min(MAX_CHAOS_ITEMS, perPlayer));
    for (const [index, candidate] of room.players.entries()) {
      const options = Array.from({ length: count }, (_, i) => pool[(index * count + i) % pool.length]);
      const tiers = DEFAULT_TIERS.slice(0, count);
      round.draftsByPlayerId[candidate.id] = {
        ...createInitialDraft(),
        tiers,
        options,
        placements: options.map(() => null)
      };
    }
    room.phase = "authoring";
    round.phaseId = randomUUID();
    round.authoringDeadline = room.authoringSeconds ? Date.now() + room.authoringSeconds * 1000 : null;
    return this.changed(room);
  }

  saveTelephone(code: string, playerToken: string, input: TelephoneInput) {
    const room = this.requireRoom(code);
    const player = this.requirePlayer(room, playerToken);
    const round = this.requireRound(room);
    const { phaseId, draft, submit } = telephoneSchema.parse(input);
    if (!round.telephone || round.phaseId !== phaseId || (room.phase !== "ranking" && room.phase !== "titling")) {
      throw createError(409, "STALE_TELEPHONE", "That turn has ended.");
    }

    const { lists } = round.telephone;
    const list = telephoneTurn(lists, room.phase, player.id);
    if (room.phase === "ranking") {
      if (list.ranked) return room;
      if (!("placements" in draft) || draft.placements.length !== list.placements.length ||
          (submit && draft.placements.includes(null))) {
        throw createError(400, "INVALID_RANKING", "Rank every item before passing the list on.");
      }
      list.placements = draft.placements;
      list.ranked = submit;
      if (lists.every(entry => entry.ranked)) {
        room.phase = "titling";
        round.phaseId = randomUUID();
      }
    } else {
      if (list.titled) return room;
      if (!("title" in draft) || (submit && !draft.title)) {
        throw createError(400, "INVALID_TITLE", "Write a title before submitting.");
      }
      list.title = draft.title;
      list.titled = submit;
      if (lists.every(entry => entry.titled)) {
        room.phase = "review";
      }
    }
    return this.changed(room);
  }

  saveOwnList(code: string, playerToken: string, draftInput: TierListInput, submit: boolean) {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    const round = this.requireRound(room);

    if (room.phase !== "authoring" && room.phase !== "judging") {
      throw createError(400, "NOT_AUTHORING", "The room is not in the authoring phase.");
    }

    if (room.quickCreatorIds && !round.draftsByPlayerId[player.id]) {
      throw createError(403, "NOT_CREATOR", "Only selected creators can write a list this round.");
    }
    const judgeId = room.answerKey?.judgeId;
    const creatorId = room.answerKey?.creatorId ?? judgeId;
    if (judgeId && player.id !== (room.phase === "judging" ? judgeId : creatorId)) {
      throw createError(403, "WRONG_ROLE", "Only the assigned player can edit this list.");
    }

    if (!submit && round.authoredListsByPlayerId[player.id]) {
      return room;
    }

    const validated = submit ? tierListSchema.parse(draftInput) : tierListDraftSchema.parse(draftInput);
    if (room.phase === "judging") {
      const source = round.draftsByPlayerId[player.id];
      if (validated.title !== source.title ||
          validated.tiers.length !== source.tiers.length || validated.tiers.some((tier, i) => tier !== source.tiers[i]) ||
          validated.options.length !== source.options.length || validated.options.some((item, i) => item !== source.options[i])) {
        throw createError(400, "LIST_LOCKED", "Rank the creator’s list without changing it.");
      }
    }
    if (room.gameMode === "chaos") {
      const assigned = round.draftsByPlayerId[player.id].options;
      if (validated.options.length !== assigned.length || assigned.some((item, index) => item !== validated.options[index])) {
        throw createError(400, "CHAOS_ITEMS_LOCKED", "Rank the items you were dealt without changing them.");
      }
    }
    const normalizedPlacements = validated.options.map((option, index) => option ? validated.placements[index] : null);
    const draft: AuthoringDraft = {
      title: validated.title,
      tiers: validated.tiers,
      options: validated.options,
      placements: normalizedPlacements,
      submitted: false,
      updatedAt: Date.now()
    };

    if (judgeId && player.id !== judgeId) {
      // Only the list structure crosses from a separate creator to the judge.
      draft.placements = draft.options.map(() => null);
      if (submit) {
        round.draftsByPlayerId = { [judgeId]: draft };
        room.phase = "judging";
        round.phaseId = randomUUID();
      } else {
        round.draftsByPlayerId[player.id] = draft;
      }
      return this.changed(room);
    }

    if (submit) {
      if (normalizedPlacements.some((value) => value === null || value >= validated.tiers.length)) {
        throw createError(400, "UNFINISHED_SELF_ANSWER", "You need to place every option before submitting.");
      }

      const selfAnswer: Answer = {
        playerId: player.id,
        authorId: player.id,
        placements: [...normalizedPlacements],
        starRating: null,
        submitted: true,
        finalized: false,
        updatedAt: Date.now()
      };

      const authoredList: AuthoredTierList = {
        authorId: player.id,
        title: validated.title,
        tiers: validated.tiers,
        options: validated.options,
        selfAnswer,
        submittedAt: Date.now()
      };

      round.draftsByPlayerId[player.id] = {
        ...draft,
        submitted: true
      };
      round.authoredListsByPlayerId[player.id] = authoredList;
    } else {
      round.draftsByPlayerId[player.id] = draft;
    }

    if (room.gameMode === "titleFight" && submit) {
      round.titleFight = {
        drafts: {}, votes: {},
        entries: [{ id: randomUUID(), playerId: player.id, title: draft.title }]
      };
      round.phaseId = randomUUID();
      room.phase = "bluffing";
    } else {
      this.maybeAdvanceFromAuthoring(room);
    }
    return this.changed(room);
  }

  playTitleFight(code: string, playerToken: string, input: TitleFightInput) {
    const room = this.requireRoom(code);
    const player = this.requirePlayer(room, playerToken);
    const round = this.requireRound(room);
    const fight = round.titleFight;
    const move = titleFightSchema.parse(input);
    if (!fight || move.phaseId !== round.phaseId || room.phase !== (move.action === "vote" ? "voting" : "bluffing")) {
      throw createError(409, "STALE_FIGHT", "That turn has ended.");
    }
    const judgeId = room.answerKey!.judgeId;
    if (player.id === judgeId) {
      throw createError(403, "JUDGE_CANNOT_PLAY", "The judge sits out writing and voting.");
    }

    if (move.action === "vote") {
      if (fight.votes[player.id]) throw createError(409, "ALREADY_VOTED", "Your vote is locked in.");
      const entry = fight.entries.find(candidate => candidate.id === move.choiceId);
      if (!entry || entry.playerId === player.id) {
        throw createError(400, "INVALID_VOTE", "Choose a title from your ballot.");
      }
      fight.votes[player.id] = entry.id;
      if (Object.keys(fight.votes).length === room.players.length - 1) {
        room.phase = "review";
      }
    } else {
      if (fight.entries.some(entry => entry.playerId === player.id)) {
        throw createError(409, "ALREADY_BLUFFED", "Your title is locked in.");
      }
      if (move.action === "draft") {
        fight.drafts[player.id] = move.title;
        return this.changed(room);
      }
      const key = titleKey(move.title);
      const match = fight.entries.find(entry => titleKey(entry.title) === key);
      if (match?.playerId === judgeId) {
        throw createError(400, "REAL_TITLE", "too close to the real answer");
      }
      if (match) {
        throw createError(400, "DUPLICATE_TITLE", "Someone already submitted that title. Try another.");
      }
      delete fight.drafts[player.id];
      fight.entries.push({ id: randomUUID(), playerId: player.id, title: move.title });
      if (fight.entries.length === room.players.length) {
        shuffle(fight.entries);
        round.phaseId = randomUUID();
        room.phase = "voting";
      }
    }
    return this.changed(room);
  }

  savePeerAnswer(code: string, playerToken: string, authorId: string, input: AnswerInput, submit: boolean) {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    const round = this.requireRound(room);

    if (room.phase !== "peerAnswering") {
      throw createError(400, "NOT_PEER_PHASE", "The room is not in peer answering.");
    }

    const authoredList = round.authoredListsByPlayerId[authorId];
    if (!authoredList || authorId === player.id) {
      throw createError(404, "LIST_NOT_FOUND", "That tier list is not available.");
    }

    const answer = round.answersByAuthorId[authorId]?.[player.id];
    if (answer?.submitted) {
      return room;
    }
    if (!answer) {
      throw createError(404, "ANSWER_NOT_FOUND", "No answer slot exists for that player.");
    }

    if (room.secondsPerList && pendingList(round, player.id) !== authorId) {
      throw createError(409, "NOT_CURRENT_LIST", "Answer your current list first.");
    }

    const validated = answerSchema.parse(input);
    if (validated.placements.length !== authoredList.options.length) {
      throw createError(400, "MISMATCHED_PLACEMENTS", "Placements must match the option count.");
    }

    if (submit) {
      if (validated.placements.some((value) => value === null || value >= authoredList.tiers.length)) {
        throw createError(400, "UNFINISHED_PEER_ANSWER", "Place every option before submitting.");
      }
      if (!room.answerKey && validated.starRating === null) {
        throw createError(400, "STAR_RATING_REQUIRED", "Give the list a star rating before submitting.");
      }
    }

    answer.placements = [...validated.placements];
    answer.starRating = room.answerKey ? null : validated.starRating;
    answer.submitted = submit || answer.submitted;
    answer.updatedAt = Date.now();

    if (submit) {
      if (room.answerKey) {
        answer.elapsedMs = Math.max(0, answer.updatedAt - authoredList.submittedAt - (round.guessPauseMs ?? 0));
      }
      round.guessOrder?.push(player.id);
      this.startListTimer(room, player.id);
    }
    this.maybeAdvanceFromPeerAnswering(room);
    return this.changed(room);
  }

  submitPrediction(code: string, playerToken: string, promptId: string, tier: number) {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    const round = this.requireRound(room);
    const prompt = round.predictions[player.id]?.find(entry => entry.guess === null);
    if (room.phase !== "predictions" || !prompt || prompt.id !== promptId) {
      throw createError(409, "STALE_PREDICTION", "That prediction is no longer active.");
    }
    if (!Number.isInteger(tier) || tier < 0 || tier >= prompt.tiers.length) {
      throw createError(400, "INVALID_TIER", "Pick a tier from this list.");
    }

    prompt.guess = tier;
    if (Object.values(round.predictions).every(queue => queue.every(entry => entry.guess !== null))) {
      room.phase = "review";
    }
    return this.changed(room);
  }

  saveReviewAnswer(code: string, playerToken: string, input: AnswerInput & { reviewId: string }) {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    const round = this.requireRound(room);

    if (room.phase !== "review" || round.telephone || room.answerKey) {
      throw createError(400, "NOT_REVIEWING", "The room is not in review.");
    }

    if (input.reviewId !== round.reviewId) {
      throw createError(409, "STALE_REVIEW", "Review has moved on. Your edit was not saved.");
    }
    const currentAuthorId = round.reviewOrder[round.currentReviewIndex];
    const authoredList = round.authoredListsByPlayerId[currentAuthorId];
    const answer = round.answersByAuthorId[currentAuthorId]?.[player.id];
    if (!authoredList || !answer) {
      throw createError(404, "REVIEW_TARGET_MISSING", "The current review target could not be found.");
    }

    const validated = answerSchema.parse(input);
    if (validated.placements.length !== authoredList.options.length) {
      throw createError(400, "MISMATCHED_PLACEMENTS", "Placements must match the option count.");
    }
    if (validated.placements.some((value) => value === null || value >= authoredList.tiers.length)) {
      throw createError(400, "UNFINISHED_REVIEW_ANSWER", "Every option needs a placement during review.");
    }
    if (player.id !== currentAuthorId && validated.starRating === null) {
      throw createError(400, "STAR_RATING_REQUIRED", "A star rating is required for non-self answers.");
    }

    answer.placements = [...validated.placements];
    answer.starRating = player.id === currentAuthorId ? null : validated.starRating;
    answer.updatedAt = Date.now();
    return this.changed(room);
  }

  revealOriginalTitle(code: string, playerToken: string, reviewId: string) {
    const room = this.requireRoom(code);
    this.assertHost(room, this.requirePlayer(room, playerToken).id);
    const round = this.requireRound(room);
    const telephone = round.telephone;
    if (room.phase !== "review" || !telephone?.revealed || round.reviewId !== reviewId ||
        !round.telephoneTitles?.[telephone.lists[round.currentReviewIndex].itemWriterId]) {
      throw createError(409, "ORIGINAL_UNAVAILABLE", "Reveal the final title first.");
    }
    telephone.originalRevealed = true;
    round.reviewId = randomUUID();
    return this.changed(room);
  }

  advanceReview(code: string, playerToken: string, reviewId?: string) {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    const round = this.requireRound(room);

    this.assertHost(room, player.id);
    if (room.phase !== "review") {
      throw createError(400, "NOT_REVIEWING", "The room is not in review.");
    }

    if (room.answerKey) {
      room.phase = "awards";
      return this.changed(room);
    }

    if (round.telephone) {
      if (reviewId !== round.reviewId) {
        throw createError(409, "STALE_REVIEW", "The reveal has already moved on.");
      }
      if (!round.telephone.revealed) {
        round.telephone.revealed = true;
      } else if (round.currentReviewIndex < round.telephone.lists.length - 1) {
        round.currentReviewIndex += 1;
        round.telephone.revealed = false;
        round.telephone.originalRevealed = false;
      } else {
        throw createError(409, "REVIEW_COMPLETE", "All titles have been revealed.");
      }
      round.reviewId = randomUUID();
      return this.changed(room);
    }

    const currentAuthorId = round.reviewOrder[round.currentReviewIndex];
    const authoredList = round.authoredListsByPlayerId[currentAuthorId];
    const answers = Object.values(round.answersByAuthorId[currentAuthorId] ?? {});
    for (const answer of answers) {
      if (answer.placements.length !== authoredList.options.length || answer.placements.some((value) => value === null)) {
        throw createError(400, "UNFINISHED_REVIEW_ANSWER", "Every player must have a complete answer before moving on.");
      }
      if (answer.playerId !== currentAuthorId && answer.starRating === null) {
        throw createError(400, "MISSING_REVIEW_STAR", "Every non-author answer needs a star rating before moving on.");
      }
      answer.finalized = true;
      answer.submitted = true;
    }

    if (round.currentReviewIndex >= round.reviewOrder.length - 1) {
      room.phase = "awards";
      round.awards = computeAwards(room);
    } else {
      round.currentReviewIndex += 1;
      round.reviewId = randomUUID();
    }
    return this.changed(room);
  }

  playAgain(code: string, playerToken: string) {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    this.assertHost(room, player.id);
    const round = room.round;
    const telephoneFinished = room.phase === "review" && round?.telephone?.revealed &&
      round.currentReviewIndex === round.telephone.lists.length - 1;
    if (room.phase !== "awards" && !telephoneFinished) {
      throw createError(400, "NOT_FINISHED", "Finish this round before returning to the lobby.");
    }

    // The authenticated host can send this request while their socket is reconnecting
    // (e.g. a browser confirmation dialog paused socket heartbeats).
    room.players = room.players.filter(candidate => candidate.connected || candidate.id === player.id);

    room.phase = "lobby";
    room.round = null;
    if (room.quickCreatorIds) {
      room.quickCreatorIds = room.quickCreatorIds.filter(id => validRoleChoice(room, id));
    }
    if (room.answerKey) {
      const settings = round?.randomRoleSettings;
      room.answerKey = settings && validRoleChoice(room, settings.judgeId) && validRoleChoice(room, settings.creatorId)
        ? settings
        : { judgeId: null, creatorId: null };
    }
    return this.changed(room);
  }

  private startListTimer(room: Room, playerId: string) {
    const round = this.requireRound(room);
    if (room.secondsPerList && pendingList(round, playerId)) {
      round.answerDeadlines[playerId] = Date.now() + room.secondsPerList * 1000;
    } else {
      delete round.answerDeadlines[playerId];
    }
  }

  controlTimer(code: string, playerToken: string, phaseId: string, action: "extend" | "end") {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    this.assertHost(room, player.id);
    const round = this.requireRound(room);
    if (room.answerKey && room.phase === "peerAnswering" && phaseId === round.phaseId && action === "end") {
      // Only explicit submissions count. Never promote an autosave to a timed guess.
      room.phase = "review";
      return this.changed(room);
    }
    if (getPhaseTimer(room, player.id)?.id !== phaseId) {
      throw createError(409, "STALE_TIMER", "This timer is no longer active.");
    }

    if (action === "extend") {
      const now = Date.now();
      if (room.phase === "authoring" && round.authoringDeadline !== null) {
        round.authoringDeadline = Math.max(now, round.authoringDeadline) + 60_000;
      } else {
        for (const [id, deadline] of Object.entries(round.answerDeadlines)) {
          round.answerDeadlines[id] = Math.max(now, deadline) + 60_000;
        }
      }
    } else if (room.phase === "authoring") {
      this.finishAuthoring(room);
    } else {
      this.finishPeerAnswers(room);
    }
    return this.changed(room);
  }

  private finishAuthoring(room: Room) {
    const round = this.requireRound(room);
    // Use the normal submission path so that a saved list must meet the same rules.
    for (const player of room.players) {
      const draft = round.draftsByPlayerId[player.id];
      if (!draft || draft.submitted) {
        continue;
      }
      const parsed = tierListSchema.safeParse(draft);
      if (parsed.success && parsed.data.placements.every(tier => tier !== null && tier < draft.tiers.length)) {
        this.saveOwnList(room.code, player.playerToken, parsed.data, true);
      }
    }
    if (room.phase !== "authoring") {
      return;
    }
    if (!Object.keys(round.authoredListsByPlayerId).length) {
      throw createError(409, "NO_LISTS", "At least one complete list is needed. Add time so a player can finish.");
    }
    this.maybeAdvanceFromAuthoring(room, true);
  }

  private finishPeerAnswers(room: Room) {
    const round = this.requireRound(room);
    for (const [authorId, answers] of Object.entries(round.answersByAuthorId)) {
      const list = round.authoredListsByPlayerId[authorId];
      for (const answer of Object.values(answers)) {
        if (answer.submitted) {
          continue;
        }
        if (answer.starRating !== null && answer.placements.every(tier => tier !== null && tier < list.tiers.length)) {
          answer.submitted = true;
        } else {
          // Only complete answers can enter review, prediction prompts or awards.
          delete answers[answer.playerId];
        }
      }
    }
    this.maybeAdvanceFromPeerAnswering(room);
  }

  private maybeAdvanceFromAuthoring(room: Room, force = false) {
    const round = this.requireRound(room);
    const allSubmitted = room.answerKey?.judgeId
      ? Boolean(round.authoredListsByPlayerId[room.answerKey.judgeId])
      : Object.keys(round.draftsByPlayerId).every(id => round.authoredListsByPlayerId[id]);
    if (!force && !allSubmitted) {
      return;
    }

    room.phase = "peerAnswering";
    if (room.answerKey) round.guessOrder = [];
    round.phaseId = randomUUID();
    round.reviewOrder = room.players.map(player => player.id).filter(id => round.authoredListsByPlayerId[id]);
    round.currentReviewIndex = 0;

    for (const authoredList of Object.values(round.authoredListsByPlayerId)) {
      const answersByPlayerId: Record<string, Answer> = {};
      for (const player of room.players) {
        if (player.id === authoredList.authorId) {
          answersByPlayerId[player.id] = {
            ...authoredList.selfAnswer,
            placements: [...authoredList.selfAnswer.placements],
            finalized: false
          };
        } else {
          answersByPlayerId[player.id] = {
            playerId: player.id,
            authorId: authoredList.authorId,
            placements: Array(authoredList.options.length).fill(null),
            starRating: null,
            submitted: false,
            finalized: false,
            updatedAt: Date.now()
          };
        }
      }
      round.answersByAuthorId[authoredList.authorId] = answersByPlayerId;
    }

    for (const player of room.players) {
      this.startListTimer(room, player.id);
    }
    this.maybeAdvanceFromPeerAnswering(room);
  }

  private maybeAdvanceFromPeerAnswering(room: Room) {
    const round = this.requireRound(room);
    if (room.phase !== "peerAnswering") {
      return;
    }

    const allSubmitted = Object.values(round.answersByAuthorId).every((answersByPlayerId) =>
      Object.values(answersByPlayerId).every((answer) => answer.playerId === answer.authorId || answer.submitted)
    );

    if (allSubmitted) {
      if (room.answerKey) {
        room.phase = "review";
        return;
      }
      round.submittedMatches = submittedMatches(round, room.players);
      round.predictions = createPredictions(room, round);
      room.phase = Object.values(round.predictions).some(queue => queue.length > 0) ? "predictions" : "review";
      round.currentReviewIndex = 0;
    }
  }

  private generateRoomCode() {
    for (let attempt = 0; attempt < 5000; attempt += 1) {
      let code = "";
      for (let index = 0; index < 4; index += 1) {
        code += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
      }
      if (!this.roomsByCode.has(code)) {
        return code;
      }
    }
    throw createError(500, "CODE_GENERATION_FAILED", "Unable to generate a room code.");
  }

  private requireRound(room: Room) {
    if (!room.round) {
      throw createError(400, "ROUND_NOT_STARTED", "This room does not have an active round.");
    }
    return room.round;
  }

  private requireRoom(code: string) {
    const room = this.roomsByCode.get(normalizeCode(code));
    if (!room) {
      throw createError(404, "ROOM_NOT_FOUND", "Room not found.");
    }
    return room;
  }

  private requirePlayer(room: Room, playerToken: string) {
    const player = room.players.find((candidate) => candidate.playerToken === playerToken);
    if (!player) {
      throw createError(401, "PLAYER_SESSION_NOT_FOUND", "Player session not found.");
    }
    return player;
  }

  private requirePlayerRoom(code: string, playerToken: string) {
    const room = this.requireRoom(code);
    this.requirePlayer(room, playerToken);
    return room;
  }

  private assertHost(room: Room, playerId: string) {
    if (room.hostPlayerId !== playerId) {
      throw createError(403, "HOST_ONLY", "Only the host can do that.");
    }
  }
}

function pendingList(round: NonNullable<Room["round"]>, playerId: string) {
  return round.reviewOrder.find(id => id !== playerId && !round.answersByAuthorId[id][playerId].submitted);
}

function getPhaseTimer(room: Room, playerId: string) {
  const round = room.round;
  if (!round) {
    return null;
  }
  const sharedDeadline = round.authoringDeadline;
  if (room.phase === "authoring" && sharedDeadline !== null) {
    return {
      id: round.phaseId,
      serverNow: Date.now(),
      deadline: sharedDeadline,
      active: room.players.filter(player => round.draftsByPlayerId[player.id] && !round.authoredListsByPlayerId[player.id])
        .map(player => ({ username: player.username, deadline: sharedDeadline }))
    };
  }
  if (room.phase === "peerAnswering" && room.secondsPerList) {
    return {
      id: round.phaseId,
      serverNow: Date.now(),
      deadline: round.answerDeadlines[playerId] ?? null,
      active: room.players.filter(player => round.answerDeadlines[player.id] !== undefined)
        .map(player => ({ username: player.username, deadline: round.answerDeadlines[player.id] }))
    };
  }
  return null;
}

function serializeSession(room: Room, playerId: string): SessionResponse {
  const currentPlayer = room.players.find((player) => player.id === playerId);
  if (!currentPlayer) {
    throw createError(401, "PLAYER_SESSION_NOT_FOUND", "Player session not found.");
  }

  const round = room.round;
  const playerSummaries = room.players.map((player) => {
    const selfSubmitted = Boolean(round?.authoredListsByPlayerId[player.id]);
    let telephoneReady: boolean | undefined;
    if (round?.telephone && (room.phase === "ranking" || room.phase === "titling")) {
      const list = telephoneTurn(round.telephone.lists, room.phase, player.id);
      telephoneReady = room.phase === "ranking" ? list.ranked : list.titled;
    }
    let peerSubmittedCount = 0;
    let peerTotalCount = 0;
    if (round) {
      for (const [authorId, answersByPlayerId] of Object.entries(round.answersByAuthorId)) {
        if (authorId === player.id) {
          continue;
        }
        const answer = answersByPlayerId[player.id];
        if (answer) {
          peerTotalCount += 1;
          if (answer.submitted) {
            peerSubmittedCount += 1;
          }
        }
      }
    }

    return {
      id: player.id,
      username: player.username,
      isHost: player.isHost,
      connected: player.connected,
      ideasReady: Boolean(round?.conceptsByPlayerId[player.id]),
      telephoneReady,
      selfSubmitted,
      peerSubmittedCount,
      peerTotalCount
    };
  });

  const baseRoom = {
    code: room.code,
    maxPlayers: room.maxPlayers,
    phase: room.phase,
    gameMode: room.gameMode,
    maxLists: room.maxLists,
    quickCreatorIds: room.quickCreatorIds && (round ? Object.keys(round.draftsByPlayerId) : [...room.quickCreatorIds]),
    answerKey: room.answerKey && { ...room.answerKey },
    predictionsPerList: room.predictionsPerList,
    authoringSeconds: room.authoringSeconds,
    secondsPerList: room.secondsPerList,
    timer: getPhaseTimer(room, playerId),
    canStart: room.phase === "lobby" && currentPlayer.isHost && room.players.length >= minimumPlayers(room.gameMode) && rolesReady(room),
    canAdvanceReview: room.phase === "review" && currentPlayer.isHost,
    hostConnected: room.players.some((player) => player.id === room.hostPlayerId && player.connected),
    joinAllowed: canJoin(room)
  } as const;

  if (room.phase === "lobby" || !round) {
    return {
      room: baseRoom,
      currentPlayer: {
        id: currentPlayer.id,
        username: currentPlayer.username,
        isHost: currentPlayer.isHost
      },
      players: playerSummaries,
      view: { kind: "lobby" }
    };
  }

  if (room.phase === "concepts") {
    const submissions = round.conceptsByPlayerId;
    return {
      room: baseRoom,
      currentPlayer: { id: currentPlayer.id, username: currentPlayer.username, isHost: currentPlayer.isHost },
      players: playerSummaries,
      view: {
        kind: "concepts",
        phaseId: round.phaseId,
        ready: playerId in submissions,
        readyCount: Object.keys(submissions).length,
        poolSize: room.gameMode === "telephone" ? 0 : distinctConcepts(Object.values(submissions).flat()).length,
        temporaryTitle: round.telephoneTitles?.[playerId],
        concepts: [...(submissions[playerId] ?? [])]
      }
    };
  }

  if (round.telephone) {
    const { lists, revealed } = round.telephone;
    const base = {
      room: baseRoom,
      currentPlayer: { id: currentPlayer.id, username: currentPlayer.username, isHost: currentPlayer.isHost },
      players: playerSummaries
    };
    if (room.phase === "ranking" || room.phase === "titling") {
      const list = telephoneTurn(lists, room.phase, playerId);
      return {
        ...base,
        view: {
          kind: room.phase,
          phaseId: round.phaseId,
          ready: room.phase === "ranking" ? list.ranked : list.titled,
          readyCount: playerSummaries.filter(player => player.telephoneReady).length,
          tiers: [...DEFAULT_TIERS],
          options: [...round.conceptsByPlayerId[list.itemWriterId]],
          placements: [...list.placements],
          // The final writer sees only their own draft, never the ranker's prompt.
          title: room.phase === "titling" ? list.title : round.telephoneTitles?.[list.itemWriterId] ?? ""
        }
      };
    }

    const list = lists[round.currentReviewIndex];
    const original = round.telephoneTitles?.[list.itemWriterId];
    const name = (id: string) => room.players.find(player => player.id === id)!.username;
    return {
      ...base,
      view: {
        kind: "telephoneReview",
        reviewId: round.reviewId,
        reviewIndex: round.currentReviewIndex,
        totalReviews: lists.length,
        tiers: [...DEFAULT_TIERS],
        options: [...round.conceptsByPlayerId[list.itemWriterId]],
        placements: [...list.placements],
        itemWriter: name(list.itemWriterId),
        ranker: name(list.rankerId),
        titleWriter: name(list.titleWriterId),
        title: revealed ? list.title : null,
        // Omit the control for older recovered rounds with no original title.
        originalTitle: revealed && original ? (round.telephone.originalRevealed ? original : null) : undefined
      }
    };
  }

  if (room.answerKey?.judgeId) {
    const base = {
      room: baseRoom,
      currentPlayer: { id: currentPlayer.id, username: currentPlayer.username, isHost: currentPlayer.isHost },
      players: playerSummaries
    };
    if (round.titleFight) {
      return { ...base, view: titleFightView(round, room.players, room.answerKey.judgeId, playerId, room.phase) };
    }
    if (room.phase === "review" || room.phase === "awards") {
      return { ...base, view: answerKeyResults(round, room.players, room.answerKey.judgeId) };
    }
    if ((room.phase === "authoring" || room.phase === "judging") && !round.draftsByPlayerId[playerId]) {
      return { ...base, view: { kind: "answerKeyWaiting" } };
    }
  }

  if (room.phase === "authoring" || room.phase === "judging") {
    if (room.quickCreatorIds && !round.draftsByPlayerId[playerId]) {
      return {
        room: baseRoom,
        currentPlayer: { id: currentPlayer.id, username: currentPlayer.username, isHost: currentPlayer.isHost },
        players: playerSummaries,
        view: { kind: "quickClassicWaiting" }
      };
    }
    const draft = round.draftsByPlayerId[playerId] ?? createInitialDraft();
    const readyCount = Object.keys(round.authoredListsByPlayerId).length;
    return {
      room: baseRoom,
      currentPlayer: {
        id: currentPlayer.id,
        username: currentPlayer.username,
        isHost: currentPlayer.isHost
      },
      players: playerSummaries,
      view: {
        kind: "authoring",
        submitted: draft.submitted,
        readyCount,
        totalCount: room.answerKey ? 1 : Object.keys(round.draftsByPlayerId).length,
        draft: cloneDraftWithTimestamps(draft)
      }
    };
  }

  if (room.phase === "peerAnswering") {
    const peerAuthorIds = round.reviewOrder.filter(id => id !== playerId);
    const currentAuthorId = pendingList(round, playerId) ?? null;
    const currentList = currentAuthorId ? round.authoredListsByPlayerId[currentAuthorId] : null;
    const currentAnswer = currentAuthorId ? round.answersByAuthorId[currentAuthorId]?.[playerId] ?? null : null;
    const completedCount = peerAuthorIds.filter((authorId) => round.answersByAuthorId[authorId]?.[playerId]?.submitted).length;

    return {
      room: baseRoom,
      currentPlayer: {
        id: currentPlayer.id,
        username: currentPlayer.username,
        isHost: currentPlayer.isHost
      },
      players: playerSummaries,
      view: {
        kind: "peerAnswering",
        phaseId: round.phaseId,
        waiting: currentAuthorId === null,
        completedCount,
        totalCount: peerAuthorIds.length,
        currentList: currentList
          ? {
              authorId: currentList.authorId,
              authorUsername: room.players.find((player) => player.id === currentList.authorId)?.username ?? "Unknown",
              title: currentList.title,
              tiers: [...currentList.tiers],
              options: [...currentList.options]
            }
          : null,
        answer: currentAnswer
          ? {
              ...currentAnswer,
              placements: [...currentAnswer.placements]
            }
          : null
      }
    };
  }

  if (room.phase === "predictions") {
    const queue = round.predictions[playerId];
    const next = queue.find(entry => entry.guess === null);
    return {
      room: baseRoom,
      currentPlayer: { id: currentPlayer.id, username: currentPlayer.username, isHost: currentPlayer.isHost },
      players: playerSummaries,
      view: {
        kind: "predictions",
        prompt: next ? {
          id: next.id,
          title: next.title,
          author: next.author,
          target: next.target,
          item: next.item,
          tiers: [...next.tiers]
        } : null,
        completed: queue.filter(entry => entry.guess !== null).length,
        total: queue.length,
        ready: Object.values(round.predictions).filter(entries => entries.every(entry => entry.guess !== null)).length
      }
    };
  }

  if (room.phase === "review") {
    const currentAuthorId = round.reviewOrder[round.currentReviewIndex];
    const currentList = round.authoredListsByPlayerId[currentAuthorId];
    const answerOptions = Object.values(round.answersByAuthorId[currentAuthorId]).map((answer) => ({
      playerId: answer.playerId,
      username: room.players.find((player) => player.id === answer.playerId)?.username ?? "Unknown",
      placements: [...answer.placements],
      starRating: answer.starRating
    }));

    return {
      room: baseRoom,
      currentPlayer: {
        id: currentPlayer.id,
        username: currentPlayer.username,
        isHost: currentPlayer.isHost
      },
      players: playerSummaries,
      view: {
        kind: "review",
        reviewId: round.reviewId,
        reviewIndex: round.currentReviewIndex,
        totalReviews: round.reviewOrder.length,
        currentList: {
          authorId: currentList.authorId,
          authorUsername: room.players.find((player) => player.id === currentAuthorId)?.username ?? "Unknown",
          title: currentList.title,
          tiers: [...currentList.tiers],
          options: [...currentList.options]
        },
        answerOptions,
        editablePlayerId: round.answersByAuthorId[currentAuthorId][playerId] ? playerId : ""
      }
    };
  }

  return {
    room: baseRoom,
    currentPlayer: {
      id: currentPlayer.id,
      username: currentPlayer.username,
      isHost: currentPlayer.isHost
    },
    players: playerSummaries,
    view: {
      kind: "awards",
      predictions: predictionResults(round.predictions[playerId]),
      predictionScore: round.predictions[playerId].length
        ? scorePredictions(currentPlayer.username, round.predictions[playerId])
        : null,
      awards: round.awards ?? computeAwards(room)
    }
  };
}

export function isHttpError(error: unknown): error is HttpError {
  return error instanceof HttpError;
}
