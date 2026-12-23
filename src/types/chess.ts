export type Color = 'w' | 'b';
export type PieceType = 'p' | 'n' | 'b' | 'r' | 'q' | 'k';
export type Square =
  | 'a1' | 'b1' | 'c1' | 'd1' | 'e1' | 'f1' | 'g1' | 'h1'
  | 'a2' | 'b2' | 'c2' | 'd2' | 'e2' | 'f2' | 'g2' | 'h2'
  | 'a3' | 'b3' | 'c3' | 'd3' | 'e3' | 'f3' | 'g3' | 'h3'
  | 'a4' | 'b4' | 'c4' | 'd4' | 'e4' | 'f4' | 'g4' | 'h4'
  | 'a5' | 'b5' | 'c5' | 'd5' | 'e5' | 'f5' | 'g5' | 'h5'
  | 'a6' | 'b6' | 'c6' | 'd6' | 'e6' | 'f6' | 'g6' | 'h6'
  | 'a7' | 'b7' | 'c7' | 'd7' | 'e7' | 'f7' | 'g7' | 'h7'
  | 'a8' | 'b8' | 'c8' | 'd8' | 'e8' | 'f8' | 'g8' | 'h8';

export type TabId =
  | 'play'
  | 'analysis'
  | 'review'
  | 'openings'
  | 'training'
  | 'statistics'
  | 'settings';

export type ThemeMode = 'dark' | 'light';
export type Language = 'en' | 'ar';
export type LayoutDirection = 'auto' | 'ltr' | 'rtl';
export type BoardThemeId = 'classic' | 'walnut' | 'slate' | 'midnight';

export type EngineState =
  | 'Initializing'
  | 'Ready'
  | 'Searching'
  | 'Stopping'
  | 'Stopped'
  | 'Error';

export type ScoreUnit = 'cp' | 'mate';

export interface EngineScore {
  type: ScoreUnit;
  /** Value from side-to-move perspective (as UCI reports). Positive favors side to move. */
  value: number;
  /** Normalized centipawn score from White's perspective for graphing/sorting */
  whiteCp: number;
  /** Normalized mate score from White's perspective if type === 'mate' */
  whiteMate?: number;
}

export interface EngineLine {
  multipv: number;
  depth: number;
  seldepth: number;
  score: EngineScore;
  nodes: number;
  nps: number;
  timeMs: number;
  pv: string[];
  sanPv: string[];
  bestMoveUci: string;
}

export interface EngineSnapshot {
  state: EngineState;
  searchId: number;
  fen: string;
  lines: EngineLine[];
  depth: number;
  seldepth: number;
  nodes: number;
  nps: number;
  timeMs: number;
  bestMove: string | null;
  ponder: string | null;
  isFinal: boolean;
  wasStopped?: boolean;
  error: string | null;
  engineName: string;
  lastUpdated: number;
}

export interface EngineOptions {
  depth: number;
  moveTimeMs: number;
  multiPV: number;
  hashMB: number;
  threads: number;
  skillLevel?: number;
}

export interface ClassificationThresholds {
  bestMaxLoss: number;
  excellentMaxLoss: number;
  goodMaxLoss: number;
  inaccuracyMaxLoss: number;
  mistakeMaxLoss: number;
}

export type MoveClassification =
  | 'brilliant'
  | 'great'
  | 'best'
  | 'excellent'
  | 'good'
  | 'book'
  | 'inaccuracy'
  | 'mistake'
  | 'blunder'
  | 'missedWin';

export type ReviewProfileId = 'fast' | 'balanced' | 'deep';
export type ReviewAnalysisStage = 'preliminary' | 'completed';
export type ClassificationConfidence = 'high' | 'medium' | 'low';

export interface ReviewProfileConfig {
  id: ReviewProfileId;
  depth: number;
  moveTimeMs: number;
  prelimDepth: number;
  prelimMoveTimeMs: number;
  multiPV: number;
}

export interface ReviewMove {
  ply: number;
  moveNumber: number;
  color: Color;
  san: string;
  uci: string;
  fenBefore: string;
  fenAfter: string;
  bestMoveUci: string | null;
  bestMoveSan: string | null;
  evalBeforeWhiteCp: number;
  evalBeforeMate?: number;
  evalAfterWhiteCp: number;
  evalAfterMate?: number;
  cpLoss: number;
  winPercentLoss: number;
  classification: MoveClassification;
  /** Confidence level based on depth reached, analysis stage, and threshold proximity */
  confidence?: ClassificationConfidence;
  /** Whether this move result is preliminary (fast pass) or completed (target depth) */
  analysisStage?: ReviewAnalysisStage;
  explanation: string;
  explanationAr: string;
  topLineSan: string[];
  /** Search depth reached by Stockfish for the pre-move evaluation */
  depth?: number;
  /** Search depth reached by Stockfish for the post-move evaluation */
  depthAfter?: number;
  /** Win-probability gap between best and 2nd-best engine candidate move (from Multi-PV 2) */
  secondBestGapWp?: number;
  /** True when the move genuinely offers a piece sacrifice defended by tactics/eval */
  isSacrifice?: boolean;
  /** Immediate mover-perspective material balance change from the move */
  materialDelta?: number;
  /** Opponent's strongest reply after the played move (from Stockfish PV of fenAfter) */
  bestReplySan?: string | null;
  /** Opponent's top continuation line after the played move */
  bestReplyLineSan?: string[];
  /** Signed evaluation difference from the mover's perspective (after - before, in centipawns) */
  evalDiffMoverCp?: number;
  /** True when the move matches a verified line in the bundled ECO opening book */
  isBookMove?: boolean;
  bookOpeningEco?: string;
  bookOpeningName?: string;
  bookOpeningNameAr?: string;
  /** Structured factual explanation sections (EN & AR) derived strictly from chess.js + Stockfish */
  whatWentWrong?: string;
  whatWentWrongAr?: string;
  whyBetter?: string;
  whyBetterAr?: string;
  opportunityMissed?: string;
  opportunityMissedAr?: string;
  opponentReplyText?: string;
  opponentReplyTextAr?: string;
}

export interface ReviewHighlightSummary {
  bestMoveOfGame?: {
    ply: number;
    moveNumber: number;
    color: Color;
    san: string;
    classification: MoveClassification;
    evalLabel: string;
  };
  biggestMistake?: {
    ply: number;
    moveNumber: number;
    color: Color;
    san: string;
    classification: MoveClassification;
    cpLoss: number;
    winPercentLoss: number;
    bestMoveSan: string | null;
  };
  biggestMissedOpportunity?: {
    ply: number;
    moveNumber: number;
    color: Color;
    san: string;
    bestMoveSan: string | null;
    evalBeforeLabel: string;
    evalAfterLabel: string;
    winPercentLoss: number;
  };
  bestTacticalOpportunity?: {
    ply: number;
    moveNumber: number;
    color: Color;
    san: string;
    bestMoveSan: string;
    gapWp: number;
    found: boolean;
  };
  openingEco?: string;
  openingName?: string;
  openingNameAr?: string;
  overallSummaryEn?: string;
  overallSummaryAr?: string;
}

export interface GameReviewData {
  gameId?: string;
  pgn: string;
  moves: ReviewMove[];
  whiteAccuracy: number;
  blackAccuracy: number;
  /** Target search depth configured for the review */
  depth: number;
  /** Actual depth statistics observed across Stockfish-evaluated positions */
  depthReachedMin?: number;
  depthReachedAvg?: number;
  depthReachedMax?: number;
  /** Profile used for this review */
  profile?: ReviewProfileId;
  /** Move time budget (ms) per position used for this review */
  moveTimeMs?: number;
  /** Whether the review is still preliminary (fast pass) or completed */
  analysisStage?: ReviewAnalysisStage;
  /** Number of positions already analyzed (may be < totalMoves during progressive updates) */
  analyzedMovesCount?: number;
  /** Total moves in the game */
  totalMovesCount?: number;
  /** Cache efficiency telemetry */
  cacheHits?: number;
  engineCalls?: number;
  completedAt: number;
  summary: {
    w: Record<MoveClassification, number>;
    b: Record<MoveClassification, number>;
  };
  highlights?: ReviewHighlightSummary;
}

export type GameResult = '1-0' | '0-1' | '1/2-1/2' | '*';

export type GameSource = 'vs-computer' | 'analysis' | 'imported';

export type SavedGameStatus = 'in-progress' | 'completed';
export type GameAnalysisStatus = 'none' | 'incomplete' | 'preliminary' | 'completed';

export interface SavedGame {
  id: string;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  durationMs?: number;
  status?: SavedGameStatus;
  analysisStatus?: GameAnalysisStatus;
  source: GameSource;
  playerColor: Color | 'both';
  opponentLevel?: string;
  whiteName: string;
  blackName: string;
  result: GameResult;
  resultReason: string;
  pgn: string;
  movesSan?: string[];
  initialFen: string;
  finalFen: string;
  movesCount: number;
  openingEco?: string;
  openingName?: string;
  whiteAccuracy?: number;
  blackAccuracy?: number;
  review?: GameReviewData;
  fingerprint?: string;
  timeControlId?: string;
  whiteClockMs?: number;
  blackClockMs?: number;
}

export interface AppSettings {
  language: Language;
  layoutDir?: LayoutDirection;
  theme: ThemeMode;
  boardTheme: BoardThemeId;
  soundEnabled: boolean;
  showCoordinates: boolean;
  showLegalMoves: boolean;
  showBestMoveArrow: boolean;
  autoAnalyze: boolean;
  engineDepth: number;
  engineTimeSec: number;
  multiPV: number;
  hashMB: number;
  threads: number;
  reviewDepth: number;
  reviewProfile?: ReviewProfileId;
  reviewProgressive?: boolean;
  trainingAutoAdvance?: boolean;
  thresholds: ClassificationThresholds;
}

export interface BoardArrow {
  from: Square;
  to: Square;
  color: string;
  opacity?: number;
  style?: 'solid' | 'dashed';
  strokeWidth?: number;
}

export type OpeningFamily =
  | 'Open Games'
  | 'Semi-Open Games'
  | 'Closed Games'
  | 'Indian Defenses'
  | 'Flank Openings';

export interface OpeningEntry {
  id: string;
  eco: string;
  name: string;
  nameAr: string;
  family: OpeningFamily;
  moves: string[];
  description: string;
  descriptionAr: string;
}

export type PuzzleCategory =
  | 'checkmate'
  | 'fork'
  | 'pin'
  | 'skewer'
  | 'discovered'
  | 'defensive'
  | 'material'
  | 'endgame';

export type PuzzleDifficulty = 'beginner' | 'intermediate' | 'advanced';

export interface TacticalPuzzle {
  id: string;
  title: string;
  titleAr: string;
  category: PuzzleCategory;
  difficulty: PuzzleDifficulty;
  fen: string;
  /** Verified legal SAN solution sequence starting with the solver's first move */
  solution: string[];
  hint: string;
  hintAr: string;
  explanation: string;
  explanationAr: string;
}

export interface PuzzleProgressRecord {
  puzzleId: string;
  solved: boolean;
  attempts: number;
  correctCount?: number;
  wrongCount?: number;
  score?: number;
  hintsUsed: number;
  category?: PuzzleCategory;
  difficulty?: PuzzleDifficulty;
  solvedAt?: number;
  lastPlayedAt: number;
}

export interface TrainingMetaRecord {
  id: 'training-meta';
  currentCategory: PuzzleCategory | 'all';
  currentDifficulty: PuzzleDifficulty | 'all';
  currentPuzzleId: string;
  currentPuzzleIdx: number;
  streak: number;
  bestStreak: number;
  totalScore: number;
  lastActivityAt: number;
}

export type AnalysisRecordStatus = 'incomplete' | 'preliminary' | 'completed';

export interface SavedAnalysisRecord {
  id: string;
  gameId?: string;
  pgn: string;
  pgnHash: string;
  title?: string;
  whiteName?: string;
  blackName?: string;
  engineVersion: string;
  profile: ReviewProfileId;
  depthTarget: number;
  depthReached: number;
  status: AnalysisRecordStatus;
  review: GameReviewData;
  createdAt: number;
  updatedAt: number;
  isCached?: boolean;
}

export type ClassificationCounts = Record<MoveClassification, number>;

export interface ColorRecord {
  games: number;
  wins: number;
  draws: number;
  losses: number;
  winRate: number;
}

export interface TrainingCategoryProgress {
  category: PuzzleCategory;
  total: number;
  completed: number;
  inProgress: number;
  correct: number;
  wrong: number;
  successRate: number;
  pct: number;
}

export interface TrainingStatsSnapshot {
  totalPuzzles: number;
  completedPuzzles: number;
  inProgressPuzzles: number;
  completionPct: number;
  totalAttempts: number;
  correctCount: number;
  wrongCount: number;
  successRate: number;
  streak: number;
  bestStreak: number;
  totalScore: number;
  lastActivityAt: number | null;
  byCategory: TrainingCategoryProgress[];
}

export interface PersistedStatsSnapshot {
  id: 'global';
  updatedAt: number;
  totalGames: number;
  wins: number;
  losses: number;
  draws: number;
  unfinished: number;
  winRate: number;
  avgAccuracy: number | null;
  whiteRecord: ColorRecord;
  blackRecord: ColorRecord;
  classificationTotals: ClassificationCounts;
  training: TrainingStatsSnapshot;
}

export interface AppSessionState {
  id: 'last-session';
  lastTab: TabId;
  unfinishedGameId: string | null;
  lastReviewedGameId: string | null;
  incompleteAnalysisId: string | null;
  lastTrainingPuzzleId: string | null;
  lastTrainingCategory: PuzzleCategory | 'all';
  lastTrainingDifficulty: PuzzleDifficulty | 'all';
  dismissedResumeAt: number | null;
  updatedAt: number;
}

export interface BackupPayload {
  app: 'fady-chess-ai-max';
  schemaVersion: number;
  exportedAt: number;
  games: SavedGame[];
  analyses: SavedAnalysisRecord[];
  puzzleProgress: PuzzleProgressRecord[];
  trainingMeta: TrainingMetaRecord | null;
  statistics: PersistedStatsSnapshot | null;
  settings: AppSettings | null;
  sessionState: AppSessionState | null;
}

export interface BackupValidationSummary {
  schemaVersion: number;
  exportedAt: number;
  gamesCount: number;
  duplicateGamesCount: number;
  newGamesCount: number;
  analysesCount: number;
  puzzlesCount: number;
  hasSettings: boolean;
  hasTrainingMeta: boolean;
}

export interface BackupValidationResult {
  valid: boolean;
  errors: string[];
  payload?: BackupPayload;
  summary?: BackupValidationSummary;
}

export interface DbIntegrityReport {
  ok: boolean;
  dbVersion: number;
  storesPresent: string[];
  missingStores: string[];
  gamesCount: number;
  invalidGamesCount: number;
  duplicateGroupsCount: number;
  analysesCount: number;
  orphanedAnalysesCount: number;
  puzzlesCount: number;
  checkedAt: number;
}

export interface PlayDifficultyPreset {
  id: string;
  label: string;
  labelAr: string;
  skillLevel: number;
  depth: number;
  moveTimeMs: number;
  approxStrength: string;
}

export interface PendingHandoff {
  tab: TabId;
  pgn?: string;
  fen?: string;
  gameId?: string;
  analysisId?: string;
  resumeGameId?: string;
  nonce: number;
}
