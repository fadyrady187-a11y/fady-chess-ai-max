import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { beforeEach, describe, expect, it } from 'vitest';
import { STARTING_FEN } from '../src/chess/rules';
import { GameController } from '../src/chess/termination';
import { getTranslations } from '../src/localization/translations';
import { createDefaultSettings } from '../src/settings/defaults';
import {
  buildPersistedStatsSnapshot,
  computeStatistics,
  computeTrainingSummary,
} from '../src/statistics/stats';
import {
  buildBackupPayload,
  restoreBackupToDb,
  validateBackupPayload,
} from '../src/storage/backup';
import {
  ALL_STORES,
  classifyStorageError,
  computeGameFingerprint,
  computePgnHash,
  DB_NAME,
  DB_VERSION,
  deleteGameFromDb,
  getAllAnalysesFromDb,
  getAllGamesFromDb,
  getAllPuzzleProgressFromDb,
  getAnalysisByIdFromDb,
  getAnalysisByPgnHashFromDb,
  getUnfinishedGamesFromDb,
  loadSessionStateFromDb,
  loadSettingsFromDb,
  loadTrainingMetaFromDb,
  repairDuplicateGamesInDb,
  resetDbConnectionForTests,
  runDatabaseIntegrityCheck,
  saveAnalysisToDb,
  saveGameToDb,
  savePuzzleProgressToDb,
  saveSessionStateToDb,
  saveSettingsToDb,
  saveTrainingMetaToDb,
  StorageError,
  upsertGameNoDuplicate,
} from '../src/storage/db';
import { TACTICAL_PUZZLES } from '../src/training/puzzles';
import {
  GameReviewData,
  PuzzleProgressRecord,
  SavedAnalysisRecord,
  SavedGame,
  TrainingMetaRecord,
} from '../src/types/chess';

function makeSampleReview(depth = 12, stage: 'preliminary' | 'completed' = 'completed'): GameReviewData {
  return {
    pgn: '1. e4 e5 2. Nf3 Nc6 *',
    moves: [
      {
        ply: 1,
        moveNumber: 1,
        color: 'w',
        san: 'e4',
        uci: 'e2e4',
        fenBefore: STARTING_FEN,
        fenAfter: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
        bestMoveUci: 'e2e4',
        bestMoveSan: 'e4',
        evalBeforeWhiteCp: 30,
        evalAfterWhiteCp: 30,
        cpLoss: 0,
        winPercentLoss: 0,
        classification: 'book',
        analysisStage: stage,
        explanation: 'Opening move',
        explanationAr: 'نقلة افتتاحية',
        topLineSan: ['e4', 'e5'],
        depth,
      },
    ],
    whiteAccuracy: 94.5,
    blackAccuracy: 91.2,
    depth,
    depthReachedMin: depth,
    depthReachedAvg: depth,
    depthReachedMax: depth,
    profile: depth >= 14 ? 'deep' : 'balanced',
    analysisStage: stage,
    completedAt: Date.now(),
    summary: {
      w: {
        brilliant: 1,
        great: 0,
        best: 4,
        excellent: 1,
        good: 0,
        book: 2,
        inaccuracy: 0,
        mistake: 0,
        blunder: 0,
        missedWin: 0,
      },
      b: {
        brilliant: 0,
        great: 0,
        best: 3,
        excellent: 1,
        good: 1,
        book: 2,
        inaccuracy: 1,
        mistake: 0,
        blunder: 0,
        missedWin: 0,
      },
    },
  };
}

function makeGame(overrides: Partial<SavedGame> = {}): SavedGame {
  const now = Date.now();
  return {
    id: overrides.id ?? `game-${Math.random().toString(36).slice(2, 9)}`,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    startedAt: overrides.startedAt ?? now,
    durationMs: overrides.durationMs ?? 45_000,
    source: overrides.source ?? 'vs-computer',
    playerColor: overrides.playerColor ?? 'w',
    opponentLevel: overrides.opponentLevel ?? 'Club',
    whiteName: overrides.whiteName ?? 'You',
    blackName: overrides.blackName ?? 'Stockfish 19 (Club)',
    result: overrides.result ?? '*',
    resultReason: overrides.resultReason ?? '',
    pgn: overrides.pgn ?? '[Event "Test"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 *',
    movesSan: overrides.movesSan ?? ['e4', 'e5', 'Nf3', 'Nc6'],
    initialFen: overrides.initialFen ?? STARTING_FEN,
    finalFen:
      overrides.finalFen ??
      'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
    movesCount: overrides.movesCount ?? 4,
    openingEco: overrides.openingEco ?? 'C44',
    openingName: overrides.openingName ?? 'King Knight Opening',
    ...overrides,
  };
}

async function deleteTestDb(): Promise<void> {
  await resetDbConnectionForTests();
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

describe('Complete Persistent Memory & Progress System (IndexedDB v2)', () => {
  beforeEach(async () => {
    await deleteTestDb();
  });

  it('1. autosaves an unfinished game and restores exact position & repetition history after DB reopen', async () => {
    const ctrl = new GameController(STARTING_FEN, { autoClaimDraws: true });
    ctrl.move('e2', 'e4');
    ctrl.move('e7', 'e5');
    ctrl.move('g1', 'f3');
    ctrl.move('b8', 'c6');
    // Build a 2x repetition sequence to confirm history survives reload
    ctrl.move('f3', 'g1');
    ctrl.move('c6', 'b8');
    ctrl.move('g1', 'f3');
    ctrl.move('b8', 'c6');

    const unfinished = makeGame({
      id: 'live-game-1',
      result: '*',
      status: 'in-progress',
      movesSan: ctrl.getMoves().map((m) => m.san),
      movesCount: ctrl.getMoves().length,
      pgn: ctrl.getPgn({ Result: '*' }),
      finalFen: ctrl.getFen(),
      timeControlId: '5+0',
      whiteClockMs: 280_000,
      blackClockMs: 275_000,
    });

    await saveGameToDb(unfinished);
    await saveSessionStateToDb({
      id: 'last-session',
      lastTab: 'play',
      unfinishedGameId: unfinished.id,
      lastReviewedGameId: null,
      incompleteAnalysisId: null,
      lastTrainingPuzzleId: null,
      lastTrainingCategory: 'all',
      lastTrainingDifficulty: 'all',
      dismissedResumeAt: null,
      updatedAt: Date.now(),
    });

    // Simulate closing and reopening the browser
    await resetDbConnectionForTests();

    const list = await getUnfinishedGamesFromDb();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe('live-game-1');
    expect(list[0].whiteClockMs).toBe(280_000);

    const session = await loadSessionStateFromDb();
    expect(session?.unfinishedGameId).toBe('live-game-1');

    const restoredCtrl = new GameController(STARTING_FEN, { autoClaimDraws: true });
    expect(restoredCtrl.restoreFromMoves(list[0].initialFen, list[0].movesSan!)).toBe(true);
    expect(restoredCtrl.getFen()).toBe(ctrl.getFen());
    expect(restoredCtrl.getRepetitionDiagnostics().occurrences).toBe(2);
  });

  it('2. transitions unfinished game to completed under the same ID with zero duplicates in history', async () => {
    const gInProg = makeGame({ id: 'same-id-1', result: '*', status: 'in-progress' });
    await upsertGameNoDuplicate(gInProg, { matchByFingerprint: false });

    const gFinished = makeGame({
      id: 'same-id-1',
      result: '1-0',
      status: 'completed',
      resultReason: 'White won by checkmate',
      pgn: '[Event "Test"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0',
      movesSan: ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7#'],
      movesCount: 7,
    });
    await upsertGameNoDuplicate(gFinished, { matchByFingerprint: false });

    await resetDbConnectionForTests();
    const games = await getAllGamesFromDb();
    expect(games).toHaveLength(1);
    expect(games[0].result).toBe('1-0');
    expect(games[0].status).toBe('completed');
    expect(await getUnfinishedGamesFromDb()).toHaveLength(0);
  });

  it('3. deduplicates repeated PGN imports while preserving saved review data', async () => {
    const pgn = '[Event "Import 1"]\n[Date "2026.01.01"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0';
    const review = makeSampleReview(12, 'completed');
    const first = await upsertGameNoDuplicate(
      makeGame({
        id: 'imp-1',
        source: 'imported',
        result: '1-0',
        pgn,
        whiteName: 'Carlsen',
        blackName: 'Kasparov',
        review,
        whiteAccuracy: 94.5,
      }),
      { matchByFingerprint: true }
    );
    expect(first.deduplicated).toBe(false);

    // Same movetext/players with different date header & new ID should deduplicate cleanly
    const second = await upsertGameNoDuplicate(
      makeGame({
        id: 'imp-2',
        source: 'imported',
        result: '1-0',
        pgn: pgn.replace('2026.01.01', '2026.05.05'),
        whiteName: 'Carlsen',
        blackName: 'Kasparov',
        review: undefined,
      }),
      { matchByFingerprint: true }
    );
    expect(second.deduplicated).toBe(true);
    expect(second.saved.id).toBe('imp-1');
    expect(second.saved.review?.whiteAccuracy).toBe(94.5);

    const all = await getAllGamesFromDb();
    expect(all).toHaveLength(1);
  });

  it('4. persists analyses in separate store, retrieves by gameId/pgnHash, and cleans up on game delete', async () => {
    const game = makeGame({ id: 'g-rev-1', result: '1-0' });
    await saveGameToDb(game);
    const pgnHash = computePgnHash(game.pgn);

    const savedAnalysis: SavedAnalysisRecord = {
      id: game.id,
      gameId: game.id,
      pgn: game.pgn,
      pgnHash,
      title: 'You vs Stockfish 19',
      engineVersion: 'Stockfish 19 WASM',
      profile: 'balanced',
      depthTarget: 12,
      depthReached: 12,
      status: 'completed',
      review: makeSampleReview(12, 'completed'),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await saveAnalysisToDb(savedAnalysis);

    await resetDbConnectionForTests();
    const byId = await getAnalysisByIdFromDb(game.id);
    const byHash = await getAnalysisByPgnHashFromDb(pgnHash);
    expect(byId?.status).toBe('completed');
    expect(byHash?.id).toBe(game.id);
    expect(byHash?.review.whiteAccuracy).toBe(94.5);

    // Deleting the game also removes its linked analysis record atomically
    await deleteGameFromDb(game.id);
    expect(await getAllAnalysesFromDb()).toHaveLength(0);
  });

  it('5. persists training progress, scores, streaks, and per-category stats across reload', async () => {
    const p1 = TACTICAL_PUZZLES[0];
    const p2 = TACTICAL_PUZZLES[1];

    const rec1: PuzzleProgressRecord = {
      puzzleId: p1.id,
      solved: true,
      attempts: 1,
      correctCount: 1,
      wrongCount: 0,
      score: 10,
      hintsUsed: 0,
      category: p1.category,
      difficulty: p1.difficulty,
      solvedAt: Date.now(),
      lastPlayedAt: Date.now(),
    };
    const rec2: PuzzleProgressRecord = {
      puzzleId: p2.id,
      solved: false,
      attempts: 2,
      correctCount: 0,
      wrongCount: 2,
      score: 0,
      hintsUsed: 1,
      category: p2.category,
      difficulty: p2.difficulty,
      lastPlayedAt: Date.now(),
    };
    const meta: TrainingMetaRecord = {
      id: 'training-meta',
      currentCategory: p1.category,
      currentDifficulty: p1.difficulty,
      currentPuzzleId: p2.id,
      currentPuzzleIdx: 1,
      streak: 3,
      bestStreak: 5,
      totalScore: 40,
      lastActivityAt: Date.now(),
    };

    await savePuzzleProgressToDb(rec1);
    await savePuzzleProgressToDb(rec2);
    await saveTrainingMetaToDb(meta);

    await resetDbConnectionForTests();
    const loadedMap = await getAllPuzzleProgressFromDb();
    const loadedMeta = await loadTrainingMetaFromDb();
    expect(loadedMap[p1.id].solved).toBe(true);
    expect(loadedMap[p2.id].wrongCount).toBe(2);
    expect(loadedMeta?.currentPuzzleId).toBe(p2.id);
    expect(loadedMeta?.bestStreak).toBe(5);

    const summary = computeTrainingSummary(loadedMap, loadedMeta);
    expect(summary.completedPuzzles).toBe(1);
    expect(summary.inProgressPuzzles).toBe(1);
    expect(summary.correctCount).toBe(1);
    expect(summary.wrongCount).toBe(2);
    expect(summary.successRate).toBe(33.3);
  });

  it('6. persists full application settings including language, layoutDir, review profile, and training prefs', async () => {
    const custom = {
      ...createDefaultSettings(),
      language: 'ar' as const,
      layoutDir: 'rtl' as const,
      theme: 'light' as const,
      boardTheme: 'slate' as const,
      reviewProfile: 'deep' as const,
      reviewProgressive: false,
      trainingAutoAdvance: true,
      soundEnabled: false,
    };
    await saveSettingsToDb(custom);

    await resetDbConnectionForTests();
    const restored = await loadSettingsFromDb();
    expect(restored).toEqual(custom);
  });

  it('7. exports versioned JSON backup and supports both Safe Merge and Full Restore', async () => {
    const g1 = makeGame({ id: 'bk-1', result: '1-0', playerColor: 'w' });
    await saveGameToDb(g1);
    await saveSettingsToDb({ ...createDefaultSettings(), language: 'ar' });
    await savePuzzleProgressToDb({
      puzzleId: TACTICAL_PUZZLES[0].id,
      solved: true,
      attempts: 1,
      correctCount: 1,
      wrongCount: 0,
      score: 10,
      hintsUsed: 0,
      lastPlayedAt: Date.now(),
    });

    const payload = await buildBackupPayload();
    expect(payload.app).toBe('fady-chess-ai-max');
    expect(payload.schemaVersion).toBe(DB_VERSION);
    expect(payload.games).toHaveLength(1);

    // Add a second local game, then test Safe Merge keeps both
    const g2 = makeGame({
      id: 'local-2',
      result: '0-1',
      playerColor: 'b',
      pgn: '1. d4 d5 2. c4 e6 0-1',
      movesSan: ['d4', 'd5', 'c4', 'e6'],
    });
    await saveGameToDb(g2);

    const validation = validateBackupPayload(JSON.stringify(payload), await getAllGamesFromDb());
    expect(validation.valid).toBe(true);
    expect(validation.summary?.duplicateGamesCount).toBe(1);
    expect(validation.summary?.newGamesCount).toBe(0);

    const mergeRes = await restoreBackupToDb(validation.payload!, 'merge');
    expect(mergeRes.gamesSkipped).toBe(1);
    expect(await getAllGamesFromDb()).toHaveLength(2);

    // Full Restore replaces DB with exact backup contents
    const replaceRes = await restoreBackupToDb(validation.payload!, 'replace');
    expect(replaceRes.gamesAdded).toBe(1);
    const afterReplace = await getAllGamesFromDb();
    expect(afterReplace).toHaveLength(1);
    expect(afterReplace[0].id).toBe('bk-1');
  });

  it('8. prevents duplicate counting in statistics and repairs duplicate DB records', async () => {
    const sharedPgn = '[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0';
    const gA = makeGame({ id: 'dup-a', result: '1-0', pgn: sharedPgn, playerColor: 'w' });
    const gB = makeGame({
      id: 'dup-b',
      result: '1-0',
      pgn: sharedPgn,
      playerColor: 'w',
      review: makeSampleReview(12),
    });
    await saveGameToDb(gA);
    await saveGameToDb(gB);

    const stats = computeStatistics(await getAllGamesFromDb());
    expect(stats.totalGames).toBe(1);
    expect(stats.whiteRecord.wins).toBe(1);
    expect(stats.classificationTotals.brilliant).toBe(1);

    const reportBefore = await runDatabaseIntegrityCheck();
    expect(reportBefore.duplicateGroupsCount).toBe(1);

    const removed = await repairDuplicateGamesInDb();
    expect(removed).toBe(1);
    const remaining = await getAllGamesFromDb();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].review).toBeDefined();

    const snap = buildPersistedStatsSnapshot(remaining, [], {}, null);
    expect(snap.totalGames).toBe(1);
    expect(snap.whiteRecord.winRate).toBe(100);
  });

  it('9. rejects invalid or corrupted backup files without mutating existing records', async () => {
    await saveGameToDb(makeGame({ id: 'safe-game', result: '1-0' }));

    const badJson = validateBackupPayload('{corrupt json');
    expect(badJson.valid).toBe(false);

    const wrongApp = validateBackupPayload(
      JSON.stringify({ app: 'other-app', schemaVersion: 2, exportedAt: Date.now(), games: [] })
    );
    expect(wrongApp.valid).toBe(false);

    const badSchema = validateBackupPayload(
      JSON.stringify({ app: 'fady-chess-ai-max', schemaVersion: 99, exportedAt: Date.now(), games: [] })
    );
    expect(badSchema.valid).toBe(false);

    const badRecord = validateBackupPayload(
      JSON.stringify({
        app: 'fady-chess-ai-max',
        schemaVersion: 2,
        exportedAt: Date.now(),
        games: [{ id: '', result: 'INVALID' }],
      })
    );
    expect(badRecord.valid).toBe(false);

    // Existing data remains completely untouched
    expect((await getAllGamesFromDb()).map((g) => g.id)).toEqual(['safe-game']);
  });

  it('10. safely migrates an existing v1 IndexedDB database to v2 preserving all data', async () => {
    // Manually create a genuine v1 database matching the legacy schema
    const legacyDb = await openDB(DB_NAME, 1, {
      upgrade(db) {
        const gStore = db.createObjectStore('games', { keyPath: 'id' });
        gStore.createIndex('by-createdAt', 'createdAt');
        db.createObjectStore('settings');
        db.createObjectStore('puzzleProgress', { keyPath: 'puzzleId' });
      },
    });
    const legacyGame = makeGame({ id: 'legacy-v1-game', result: '1-0' });
    await legacyDb.put('games', legacyGame);
    await legacyDb.put('settings', { ...createDefaultSettings(), language: 'ar' }, 'app-settings');
    await legacyDb.put('puzzleProgress', {
      puzzleId: TACTICAL_PUZZLES[0].id,
      solved: true,
      attempts: 3,
      hintsUsed: 1,
      lastPlayedAt: Date.now(),
    });
    legacyDb.close();

    // Opening via our v2 persistence layer must migrate seamlessly without losing v1 records
    const report = await runDatabaseIntegrityCheck();
    expect(report.ok).toBe(true);
    expect(report.dbVersion).toBe(2);
    for (const store of ALL_STORES) {
      expect(report.storesPresent).toContain(store);
    }

    const games = await getAllGamesFromDb();
    expect(games).toHaveLength(1);
    expect(games[0].id).toBe('legacy-v1-game');
    expect(games[0].fingerprint).toBe(computeGameFingerprint(legacyGame));
    expect((await loadSettingsFromDb())?.language).toBe('ar');
    expect((await getAllPuzzleProgressFromDb())[TACTICAL_PUZZLES[0].id].attempts).toBe(3);
  });

  it('11. classifies quota/interrupted write errors cleanly and rejects corrupt saves', async () => {
    const quotaErr = Object.assign(new Error('Quota exceeded'), { name: 'QuotaExceededError' });
    const classifiedQuota = classifyStorageError(quotaErr);
    expect(classifiedQuota).toBeInstanceOf(StorageError);
    expect(classifiedQuota.code).toBe('QUOTA_EXCEEDED');

    const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    expect(classifyStorageError(abortErr).code).toBe('TRANSACTION_FAILED');

    await expect(
      saveGameToDb({ id: '', result: 'bad' } as unknown as SavedGame)
    ).rejects.toMatchObject({ code: 'CORRUPT_RECORD' });
  });

  it('12. maintains 100% EN/AR localization key parity and preserves exact Arabic classification labels', () => {
    const en = getTranslations('en');
    const ar = getTranslations('ar');

    function collectKeys(obj: Record<string, unknown>, prefix = ''): string[] {
      const out: string[] = [];
      for (const [k, v] of Object.entries(obj)) {
        const path = prefix ? `${prefix}.${k}` : k;
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          out.push(...collectKeys(v as Record<string, unknown>, path));
        } else {
          out.push(path);
          expect(typeof v === 'string' && v.trim().length > 0, `Empty string at ${path}`).toBe(
            true
          );
        }
      }
      return out.sort();
    }

    expect(collectKeys(ar as unknown as Record<string, unknown>)).toEqual(
      collectKeys(en as unknown as Record<string, unknown>)
    );
    expect(ar.review.classifications.brilliant).toBe('مدهشة');
    expect(ar.review.classifications.book).toBe('افتتاحية معروفة');
  });
});
