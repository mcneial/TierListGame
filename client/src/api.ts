import type { AnswerKeyRoles, RoomSettings } from "./types";
import type { AnswerView, SessionResponse, StoredSession, TierListDraftPayload } from "./types";

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, options: RequestInit = {}, playerToken?: string): Promise<T> {
  const response = await fetch(path, {
    ...options,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(playerToken ? { "x-player-token": playerToken } : {}),
      ...(options.headers ?? {})
    }
  });

  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: string; code?: string } | null;
    throw new ApiError(payload?.error ?? "Request failed.", response.status, payload?.code);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

export async function authorizeHost(password: string) {
  return request<{ ok: true }>("/api/host/authorize", {
    method: "POST",
    body: JSON.stringify({ password })
  });
}

export function createRoom(username: string, settings: RoomSettings) {
  return request<StoredSession>("/api/rooms", {
    method: "POST",
    body: JSON.stringify({ username, ...settings })
  });
}

export function updateRoomSettings(session: StoredSession, settings: RoomSettings) {
  return request<{ ok: true }>(
    `/api/rooms/${session.roomCode}/settings`,
    { method: "PUT", body: JSON.stringify(settings) },
    session.playerToken
  );
}

export async function joinRoom(roomCode: string, username: string) {
  try {
    return await request<StoredSession>(`/api/rooms/${roomCode}/join`, {
      method: "POST",
      body: JSON.stringify({ username })
    });
  } catch (error) {
    if (error instanceof ApiError && error.code === "PLAYER_CAN_REJOIN") {
      return request<StoredSession>(`/api/rooms/${roomCode}/rejoin`, {
        method: "POST",
        body: JSON.stringify({ username })
      });
    }
    throw error;
  }
}

export async function getSession({ roomCode, playerToken }: StoredSession) {
  return request<SessionResponse>(`/api/rooms/${roomCode}/session`, {}, playerToken);
}

export function suggest(session: StoredSession, input:
  | { kind: "items"; prompt: string; count: number; minWords?: number; maxWords?: number; title?: string }
  | { kind: "title"; prompt: string; options?: string[] }
) {
  return request<{ suggestions: string[] }>(
    `/api/rooms/${session.roomCode}/suggestions`,
    { method: "POST", body: JSON.stringify(input) },
    session.playerToken
  );
}

export async function submitConcepts(session: StoredSession, phaseId: string, concepts: string[], temporaryTitle?: string) {
  return request<{ ok: true }>(
    `/api/rooms/${session.roomCode}/concepts`,
    { method: "POST", body: JSON.stringify({ phaseId, concepts, temporaryTitle }) },
    session.playerToken
  );
}

export async function controlTimer(session: StoredSession, phaseId: string, action: "extend" | "end") {
  return request<{ ok: true }>(
    `/api/rooms/${session.roomCode}/timer`,
    { method: "POST", body: JSON.stringify({ phaseId, action }) },
    session.playerToken
  );
}

export type TitleFightMove = { action: "draft" | "bluff"; title: string } | { action: "vote"; choiceId: string };

export function playTitleFight(session: StoredSession, phaseId: string, move: TitleFightMove) {
  return request<{ ok: true }>(
    `/api/rooms/${session.roomCode}/title-fight`,
    { method: "POST", body: JSON.stringify({ phaseId, ...move }) },
    session.playerToken
  );
}

export function setQuickCreators(session: StoredSession, creatorIds: string[]) {
  return request<{ ok: true }>(
    `/api/rooms/${session.roomCode}/quick-classic/creators`,
    { method: "PUT", body: JSON.stringify({ creatorIds }) },
    session.playerToken
  );
}

export function setAnswerKeyRoles(session: StoredSession, roles: AnswerKeyRoles) {
  return request<{ ok: true }>(
    `/api/rooms/${session.roomCode}/answer-key/roles`,
    { method: "PUT", body: JSON.stringify(roles) },
    session.playerToken
  );
}

export async function startGame(session: StoredSession) {
  return request<{ ok: true }>(`/api/rooms/${session.roomCode}/start`, { method: "POST" }, session.playerToken);
}

export async function saveOwnDraft(session: StoredSession, payload: TierListDraftPayload) {
  return request<{ ok: true }>(
    `/api/rooms/${session.roomCode}/my-list`,
    { method: "PUT", body: JSON.stringify(payload) },
    session.playerToken
  );
}

export async function submitOwnDraft(session: StoredSession, payload: TierListDraftPayload) {
  return request<{ ok: true }>(
    `/api/rooms/${session.roomCode}/my-list/submit`,
    { method: "POST", body: JSON.stringify(payload) },
    session.playerToken
  );
}

export async function savePeerAnswer(
  session: StoredSession,
  authorId: string,
  payload: Pick<AnswerView, "placements" | "starRating">
) {
  return request<{ ok: true }>(
    `/api/rooms/${session.roomCode}/peer-answers/${authorId}`,
    { method: "PUT", body: JSON.stringify(payload) },
    session.playerToken
  );
}

export async function submitPeerAnswer(
  session: StoredSession,
  authorId: string,
  payload: Pick<AnswerView, "placements" | "starRating">
) {
  return request<{ ok: true }>(
    `/api/rooms/${session.roomCode}/peer-answers/${authorId}/submit`,
    { method: "POST", body: JSON.stringify(payload) },
    session.playerToken
  );
}

export async function submitPrediction(session: StoredSession, promptId: string, tier: number) {
  return request<{ ok: true }>(
    `/api/rooms/${session.roomCode}/predictions`,
    { method: "POST", body: JSON.stringify({ promptId, tier }) },
    session.playerToken
  );
}

export async function saveReviewAnswer(session: StoredSession, reviewId: string, payload: Pick<AnswerView, "placements" | "starRating">) {
  return request<{ ok: true }>(
    `/api/rooms/${session.roomCode}/review/current-answer`,
    { method: "PUT", body: JSON.stringify({ ...payload, reviewId }) },
    session.playerToken
  );
}

export type TelephoneDraft = { placements: Array<number | null> } | { title: string };

export function saveTelephone(session: StoredSession, phaseId: string, draft: TelephoneDraft, submit: boolean) {
  return request<{ ok: true }>(
    `/api/rooms/${session.roomCode}/telephone`,
    { method: "POST", body: JSON.stringify({ phaseId, draft, submit }) },
    session.playerToken
  );
}

export function revealOriginalTitle(session: StoredSession, reviewId: string) {
  return request<{ ok: true }>(
    `/api/rooms/${session.roomCode}/telephone/reveal-original`,
    { method: "POST", body: JSON.stringify({ reviewId }) },
    session.playerToken
  );
}

export async function advanceReview(session: StoredSession, reviewId?: string) {
  return request<{ ok: true }>(
    `/api/rooms/${session.roomCode}/review/advance`,
    { method: "POST", body: reviewId ? JSON.stringify({ reviewId }) : undefined },
    session.playerToken
  );
}

export async function returnToLobby(session: StoredSession) {
  return request<{ ok: true }>(
    `/api/rooms/${session.roomCode}/play-again`,
    { method: "POST" },
    session.playerToken
  );
}
