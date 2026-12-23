import { useCallback, useEffect, useRef, useState } from 'react';
import { buildPersistedStatsSnapshot } from '../statistics/stats';
import {
  buildBackupPayload,
  downloadBackupJson,
  restoreBackupToDb,
  RestoreResult,
  validateBackupPayload,
} from '../storage/backup';
import {
  classifyStorageError,
  clearAllUserDataFromDb,
  clearGamesFromDb,
  clearPuzzleProgressFromDb,
  createDefaultSessionState,
  deleteAnalysisFromDb,
  deleteGameFromDb,
  getAllAnalysesFromDb,
  getAllGamesFromDb,
  getAllPuzzleProgressFromDb,
  loadSessionStateFromDb,
  loadStatisticsSnapshotFromDb,
  loadTrainingMetaFromDb,
  repairDuplicateGamesInDb,
  runDatabaseIntegrityCheck,
  saveAnalysisToDb,
  savePuzzleProgressToDb,
  saveSessionStateToDb,
  saveStatisticsSnapshotToDb,
  saveTrainingMetaToDb,
  upsertGameNoDuplicate,
} from '../storage/db';
import {
  AppSessionState,
  BackupPayload,
  BackupValidationResult,
  DbIntegrityReport,
  PersistedStatsSnapshot,
  PuzzleProgressRecord,
  SavedAnalysisRecord,
  SavedGame,
  TrainingMetaRecord,
} from '../types/chess';

export function useGames() {
  const [games, setGames] = useState<SavedGame[]>([]);
  const [analyses, setAnalyses] = useState<SavedAnalysisRecord[]>([]);
  const [puzzleProgress, setPuzzleProgress] = useState<Record<string, PuzzleProgressRecord>>({});
  const [trainingMeta, setTrainingMeta] = useState<TrainingMetaRecord | null>(null);
  const [sessionState, setSessionState] = useState<AppSessionState>(() =>
    createDefaultSessionState()
  );
  const [statsSnapshot, setStatsSnapshot] = useState<PersistedStatsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [storageError, setStorageError] = useState<string | null>(null);

  // Refs allow synchronous snapshots inside callbacks without stale closure bugs
  const gamesRef = useRef<SavedGame[]>([]);
  const analysesRef = useRef<SavedAnalysisRecord[]>([]);
  const puzzleRef = useRef<Record<string, PuzzleProgressRecord>>({});
  const trainingMetaRef = useRef<TrainingMetaRecord | null>(null);
  const sessionRef = useRef<AppSessionState>(createDefaultSessionState());

  useEffect(() => {
    gamesRef.current = games;
  }, [games]);
  useEffect(() => {
    analysesRef.current = analyses;
  }, [analyses]);
  useEffect(() => {
    puzzleRef.current = puzzleProgress;
  }, [puzzleProgress]);
  useEffect(() => {
    trainingMetaRef.current = trainingMeta;
  }, [trainingMeta]);
  useEffect(() => {
    sessionRef.current = sessionState;
  }, [sessionState]);

  const persistStats = useCallback(
    async (
      nextGames: SavedGame[],
      nextAnalyses: SavedAnalysisRecord[],
      nextPuzzles: Record<string, PuzzleProgressRecord>,
      nextMeta: TrainingMetaRecord | null
    ) => {
      const snap = buildPersistedStatsSnapshot(nextGames, nextAnalyses, nextPuzzles, nextMeta);
      setStatsSnapshot(snap);
      try {
        await saveStatisticsSnapshotToDb(snap);
      } catch {
        // Non-fatal: snapshot can always be recalculated from authoritative stores
      }
      return snap;
    },
    []
  );

  const refresh = useCallback(async () => {
    try {
      setLoading(true);
      const [gList, aList, pMap, tMeta, sState, storedStats] = await Promise.all([
        getAllGamesFromDb(),
        getAllAnalysesFromDb(),
        getAllPuzzleProgressFromDb(),
        loadTrainingMetaFromDb(),
        loadSessionStateFromDb(),
        loadStatisticsSnapshotFromDb(),
      ]);
      setGames(gList);
      setAnalyses(aList);
      setPuzzleProgress(pMap);
      setTrainingMeta(tMeta);
      const resolvedSession = sState ?? createDefaultSessionState();
      setSessionState(resolvedSession);
      gamesRef.current = gList;
      analysesRef.current = aList;
      puzzleRef.current = pMap;
      trainingMetaRef.current = tMeta;
      sessionRef.current = resolvedSession;

      if (storedStats) {
        setStatsSnapshot(storedStats);
      } else {
        await persistStats(gList, aList, pMap, tMeta);
      }
      setStorageError(null);
    } catch (err) {
      setStorageError(classifyStorageError(err).message);
    } finally {
      setLoading(false);
    }
  }, [persistStats]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const updateSessionState = useCallback(async (patch: Partial<AppSessionState>) => {
    const next: AppSessionState = {
      ...sessionRef.current,
      ...patch,
      id: 'last-session',
      updatedAt: Date.now(),
    };
    sessionRef.current = next;
    setSessionState(next);
    try {
      await saveSessionStateToDb(next);
    } catch (err) {
      setStorageError(classifyStorageError(err).message);
    }
  }, []);

  const saveGame = useCallback(
    async (
      game: SavedGame,
      options: { matchByFingerprint?: boolean; skipStatsRefresh?: boolean } = {}
    ): Promise<boolean> => {
      try {
        const matchFp =
          options.matchByFingerprint ??
          (game.source === 'imported' || game.source === 'analysis');
        const { saved } = await upsertGameNoDuplicate(game, { matchByFingerprint: matchFp });
        const nextGames = [saved, ...gamesRef.current.filter((g) => g.id !== saved.id)].sort(
          (a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt
        );
        gamesRef.current = nextGames;
        setGames(nextGames);
        setStorageError(null);
        if (!options.skipStatsRefresh) {
          void persistStats(
            nextGames,
            analysesRef.current,
            puzzleRef.current,
            trainingMetaRef.current
          );
        }
        return true;
      } catch (err) {
        setStorageError(classifyStorageError(err).message);
        return false;
      }
    },
    [persistStats]
  );

  const deleteGame = useCallback(
    async (id: string) => {
      try {
        await deleteGameFromDb(id);
        const nextGames = gamesRef.current.filter((g) => g.id !== id);
        const nextAnalyses = analysesRef.current.filter((a) => a.id !== id && a.gameId !== id);
        gamesRef.current = nextGames;
        analysesRef.current = nextAnalyses;
        setGames(nextGames);
        setAnalyses(nextAnalyses);

        // Clean up any dangling resume pointers
        const cur = sessionRef.current;
        const patch: Partial<AppSessionState> = {};
        if (cur.unfinishedGameId === id) patch.unfinishedGameId = null;
        if (cur.lastReviewedGameId === id) patch.lastReviewedGameId = null;
        if (cur.incompleteAnalysisId === id) patch.incompleteAnalysisId = null;
        if (Object.keys(patch).length > 0) {
          void updateSessionState(patch);
        }

        void persistStats(nextGames, nextAnalyses, puzzleRef.current, trainingMetaRef.current);
        setStorageError(null);
        return true;
      } catch (err) {
        setStorageError(classifyStorageError(err).message);
        return false;
      }
    },
    [persistStats, updateSessionState]
  );

  const clearAllGames = useCallback(async () => {
    try {
      await clearGamesFromDb();
      gamesRef.current = [];
      setGames([]);
      void updateSessionState({ unfinishedGameId: null, lastReviewedGameId: null });
      void persistStats([], analysesRef.current, puzzleRef.current, trainingMetaRef.current);
      setStorageError(null);
      return true;
    } catch (err) {
      setStorageError(classifyStorageError(err).message);
      return false;
    }
  }, [persistStats, updateSessionState]);

  const saveAnalysis = useCallback(
    async (record: SavedAnalysisRecord): Promise<boolean> => {
      try {
        await saveAnalysisToDb(record);
        const nextAnalyses = [
          record,
          ...analysesRef.current.filter((a) => a.id !== record.id),
        ].sort((a, b) => b.updatedAt - a.updatedAt);
        analysesRef.current = nextAnalyses;
        setAnalyses(nextAnalyses);
        setStorageError(null);
        if (record.status === 'completed') {
          void persistStats(
            gamesRef.current,
            nextAnalyses,
            puzzleRef.current,
            trainingMetaRef.current
          );
        }
        return true;
      } catch (err) {
        setStorageError(classifyStorageError(err).message);
        return false;
      }
    },
    [persistStats]
  );

  const deleteAnalysis = useCallback(
    async (id: string): Promise<boolean> => {
      try {
        await deleteAnalysisFromDb(id);
        const nextAnalyses = analysesRef.current.filter((a) => a.id !== id);
        analysesRef.current = nextAnalyses;
        setAnalyses(nextAnalyses);
        if (sessionRef.current.incompleteAnalysisId === id) {
          void updateSessionState({ incompleteAnalysisId: null });
        }
        void persistStats(
          gamesRef.current,
          nextAnalyses,
          puzzleRef.current,
          trainingMetaRef.current
        );
        setStorageError(null);
        return true;
      } catch (err) {
        setStorageError(classifyStorageError(err).message);
        return false;
      }
    },
    [persistStats, updateSessionState]
  );

  const savePuzzleProgress = useCallback(
    async (record: PuzzleProgressRecord, nextMeta?: TrainingMetaRecord): Promise<boolean> => {
      try {
        await savePuzzleProgressToDb(record);
        const nextMap = { ...puzzleRef.current, [record.puzzleId]: record };
        puzzleRef.current = nextMap;
        setPuzzleProgress(nextMap);

        let effectiveMeta = trainingMetaRef.current;
        if (nextMeta) {
          await saveTrainingMetaToDb(nextMeta);
          trainingMetaRef.current = nextMeta;
          setTrainingMeta(nextMeta);
          effectiveMeta = nextMeta;
        }
        void persistStats(gamesRef.current, analysesRef.current, nextMap, effectiveMeta);
        setStorageError(null);
        return true;
      } catch (err) {
        setStorageError(classifyStorageError(err).message);
        return false;
      }
    },
    [persistStats]
  );

  const saveTrainingMeta = useCallback(async (meta: TrainingMetaRecord): Promise<boolean> => {
    try {
      await saveTrainingMetaToDb(meta);
      trainingMetaRef.current = meta;
      setTrainingMeta(meta);
      setStorageError(null);
      return true;
    } catch (err) {
      setStorageError(classifyStorageError(err).message);
      return false;
    }
  }, []);

  const clearTrainingProgress = useCallback(async () => {
    try {
      await clearPuzzleProgressFromDb();
      puzzleRef.current = {};
      trainingMetaRef.current = null;
      setPuzzleProgress({});
      setTrainingMeta(null);
      void updateSessionState({ lastTrainingPuzzleId: null });
      void persistStats(gamesRef.current, analysesRef.current, {}, null);
      setStorageError(null);
      return true;
    } catch (err) {
      setStorageError(classifyStorageError(err).message);
      return false;
    }
  }, [persistStats, updateSessionState]);

  const exportBackup = useCallback(async (): Promise<boolean> => {
    try {
      const payload = await buildBackupPayload();
      downloadBackupJson(payload);
      setStorageError(null);
      return true;
    } catch (err) {
      setStorageError(classifyStorageError(err).message);
      return false;
    }
  }, []);

  const previewBackup = useCallback((rawText: string): BackupValidationResult => {
    return validateBackupPayload(rawText, gamesRef.current);
  }, []);

  const applyBackup = useCallback(
    async (payload: BackupPayload, mode: 'merge' | 'replace'): Promise<RestoreResult> => {
      const result = await restoreBackupToDb(payload, mode);
      await refresh();
      return result;
    },
    [refresh]
  );

  const checkIntegrity = useCallback(async (): Promise<DbIntegrityReport> => {
    return runDatabaseIntegrityCheck();
  }, []);

  const repairDuplicates = useCallback(async (): Promise<number> => {
    const removed = await repairDuplicateGamesInDb();
    await refresh();
    return removed;
  }, [refresh]);

  const clearAllData = useCallback(async () => {
    try {
      await clearAllUserDataFromDb();
      await refresh();
      setStorageError(null);
      return true;
    } catch (err) {
      setStorageError(classifyStorageError(err).message);
      return false;
    }
  }, [refresh]);

  const clearStorageError = useCallback(() => setStorageError(null), []);

  return {
    games,
    analyses,
    puzzleProgress,
    trainingMeta,
    sessionState,
    statsSnapshot,
    loading,
    storageError,
    clearStorageError,
    saveGame,
    deleteGame,
    clearAllGames,
    saveAnalysis,
    deleteAnalysis,
    savePuzzleProgress,
    saveTrainingMeta,
    clearTrainingProgress,
    updateSessionState,
    exportBackup,
    previewBackup,
    applyBackup,
    checkIntegrity,
    repairDuplicates,
    clearAllData,
    refresh,
  };
}
