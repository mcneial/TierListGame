export const DEFAULT_TIERS = ["S", "A", "B", "C", "D", "F"] as const;
export const ROOM_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const MAX_ROOM_PLAYERS = 20;
export const MIN_ROOM_PLAYERS = 2;
export const MAX_USERNAME_LENGTH = 20;
export const MAX_TIER_NAME_LENGTH = 64;
export const MAX_TIER_LIST_TITLE_LENGTH = 80;
export const MAX_OPTION_TEXT_LENGTH = 120;
export const MIN_OPTIONS = 5;
export const MAX_OPTIONS = 100;
export const MIN_TIERS = 2;
export const MAX_TIERS = 10;

export type GameMode = "classic" | "quickClassic" | "chaos" | "telephone" | "answerKey" | "titleFight";
export type RoomPhase = "lobby" | "concepts" | "ranking" | "titling" | "authoring" | "judging" | "bluffing" | "voting" | "peerAnswering" | "predictions" | "review" | "awards";

export interface Player {
  id: string;
  username: string;
  isHost: boolean;
  connected: boolean;
  playerToken: string;
  socketId?: string;
  joinedAt: number;
}

export interface Answer {
  playerId: string;
  authorId: string;
  placements: Array<number | null>;
  starRating: number | null;
  elapsedMs?: number;
  submitted: boolean;
  finalized: boolean;
  updatedAt: number;
}

export interface AuthoredTierList {
  authorId: string;
  title: string;
  tiers: string[];
  options: string[];
  selfAnswer: Answer;
  submittedAt: number;
}

export interface AuthoringDraft {
  title: string;
  tiers: string[];
  options: string[];
  placements: Array<number | null>;
  submitted: boolean;
  updatedAt: number;
}

export interface Prediction extends PredictionPrompt {
  actualTier: number;
  guess: number | null;
}

export interface TelephoneList {
  itemWriterId: string;
  rankerId: string;
  titleWriterId: string;
  placements: Array<number | null>;
  ranked: boolean;
  title: string;
  titled: boolean;
}

export interface RoundState {
  randomRoleSettings?: AnswerKeyRoles;
  guessOrder?: string[];
  guessPauseMs?: number;
  titleFight?: {
    drafts: Record<string, string>;
    entries: { id: string; playerId: string; title: string }[];
    votes: Record<string, string>;
  };
  telephoneTitles?: Record<string, string>;
  telephone?: { lists: TelephoneList[]; revealed: boolean; originalRevealed?: boolean };
  conceptsByPlayerId: Record<string, string[]>;
  phaseId: string;
  authoringDeadline: number | null;
  answerDeadlines: Record<string, number>;
  predictions: Record<string, Prediction[]>;
  draftsByPlayerId: Record<string, AuthoringDraft>;
  authoredListsByPlayerId: Record<string, AuthoredTierList>;
  answersByAuthorId: Record<string, Record<string, Answer>>;
  reviewId: string;
  reviewOrder: string[];
  currentReviewIndex: number;
  submittedMatches?: SoulmateMatch[];
  awards?: AwardsPayload;
}

export interface Room {
  // Absolute cleanup deadline for a room with no connected sockets.
  expiresAt?: number;
  answerKey?: AnswerKeyRoles;
  maxLists?: number;
  // Named lobby picks only. The round's drafts capture the actual draw.
  quickCreatorIds?: string[];
  gameMode: GameMode;
  code: string;
  hostPlayerId: string;
  maxPlayers: number;
  predictionsPerList: number;
  authoringSeconds: number;
  secondsPerList: number;
  phase: RoomPhase;
  players: Player[];
  round: RoundState | null;
  createdAt: number;
}

export interface PairScore {
  playerAId: string;
  playerAUsername: string;
  playerBId: string;
  playerBUsername: string;
  score: number;
}

export interface PredictionPrompt {
  id: string;
  title: string;
  author: string;
  target: string;
  item: string;
  tiers: string[];
}

export interface PredictionResult {
  title: string;
  author: string;
  target: string;
  item: string;
  guess: string;
  actual: string;
  distance: number;
  score: number;
}

export interface PredictorScore {
  username: string;
  score: number;
  exact: number;
  worst: number;
}

export interface PlayerAward {
  usernames: string[];
  value: number;
}

export interface SoulmateMatch {
  title: string;
  authorUsername: string;
  usernames: string[];
}

export interface AwardsPayload {
  contrarian: PlayerAward | null;
  certifiedHater: PlayerAward | null;
  goldenRetriever: PlayerAward | null;
  fenceSitter: PlayerAward | null;
  soulmates: SoulmateMatch[];
  unpredictable: PlayerAward | null;
  oracle: PlayerAward | null;
  bestPredictors: PredictorScore[];
  mostLikedTierList: {
    authorId: string;
    authorUsername: string;
    title: string;
    averageStars: number;
  } | null;
  mostControversialTierList: {
    authorId: string;
    authorUsername: string;
    title: string;
    score: number;
  } | null;
  mostAgreeableTierList: {
    authorId: string;
    authorUsername: string;
    title: string;
    score: number;
  } | null;
  mostAlignedPairs: PairScore[];
  mostDifferentPairs: PairScore[];
}

export interface SerializedPlayerSummary {
  id: string;
  username: string;
  isHost: boolean;
  connected: boolean;
  ideasReady: boolean;
  telephoneReady?: boolean;
  selfSubmitted: boolean;
  peerSubmittedCount: number;
  peerTotalCount: number;
}

export interface SerializedTierList {
  authorId: string;
  authorUsername: string;
  title: string;
  tiers: string[];
  options: string[];
}

export interface SerializedAnswerView {
  playerId: string;
  username: string;
  placements: Array<number | null>;
  starRating: number | null;
}

export interface AnswerKeyRoles {
  // In the lobby, either ID can be "random" until the round starts.
  judgeId: string | null;
  // A null creator follows the selected judge.
  creatorId: string | null;
}

export interface AnswerKeyScore {
  playerId: string;
  username: string;
  elapsedMs: number;
  score: number;
  exact: number;
  placements: number[];
  points: number[];
}

export interface PhaseTimer {
  id: string;
  serverNow: number;
  deadline: number | null;
  active: { username: string; deadline: number }[];
}

export interface TitleFightBoard {
  tiers: string[];
  options: string[];
  placements: Array<number | null>;
}

export interface TitleFightResult {
  playerId: string;
  username: string;
  title: string;
  real: boolean;
  voters: string[];
  correct: boolean;
  points: number;
}

export interface SessionResponse {
  room: {
    code: string;
    maxPlayers: number;
    gameMode: GameMode;
    answerKey?: AnswerKeyRoles;
    maxLists?: number;
    quickCreatorIds?: string[];
    predictionsPerList: number;
    authoringSeconds: number;
    secondsPerList: number;
    timer: PhaseTimer | null;
    phase: RoomPhase;
    canStart: boolean;
    canAdvanceReview: boolean;
    hostConnected: boolean;
    joinAllowed: boolean;
  };
  currentPlayer: {
    id: string;
    username: string;
    isHost: boolean;
  };
  players: SerializedPlayerSummary[];
  view:
    | {
        kind: "lobby";
      }
    | {
        kind: "concepts";
        phaseId: string;
        concepts: string[];
        temporaryTitle?: string;
        readyCount: number;
        poolSize: number;
        ready: boolean;
      }
    | {
        kind: "ranking" | "titling";
        phaseId: string;
        ready: boolean;
        readyCount: number;
        tiers: string[];
        options: string[];
        placements: Array<number | null>;
        title: string;
      }
    | {
        kind: "telephoneReview";
        reviewId: string;
        reviewIndex: number;
        totalReviews: number;
        tiers: string[];
        options: string[];
        placements: Array<number | null>;
        itemWriter: string;
        ranker: string;
        titleWriter: string;
        title: string | null;
        originalTitle?: string | null;
      }
    | {
        kind: "quickClassicWaiting";
      }
    | {
        kind: "titleFight";
        phaseId: string;
        board: TitleFightBoard;
        readyIds: string[];
        draft: string;
        choices: { id: string; title: string }[];
        vote: string | null;
      }
    | {
        kind: "titleFightResults";
        board: TitleFightBoard;
        standings: TitleFightResult[];
      }
    | {
        kind: "answerKeyWaiting";
      }
    | {
        kind: "answerKeyResults";
        title: string;
        tiers: string[];
        options: string[];
        key: number[];
        standings: AnswerKeyScore[];
      }
    | {
        kind: "authoring";
        submitted: boolean;
        readyCount: number;
        totalCount: number;
        draft: AuthoringDraft;
      }
    | {
        kind: "peerAnswering";
        phaseId: string;
        waiting: boolean;
        completedCount: number;
        totalCount: number;
        currentList: SerializedTierList | null;
        answer: Answer | null;
      }
    | {
        kind: "predictions";
        prompt: PredictionPrompt | null;
        completed: number;
        total: number;
        ready: number;
      }
    | {
        kind: "review";
        reviewId: string;
        reviewIndex: number;
        totalReviews: number;
        currentList: SerializedTierList;
        answerOptions: SerializedAnswerView[];
        editablePlayerId: string;
      }
    | {
        kind: "awards";
        predictions: PredictionResult[];
        predictionScore: PredictorScore | null;
        awards: AwardsPayload;
      };
}

export interface TierListInput {
  title: string;
  tiers: string[];
  options: string[];
  placements: Array<number | null>;
}

export interface AnswerInput {
  placements: Array<number | null>;
  starRating: number | null;
}

export interface RoomMutationResult {
  room: Room;
  playerToken?: string;
}
