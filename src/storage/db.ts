import { openDB, DBSchema, IDBPDatabase } from 'idb';
import {
  AppSessionState,
  AppSettings,
  DbIntegrityReport,
  PersistedStatsSnapshot,
  PuzzleProgressRecord,
  SavedAnalysisRecord,
  SavedGame,
  TrainingMetaRecord,
} from '../types/chess';

export const DB_NAME = 'fady-chess-ai-max';
export const DB_VERSION = 2;
export const SETTINGS_KEY = 'app-settings';
export const STATS_KEY = 'global';
export const SESSION_KEY = 'last-session';
export const TRAINING_META_KEY = 'training-meta';

export const ALL_STORES = [
  'games',
  'settings',
  'puzzleProgress',
  'analyses',
  'statistics',
  'sessionState',
  'trainingMeta',
] as const;

export interface FadyChessDB extends DBSchema {
  games: {
    key: string;
    value: SavedGame;
    indexes: {
      'by-createdAt': number;
      'by-updatedAt': number;
      'by-fingerprint': string;
    };
  };
  settings: {
    key: string;
    value: AppSettings;
  };
  puzzleProgress: {
    key: string;
    value: PuzzleProgressRecord;
  };
  analyses: {
    key: string;
    value: SavedAnalysisRecord;
    indexes: {
      'by-updatedAt': number;
      'by-pgnHash': string;
    };
  };
  statistics: {
    key: string;
    value: PersistedStatsSnapshot;
  };
  sessionState: {
    key: string;
    value: AppSessionState;
  };
  trainingMeta: {
    key: string;
    value: TrainingMetaRecord;
  };
}

export class StorageError extends Error {
  code: 'UNAVAILABLE' | 'QUOTA_EXCEEDED' | 'CORRUPT_RECORD' | 'TRANSACTION_FAILED' | 'UNKNOWN';

  constructor(
    code: StorageError['code'],
    message: string,
    public causeError?: unknown
  ) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
  }
}

export function classifyStorageError(err: unknown): StorageError {
  if (err instanceof StorageError) return err;
  const domName =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name)
      : '';
  const msg = err instanceof Error ? err.message : String(err ?? 'Unknown storage error');

  if (
    domName === 'QuotaExceededError' ||
    domName === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota/i.test(msg)
  ) {
    return new StorageError(
      'QUOTA_EXCEEDED',
      'Browser storage quota exceeded. Please export a backup and free up space by deleting old games or analyses.',
      err
    );
  }
  if (/indexeddb is unavailable/i.test(msg) || domName === 'SecurityError') {
    return new StorageError(
      'UNAVAILABLE',
      'Local IndexedDB storage is unavailable in this browser context.',
      err
    );
  }
  if (domName === 'AbortError' || domName === 'TransactionInactiveError' || domName === 'InvalidStateError') {
    return new StorageError(
      'TRANSACTION_FAILED',
      `Database write was interrupted (${msg}). Existing saved data was preserved.`,
      err
    );
  }
  return new StorageError('UNKNOWN', msg, err);
}

let dbPromise: Promise<IDBPDatabase<FadyChessDB>> | null = null;
let writeQueue: Promise<unknown> = Promise.resolve();

function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

/**
 * Serializes write operations to avoid overlapping write races across tabs/components.
 */
function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  const next = writeQueue.then(task, task);
  writeQueue = next.catch(() => {});
  return next;
}

export function getDb(): Promise<IDBPDatabase<FadyChessDB>> {
  if (!isIndexedDbAvailable()) {
    return Promise.reject(
      new StorageError('UNAVAILABLE', 'IndexedDB is unavailable in this environment.')
    );
  }
  if (!dbPromise) {
    dbPromise = openDB<FadyChessDB>(DB_NAME, DB_VERSION, {
      upgrade(db, _oldVersion, _newVersion, tx) {
        // v1 stores (preserved untouched during v1 -> v2 upgrade)
        if (!db.objectStoreNames.contains('games')) {
          const gamesStore = db.createObjectStore('games', { keyPath: 'id' });
          gamesStore.createIndex('by-createdAt', 'createdAt');
          gamesStore.createIndex('by-updatedAt', 'updatedAt');
          gamesStore.createIndex('by-fingerprint', 'fingerprint');
        } else {
          const gamesStore = tx.objectStore('games');
          if (!gamesStore.indexNames.contains('by-createdAt')) {
            gamesStore.createIndex('by-createdAt', 'createdAt');
          }
          if (!gamesStore.indexNames.contains('by-updatedAt')) {
            gamesStore.createIndex('by-updatedAt', 'updatedAt');
          }
          if (!gamesStore.indexNames.contains('by-fingerprint')) {
            gamesStore.createIndex('by-fingerprint', 'fingerprint');
          }
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings');
        }
        if (!db.objectStoreNames.contains('puzzleProgress')) {
          db.createObjectStore('puzzleProgress', { keyPath: 'puzzleId' });
        }

        // v2 stores
        if (!db.objectStoreNames.contains('analyses')) {
          const analysesStore = db.createObjectStore('analyses', { keyPath: 'id' });
          analysesStore.createIndex('by-updatedAt', 'updatedAt');
          analysesStore.createIndex('by-pgnHash', 'pgnHash');
        }
        if (!db.objectStoreNames.contains('statistics')) {
          db.createObjectStore('statistics', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('sessionState')) {
          db.createObjectStore('sessionState', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('trainingMeta')) {
          db.createObjectStore('trainingMeta', { keyPath: 'id' });
        }
      },
      blocking() {
        // Gracefully close connection if another tab requests a schema upgrade
        if (dbPromise) {
          dbPromise.then((db) => db.close()).catch(() => {});
          dbPromise = null;
        }
      },
      terminated() {
        dbPromise = null;
      },
    }).catch((err) => {
      dbPromise = null;
      throw classifyStorageError(err);
    });
  }
  return dbPromise;
}

/**
 * Closes and clears the cached database connection handle (used by tests simulating reloads & migrations).
 */
export async function resetDbConnectionForTests(): Promise<void> {
  if (dbPromise) {
    try {
      const db = await dbPromise;
      db.close();
    } catch {
      // ignore close errors
    }
    dbPromise = null;
  }
  writeQueue = Promise.resolve();
}

// ---------------------------------------------------------------------------
// Hashing, Fingerprinting & Validation Helpers
// ---------------------------------------------------------------------------

/** Fast deterministic FNV-1a 32-bit hash serialized as base36. */
export function hashString(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** Extracts normalized movetext from a PGN string, stripping headers/comments/whitespace. */
export function normalizePgnMovetext(pgn: string): string {
  return pgn
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/;[^\n]*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function computePgnHash(pgn: string): string {
  return hashString(normalizePgnMovetext(pgn));
}

/**
 * Deterministic fingerprint for duplicate detection across imported/saved games.
 * Ignores volatile timestamps so re-importing the same PGN matches the existing record.
 */
export function computeGameFingerprint(game: Partial<SavedGame>): string {
  const initialFen = (game.initialFen ?? '').trim();
  const movePart =
    Array.isArray(game.movesSan) && game.movesSan.length > 0
      ? game.movesSan.join(' ')
      : normalizePgnMovetext(game.pgn ?? '');
  const result = (game.result ?? '*').trim();
  const white = (game.whiteName ?? '').trim().toLowerCase();
  const black = (game.blackName ?? '').trim().toLowerCase();
  return `fp-${hashString(`${initialFen}|${movePart}|${result}|${white}|${black}`)}`;
}

export function normalizeSavedGame(game: SavedGame): SavedGame {
  const status = game.status ?? (game.result === '*' ? 'in-progress' : 'completed');
  const analysisStatus =
    game.analysisStatus ??
    (game.review
      ? game.review.analysisStage === 'preliminary'
        ? 'preliminary'
        : 'completed'
      : 'none');
  return {
    ...game,
    createdAt: Number.isFinite(game.createdAt) ? game.createdAt : Date.now(),
    updatedAt: Number.isFinite(game.updatedAt) ? game.updatedAt : Date.now(),
    status,
    analysisStatus,
    fingerprint: game.fingerprint || computeGameFingerprint(game),
  };
}

export function isValidSavedGame(value: unknown): value is SavedGame {
  if (!value || typeof value !== 'object') return false;
  const g = value as Partial<SavedGame>;
  return (
    typeof g.id === 'string' &&
    g.id.trim().length > 0 &&
    typeof g.pgn === 'string' &&
    typeof g.initialFen === 'string' &&
    typeof g.finalFen === 'string' &&
    typeof g.result === 'string' &&
    ['1-0', '0-1', '1/2-1/2', '*'].includes(g.result) &&
    typeof g.createdAt === 'number' &&
    Number.isFinite(g.createdAt)
  );
}

export function isValidPuzzleProgress(value: unknown): value is PuzzleProgressRecord {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<PuzzleProgressRecord>;
  return (
    typeof p.puzzleId === 'string' &&
    p.puzzleId.trim().length > 0 &&
    typeof p.solved === 'boolean' &&
    typeof p.attempts === 'number' &&
    Number.isFinite(p.attempts) &&
    typeof p.hintsUsed === 'number' &&
    Number.isFinite(p.hintsUsed) &&
    typeof p.lastPlayedAt === 'number' &&
    Number.isFinite(p.lastPlayedAt)
  );
}

export function isValidAnalysisRecord(value: unknown): value is SavedAnalysisRecord {
  if (!value || typeof value !== 'object') return false;
  const a = value as Partial<SavedAnalysisRecord>;
  return (
    typeof a.id === 'string' &&
    a.id.trim().length > 0 &&
    typeof a.pgn === 'string' &&
    typeof a.status === 'string' &&
    ['incomplete', 'preliminary', 'completed'].includes(a.status) &&
    a.review !== null &&
    typeof a.review === 'object' &&
    Array.isArray(a.review.moves)
  );
}

export function isValidSettings(value: unknown): value is AppSettings {
  if (!value || typeof value !== 'object') return false;
  const s = value as Partial<AppSettings>;
  return (
    (s.language === 'en' || s.language === 'ar') &&
    (s.theme === 'dark' || s.theme === 'light') &&
    typeof s.engineDepth === 'number' &&
    typeof s.multiPV === 'number' &&
    s.thresholds !== null &&
    typeof s.thresholds === 'object'
  );
}

// ---------------------------------------------------------------------------
// Settings Store
// ---------------------------------------------------------------------------

export async function loadSettingsFromDb(): Promise<AppSettings | null> {
  try {
    const db = await getDb();
    const val = await db.get('settings', SETTINGS_KEY);
    return val ?? null;
  } catch (err) {
    throw classifyStorageError(err);
  }
}

export async function saveSettingsToDb(settings: AppSettings): Promise<void> {
  return enqueueWrite(async () => {
    try {
      const db = await getDb();
      await db.put('settings', settings, SETTINGS_KEY);
    } catch (err) {
      throw classifyStorageError(err);
    }
  });
}

// ---------------------------------------------------------------------------
// Games Store
// ---------------------------------------------------------------------------

export async function getAllGamesFromDb(): Promise<SavedGame[]> {
  try {
    const db = await getDb();
    const games = await db.getAll('games');
    return games
      .filter(isValidSavedGame)
      .map(normalizeSavedGame)
      .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
  } catch (err) {
    throw classifyStorageError(err);
  }
}

export async function getGameByIdFromDb(id: string): Promise<SavedGame | null> {
  try {
    const db = await getDb();
    const found = await db.get('games', id);
    return found && isValidSavedGame(found) ? normalizeSavedGame(found) : null;
  } catch (err) {
    throw classifyStorageError(err);
  }
}

export async function getUnfinishedGamesFromDb(): Promise<SavedGame[]> {
  const all = await getAllGamesFromDb();
  return all.filter((g) => g.result === '*' || g.status === 'in-progress');
}

export async function saveGameToDb(game: SavedGame): Promise<void> {
  if (!isValidSavedGame(game)) {
    throw new StorageError('CORRUPT_RECORD', 'Cannot save invalid game record.');
  }
  const normalized = normalizeSavedGame(game);
  return enqueueWrite(async () => {
    try {
      const db = await getDb();
      await db.put('games', normalized);
    } catch (err) {
      throw classifyStorageError(err);
    }
  });
}

/**
 * Inserts or updates a game while preventing duplicate imports (same ID or same fingerprint
 * for imported/analysis games). Returns the canonical saved record and whether it matched an existing game.
 */
export async function upsertGameNoDuplicate(
  game: SavedGame,
  options: { matchByFingerprint?: boolean } = {}
): Promise<{ saved: SavedGame; deduplicated: boolean }> {
  if (!isValidSavedGame(game)) {
    throw new StorageError('CORRUPT_RECORD', 'Cannot save invalid game record.');
  }
  const normalized = normalizeSavedGame(game);
  return enqueueWrite(async () => {
    try {
      const db = await getDb();
      const tx = db.transaction('games', 'readwrite');
      const store = tx.objectStore('games');
      const existingById = await store.get(normalized.id);

      let target: SavedGame = normalized;
      let deduplicated = false;

      if (existingById) {
        // Preserve existing review/analysis if incoming record doesn't carry one
        const keepReview = normalized.review ?? existingById.review;
        target = normalizeSavedGame({
          ...existingById,
          ...normalized,
          createdAt: existingById.createdAt,
          review: keepReview,
          whiteAccuracy: normalized.whiteAccuracy ?? existingById.whiteAccuracy,
          blackAccuracy: normalized.blackAccuracy ?? existingById.blackAccuracy,
          analysisStatus:
            normalized.analysisStatus && normalized.analysisStatus !== 'none'
              ? normalized.analysisStatus
              : existingById.analysisStatus,
        });
      } else if (options.matchByFingerprint && normalized.fingerprint) {
        const all = await store.getAll();
        const match = all.find(
          (g) => (g.fingerprint || computeGameFingerprint(g)) === normalized.fingerprint
        );
        if (match) {
          deduplicated = true;
          const keepReview = normalized.review ?? match.review;
          target = normalizeSavedGame({
            ...match,
            ...normalized,
            id: match.id,
            createdAt: match.createdAt,
            updatedAt: Math.max(match.updatedAt, normalized.updatedAt),
            review: keepReview,
            whiteAccuracy: normalized.whiteAccuracy ?? match.whiteAccuracy,
            blackAccuracy: normalized.blackAccuracy ?? match.blackAccuracy,
            analysisStatus:
              normalized.analysisStatus && normalized.analysisStatus !== 'none'
                ? normalized.analysisStatus
                : match.analysisStatus,
          });
        }
      }

      await store.put(target);
      await tx.done;
      return { saved: target, deduplicated };
    } catch (err) {
      throw classifyStorageError(err);
    }
  });
}

export async function deleteGameFromDb(id: string): Promise<void> {
  return enqueueWrite(async () => {
    try {
      const db = await getDb();
      const tx = db.transaction(['games', 'analyses'], 'readwrite');
      await tx.objectStore('games').delete(id);
      await tx.objectStore('analyses').delete(id);
      await tx.done;
    } catch (err) {
      throw classifyStorageError(err);
    }
  });
}

export async function clearGamesFromDb(): Promise<void> {
  return enqueueWrite(async () => {
    try {
      const db = await getDb();
      await db.clear('games');
    } catch (err) {
      throw classifyStorageError(err);
    }
  });
}

// ---------------------------------------------------------------------------
// Analyses Store
// ---------------------------------------------------------------------------

export async function getAllAnalysesFromDb(): Promise<SavedAnalysisRecord[]> {
  try {
    const db = await getDb();
    const rows = await db.getAll('analyses');
    return rows
      .filter(isValidAnalysisRecord)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch (err) {
    throw classifyStorageError(err);
  }
}

export async function getAnalysisByIdFromDb(id: string): Promise<SavedAnalysisRecord | null> {
  try {
    const db = await getDb();
    const found = await db.get('analyses', id);
    return found && isValidAnalysisRecord(found) ? found : null;
  } catch (err) {
    throw classifyStorageError(err);
  }
}

export async function getAnalysisByPgnHashFromDb(
  pgnHash: string
): Promise<SavedAnalysisRecord | null> {
  try {
    const db = await getDb();
    const matches = await db.getAllFromIndex('analyses', 'by-pgnHash', pgnHash);
    if (matches.length === 0) return null;
    // Prefer completed & deepest, then newest
    const statusRank: Record<SavedAnalysisRecord['status'], number> = {
      completed: 3,
      preliminary: 2,
      incomplete: 1,
    };
    return [...matches].sort(
      (a, b) =>
        statusRank[b.status] - statusRank[a.status] ||
        b.depthReached - a.depthReached ||
        b.updatedAt - a.updatedAt
    )[0];
  } catch (err) {
    throw classifyStorageError(err);
  }
}

export async function saveAnalysisToDb(record: SavedAnalysisRecord): Promise<void> {
  if (!isValidAnalysisRecord(record)) {
    throw new StorageError('CORRUPT_RECORD', 'Cannot save invalid analysis record.');
  }
  return enqueueWrite(async () => {
    try {
      const db = await getDb();
      await db.put('analyses', record);
    } catch (err) {
      throw classifyStorageError(err);
    }
  });
}

export async function deleteAnalysisFromDb(id: string): Promise<void> {
  return enqueueWrite(async () => {
    try {
      const db = await getDb();
      await db.delete('analyses', id);
    } catch (err) {
      throw classifyStorageError(err);
    }
  });
}

// ---------------------------------------------------------------------------
// Training Progress & Meta Stores
// ---------------------------------------------------------------------------

export async function getAllPuzzleProgressFromDb(): Promise<Record<string, PuzzleProgressRecord>> {
  try {
    const db = await getDb();
    const rows = await db.getAll('puzzleProgress');
    const map: Record<string, PuzzleProgressRecord> = {};
    for (const row of rows) {
      if (isValidPuzzleProgress(row)) {
        map[row.puzzleId] = row;
      }
    }
    return map;
  } catch (err) {
    throw classifyStorageError(err);
  }
}

export async function savePuzzleProgressToDb(record: PuzzleProgressRecord): Promise<void> {
  if (!isValidPuzzleProgress(record)) {
    throw new StorageError('CORRUPT_RECORD', 'Cannot save invalid puzzle progress record.');
  }
  return enqueueWrite(async () => {
    try {
      const db = await getDb();
      await db.put('puzzleProgress', record);
    } catch (err) {
      throw classifyStorageError(err);
    }
  });
}

export async function clearPuzzleProgressFromDb(): Promise<void> {
  return enqueueWrite(async () => {
    try {
      const db = await getDb();
      const tx = db.transaction(['puzzleProgress', 'trainingMeta'], 'readwrite');
      await tx.objectStore('puzzleProgress').clear();
      await tx.objectStore('trainingMeta').clear();
      await tx.done;
    } catch (err) {
      throw classifyStorageError(err);
    }
  });
}

export async function loadTrainingMetaFromDb(): Promise<TrainingMetaRecord | null> {
  try {
    const db = await getDb();
    const row = await db.get('trainingMeta', TRAINING_META_KEY);
    return row ?? null;
  } catch (err) {
    throw classifyStorageError(err);
  }
}

export async function saveTrainingMetaToDb(meta: TrainingMetaRecord): Promise<void> {
  return enqueueWrite(async () => {
    try {
      const db = await getDb();
      await db.put('trainingMeta', { ...meta, id: TRAINING_META_KEY });
    } catch (err) {
      throw classifyStorageError(err);
    }
  });
}

// ---------------------------------------------------------------------------
// Statistics Snapshot Store
// ---------------------------------------------------------------------------

export async function loadStatisticsSnapshotFromDb(): Promise<PersistedStatsSnapshot | null> {
  try {
    const db = await getDb();
    const row = await db.get('statistics', STATS_KEY);
    return row ?? null;
  } catch (err) {
    throw classifyStorageError(err);
  }
}

export async function saveStatisticsSnapshotToDb(
  snapshot: PersistedStatsSnapshot
): Promise<void> {
  return enqueueWrite(async () => {
    try {
      const db = await getDb();
      await db.put('statistics', { ...snapshot, id: STATS_KEY });
    } catch (err) {
      throw classifyStorageError(err);
    }
  });
}

// ---------------------------------------------------------------------------
// Session State Store (Resume Where User Left Off)
// ---------------------------------------------------------------------------

export function createDefaultSessionState(): AppSessionState {
  return {
    id: SESSION_KEY,
    lastTab: 'play',
    unfinishedGameId: null,
    lastReviewedGameId: null,
    incompleteAnalysisId: null,
    lastTrainingPuzzleId: null,
    lastTrainingCategory: 'all',
    lastTrainingDifficulty: 'all',
    dismissedResumeAt: null,
    updatedAt: Date.now(),
  };
}

export async function loadSessionStateFromDb(): Promise<AppSessionState | null> {
  try {
    const db = await getDb();
    const row = await db.get('sessionState', SESSION_KEY);
    return row ?? null;
  } catch (err) {
    throw classifyStorageError(err);
  }
}

export async function saveSessionStateToDb(state: AppSessionState): Promise<void> {
  return enqueueWrite(async () => {
    try {
      const db = await getDb();
      await db.put('sessionState', { ...state, id: SESSION_KEY });
    } catch (err) {
      throw classifyStorageError(err);
    }
  });
}

// ---------------------------------------------------------------------------
// Integrity Check & Duplicate Repair
// ---------------------------------------------------------------------------

export async function runDatabaseIntegrityCheck(): Promise<DbIntegrityReport> {
  try {
    const db = await getDb();
    const storesPresent = Array.from(db.objectStoreNames);
    const missingStores = ALL_STORES.filter((s) => !storesPresent.includes(s));

    const tx = db.transaction(['games', 'analyses', 'puzzleProgress'], 'readonly');
    const [rawGames, rawAnalyses, rawPuzzles] = await Promise.all([
      tx.objectStore('games').getAll(),
      tx.objectStore('analyses').getAll(),
      tx.objectStore('puzzleProgress').getAll(),
    ]);
    await tx.done;

    let invalidGamesCount = 0;
    const validGameIds = new Set<string>();
    const fpCounts = new Map<string, number>();

    for (const g of rawGames) {
      if (!isValidSavedGame(g)) {
        invalidGamesCount++;
        continue;
      }
      validGameIds.add(g.id);
      const fp = g.fingerprint || computeGameFingerprint(g);
      fpCounts.set(fp, (fpCounts.get(fp) ?? 0) + 1);
    }

    let duplicateGroupsCount = 0;
    for (const count of fpCounts.values()) {
      if (count > 1) duplicateGroupsCount++;
    }

    let orphanedAnalysesCount = 0;
    for (const a of rawAnalyses) {
      if (a.gameId && !validGameIds.has(a.gameId)) {
        orphanedAnalysesCount++;
      }
    }

    return {
      ok: missingStores.length === 0 && invalidGamesCount === 0,
      dbVersion: db.version,
      storesPresent,
      missingStores,
      gamesCount: rawGames.length,
      invalidGamesCount,
      duplicateGroupsCount,
      analysesCount: rawAnalyses.length,
      orphanedAnalysesCount,
      puzzlesCount: rawPuzzles.length,
      checkedAt: Date.now(),
    };
  } catch (err) {
    throw classifyStorageError(err);
  }
}

export async function repairDuplicateGamesInDb(): Promise<number> {
  return enqueueWrite(async () => {
    try {
      const db = await getDb();
      const tx = db.transaction('games', 'readwrite');
      const store = tx.objectStore('games');
      const all = await store.getAll();
      const groups = new Map<string, SavedGame[]>();

      for (const g of all) {
        if (!isValidSavedGame(g)) continue;
        const fp = g.fingerprint || computeGameFingerprint(g);
        const bucket = groups.get(fp) ?? [];
        bucket.push(g);
        groups.set(fp, bucket);
      }

      let removed = 0;
      for (const bucket of groups.values()) {
        if (bucket.length <= 1) continue;
        // Keep the richest/newest record (prefer one with review, then completed, then newest)
        bucket.sort((a, b) => {
          const revA = a.review ? 1 : 0;
          const revB = b.review ? 1 : 0;
          if (revA !== revB) return revB - revA;
          const compA = a.result !== '*' ? 1 : 0;
          const compB = b.result !== '*' ? 1 : 0;
          if (compA !== compB) return compB - compA;
          return b.updatedAt - a.updatedAt;
        });
        const keeper = bucket[0];
        for (let i = 1; i < bucket.length; i++) {
          const dup = bucket[i];
          if (!keeper.review && dup.review) {
            keeper.review = dup.review;
            keeper.whiteAccuracy = dup.whiteAccuracy;
            keeper.blackAccuracy = dup.blackAccuracy;
            await store.put(keeper);
          }
          await store.delete(dup.id);
          removed++;
        }
      }

      await tx.done;
      return removed;
    } catch (err) {
      throw classifyStorageError(err);
    }
  });
}

export async function clearAllUserDataFromDb(): Promise<void> {
  return enqueueWrite(async () => {
    try {
      const db = await getDb();
      const tx = db.transaction(
        ['games', 'analyses', 'puzzleProgress', 'trainingMeta', 'statistics', 'sessionState'],
        'readwrite'
      );
      await Promise.all([
        tx.objectStore('games').clear(),
        tx.objectStore('analyses').clear(),
        tx.objectStore('puzzleProgress').clear(),
        tx.objectStore('trainingMeta').clear(),
        tx.objectStore('statistics').clear(),
        tx.objectStore('sessionState').clear(),
      ]);
      await tx.done;
    } catch (err) {
      throw classifyStorageError(err);
    }
  });
}
