import { computeGameFingerprint, STATS_KEY } from '../storage/db';
import { TACTICAL_PUZZLES } from '../training/puzzles';
import {
  ClassificationCounts,
  Color,
  ColorRecord,
  MoveClassification,
  PersistedStatsSnapshot,
  PuzzleCategory,
  PuzzleProgressRecord,
  SavedAnalysisRecord,
  SavedGame,
  TrainingCategoryProgress,
  TrainingMetaRecord,
  TrainingStatsSnapshot,
} from '../types/chess';

export interface OpeningStat {
  eco: string;
  name: string;
  games: number;
  wins: number;
  draws: number;
  losses: number;
}

export interface AccuracyPoint {
  date: number;
  label: string;
  accuracy: number;
  gameId: string;
}

export interface RealStatistics {
  totalGames: number;
  wins: number;
  losses: number;
  draws: number;
  unfinished: number;
  winRate: number;
  avgAccuracy: number | null;
  reviewedCount: number;
  whiteRecord: ColorRecord;
  blackRecord: ColorRecord;
  classificationTotals: ClassificationCounts;
  improvementDelta: number | null;
  topOpenings: OpeningStat[];
  accuracyTrend: AccuracyPoint[];
}

export function createEmptyClassificationCounts(): ClassificationCounts {
  return {
    brilliant: 0,
    great: 0,
    best: 0,
    excellent: 0,
    good: 0,
    book: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
    missedWin: 0,
  };
}

function createEmptyColorRecord(): ColorRecord {
  return { games: 0, wins: 0, draws: 0, losses: 0, winRate: 0 };
}

export function getPlayerOutcome(game: SavedGame): 'win' | 'loss' | 'draw' | 'unfinished' {
  if (game.result === '*') return 'unfinished';
  if (game.result === '1/2-1/2') return 'draw';
  const color: Color = game.playerColor === 'b' ? 'b' : 'w';
  if (game.playerColor === 'both') {
    return game.result === '1-0' ? 'win' : 'loss';
  }
  if ((color === 'w' && game.result === '1-0') || (color === 'b' && game.result === '0-1')) {
    return 'win';
  }
  return 'loss';
}

/**
 * Deduplicates games by ID and fingerprint so repeated imports never inflate statistics.
 */
export function deduplicateGames(games: SavedGame[]): SavedGame[] {
  const byId = new Map<string, SavedGame>();
  const byFp = new Map<string, SavedGame>();

  const ordered = [...games].sort((a, b) => b.updatedAt - a.updatedAt);
  for (const g of ordered) {
    if (byId.has(g.id)) continue;
    const fp = g.fingerprint || computeGameFingerprint(g);
    const existing = byFp.get(fp);
    if (existing) {
      if (!existing.review && g.review) {
        byFp.set(fp, { ...existing, review: g.review });
      }
      continue;
    }
    byId.set(g.id, g);
    byFp.set(fp, g);
  }
  return Array.from(byFp.values());
}

export function computeStatistics(
  games: SavedGame[],
  analyses: SavedAnalysisRecord[] = []
): RealStatistics {
  const uniqueGames = deduplicateGames(games);
  const analysisByGameId = new Map<string, SavedAnalysisRecord>();
  for (const a of analyses) {
    if (a.gameId) analysisByGameId.set(a.gameId, a);
    analysisByGameId.set(a.id, a);
  }

  let wins = 0;
  let losses = 0;
  let draws = 0;
  let unfinished = 0;
  let accSum = 0;
  let reviewedCount = 0;

  const whiteRecord = createEmptyColorRecord();
  const blackRecord = createEmptyColorRecord();
  const classificationTotals = createEmptyClassificationCounts();
  const openingMap = new Map<string, OpeningStat>();
  const accuracyTrend: AccuracyPoint[] = [];

  const chronological = [...uniqueGames].sort((a, b) => a.createdAt - b.createdAt);

  for (const g of chronological) {
    const outcome = getPlayerOutcome(g);
    if (outcome === 'win') wins++;
    else if (outcome === 'loss') losses++;
    else if (outcome === 'draw') draws++;
    else unfinished++;

    // White vs Black breakdown (only count games with finished outcomes for color win rate)
    if (g.playerColor === 'w' || g.playerColor === 'b') {
      const targetRec = g.playerColor === 'w' ? whiteRecord : blackRecord;
      if (outcome !== 'unfinished') {
        targetRec.games++;
        if (outcome === 'win') targetRec.wins++;
        else if (outcome === 'draw') targetRec.draws++;
        else if (outcome === 'loss') targetRec.losses++;
      }
    }

    // Prefer game's embedded review or matching record in the analyses store
    const review = g.review ?? analysisByGameId.get(g.id)?.review;

    const acc =
      g.playerColor === 'b'
        ? g.blackAccuracy ?? review?.blackAccuracy
        : g.whiteAccuracy ?? review?.whiteAccuracy;

    if (typeof acc === 'number' && !Number.isNaN(acc)) {
      accSum += acc;
      reviewedCount++;
      accuracyTrend.push({
        date: g.createdAt,
        label: new Date(g.createdAt).toLocaleDateString(undefined, {
          month: 'short',
          day: 'numeric',
        }),
        accuracy: Math.round(acc * 10) / 10,
        gameId: g.id,
      });
    }

    if (review?.summary) {
      const sides: Color[] =
        g.playerColor === 'b' ? ['b'] : g.playerColor === 'w' ? ['w'] : ['w', 'b'];
      for (const side of sides) {
        const counts = review.summary[side];
        if (!counts) continue;
        for (const key of Object.keys(classificationTotals) as MoveClassification[]) {
          classificationTotals[key] += counts[key] ?? 0;
        }
      }
    }

    if (g.openingEco && g.openingName) {
      const key = `${g.openingEco}::${g.openingName}`;
      const existing = openingMap.get(key) ?? {
        eco: g.openingEco,
        name: g.openingName,
        games: 0,
        wins: 0,
        draws: 0,
        losses: 0,
      };
      existing.games++;
      if (outcome === 'win') existing.wins++;
      else if (outcome === 'draw') existing.draws++;
      else if (outcome === 'loss') existing.losses++;
      openingMap.set(key, existing);
    }
  }

  whiteRecord.winRate =
    whiteRecord.games > 0
      ? Math.round((whiteRecord.wins / whiteRecord.games) * 1000) / 10
      : 0;
  blackRecord.winRate =
    blackRecord.games > 0
      ? Math.round((blackRecord.wins / blackRecord.games) * 1000) / 10
      : 0;

  const finishedCount = wins + losses + draws;
  const winRate = finishedCount > 0 ? Math.round((wins / finishedCount) * 1000) / 10 : 0;
  const avgAccuracy =
    reviewedCount > 0 ? Math.round((accSum / reviewedCount) * 10) / 10 : null;

  // Improvement trend: compare average accuracy of second half vs first half
  let improvementDelta: number | null = null;
  if (accuracyTrend.length >= 2) {
    const mid = Math.floor(accuracyTrend.length / 2);
    const first = accuracyTrend.slice(0, mid);
    const second = accuracyTrend.slice(mid);
    const avgFirst = first.reduce((s, p) => s + p.accuracy, 0) / first.length;
    const avgSecond = second.reduce((s, p) => s + p.accuracy, 0) / second.length;
    improvementDelta = Math.round((avgSecond - avgFirst) * 10) / 10;
  }

  const topOpenings = Array.from(openingMap.values())
    .sort((a, b) => b.games - a.games)
    .slice(0, 6);

  return {
    totalGames: uniqueGames.length,
    wins,
    losses,
    draws,
    unfinished,
    winRate,
    avgAccuracy,
    reviewedCount,
    whiteRecord,
    blackRecord,
    classificationTotals,
    improvementDelta,
    topOpenings,
    accuracyTrend: accuracyTrend.slice(-16),
  };
}

export function computeTrainingSummary(
  progressMap: Record<string, PuzzleProgressRecord>,
  meta: TrainingMetaRecord | null
): TrainingStatsSnapshot {
  const categoryOrder: PuzzleCategory[] = [
    'checkmate',
    'fork',
    'pin',
    'skewer',
    'discovered',
    'defensive',
    'material',
    'endgame',
  ];

  const catTotals = new Map<PuzzleCategory, TrainingCategoryProgress>();
  for (const cat of categoryOrder) {
    catTotals.set(cat, {
      category: cat,
      total: 0,
      completed: 0,
      inProgress: 0,
      correct: 0,
      wrong: 0,
      successRate: 0,
      pct: 0,
    });
  }

  let completedPuzzles = 0;
  let inProgressPuzzles = 0;
  let totalAttempts = 0;
  let correctCount = 0;
  let wrongCount = 0;
  let totalScore = meta?.totalScore ?? 0;
  let lastActivityAt: number | null = meta?.lastActivityAt ?? null;
  let computedScoreSum = 0;

  for (const puzzle of TACTICAL_PUZZLES) {
    const bucket = catTotals.get(puzzle.category);
    if (bucket) bucket.total++;

    const rec = progressMap[puzzle.id];
    if (!rec) continue;

    if (rec.solved) {
      completedPuzzles++;
      if (bucket) bucket.completed++;
    } else if (rec.attempts > 0 || rec.hintsUsed > 0) {
      inProgressPuzzles++;
      if (bucket) bucket.inProgress++;
    }

    const recCorrect = rec.correctCount ?? (rec.solved ? 1 : 0);
    const recWrong = rec.wrongCount ?? Math.max(0, rec.attempts - (rec.solved ? 1 : 0));
    totalAttempts += rec.attempts;
    correctCount += recCorrect;
    wrongCount += recWrong;
    computedScoreSum += rec.score ?? (rec.solved ? 10 : 0);

    if (bucket) {
      bucket.correct += recCorrect;
      bucket.wrong += recWrong;
    }

    if (lastActivityAt === null || rec.lastPlayedAt > lastActivityAt) {
      lastActivityAt = rec.lastPlayedAt;
    }
  }

  if (computedScoreSum > totalScore) {
    totalScore = computedScoreSum;
  }

  const byCategory: TrainingCategoryProgress[] = [];
  for (const cat of categoryOrder) {
    const b = catTotals.get(cat);
    if (!b || b.total === 0) continue;
    const answers = b.correct + b.wrong;
    b.successRate = answers > 0 ? Math.round((b.correct / answers) * 1000) / 10 : 0;
    b.pct = Math.round((b.completed / b.total) * 1000) / 10;
    byCategory.push(b);
  }

  const totalPuzzles = TACTICAL_PUZZLES.length;
  const totalAnswers = correctCount + wrongCount;

  return {
    totalPuzzles,
    completedPuzzles,
    inProgressPuzzles,
    completionPct:
      totalPuzzles > 0 ? Math.round((completedPuzzles / totalPuzzles) * 1000) / 10 : 0,
    totalAttempts,
    correctCount,
    wrongCount,
    successRate:
      totalAnswers > 0 ? Math.round((correctCount / totalAnswers) * 1000) / 10 : 0,
    streak: meta?.streak ?? 0,
    bestStreak: meta?.bestStreak ?? 0,
    totalScore,
    lastActivityAt,
    byCategory,
  };
}

export function buildPersistedStatsSnapshot(
  games: SavedGame[],
  analyses: SavedAnalysisRecord[],
  progressMap: Record<string, PuzzleProgressRecord>,
  trainingMeta: TrainingMetaRecord | null
): PersistedStatsSnapshot {
  const gameStats = computeStatistics(games, analyses);
  const training = computeTrainingSummary(progressMap, trainingMeta);
  return {
    id: STATS_KEY,
    updatedAt: Date.now(),
    totalGames: gameStats.totalGames,
    wins: gameStats.wins,
    losses: gameStats.losses,
    draws: gameStats.draws,
    unfinished: gameStats.unfinished,
    winRate: gameStats.winRate,
    avgAccuracy: gameStats.avgAccuracy,
    whiteRecord: gameStats.whiteRecord,
    blackRecord: gameStats.blackRecord,
    classificationTotals: gameStats.classificationTotals,
    training,
  };
}
