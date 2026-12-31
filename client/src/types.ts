export type GameMode = "classic" | "quickClassic" | "chaos" | "telephone" | "answerKey" | "titleFight";
export type RoomPhase = "lobby" | "concepts" | "ranking" | "titling" | "authoring" | "judging" | "bluffing" | "voting" | "peerAnswering" | "predictions" | "review" | "awards";

export interface PlayerSummary {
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

export interface AuthoringDraft {
  title: string;
  tiers: string[];
  options: string[];
  placements: Array<number | null>;
  submitted: boolean;
  updatedAt: number;
}

export interface Answer {
  playerId: string;
  authorId: string;
  placements: Array<number | null>;
  starRating: number | null;
  submitted: boolean;
  finalized: boolean;
  updatedAt: number;
}

export interface TierListSummary {
  authorId: string;
  authorUsername: string;
  title: string;
  tiers: string[];
  options: string[];
}

export interface AnswerView {
  playerId: string;
  username: string;
  placements: Array<number | null>;
  starRating: number | null;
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
  mostAlignedPairs: Array<{
    playerAId: string;
    playerAUsername: string;
    playerBId: string;
    playerBUsername: string;
    score: number;
  }>;
  mostDifferentPairs: Array<{
    playerAId: string;
    playerAUsername: string;
    playerBId: string;
    playerBUsername: string;
    score: number;
  }>;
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

export interface RoomSettings {
  maxLists?: number;
  maxPlayers: number;
  gameMode: GameMode;
  predictionsPerList: number;
  authoringSeconds: number;
  secondsPerList: number;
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
  aiEnabled?: boolean;
  room: RoomSettings & {
    code: string;
    answerKey?: AnswerKeyRoles;
    quickCreatorIds?: string[];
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
  players: PlayerSummary[];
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
        currentList: TierListSummary | null;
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
        currentList: TierListSummary;
        answerOptions: AnswerView[];
        editablePlayerId: string;
      }
    | {
        kind: "awards";
        predictions: PredictionResult[];
        predictionScore: PredictorScore | null;
        awards: AwardsPayload;
      };
}

export interface StoredSession {
  roomCode: string;
  playerToken: string;
}

export interface TierListDraftPayload {
  title: string;
  tiers: string[];
  options: string[];
  placements: Array<number | null>;
}
