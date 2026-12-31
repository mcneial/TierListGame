import { generateSuggestion, suggestionSchema, WordCountError } from "./suggestions.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import { ZodError } from "zod";
import type { Server as HttpServer } from "node:http";
import { Server as SocketIOServer } from "socket.io";
import { createHostAuthToken, getHostAuthCookieName, verifyHostAuthToken } from "./auth.js";
import { env } from "./env.js";
import { InMemoryGameStore, isHttpError, type GameStore } from "./game/store.js";
import {
  answerKeyRolesSchema,
  quickCreatorsSchema,
  answerSchema,
  reviewAnswerSchema,
  predictionSchema,
  timerActionSchema,
  conceptsSchema,
  createRoomSchema,
  hostAuthorizationSchema,
  joinRoomSchema,
  tierListDraftSchema,
  tierListSchema
} from "./game/validation.js";
import { InMemoryRateLimiter } from "./rateLimit.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDistPath = path.resolve(__dirname, "../../client/dist");

function getPlayerToken(request: express.Request) {
  const value = request.header("x-player-token");
  if (!value) {
    throw new Error("Missing player token.");
  }
  return value;
}

export function createApp(store: GameStore = new InMemoryGameStore()) {
  const app = express();
  const aiLimiter = new InMemoryRateLimiter(10);
  const serverAiLimiter = new InMemoryRateLimiter(200);
  const authRateLimiter = new InMemoryRateLimiter();
  let roomUpdateListener: ((roomCode: string, event: string) => void) | null = null;

  const notifyRoomUpdated = (roomCode: string, event: string) => {
    roomUpdateListener?.(roomCode, event);
  };

  app.use(
    cors({
      origin: true,
      credentials: true
    })
  );
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());

  app.post("/api/host/authorize", (request, response, next) => {
    try {
      const ip = request.ip ?? "unknown";
      if (authRateLimiter.isBlocked(ip)) {
        response.status(429).json({ error: "Too many attempts. Try again later." });
        return;
      }

      const { password } = hostAuthorizationSchema.parse(request.body);
      if (password !== env.hostGamePassword) {
        authRateLimiter.record(ip);
        response.status(401).json({ error: "That password was not accepted." });
        return;
      }

      response
        .cookie(getHostAuthCookieName(), createHostAuthToken(), {
          httpOnly: true,
          sameSite: "lax",
          secure: env.nodeEnv === "production",
          maxAge: 15 * 60 * 1000
        })
        .json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/rooms", (request, response, next) => {
    try {
      const hostCookie = request.cookies[getHostAuthCookieName()] as string | undefined;
      if (!verifyHostAuthToken(hostCookie)) {
        response.status(401).json({ error: "Host authorization is required." });
        return;
      }

      const { username, maxPlayers, predictionsPerList, authoringSeconds, secondsPerList, gameMode, maxLists } =
        createRoomSchema.parse(request.body);
      const result = store.createRoom(username, maxPlayers, predictionsPerList, { authoringSeconds, secondsPerList }, gameMode, maxLists);
      notifyRoomUpdated(result.room.code, "room:created");
      response.status(201).json({
        roomCode: result.room.code,
        playerToken: result.playerToken
      });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/rooms/:code/join", (request, response, next) => {
    try {
      const { username } = joinRoomSchema.parse(request.body);
      const result = store.joinRoom(request.params.code, username);
      notifyRoomUpdated(result.room.code, "player:joined");
      response.status(201).json({
        roomCode: result.room.code,
        playerToken: result.playerToken
      });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/rooms/:code/rejoin", (request, response, next) => {
    try {
      const { username } = joinRoomSchema.parse(request.body);
      const result = store.rejoinRoom(request.params.code, username);
      notifyRoomUpdated(result.room.code, "player:rejoined");
      response.status(200).json({
        roomCode: result.room.code,
        playerToken: result.playerToken
      });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/rooms/:code/session", (request, response, next) => {
    try {
      response.json({ ...store.getSession(request.params.code, getPlayerToken(request)), aiEnabled: Boolean(env.openaiApiKey) });
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/rooms/:code/settings", (request, response, next) => {
    try {
      const room = store.updateRoomSettings(request.params.code, getPlayerToken(request), request.body);
      notifyRoomUpdated(room.code, "room:settings");
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/rooms/:code/quick-classic/creators", (request, response, next) => {
    try {
      const { creatorIds } = quickCreatorsSchema.parse(request.body);
      const room = store.setQuickCreators(request.params.code, getPlayerToken(request), creatorIds);
      notifyRoomUpdated(room.code, "quickClassic:creators");
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/rooms/:code/answer-key/roles", (request, response, next) => {
    try {
      const roles = answerKeyRolesSchema.parse(request.body);
      const room = store.setAnswerKeyRoles(request.params.code, getPlayerToken(request), roles);
      notifyRoomUpdated(room.code, "answerKey:roles");
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/rooms/:code/start", (request, response, next) => {
    try {
      const room = store.startGame(request.params.code, getPlayerToken(request));
      notifyRoomUpdated(room.code, "game:start");
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/rooms/:code/suggestions", async (request, response, next) => {
    try {
      const token = request.header("x-player-token");
      if (!token) return response.status(401).json({ error: "Join a room first." });
      const { view, room, currentPlayer } = store.getSession(request.params.code, token);
      const input = suggestionSchema.parse(request.body);
      const pool = view.kind === "concepts" && room.gameMode === "chaos";
      const allowed = view.kind === "concepts"
        ? !view.ready && (!pool || (input.kind === "items" && !input.title))
        : view.kind === "authoring" && room.phase === "authoring" && !view.submitted &&
          (input.kind === "title" || room.gameMode !== "chaos");
      if (!allowed) return response.status(403).json({ error: "Suggestions are unavailable in this phase." });
      if (!env.openaiApiKey) return response.status(503).json({ error: "AI is not configured for this server." });
      if (aiLimiter.isBlocked(currentPlayer.id) || serverAiLimiter.isBlocked("all")) {
        return response.status(429).json({ error: "You've reached the AI limit. Try again in a few minutes." });
      }
      aiLimiter.record(currentPlayer.id);
      serverAiLimiter.record("all");
      try {
        const suggestions = await generateSuggestion(input, pool);
        response.json({ suggestions });
      } catch (error) {
        if (error instanceof WordCountError) {
          return response.status(502).json({ error: "AI missed your word limits twice. Try again or adjust the range." });
        }
        response.status(502).json({ error: "Couldn't generate suggestions. Please try again." });
      }
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/rooms/:code/concepts", (request, response, next) => {
    try {
      const { phaseId, concepts, temporaryTitle } = conceptsSchema.parse(request.body);
      const room = store.submitConcepts(request.params.code, getPlayerToken(request), phaseId, concepts, temporaryTitle);
      notifyRoomUpdated(room.code, "concepts:submitted");
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/rooms/:code/title-fight", (request, response, next) => {
    try {
      const room = store.playTitleFight(request.params.code, getPlayerToken(request), request.body);
      if (request.body.action !== "draft") notifyRoomUpdated(room.code, "titleFight:submitted");
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/rooms/:code/telephone", (request, response, next) => {
    try {
      const room = store.saveTelephone(request.params.code, getPlayerToken(request), request.body);
      if (request.body.submit) notifyRoomUpdated(room.code, "telephone:submitted");
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/rooms/:code/timer", (request, response, next) => {
    try {
      const { phaseId, action } = timerActionSchema.parse(request.body);
      const room = store.controlTimer(request.params.code, getPlayerToken(request), phaseId, action);
      notifyRoomUpdated(room.code, "timer:updated");
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/rooms/:code/my-list", (request, response, next) => {
    try {
      const payload = tierListDraftSchema.parse(request.body);
      store.saveOwnList(request.params.code, getPlayerToken(request), payload, false);
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/rooms/:code/my-list/submit", (request, response, next) => {
    try {
      const payload = tierListSchema.parse(request.body);
      const room = store.saveOwnList(request.params.code, getPlayerToken(request), payload, true);
      notifyRoomUpdated(room.code, "tierlist:submitted");
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/rooms/:code/peer-answers/:authorId", (request, response, next) => {
    try {
      const payload = answerSchema.parse(request.body);
      store.savePeerAnswer(request.params.code, getPlayerToken(request), request.params.authorId, payload, false);
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/rooms/:code/peer-answers/:authorId/submit", (request, response, next) => {
    try {
      const payload = answerSchema.parse(request.body);
      const room = store.savePeerAnswer(request.params.code, getPlayerToken(request), request.params.authorId, payload, true);
      notifyRoomUpdated(room.code, "peer:submitted");
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/rooms/:code/predictions", (request, response, next) => {
    try {
      const { promptId, tier } = predictionSchema.parse(request.body);
      const room = store.submitPrediction(request.params.code, getPlayerToken(request), promptId, tier);
      notifyRoomUpdated(room.code, "prediction:submitted");
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/rooms/:code/review/current-answer", (request, response, next) => {
    try {
      const payload = reviewAnswerSchema.parse(request.body);
      const room = store.saveReviewAnswer(request.params.code, getPlayerToken(request), payload);
      notifyRoomUpdated(room.code, "review:updated");
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/rooms/:code/telephone/reveal-original", (request, response, next) => {
    try {
      const room = store.revealOriginalTitle(request.params.code, getPlayerToken(request), request.body?.reviewId);
      notifyRoomUpdated(room.code, "review:updated");
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/rooms/:code/review/advance", (request, response, next) => {
    try {
      const room = store.advanceReview(request.params.code, getPlayerToken(request), request.body?.reviewId);
      notifyRoomUpdated(room.code, "review:advanced");
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/rooms/:code/play-again", (request, response, next) => {
    try {
      const room = store.playAgain(request.params.code, getPlayerToken(request));
      notifyRoomUpdated(room.code, "round:advanced");
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  app.use(express.static(clientDistPath));

  app.get("/{*path}", (_request, response) => {
    response.sendFile(path.join(clientDistPath, "index.html"));
  });

  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    if (isHttpError(error)) {
      response.status(error.statusCode).json({ error: error.message, code: error.code });
      return;
    }

    if (error instanceof ZodError) {
      const messages = new Set(error.issues.map(issue => issue.message));
      response.status(400).json({ error: [...messages].join(" "), details: error });
      return;
    }

    console.error(error);
    response.status(500).json({ error: "Something went wrong." });
  });

  return {
    app,
    store,
    setRoomUpdateListener(listener: (roomCode: string, event: string) => void) {
      roomUpdateListener = listener;
    }
  };
}

export function attachSocketServer(httpServer: HttpServer, store: GameStore) {
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: true,
      credentials: true
    }
  });

  const broadcastRoomState = (roomCode: string, event: string) => {
    io.to(roomCode).emit("room:state", { event, roomCode });
  };

  io.on("connection", (socket) => {
    socket.on("room:subscribe", ({ roomCode, playerToken }: { roomCode: string; playerToken: string }) => {
      try {
        const room = store.subscribePlayer(roomCode, playerToken, socket.id);
        socket.join(room.code);
        broadcastRoomState(room.code, "player:connected");
      } catch (error) {
        socket.emit("room:error", {
          error: error instanceof Error ? error.message : "Unable to subscribe to room."
        });
      }
    });

    socket.on("room:changed", ({ roomCode, event }: { roomCode: string; event: string }) => {
      broadcastRoomState(roomCode, event);
    });

    socket.on("disconnect", () => {
      const room = store.disconnectSocket(socket.id);
      if (room) {
        broadcastRoomState(room.code, "player:disconnected");
      }
    });
  });

  return {
    io,
    broadcastRoomState
  };
}
