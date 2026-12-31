import { shuffle } from "./shuffle.js";
import { randomUUID } from "node:crypto";
import { createPredictions, predictionResults, scorePredictions } from "./predictions.js";
import { computeAwards } from "./scoring.js";
import {
  DEFAULT_TIERS,
  MAX_OPTIONS,
  type GameMode,
  MAX_ROOM_PLAYERS,
  MIN_ROOM_PLAYERS,
  ROOM_CODE_ALPHABET,
  type Answer,
  type AnswerInput,
  type AuthoredTierList,
  type AuthoringDraft,
  type Room,
  type RoomMutationResult,
  type SessionResponse,
  type TierListInput
} from "./types.js";
import { answerSchema, createInitialDraft, tierListDraftSchema, tierListSchema } from "./validation.js";

interface TimerSettings {
  authoringSeconds: number;
  secondsPerList: number;
}

export interface GameStore {
  submitConcepts(code: string, playerToken: string, phaseId: string, concepts: string[]): Room;
  controlTimer(code: string, playerToken: string, phaseId: string, action: "extend" | "end"): Room;
  createRoom(hostUsername: string, maxPlayers: number, predictionsPerList?: number, timers?: TimerSettings, gameMode?: GameMode): RoomMutationResult;
  joinRoom(code: string, username: string): RoomMutationResult;
  rejoinRoom(code: string, username: string): RoomMutationResult;
  subscribePlayer(code: string, playerToken: string, socketId: string): Room;
  disconnectSocket(socketId: string): Room | null;
  getSession(code: string, playerToken: string): SessionResponse;
  startGame(code: string, playerToken: string): Room;
  saveOwnList(code: string, playerToken: string, draft: TierListInput, submit: boolean): Room;
  savePeerAnswer(code: string, playerToken: string, authorId: string, input: AnswerInput, submit: boolean): Room;
  submitPrediction(code: string, playerToken: string, promptId: string, tier: number): Room;
  saveReviewAnswer(code: string, playerToken: string, input: AnswerInput & { reviewId: string }): Room;
  advanceReview(code: string, playerToken: string): Room;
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
  return room.phase === "lobby" || room.phase === "concepts" || (room.phase === "authoring" && room.gameMode === "classic");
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

const MIN_CHAOS_ITEMS = 5;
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

const EMPTY_ROOM_TTL = 30 * 60 * 1000;

export class InMemoryGameStore implements GameStore {
  private readonly roomsByCode = new Map<string, Room>();

  private readonly roomsBySocket = new Map<string, Room>();
  private readonly expiryTimers = new Map<Room, NodeJS.Timeout>();

  private updateExpiry(room: Room) {
    clearTimeout(this.expiryTimers.get(room));
    this.expiryTimers.delete(room);
    if (room.players.some((player) => player.socketId)) {
      return;
    }

    // Also cover rooms created over HTTP where no socket ever connects.
    const timer = setTimeout(() => {
      this.roomsByCode.delete(room.code);
      this.expiryTimers.delete(room);
    }, EMPTY_ROOM_TTL);
    this.expiryTimers.set(room, timer.unref());
  }

  createRoom(
    hostUsername: string,
    maxPlayers: number,
    predictionsPerList = 1,
    timers: TimerSettings = { authoringSeconds: 0, secondsPerList: 0 },
    gameMode: GameMode = "classic"
  ): RoomMutationResult {
    if (maxPlayers < MIN_ROOM_PLAYERS || maxPlayers > MAX_ROOM_PLAYERS) {
      throw createError(400, "INVALID_ROOM_SIZE", "Room size is out of range.");
    }

    const code = this.generateRoomCode();
    const hostId = randomUUID();
    const playerToken = randomUUID();
    const room: Room = {
      code,
      hostPlayerId: hostId,
      maxPlayers,
      gameMode,
      predictionsPerList,
      authoringSeconds: timers.authoringSeconds,
      secondsPerList: timers.secondsPerList,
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

    if (room.phase === "authoring" && room.round) {
      room.round.draftsByPlayerId[playerId] = createInitialDraft();
    }

    this.updateExpiry(room);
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
    return room;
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
    return room;
  }

  getSession(code: string, playerToken: string): SessionResponse {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    return serializeSession(room, player.id);
  }

  startGame(code: string, playerToken: string) {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    this.assertHost(room, player.id);

    if (room.phase !== "lobby") {
      throw createError(400, "ROOM_ALREADY_STARTED", "The game has already started.");
    }

    if (room.players.length < MIN_ROOM_PLAYERS) {
      throw createError(400, "NOT_ENOUGH_PLAYERS", "You need at least two players to start.");
    }

    room.phase = room.gameMode === "chaos" ? "concepts" : "authoring";
    room.round = {
      conceptsByPlayerId: {},
      phaseId: randomUUID(),
      authoringDeadline: room.phase === "authoring" && room.authoringSeconds ? Date.now() + room.authoringSeconds * 1000 : null,
      answerDeadlines: {},
      draftsByPlayerId: room.phase === "concepts"
        ? {}
        : Object.fromEntries(room.players.map(candidate => [candidate.id, createInitialDraft()])),
      authoredListsByPlayerId: {},
      answersByAuthorId: {},
      reviewId: randomUUID(),
      predictions: {},
      reviewOrder: [],
      currentReviewIndex: 0
    };

    return room;
  }

  submitConcepts(code: string, playerToken: string, phaseId: string, concepts: string[]) {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    const round = this.requireRound(room);
    if (room.phase !== "concepts" || round.phaseId !== phaseId) {
      throw createError(409, "STALE_CONCEPTS", "That idea round has already ended.");
    }

    const ideas = distinctConcepts([...(round.conceptsByPlayerId[player.id] ?? []), ...concepts]);
    if (ideas.length < MIN_CHAOS_ITEMS) {
      throw createError(400, "TOO_FEW_CONCEPTS", "Add at least 5 distinct ideas before marking ready.");
    }
    if (ideas.length > MAX_OPTIONS) {
      throw createError(400, "TOO_MANY_CONCEPTS", `Each player can add up to ${MAX_OPTIONS} ideas.`);
    }
    round.conceptsByPlayerId[player.id] = ideas;
    if (Object.keys(round.conceptsByPlayerId).length < room.players.length) {
      return room;
    }

    const pool = distinctConcepts(Object.values(round.conceptsByPlayerId).flat());

    // Cycle through one shuffled pool so nobody gets the same item twice.
    shuffle(pool);
    const perPlayer = Math.floor(pool.length / room.players.length);
    const count = Math.max(MIN_CHAOS_ITEMS, Math.min(MAX_CHAOS_ITEMS, perPlayer));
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
    return room;
  }

  saveOwnList(code: string, playerToken: string, draftInput: TierListInput, submit: boolean) {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    const round = this.requireRound(room);

    if (room.phase !== "authoring") {
      throw createError(400, "NOT_AUTHORING", "The room is not in the authoring phase.");
    }

    if (!submit && round.authoredListsByPlayerId[player.id]) {
      return room;
    }

    const validated = submit ? tierListSchema.parse(draftInput) : tierListDraftSchema.parse(draftInput);
    if (room.gameMode === "chaos") {
      const assigned = round.draftsByPlayerId[player.id].options;
      if (validated.options.length !== assigned.length || assigned.some((item, index) => item !== validated.options[index])) {
        throw createError(400, "CHAOS_ITEMS_LOCKED", "Rank the items you were dealt without changing them.");
      }
    }
    const normalizedPlacements = validated.placements.slice(0, validated.options.length);
    const draft: AuthoringDraft = {
      title: validated.title,
      tiers: validated.tiers,
      options: validated.options,
      placements: normalizedPlacements,
      submitted: false,
      updatedAt: Date.now()
    };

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

    this.maybeAdvanceFromAuthoring(room);
    return room;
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
      if (validated.starRating === null) {
        throw createError(400, "STAR_RATING_REQUIRED", "Give the list a star rating before submitting.");
      }
    }

    answer.placements = [...validated.placements];
    answer.starRating = validated.starRating;
    answer.submitted = submit || answer.submitted;
    answer.updatedAt = Date.now();

    if (submit) {
      this.startListTimer(room, player.id);
    }
    this.maybeAdvanceFromPeerAnswering(room);
    return room;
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
    return room;
  }

  saveReviewAnswer(code: string, playerToken: string, input: AnswerInput & { reviewId: string }) {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    const round = this.requireRound(room);

    if (room.phase !== "review") {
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
    return room;
  }

  advanceReview(code: string, playerToken: string) {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    const round = this.requireRound(room);

    this.assertHost(room, player.id);
    if (room.phase !== "review") {
      throw createError(400, "NOT_REVIEWING", "The room is not in review.");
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
    return room;
  }

  playAgain(code: string, playerToken: string) {
    const room = this.requirePlayerRoom(code, playerToken);
    const player = this.requirePlayer(room, playerToken);
    this.assertHost(room, player.id);
    if (room.phase !== "awards") {
      throw createError(400, "NOT_FINISHED", "Play again is only available after awards.");
    }

    room.players = room.players.filter((candidate) => candidate.connected);
    const hostStillPresent = room.players.some((candidate) => candidate.id === room.hostPlayerId);
    if (!hostStillPresent) {
      throw createError(400, "HOST_MISSING", "The host must still be connected to play again.");
    }

    room.phase = "lobby";
    room.round = null;
    return room;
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
    return room;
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
    const allSubmitted = room.players.every((player) => round.authoredListsByPlayerId[player.id]);
    if (!force && !allSubmitted) {
      return;
    }

    room.phase = "peerAnswering";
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
      active: room.players.filter(player => !round.authoredListsByPlayerId[player.id])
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
    predictionsPerList: room.predictionsPerList,
    authoringSeconds: room.authoringSeconds,
    secondsPerList: room.secondsPerList,
    timer: getPhaseTimer(room, playerId),
    canStart: room.phase === "lobby" && currentPlayer.isHost && room.players.length >= 2,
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
        poolSize: distinctConcepts(Object.values(submissions).flat()).length,
        concepts: [...(submissions[playerId] ?? [])]
      }
    };
  }

  if (room.phase === "authoring") {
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
        totalCount: room.players.length,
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
