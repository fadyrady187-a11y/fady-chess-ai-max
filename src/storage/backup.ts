import {
  AppSessionState,
  AppSettings,
  BackupPayload,
  BackupValidationResult,
  PersistedStatsSnapshot,
  PuzzleProgressRecord,
  SavedAnalysisRecord,
  SavedGame,
  TrainingMetaRecord,
} from '../types/chess';
import {
  classifyStorageError,
  computeGameFingerprint,
  DB_VERSION,
  getDb,
  isValidAnalysisRecord,
  isValidPuzzleProgress,
  isValidSavedGame,
  isValidSettings,
  normalizeSavedGame,
  SESSION_KEY,
  SETTINGS_KEY,
  STATS_KEY,
  TRAINING_META_KEY,
} from './db';

const BACKUP_APP_ID = 'fady-chess-ai-max';
const SUPPORTED_SCHEMA_VERSIONS = [1, 2];

export async function buildBackupPayload(): Promise<BackupPayload> {
  try {
    const db = await getDb();
    const tx = db.transaction(
      ['games', 'analyses', 'puzzleProgress', 'trainingMeta', 'statistics', 'settings', 'sessionState'],
      'readonly'
    );
    const [games, analyses, puzzleProgress, trainingMeta, statistics, settings, sessionState] =
      await Promise.all([
        tx.objectStore('games').getAll(),
        tx.objectStore('analyses').getAll(),
        tx.objectStore('puzzleProgress').getAll(),
        tx.objectStore('trainingMeta').get(TRAINING_META_KEY),
        tx.objectStore('statistics').get(STATS_KEY),
        tx.objectStore('settings').get(SETTINGS_KEY),
        tx.objectStore('sessionState').get(SESSION_KEY),
      ]);
    await tx.done;

    return {
      app: BACKUP_APP_ID,
      schemaVersion: DB_VERSION,
      exportedAt: Date.now(),
      games: games.filter(isValidSavedGame).map(normalizeSavedGame),
      analyses: analyses.filter(isValidAnalysisRecord),
      puzzleProgress: puzzleProgress.filter(isValidPuzzleProgress),
      trainingMeta: trainingMeta ?? null,
      statistics: statistics ?? null,
      settings: settings ?? null,
      sessionState: sessionState ?? null,
    };
  } catch (err) {
    throw classifyStorageError(err);
  }
}

export function validateBackupPayload(
  rawInput: string | unknown,
  existingGames: SavedGame[] = []
): BackupValidationResult {
  const errors: string[] = [];
  let parsed: unknown = rawInput;

  if (typeof rawInput === 'string') {
    if (!rawInput.trim()) {
      return { valid: false, errors: ['Backup file is empty.'] };
    }
    try {
      parsed = JSON.parse(rawInput);
    } catch {
      return { valid: false, errors: ['Invalid JSON file. The backup could not be parsed.'] };
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, errors: ['Backup root must be a JSON object.'] };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.app !== BACKUP_APP_ID) {
    errors.push(`Unrecognized backup format (expected "${BACKUP_APP_ID}").`);
  }

  const schemaVersion = typeof obj.schemaVersion === 'number' ? obj.schemaVersion : 0;
  if (!SUPPORTED_SCHEMA_VERSIONS.includes(schemaVersion)) {
    errors.push(`Unsupported backup schema version (${String(obj.schemaVersion ?? 'missing')}).`);
  }

  const exportedAt =
    typeof obj.exportedAt === 'number' && Number.isFinite(obj.exportedAt)
      ? obj.exportedAt
      : 0;
  if (exportedAt <= 0) {
    errors.push('Missing or invalid export timestamp.');
  }

  if (!Array.isArray(obj.games)) {
    errors.push('Backup "games" collection must be an array.');
  }

  const validGames: SavedGame[] = [];
  let invalidGames = 0;
  if (Array.isArray(obj.games)) {
    for (const item of obj.games) {
      if (isValidSavedGame(item)) validGames.push(normalizeSavedGame(item));
      else invalidGames++;
    }
    if (invalidGames > 0) {
      errors.push(`${invalidGames} invalid/corrupted game record(s) found.`);
    }
  }

  const validAnalyses: SavedAnalysisRecord[] = [];
  let invalidAnalyses = 0;
  if (obj.analyses !== undefined) {
    if (!Array.isArray(obj.analyses)) {
      errors.push('Backup "analyses" collection must be an array.');
    } else {
      for (const item of obj.analyses) {
        if (isValidAnalysisRecord(item)) validAnalyses.push(item);
        else invalidAnalyses++;
      }
      if (invalidAnalyses > 0) {
        errors.push(`${invalidAnalyses} invalid/corrupted analysis record(s) found.`);
      }
    }
  }

  const validPuzzles: PuzzleProgressRecord[] = [];
  let invalidPuzzles = 0;
  if (obj.puzzleProgress !== undefined) {
    if (!Array.isArray(obj.puzzleProgress)) {
      errors.push('Backup "puzzleProgress" collection must be an array.');
    } else {
      for (const item of obj.puzzleProgress) {
        if (isValidPuzzleProgress(item)) validPuzzles.push(item);
        else invalidPuzzles++;
      }
      if (invalidPuzzles > 0) {
        errors.push(`${invalidPuzzles} invalid/corrupted training record(s) found.`);
      }
    }
  }

  let validSettings: AppSettings | null = null;
  if (obj.settings !== undefined && obj.settings !== null) {
    if (isValidSettings(obj.settings)) {
      validSettings = obj.settings;
    } else {
      errors.push('Backup "settings" object is invalid.');
    }
  }

  const validTrainingMeta: TrainingMetaRecord | null =
    obj.trainingMeta && typeof obj.trainingMeta === 'object'
      ? (obj.trainingMeta as TrainingMetaRecord)
      : null;

  const validStats: PersistedStatsSnapshot | null =
    obj.statistics && typeof obj.statistics === 'object'
      ? (obj.statistics as PersistedStatsSnapshot)
      : null;

  const validSession: AppSessionState | null =
    obj.sessionState && typeof obj.sessionState === 'object'
      ? (obj.sessionState as AppSessionState)
      : null;

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  // Duplicate detection against existing games
  const existingIds = new Set(existingGames.map((g) => g.id));
  const existingFps = new Set(
    existingGames.map((g) => g.fingerprint || computeGameFingerprint(g))
  );
  let duplicateGamesCount = 0;
  for (const g of validGames) {
    const fp = g.fingerprint || computeGameFingerprint(g);
    if (existingIds.has(g.id) || existingFps.has(fp)) {
      duplicateGamesCount++;
    }
  }

  const payload: BackupPayload = {
    app: BACKUP_APP_ID,
    schemaVersion,
    exportedAt,
    games: validGames,
    analyses: validAnalyses,
    puzzleProgress: validPuzzles,
    trainingMeta: validTrainingMeta,
    statistics: validStats,
    settings: validSettings,
    sessionState: validSession,
  };

  return {
    valid: true,
    errors: [],
    payload,
    summary: {
      schemaVersion,
      exportedAt,
      gamesCount: validGames.length,
      duplicateGamesCount,
      newGamesCount: Math.max(0, validGames.length - duplicateGamesCount),
      analysesCount: validAnalyses.length,
      puzzlesCount: validPuzzles.length,
      hasSettings: Boolean(validSettings),
      hasTrainingMeta: Boolean(validTrainingMeta),
    },
  };
}

export interface RestoreResult {
  mode: 'merge' | 'replace';
  gamesAdded: number;
  gamesUpdated: number;
  gamesSkipped: number;
  analysesRestored: number;
  puzzlesRestored: number;
}

/**
 * Restores a validated BackupPayload inside a single atomic IndexedDB transaction.
 * - `merge`: inserts new games, updates duplicates only when backup copy is newer or carries analysis; merges training & analyses.
 * - `replace`: clears existing stores first and writes the backup snapshot verbatim.
 */
export async function restoreBackupToDb(
  payload: BackupPayload,
  mode: 'merge' | 'replace'
): Promise<RestoreResult> {
  try {
    const db = await getDb();
    const tx = db.transaction(
      ['games', 'analyses', 'puzzleProgress', 'trainingMeta', 'statistics', 'settings', 'sessionState'],
      'readwrite'
    );

    const gamesStore = tx.objectStore('games');
    const analysesStore = tx.objectStore('analyses');
    const puzzlesStore = tx.objectStore('puzzleProgress');
    const metaStore = tx.objectStore('trainingMeta');
    const statsStore = tx.objectStore('statistics');
    const settingsStore = tx.objectStore('settings');
    const sessionStore = tx.objectStore('sessionState');

    let gamesAdded = 0;
    let gamesUpdated = 0;
    let gamesSkipped = 0;
    let analysesRestored = 0;
    let puzzlesRestored = 0;

    if (mode === 'replace') {
      await Promise.all([
        gamesStore.clear(),
        analysesStore.clear(),
        puzzlesStore.clear(),
        metaStore.clear(),
        statsStore.clear(),
        sessionStore.clear(),
      ]);

      for (const g of payload.games) {
        await gamesStore.put(normalizeSavedGame(g));
        gamesAdded++;
      }
      for (const a of payload.analyses) {
        await analysesStore.put(a);
        analysesRestored++;
      }
      for (const p of payload.puzzleProgress) {
        await puzzlesStore.put(p);
        puzzlesRestored++;
      }
      if (payload.trainingMeta) {
        await metaStore.put({ ...payload.trainingMeta, id: TRAINING_META_KEY });
      }
      if (payload.statistics) {
        await statsStore.put({ ...payload.statistics, id: STATS_KEY });
      }
      if (payload.settings) {
        await settingsStore.put(payload.settings, SETTINGS_KEY);
      }
      if (payload.sessionState) {
        await sessionStore.put({ ...payload.sessionState, id: SESSION_KEY });
      }
    } else {
      const existingGames = await gamesStore.getAll();
      const byId = new Map<string, SavedGame>();
      const byFp = new Map<string, SavedGame>();
      for (const eg of existingGames) {
        byId.set(eg.id, eg);
        byFp.set(eg.fingerprint || computeGameFingerprint(eg), eg);
      }

      for (const rawG of payload.games) {
        const g = normalizeSavedGame(rawG);
        const fp = g.fingerprint || computeGameFingerprint(g);
        const match = byId.get(g.id) ?? byFp.get(fp);

        if (!match) {
          await gamesStore.put(g);
          byId.set(g.id, g);
          byFp.set(fp, g);
          gamesAdded++;
        } else {
          const incomingHasBetterReview = Boolean(g.review) && !match.review;
          const incomingNewer = g.updatedAt > match.updatedAt;
          if (incomingHasBetterReview || incomingNewer) {
            const merged = normalizeSavedGame({
              ...match,
              ...g,
              id: match.id,
              createdAt: Math.min(match.createdAt, g.createdAt),
              updatedAt: Math.max(match.updatedAt, g.updatedAt),
              review: g.review ?? match.review,
              whiteAccuracy: g.whiteAccuracy ?? match.whiteAccuracy,
              blackAccuracy: g.blackAccuracy ?? match.blackAccuracy,
            });
            await gamesStore.put(merged);
            byId.set(merged.id, merged);
            byFp.set(fp, merged);
            gamesUpdated++;
          } else {
            gamesSkipped++;
          }
        }
      }

      const existingAnalyses = await analysesStore.getAll();
      const analysisMap = new Map<string, SavedAnalysisRecord>(
        existingAnalyses.map((a) => [a.id, a])
      );
      for (const a of payload.analyses) {
        const prev = analysisMap.get(a.id);
        if (
          !prev ||
          a.depthReached > prev.depthReached ||
          (a.status === 'completed' && prev.status !== 'completed') ||
          a.updatedAt > prev.updatedAt
        ) {
          await analysesStore.put(a);
          analysesRestored++;
        }
      }

      const existingPuzzles = await puzzlesStore.getAll();
      const puzzleMap = new Map<string, PuzzleProgressRecord>(
        existingPuzzles.map((p) => [p.puzzleId, p])
      );
      for (const p of payload.puzzleProgress) {
        const prev = puzzleMap.get(p.puzzleId);
        if (!prev) {
          await puzzlesStore.put(p);
          puzzlesRestored++;
        } else {
          const merged: PuzzleProgressRecord = {
            ...prev,
            solved: prev.solved || p.solved,
            attempts: Math.max(prev.attempts, p.attempts),
            hintsUsed: Math.max(prev.hintsUsed, p.hintsUsed),
            correctCount: Math.max(prev.correctCount ?? 0, p.correctCount ?? 0),
            wrongCount: Math.max(prev.wrongCount ?? 0, p.wrongCount ?? 0),
            score: Math.max(prev.score ?? 0, p.score ?? 0),
            category: p.category ?? prev.category,
            difficulty: p.difficulty ?? prev.difficulty,
            solvedAt: prev.solvedAt ?? p.solvedAt,
            lastPlayedAt: Math.max(prev.lastPlayedAt, p.lastPlayedAt),
          };
          await puzzlesStore.put(merged);
          puzzlesRestored++;
        }
      }

      if (payload.trainingMeta) {
        const existingMeta = await metaStore.get(TRAINING_META_KEY);
        if (!existingMeta || payload.trainingMeta.lastActivityAt > existingMeta.lastActivityAt) {
          await metaStore.put({ ...payload.trainingMeta, id: TRAINING_META_KEY });
        }
      }

      if (payload.settings) {
        const existingSettings = await settingsStore.get(SETTINGS_KEY);
        if (!existingSettings) {
          await settingsStore.put(payload.settings, SETTINGS_KEY);
        }
      }
    }

    await tx.done;

    return {
      mode,
      gamesAdded,
      gamesUpdated,
      gamesSkipped,
      analysesRestored,
      puzzlesRestored,
    };
  } catch (err) {
    throw classifyStorageError(err);
  }
}

export function downloadBackupJson(payload: BackupPayload): void {
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const dateTag = new Date(payload.exportedAt).toISOString().slice(0, 10);
  const a = document.createElement('a');
  a.href = url;
  a.download = `fady-chess-backup-${dateTag}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
