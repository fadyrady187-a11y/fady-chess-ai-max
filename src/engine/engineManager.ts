import { Chess } from 'chess.js';
import { uciLineToSan } from '../chess/rules';
import {
  Color,
  EngineLine,
  EngineOptions,
  EngineScore,
  EngineSnapshot,
  EngineState,
} from '../types/chess';
import { parseUciLine } from './uciParser';

export interface WorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: { message?: string; error?: unknown }) => void) | null;
}

export interface EngineManagerConfig {
  workerFactory?: () => WorkerLike;
  workerUrl?: string;
  initTimeoutMs?: number;
  readyTimeoutMs?: number;
  stopTimeoutMs?: number;
  /** Throttle UI snapshot notifications (ms). Defaults to 150ms. Set 0 in deterministic unit tests. */
  emitThrottleMs?: number;
  /** Enable bounded ring-buffer UCI command/response logging (defaults to import.meta.env.DEV). */
  enableDebugLog?: boolean;
}

export type SnapshotListener = (snapshot: EngineSnapshot) => void;

export interface DiagnosticLogEntry {
  ts: number;
  dir: 'cmd' | 'resp' | 'pgn' | 'err';
  text: string;
}

export type DiagnosticEventKind =
  | 'search-start'
  | 'search-stop'
  | 'bestmove-accepted'
  | 'bestmove-rejected'
  | 'stop-timeout-respawn'
  | 'worker-respawn'
  | 'game-over';

export interface DiagnosticEventEntry {
  ts: number;
  kind: DiagnosticEventKind;
  owner?: string | null;
  searchId?: number;
  workerGeneration?: number;
  fen?: string;
  sideToMove?: Color;
  move?: string | null;
  workerState: EngineState;
  reason?: string;
}

export interface EngineDiagnostics {
  state: EngineState;
  hasWorker: boolean;
  activeWorkers: number;
  workerGeneration: number;
  activeSearchId: number;
  activeSearchOwner: string | null;
  activeSearchCount: number;
  currentFen: string;
  sideToMove: Color;
  currentSearchDurationMs: number;
  searchStartTime: number;
  searchStopTime: number;
  bestMoveReceived: boolean;
  awaitingBestMoveForSearchId: number | null;
  isStartingSearch: boolean;
  hasPendingAnalyze: boolean;
  pendingBestMoveResolvers: number;
  pendingStopResolvers: number;
  pendingReadyWaiters: number;
  listenerCount: number;
  sanCacheSize: number;
  responsesReceived: number;
  uiUpdatesEmitted: number;
  positionChanges: number;
  stopTimeouts: number;
  stopRequestsReceived: number;
  uciStopCommandsSent: number;
  workersSpawned: number;
  workersTerminated: number;
  duplicateBestMovesRejected: number;
  stoppedBestMovesRejected: number;
  lastWorkerError: string | null;
  uciCommands: DiagnosticLogEntry[];
  uciResponses: DiagnosticLogEntry[];
  pgnErrors: DiagnosticLogEntry[];
  events: DiagnosticEventEntry[];
}

interface RawPvLine {
  multipv: number;
  depth: number;
  seldepth: number;
  score: EngineScore;
  nodes: number;
  nps: number;
  timeMs: number;
  pv: string[];
  bestMoveUci: string;
}

const DEFAULT_WORKER_URL = '/engine/stockfish-19-lite-single.js';
const MAX_SAN_CACHE_ENTRIES = 64;
const MAX_DEBUG_LOG_ENTRIES = 40;
const MAX_PGN_ERROR_ENTRIES = 12;
const MAX_EVENT_LOG_ENTRIES = 80;
const MAX_TRACKED_SEARCH_IDS = 128;

function getSideToMoveFromFen(fen: string): Color {
  const parts = fen.trim().split(/\s+/);
  return parts[1] === 'b' ? 'b' : 'w';
}

function createEmptySnapshot(engineName = 'Stockfish 19 WASM'): EngineSnapshot {
  return {
    state: 'Initializing',
    searchId: 0,
    fen: '',
    lines: [],
    depth: 0,
    seldepth: 0,
    nodes: 0,
    nps: 0,
    timeMs: 0,
    bestMove: null,
    ponder: null,
    isFinal: false,
    wasStopped: false,
    error: null,
    engineName,
    lastUpdated: Date.now(),
  };
}

/**
 * Reliable, long-game-safe Stockfish WebAssembly UCI Engine Manager.
 *
 * Key invariants:
 * 1. Dedicated Web Worker keeps UI thread responsive.
 * 2. Strict single-search serialization: `isStartingSearch` + `activeSearchId`
 *    + `awaitingBestMoveForSearchId` guarantee two `go` commands never overlap.
 * 3. `stockfish-19-lite-single.js` queue-poisoning guard: if `stop()` ever times
 *    out while Stockfish's internal `_isSearching()` is still true, we terminate
 *    and respawn a clean worker instead of pushing more `go`/`setoption` commands
 *    onto its unbounded internal FIFO queue `u[]` or mutating board via `position fen`.
 * 4. Duplicate-search guard: calling `analyze()` with the exact same FEN + options
 *    already actively searching is coalesced instead of restarting the search.
 * 5. Lazy SAN conversion & bounded 64-entry cache: incoming UCI `info` lines do
 *    O(1) raw updates only; `chess.js` `uciLineToSan()` runs only on throttled UI
 *    snapshot flushes (140–200ms) and final `bestmove`.
 * 6. Scalar-only diagnostics (zero unbounded logs or history arrays).
 */
export class EngineManager {
  private worker: WorkerLike | null = null;
  private workerFactory: () => WorkerLike;
  private initTimeoutMs: number;
  private readyTimeoutMs: number;
  private stopTimeoutMs: number;
  private emitThrottleMs: number;

  private snapshot: EngineSnapshot = createEmptySnapshot();
  private listeners = new Set<SnapshotListener>();

  private initPromise: Promise<void> | null = null;
  private initResolve: (() => void) | null = null;
  private initReject: ((err: Error) => void) | null = null;
  private initTimer: ReturnType<typeof setTimeout> | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;

  private readyWaiters: Array<{
    resolve: () => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  private activeSearchId = 0;
  private activeSearchOwner: string | null = null;
  private awaitingBestMoveForSearchId: number | null = null;
  private isStartingSearch = false;
  private activeFen = '';
  private activeSideToMove: Color = 'w';
  private activeMultiPV = 1;
  private activeOptionsKey = '';
  private appliedOptions: Partial<EngineOptions> = {};

  /** O(1) raw PV storage updated per UCI info line (no chess.js work here). */
  private rawLinesByPv = new Map<number, RawPvLine>();
  /** Bounded SAN conversion cache cleared on every new search. */
  private sanPvCache = new Map<string, string[]>();
  private linesDirty = false;

  private bestMoveResolvers = new Map<number, (snapshot: EngineSnapshot) => void>();
  private stopResolvers: Array<() => void> = [];

  private pendingEmitTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  /** True when stop() was called while the worker was still in 'Initializing' state. */
  private stopRequestedDuringInit = false;
  /** Number of cancelled in-flight `isready` responses to discard before settling new waiters. */
  private discardReadyOks = 0;

  private workerGeneration = 0;
  /** Bounded set of search IDs explicitly cancelled via stop()/clear()/game-over. */
  private stoppedSearchIds = new Set<number>();
  /** Bounded set of search IDs whose bestmove was already processed once. */
  private consumedBestMoveSearchIds = new Set<number>();
  private duplicateBestMovesRejected = 0;
  private stoppedBestMovesRejected = 0;
  private stopRespawnInProgress = false;

  // Scalar & bounded dev-only diagnostics (never grows unboundedly)
  private debugLogEnabled: boolean;
  private currentSearchStartedAt = 0;
  private lastSearchStartTime = 0;
  private lastSearchStopTime = 0;
  private lastBestMoveReceived = false;
  private lastWorkerError: string | null = null;
  private responsesReceived = 0;
  private uiUpdatesEmitted = 0;
  private positionChanges = 0;
  private stopTimeouts = 0;
  private stopRequestsReceived = 0;
  private uciStopCommandsSent = 0;
  private workersSpawned = 0;
  private workersTerminated = 0;
  private lastTrackedFen = '';
  private uciCommandsLog: DiagnosticLogEntry[] = [];
  private uciResponsesLog: DiagnosticLogEntry[] = [];
  private pgnErrorsLog: DiagnosticLogEntry[] = [];
  private eventsLog: DiagnosticEventEntry[] = [];
  private infoLogSkipCounter = 0;

  /** Tracks the single latest queued analysis request (older ones superseded immediately). */
  private pendingAnalyze: {
    fen: string;
    options: Partial<EngineOptions>;
    owner?: string;
    resolve: (snap: EngineSnapshot) => void;
    reject: (err: Error) => void;
  } | null = null;

  constructor(config: EngineManagerConfig = {}) {
    const url = config.workerUrl ?? DEFAULT_WORKER_URL;
    this.workerFactory =
      config.workerFactory ??
      (() => new Worker(url, { name: 'fady-stockfish-worker' }) as unknown as WorkerLike);
    this.initTimeoutMs = config.initTimeoutMs ?? 20000;
    this.readyTimeoutMs = config.readyTimeoutMs ?? 5000;
    this.stopTimeoutMs = config.stopTimeoutMs ?? 2500;
    this.emitThrottleMs = config.emitThrottleMs ?? 150;
    const isDev =
      typeof import.meta !== 'undefined' &&
      Boolean((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV);
    this.debugLogEnabled = config.enableDebugLog ?? isDev;
  }

  private pushRing(arr: DiagnosticLogEntry[], entry: DiagnosticLogEntry, maxLen: number) {
    if (!this.debugLogEnabled) return;
    if (arr.length >= maxLen) {
      arr.shift();
    }
    arr.push(entry);
  }

  private addBoundedSearchId(set: Set<number>, id: number) {
    if (id <= 0) return;
    if (set.size >= MAX_TRACKED_SEARCH_IDS) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
    set.add(id);
  }

  public recordDiagnosticEvent(
    entry: Omit<DiagnosticEventEntry, 'ts' | 'workerState'> & { workerState?: EngineState }
  ): void {
    if (!this.debugLogEnabled) return;
    if (this.eventsLog.length >= MAX_EVENT_LOG_ENTRIES) {
      this.eventsLog.shift();
    }
    const fullEntry: DiagnosticEventEntry = {
      ts: Date.now(),
      workerState: entry.workerState ?? this.snapshot.state,
      workerGeneration: entry.workerGeneration ?? this.workerGeneration,
      ...entry,
    };
    this.eventsLog.push(fullEntry);
    if (typeof console !== 'undefined' && typeof console.info === 'function') {
      console.info('[EngineStopTrace]', {
        kind: fullEntry.kind,
        owner: fullEntry.owner ?? this.activeSearchOwner ?? 'none',
        searchId: fullEntry.searchId,
        workerGen: fullEntry.workerGeneration,
        state: fullEntry.workerState,
        move: fullEntry.move ?? null,
        reason: fullEntry.reason ?? '',
      });
    }
  }

  public recordPgnError(message: string): void {
    this.pushRing(
      this.pgnErrorsLog,
      { ts: Date.now(), dir: 'pgn', text: message },
      MAX_PGN_ERROR_ENTRIES
    );
  }

  public getWorkerGeneration(): number {
    return this.workerGeneration;
  }

  public getState(): EngineState {
    return this.snapshot.state;
  }

  public getSnapshot(): EngineSnapshot {
    return { ...this.snapshot, lines: [...this.snapshot.lines] };
  }

  public getDiagnostics(): EngineDiagnostics {
    const activeSearchCount =
      this.snapshot.state === 'Searching' || this.isStartingSearch ? 1 : 0;
    const currentSearchDurationMs =
      activeSearchCount === 1 && this.currentSearchStartedAt > 0
        ? Math.max(0, Date.now() - this.currentSearchStartedAt)
        : 0;

    return {
      state: this.snapshot.state,
      hasWorker: this.worker !== null,
      activeWorkers: this.worker !== null ? 1 : 0,
      workerGeneration: this.workerGeneration,
      activeSearchId: this.activeSearchId,
      activeSearchOwner: this.activeSearchOwner,
      activeSearchCount,
      currentFen: this.activeFen,
      sideToMove: this.activeSideToMove,
      currentSearchDurationMs,
      searchStartTime: this.lastSearchStartTime,
      searchStopTime: this.lastSearchStopTime,
      bestMoveReceived: this.lastBestMoveReceived,
      awaitingBestMoveForSearchId: this.awaitingBestMoveForSearchId,
      isStartingSearch: this.isStartingSearch,
      hasPendingAnalyze: this.pendingAnalyze !== null,
      pendingBestMoveResolvers: this.bestMoveResolvers.size,
      pendingStopResolvers: this.stopResolvers.length,
      pendingReadyWaiters: this.readyWaiters.length,
      listenerCount: this.listeners.size,
      sanCacheSize: this.sanPvCache.size,
      responsesReceived: this.responsesReceived,
      uiUpdatesEmitted: this.uiUpdatesEmitted,
      positionChanges: this.positionChanges,
      stopTimeouts: this.stopTimeouts,
      stopRequestsReceived: this.stopRequestsReceived,
      uciStopCommandsSent: this.uciStopCommandsSent,
      workersSpawned: this.workersSpawned,
      workersTerminated: this.workersTerminated,
      duplicateBestMovesRejected: this.duplicateBestMovesRejected,
      stoppedBestMovesRejected: this.stoppedBestMovesRejected,
      lastWorkerError: this.lastWorkerError,
      uciCommands: this.debugLogEnabled ? [...this.uciCommandsLog] : [],
      uciResponses: this.debugLogEnabled ? [...this.uciResponsesLog] : [],
      pgnErrors: this.debugLogEnabled ? [...this.pgnErrorsLog] : [],
      events: this.debugLogEnabled ? [...this.eventsLog] : [],
    };
  }

  public subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private buildOptionsKey(options: Partial<EngineOptions>): string {
    return [
      Math.max(1, Math.min(4, Math.round(options.multiPV ?? 1))),
      Math.round(options.depth ?? 14),
      Math.round(options.moveTimeMs ?? 0),
      Math.round(options.hashMB ?? 16),
      Math.round(options.skillLevel ?? 20),
    ].join(':');
  }

  private getSanPvCached(fen: string, pv: string[]): string[] {
    const key = `${fen}|${pv.slice(0, 10).join(' ')}`;
    const cached = this.sanPvCache.get(key);
    if (cached) return cached;

    const computed = uciLineToSan(fen, pv, 10);
    if (this.sanPvCache.size >= MAX_SAN_CACHE_ENTRIES) {
      const oldestKey = this.sanPvCache.keys().next().value;
      if (oldestKey !== undefined) this.sanPvCache.delete(oldestKey);
    }
    this.sanPvCache.set(key, computed);
    return computed;
  }

  private materializeLines(): EngineLine[] {
    const sorted = Array.from(this.rawLinesByPv.values())
      .sort((a, b) => a.multipv - b.multipv)
      .slice(0, this.activeMultiPV);

    return sorted.map((raw) => ({
      multipv: raw.multipv,
      depth: raw.depth,
      seldepth: raw.seldepth,
      score: raw.score,
      nodes: raw.nodes,
      nps: raw.nps,
      timeMs: raw.timeMs,
      pv: raw.pv,
      sanPv: this.getSanPvCached(this.activeFen, raw.pv),
      bestMoveUci: raw.bestMoveUci,
    }));
  }

  private flushSnapshot() {
    if (this.linesDirty && this.activeFen) {
      this.snapshot.lines = this.materializeLines();
      this.linesDirty = false;
    }
    this.snapshot.lastUpdated = Date.now();
    this.uiUpdatesEmitted += 1;
    const snap = this.getSnapshot();
    for (const l of this.listeners) {
      l(snap);
    }
  }

  private emit(immediate = false) {
    if (this.emitThrottleMs <= 0 || immediate) {
      if (this.pendingEmitTimer) {
        clearTimeout(this.pendingEmitTimer);
        this.pendingEmitTimer = null;
      }
      this.flushSnapshot();
      return;
    }

    if (!this.pendingEmitTimer) {
      this.pendingEmitTimer = setTimeout(() => {
        this.pendingEmitTimer = null;
        this.flushSnapshot();
      }, this.emitThrottleMs);
    }
  }

  private setState(state: EngineState, error: string | null = null) {
    this.snapshot.state = state;
    this.snapshot.error = error;
    this.emit(true);
  }

  private send(cmd: string) {
    if (!this.worker) return;
    this.pushRing(
      this.uciCommandsLog,
      { ts: Date.now(), dir: 'cmd', text: cmd },
      MAX_DEBUG_LOG_ENTRIES
    );
    try {
      this.worker.postMessage(cmd);
    } catch (err) {
      this.handleWorkerError(
        err instanceof Error ? err.message : 'Failed to send command to engine worker.'
      );
    }
  }

  public async init(): Promise<void> {
    if (this.destroyed) return;
    if (
      this.worker &&
      this.snapshot.state !== 'Initializing' &&
      this.snapshot.state !== 'Error'
    ) {
      return;
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    this.setState('Initializing', null);
    this.initPromise = new Promise<void>((resolve, reject) => {
      this.initResolve = resolve;
      this.initReject = reject;

      const gen = ++this.workerGeneration;
      try {
        this.worker = this.workerFactory();
        this.workersSpawned += 1;
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to start Stockfish Web Worker.';
        this.failInit(msg);
        return;
      }

      this.worker.onmessage = (ev) => {
        if (gen !== this.workerGeneration || this.destroyed) return;
        const data = typeof ev.data === 'string' ? ev.data : String(ev.data ?? '');
        const lines = data.split(/\r?\n/);
        for (const line of lines) {
          if (line.trim()) this.handleUciLine(line);
        }
      };

      this.worker.onerror = (ev) => {
        if (gen !== this.workerGeneration || this.destroyed) return;
        const msg = ev.message || 'Stockfish worker crashed unexpectedly.';
        this.handleWorkerError(msg);
      };

      this.initTimer = setTimeout(() => {
        if (gen !== this.workerGeneration) return;
        if (this.snapshot.state === 'Initializing') {
          this.failInit('Engine initialization timed out.');
        }
      }, this.initTimeoutMs);

      this.send('uci');
    });

    return this.initPromise;
  }

  private failInit(message: string) {
    if (this.initTimer) {
      clearTimeout(this.initTimer);
      this.initTimer = null;
    }
    const reject = this.initReject;
    this.initResolve = null;
    this.initReject = null;
    this.initPromise = null;
    this.setState('Error', message);
    this.rejectAllWaiters(message);
    if (reject) reject(new Error(message));
  }

  private handleWorkerError(message: string) {
    if (this.destroyed) return;
    this.lastWorkerError = message;
    this.pushRing(
      this.uciResponsesLog,
      { ts: Date.now(), dir: 'err', text: message },
      MAX_DEBUG_LOG_ENTRIES
    );
    if (this.initTimer) {
      clearTimeout(this.initTimer);
      this.initTimer = null;
    }
    this.clearStopTimer();
    if (this.worker) {
      const deadWorker = this.worker;
      this.worker = null;
      this.workerGeneration += 1;
      deadWorker.onmessage = null;
      deadWorker.onerror = null;
      try {
        deadWorker.terminate();
      } catch {
        // Ignore terminate failure
      }
      this.workersTerminated += 1;
    }
    this.awaitingBestMoveForSearchId = null;
    this.activeSearchOwner = null;
    this.isStartingSearch = false;
    this.stopRequestedDuringInit = false;
    this.discardReadyOks = 0;
    this.currentSearchStartedAt = 0;
    this.lastSearchStopTime = Date.now();
    this.initPromise = null;
    const initReject = this.initReject;
    this.initResolve = null;
    this.initReject = null;
    this.setState('Error', message);
    this.rejectAllWaiters(message);
    if (initReject) initReject(new Error(message));
  }

  private clearStopTimer() {
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
  }

  private resolveAllBestMoveWaiters() {
    if (this.bestMoveResolvers.size === 0) return;
    if (this.linesDirty && this.activeFen) {
      this.snapshot.lines = this.materializeLines();
      this.linesDirty = false;
    }
    const snap = this.getSnapshot();
    const resolvers = Array.from(this.bestMoveResolvers.values());
    this.bestMoveResolvers.clear();
    for (const res of resolvers) res(snap);
  }

  private resolveAllStopWaiters() {
    if (this.stopResolvers.length === 0) return;
    const stops = this.stopResolvers.splice(0, this.stopResolvers.length);
    for (const s of stops) s();
  }

  private settleReadyWaiters(error?: Error) {
    if (this.readyWaiters.length === 0) return;
    const waiters = this.readyWaiters.splice(0, this.readyWaiters.length);
    for (const w of waiters) {
      clearTimeout(w.timer);
      if (error) w.reject(error);
      else w.resolve();
    }
  }

  private rejectAllWaiters(message: string) {
    const err = new Error(message);
    this.settleReadyWaiters(err);
    if (this.pendingAnalyze) {
      const p = this.pendingAnalyze;
      this.pendingAnalyze = null;
      p.reject(err);
    }
    this.resolveAllBestMoveWaiters();
    this.resolveAllStopWaiters();
  }

  public async restart(): Promise<void> {
    this.rejectAllWaiters('Engine restarting.');
    this.disposeWorkerOnly();
    this.appliedOptions = {};
    this.activeOptionsKey = '';
    this.rawLinesByPv.clear();
    this.sanPvCache.clear();
    this.linesDirty = false;
    this.currentSearchStartedAt = 0;
    this.snapshot = createEmptySnapshot(this.snapshot.engineName);
    this.recordDiagnosticEvent({
      kind: 'worker-respawn',
      searchId: this.activeSearchId,
      fen: this.activeFen,
      sideToMove: this.activeSideToMove,
      reason: 'restart',
    });
    await this.init();
  }

  private waitForReady(): Promise<void> {
    if (this.destroyed || !this.worker) {
      return Promise.reject(new Error('Engine worker is not running.'));
    }
    return new Promise<void>((resolve, reject) => {
      const entry = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const idx = this.readyWaiters.indexOf(entry);
          if (idx !== -1) {
            this.readyWaiters.splice(idx, 1);
          }
          const msg = 'Engine did not respond to isready in time.';
          this.handleWorkerError(msg);
          reject(new Error(msg));
        }, this.readyTimeoutMs),
      };
      this.readyWaiters.push(entry);
      this.send('isready');
    });
  }

  private handleUciLine(line: string) {
    this.responsesReceived += 1;
    const msg = parseUciLine(line, this.activeSideToMove);

    if (this.debugLogEnabled) {
      if (msg.kind === 'info') {
        this.infoLogSkipCounter += 1;
        // Sample info lines (1 in 12) so important commands/bestmove stay visible in ring buffer
        if (this.infoLogSkipCounter === 1 || this.infoLogSkipCounter % 12 === 0) {
          this.pushRing(
            this.uciResponsesLog,
            { ts: Date.now(), dir: 'resp', text: line.trim().slice(0, 140) },
            MAX_DEBUG_LOG_ENTRIES
          );
        }
      } else {
        this.pushRing(
          this.uciResponsesLog,
          { ts: Date.now(), dir: 'resp', text: line.trim().slice(0, 140) },
          MAX_DEBUG_LOG_ENTRIES
        );
      }
    }

    switch (msg.kind) {
      case 'id':
        if (msg.field === 'name' && msg.value) {
          this.snapshot.engineName = msg.value;
          this.emit(false);
        }
        return;

      case 'uciok':
        this.send('isready');
        return;

      case 'readyok':
        if (this.snapshot.state === 'Initializing') {
          if (this.initTimer) {
            clearTimeout(this.initTimer);
            this.initTimer = null;
          }
          const resolve = this.initResolve;
          this.initResolve = null;
          this.initReject = null;
          const stoppedDuringInit = this.stopRequestedDuringInit;
          this.stopRequestedDuringInit = false;
          if (stoppedDuringInit) {
            this.lastSearchStopTime = Date.now();
            this.setState('Stopped', null);
          } else {
            this.setState('Ready', null);
          }
          if (resolve) resolve();
          this.settleReadyWaiters();
          this.resolveAllStopWaiters();
          if (stoppedDuringInit) {
            return;
          }
        } else if (this.discardReadyOks > 0) {
          this.discardReadyOks -= 1;
          return;
        } else {
          this.settleReadyWaiters();
        }
        // If a queued analyze() superseded an earlier isStartingSearch, launch it now cleanly
        if (
          this.pendingAnalyze &&
          !this.destroyed &&
          !this.isStartingSearch &&
          this.awaitingBestMoveForSearchId === null &&
          this.snapshot.state !== 'Stopping' &&
          this.snapshot.state !== 'Searching'
        ) {
          const next = this.pendingAnalyze;
          this.pendingAnalyze = null;
          this.startSearchInternal(next.fen, next.options, next.owner).then(next.resolve, next.reject);
        }
        return;

      case 'info': {
        if (
          this.snapshot.state !== 'Searching' ||
          this.awaitingBestMoveForSearchId !== this.activeSearchId
        ) {
          return;
        }
        if (msg.depth === undefined && msg.nodes === undefined && !msg.pv?.length) {
          return;
        }
        if (msg.multipv > this.activeMultiPV) {
          return;
        }

        if (msg.nodes !== undefined) this.snapshot.nodes = msg.nodes;
        if (msg.nps !== undefined) this.snapshot.nps = msg.nps;
        if (msg.timeMs !== undefined) this.snapshot.timeMs = msg.timeMs;

        // O(1) update only — defer chess.js SAN conversion until throttled emit / bestmove
        if (msg.score && msg.pv && msg.pv.length > 0 && !msg.isBound) {
          const rawLine: RawPvLine = {
            multipv: msg.multipv,
            depth: msg.depth ?? this.snapshot.depth,
            seldepth: msg.seldepth ?? msg.depth ?? this.snapshot.seldepth,
            score: msg.score,
            nodes: msg.nodes ?? this.snapshot.nodes,
            nps: msg.nps ?? this.snapshot.nps,
            timeMs: msg.timeMs ?? this.snapshot.timeMs,
            pv: msg.pv,
            bestMoveUci: msg.pv[0],
          };
          this.rawLinesByPv.set(msg.multipv, rawLine);
          this.linesDirty = true;

          if (msg.multipv === 1) {
            if (msg.depth !== undefined) this.snapshot.depth = msg.depth;
            if (msg.seldepth !== undefined) this.snapshot.seldepth = msg.seldepth;
            this.snapshot.bestMove = msg.pv[0];
          }
          this.snapshot.isFinal = false;
          this.emit(false);
        } else if (msg.depth !== undefined && msg.multipv === 1 && !msg.isBound) {
          this.snapshot.depth = Math.max(this.snapshot.depth, msg.depth);
          if (msg.seldepth !== undefined) {
            this.snapshot.seldepth = msg.seldepth;
          }
          this.emit(false);
        }
        return;
      }

      case 'bestmove': {
        this.clearStopTimer();

        const completedId = this.awaitingBestMoveForSearchId;
        this.awaitingBestMoveForSearchId = null;
        this.currentSearchStartedAt = 0;
        this.lastSearchStopTime = Date.now();
        this.lastBestMoveReceived = true;

        if (completedId === null) {
          this.duplicateBestMovesRejected += 1;
          this.recordDiagnosticEvent({
            kind: 'bestmove-rejected',
            searchId: this.activeSearchId,
            fen: this.activeFen,
            sideToMove: this.activeSideToMove,
            move: msg.move ?? null,
            reason: 'duplicate-or-unexpected',
          });
          return;
        }

        if (this.consumedBestMoveSearchIds.has(completedId)) {
          this.duplicateBestMovesRejected += 1;
          this.recordDiagnosticEvent({
            kind: 'bestmove-rejected',
            searchId: completedId,
            fen: this.activeFen,
            sideToMove: this.activeSideToMove,
            move: msg.move ?? null,
            reason: 'duplicate-search-id',
          });
          return;
        }
        this.addBoundedSearchId(this.consumedBestMoveSearchIds, completedId);

        const wasStopping =
          this.snapshot.state === 'Stopping' || this.stoppedSearchIds.has(completedId);
        const isCurrentSearch = completedId === this.activeSearchId;

        const finishedOwner = this.activeSearchOwner;
        this.activeSearchOwner = null;

        if (wasStopping) {
          this.stoppedBestMovesRejected += 1;
          this.recordDiagnosticEvent({
            kind: 'bestmove-rejected',
            owner: finishedOwner,
            searchId: completedId,
            fen: this.activeFen,
            sideToMove: this.activeSideToMove,
            move: msg.move ?? null,
            reason: 'stopped',
          });
          if (isCurrentSearch) {
            this.snapshot.bestMove = null;
            this.snapshot.ponder = null;
            this.snapshot.isFinal = true;
            this.snapshot.wasStopped = true;
            this.setState('Stopped', null);
          }
        } else if (!isCurrentSearch) {
          this.recordDiagnosticEvent({
            kind: 'bestmove-rejected',
            owner: finishedOwner,
            searchId: completedId,
            fen: this.activeFen,
            sideToMove: this.activeSideToMove,
            move: msg.move ?? null,
            reason: 'stale-search-id',
          });
        } else {
          this.snapshot.bestMove = msg.move ?? null;
          this.snapshot.ponder = msg.ponder;
          this.snapshot.isFinal = true;
          this.snapshot.wasStopped = false;
          this.recordDiagnosticEvent({
            kind: 'bestmove-accepted',
            owner: finishedOwner,
            searchId: completedId,
            fen: this.snapshot.fen,
            sideToMove: this.activeSideToMove,
            move: msg.move ?? null,
          });
          this.setState('Ready', null);
        }

        const resolver = this.bestMoveResolvers.get(completedId);
        if (resolver) {
          this.bestMoveResolvers.delete(completedId);
          resolver(this.getSnapshot());
        }

        this.resolveAllStopWaiters();

        // Execute the single latest queued analyze() only after the prior search completed cleanly
        if (this.pendingAnalyze && !this.destroyed) {
          const next = this.pendingAnalyze;
          this.pendingAnalyze = null;
          this.startSearchInternal(next.fen, next.options, next.owner).then(next.resolve, next.reject);
        }
        return;
      }

      default:
        return;
    }
  }

  private applyOptions(options: Partial<EngineOptions>) {
    if (options.hashMB !== undefined && options.hashMB !== this.appliedOptions.hashMB) {
      const clampedHash = Math.max(8, Math.min(256, Math.round(options.hashMB)));
      this.send(`setoption name Hash value ${clampedHash}`);
      this.appliedOptions.hashMB = clampedHash;
    }
    if (options.multiPV !== undefined && options.multiPV !== this.appliedOptions.multiPV) {
      const clampedPv = Math.max(1, Math.min(4, Math.round(options.multiPV)));
      this.send(`setoption name MultiPV value ${clampedPv}`);
      this.appliedOptions.multiPV = clampedPv;
    }
    const desiredSkill = options.skillLevel ?? 20;
    if (desiredSkill !== this.appliedOptions.skillLevel) {
      const clampedSkill = Math.max(0, Math.min(20, Math.round(desiredSkill)));
      this.send(`setoption name Skill Level value ${clampedSkill}`);
      this.appliedOptions.skillLevel = clampedSkill;
    }
  }

  /**
   * Stops any active or pending search gracefully without killing a healthy worker.
   * When `owner` is provided, only cancels a search owned by that task so Play,
   * Analysis, and Game Review can never accidentally cancel each other.
   */
  public async stop(owner?: string): Promise<void> {
    this.stopRequestsReceived += 1;

    if (this.pendingAnalyze && (!owner || !this.pendingAnalyze.owner || this.pendingAnalyze.owner === owner)) {
      const cancelled = this.pendingAnalyze;
      this.pendingAnalyze = null;
      this.snapshot.bestMove = null;
      this.snapshot.wasStopped = true;
      this.recordDiagnosticEvent({
        kind: 'search-stop',
        owner: owner ?? cancelled.owner ?? null,
        searchId: this.activeSearchId,
        fen: cancelled.fen,
        sideToMove: getSideToMoveFromFen(cancelled.fen),
        reason: 'cancelled-pending-analyze',
      });
      cancelled.resolve(this.getSnapshot());
    }

    if (
      owner &&
      this.activeSearchOwner &&
      this.activeSearchOwner !== owner
    ) {
      this.recordDiagnosticEvent({
        kind: 'search-stop',
        owner,
        searchId: this.activeSearchId,
        fen: this.activeFen,
        sideToMove: this.activeSideToMove,
        reason: `owner-mismatch-ignored (active=${this.activeSearchOwner})`,
      });
      return;
    }

    if (this.snapshot.state === 'Initializing') {
      // Do not terminate the worker while WASM is booting — simply land in 'Stopped'
      // as soon as readyok arrives so no auto-search fires and the worker stays reusable.
      this.stopRequestedDuringInit = true;
      this.activeSearchOwner = null;
      this.addBoundedSearchId(this.stoppedSearchIds, this.activeSearchId);
      this.activeSearchId += 1;
      this.lastSearchStopTime = Date.now();
      this.snapshot.bestMove = null;
      this.snapshot.wasStopped = true;
      this.recordDiagnosticEvent({
        kind: 'search-stop',
        owner: owner ?? null,
        searchId: this.activeSearchId,
        fen: this.activeFen,
        sideToMove: this.activeSideToMove,
        reason: 'stop-during-init',
      });
      this.resolveAllBestMoveWaiters();
      return;
    }

    if (this.isStartingSearch) {
      this.addBoundedSearchId(this.stoppedSearchIds, this.activeSearchId);
      this.recordDiagnosticEvent({
        kind: 'search-stop',
        owner: owner ?? this.activeSearchOwner ?? null,
        searchId: this.activeSearchId,
        fen: this.activeFen,
        sideToMove: this.activeSideToMove,
        reason: 'stop-during-ready-handshake',
      });
      this.activeSearchId += 1;
      this.activeSearchOwner = null;
      this.isStartingSearch = false;
      this.currentSearchStartedAt = 0;
      this.lastSearchStopTime = Date.now();
      // Track cancelled in-flight `isready` handshakes so the next search cannot consume a stale readyok
      this.discardReadyOks += this.readyWaiters.length;
      // Cancel pending isready waiters without killing the healthy worker
      this.settleReadyWaiters();
      this.snapshot.bestMove = null;
      this.snapshot.ponder = null;
      this.snapshot.isFinal = true;
      this.snapshot.wasStopped = true;
      this.setState('Stopped', null);
      this.resolveAllBestMoveWaiters();
      this.resolveAllStopWaiters();
      return;
    }

    if (this.snapshot.state === 'Stopping') {
      this.recordDiagnosticEvent({
        kind: 'search-stop',
        owner: owner ?? this.activeSearchOwner ?? null,
        searchId: this.awaitingBestMoveForSearchId ?? this.activeSearchId,
        fen: this.activeFen,
        sideToMove: this.activeSideToMove,
        reason: 'stop-already-stopping-awaiting-bestmove',
      });
      return new Promise((resolve) => {
        this.stopResolvers.push(resolve);
      });
    }

    if (this.snapshot.state !== 'Searching' && this.awaitingBestMoveForSearchId === null) {
      this.addBoundedSearchId(this.stoppedSearchIds, this.activeSearchId);
      this.activeSearchOwner = null;
      this.recordDiagnosticEvent({
        kind: 'search-stop',
        owner: owner ?? null,
        searchId: this.activeSearchId,
        fen: this.activeFen,
        sideToMove: this.activeSideToMove,
        reason: `stop-no-active-search (state=${this.snapshot.state})`,
      });
      if (this.snapshot.state === 'Ready' && this.snapshot.lines.length > 0) {
        this.lastSearchStopTime = Date.now();
        this.snapshot.wasStopped = true;
        this.setState('Stopped', null);
      }
      return;
    }

    const stoppingSearchId = this.awaitingBestMoveForSearchId ?? this.activeSearchId;
    this.addBoundedSearchId(this.stoppedSearchIds, stoppingSearchId);
    this.addBoundedSearchId(this.stoppedSearchIds, this.activeSearchId);
    this.lastBestMoveReceived = false;
    this.snapshot.bestMove = null;
    this.snapshot.ponder = null;
    this.snapshot.wasStopped = true;
    this.recordDiagnosticEvent({
      kind: 'search-stop',
      owner: owner ?? this.activeSearchOwner ?? null,
      searchId: stoppingSearchId,
      fen: this.activeFen,
      sideToMove: this.activeSideToMove,
      reason: `uci-stop-sending (hasWorker=${this.worker !== null})`,
    });
    this.setState('Stopping', null);
    this.uciStopCommandsSent += 1;
    this.send('stop');
    this.clearStopTimer();

    await new Promise<void>((resolve) => {
      this.stopResolvers.push(resolve);
      this.stopTimer = setTimeout(() => {
        // Worker failed to echo bestmove within stopTimeoutMs — terminate & recreate safely!
        this.stopTimer = null;
        if (this.snapshot.state === 'Stopping' && !this.stopRespawnInProgress) {
          this.stopRespawnInProgress = true;
          this.stopTimeouts += 1;
          this.awaitingBestMoveForSearchId = null;
          this.activeSearchOwner = null;
          this.currentSearchStartedAt = 0;
          this.lastSearchStopTime = Date.now();
          this.snapshot.bestMove = null;
          this.snapshot.ponder = null;
          this.snapshot.isFinal = true;
          this.snapshot.wasStopped = true;
          this.recordDiagnosticEvent({
            kind: 'stop-timeout-respawn',
            searchId: stoppingSearchId,
            fen: this.activeFen,
            sideToMove: this.activeSideToMove,
            reason: `stop timeout after ${this.stopTimeoutMs}ms — terminating and recreating worker`,
          });

          if (this.destroyed) {
            this.stopRespawnInProgress = false;
            this.resolveAllBestMoveWaiters();
            this.resolveAllStopWaiters();
            return;
          }

          // Mark stopRequestedDuringInit so the respawned worker lands cleanly in 'Stopped'
          this.disposeWorkerOnly();
          this.appliedOptions = {};
          this.activeOptionsKey = '';
          this.rawLinesByPv.clear();
          this.sanPvCache.clear();
          this.linesDirty = false;
          this.stopRequestedDuringInit = true;
          this.resolveAllBestMoveWaiters();

          this.init()
            .catch(() => {
              // Error state is already recorded on snapshot
            })
            .finally(() => {
              this.stopRespawnInProgress = false;
              this.resolveAllStopWaiters();
            });
        }
      }, this.stopTimeoutMs);
    });
  }

  /**
   * Stops any active search and clears all displayed evaluation lines, depth,
   * nodes, best move, and SAN cache without killing the healthy worker.
   */
  public async clear(): Promise<void> {
    await this.stop();
    this.activeSearchId += 1;
    this.activeSearchOwner = null;
    this.rawLinesByPv.clear();
    this.sanPvCache.clear();
    this.linesDirty = false;
    this.activeOptionsKey = '';
    this.snapshot = {
      ...this.snapshot,
      lines: [],
      depth: 0,
      seldepth: 0,
      nodes: 0,
      nps: 0,
      timeMs: 0,
      bestMove: null,
      ponder: null,
      isFinal: false,
      error: null,
      state:
        this.snapshot.state === 'Error' || this.snapshot.state === 'Initializing'
          ? this.snapshot.state
          : 'Ready',
      lastUpdated: Date.now(),
    };
    this.emit(true);
  }

  /**
   * Start analyzing a FEN position.
   * Guarantees:
   * - No duplicate search for the same FEN + options already in flight.
   * - Strict serialization: previous search finishes via `bestmove` before next `go`.
   * - If `stop()` times out while waiting to supersede, respawns a clean worker
   *   so commands cannot accumulate inside Stockfish's internal `u[]` queue.
   */
  public async analyze(
    fen: string,
    options: Partial<EngineOptions> = {},
    owner?: string
  ): Promise<EngineSnapshot> {
    try {
      const check = new Chess(fen);
      if (check.isGameOver()) {
        const wasActive =
          this.snapshot.state === 'Searching' ||
          this.snapshot.state === 'Stopping' ||
          this.awaitingBestMoveForSearchId !== null;
        const prevId = ++this.activeSearchId;
        this.addBoundedSearchId(this.stoppedSearchIds, prevId - 1);
        if (this.awaitingBestMoveForSearchId !== null) {
          this.addBoundedSearchId(this.stoppedSearchIds, this.awaitingBestMoveForSearchId);
        }
        this.isStartingSearch = false;
        this.currentSearchStartedAt = 0;
        this.clearStopTimer();
        if (this.pendingAnalyze) {
          const cancelled = this.pendingAnalyze;
          this.pendingAnalyze = null;
          cancelled.resolve(this.getSnapshot());
        }
        if (wasActive && this.worker) {
          this.uciStopCommandsSent += 1;
          this.send('stop');
        }
        this.awaitingBestMoveForSearchId = null;
        this.activeSearchOwner = null;
        this.rawLinesByPv.clear();
        this.sanPvCache.clear();
        this.linesDirty = false;
        this.activeOptionsKey = '';
        this.snapshot = {
          ...this.snapshot,
          searchId: prevId,
          fen,
          lines: [],
          bestMove: null,
          ponder: null,
          isFinal: true,
          wasStopped: true,
          state: 'Ready',
          error: null,
          lastUpdated: Date.now(),
        };
        this.recordDiagnosticEvent({
          kind: 'search-stop',
          searchId: prevId,
          fen,
          sideToMove: getSideToMoveFromFen(fen),
          reason: 'game-over-position',
        });
        this.emit(true);
        this.resolveAllBestMoveWaiters();
        this.resolveAllStopWaiters();
        return this.getSnapshot();
      }
    } catch {
      throw new Error('Cannot analyze an invalid FEN position.');
    }

    if (this.snapshot.state === 'Error' || !this.worker) {
      await this.restart();
    } else if (this.snapshot.state === 'Initializing') {
      // Explicit user/caller analyze() clears any pending stop-on-init request
      this.stopRequestedDuringInit = false;
      await this.init();
    }
    this.stopRequestedDuringInit = false;

    if (fen !== this.lastTrackedFen) {
      this.lastTrackedFen = fen;
      this.positionChanges += 1;
    }

    const optsKey = this.buildOptionsKey(options);

    // Avoid duplicate search for the exact same FEN + options already running or starting.
    // ALWAYS wait on bestMoveResolvers (even during isStartingSearch) so a caller can
    // never receive a stale previous-position bestMove!
    if (
      (this.snapshot.state === 'Searching' || this.isStartingSearch) &&
      this.activeFen === fen &&
      this.activeOptionsKey === optsKey &&
      (!owner || !this.activeSearchOwner || this.activeSearchOwner === owner) &&
      !this.pendingAnalyze
    ) {
      const targetId = this.activeSearchId;
      return new Promise<EngineSnapshot>((resolve) => {
        const existing = this.bestMoveResolvers.get(targetId);
        if (existing) {
          this.bestMoveResolvers.set(targetId, (snap) => {
            existing(snap);
            resolve(snap);
          });
        } else {
          this.bestMoveResolvers.set(targetId, resolve);
        }
      });
    }

    // Queue latest-wins whenever a search is actively searching, stopping, or mid-handshake
    if (
      this.snapshot.state === 'Searching' ||
      this.snapshot.state === 'Stopping' ||
      this.isStartingSearch
    ) {
      if (this.pendingAnalyze) {
        const superseded = this.pendingAnalyze;
        this.pendingAnalyze = null;
        this.snapshot.bestMove = null;
        this.snapshot.wasStopped = true;
        superseded.resolve(this.getSnapshot());
      }

      if (this.isStartingSearch) {
        this.addBoundedSearchId(this.stoppedSearchIds, this.activeSearchId);
        // Defer strictly until the in-flight isready completes so two isready handshakes never race
        return new Promise<EngineSnapshot>((resolve, reject) => {
          this.activeSearchId += 1;
          this.pendingAnalyze = { fen, options, owner, resolve, reject };
        });
      }

      return new Promise<EngineSnapshot>((resolve, reject) => {
        this.pendingAnalyze = { fen, options, owner, resolve, reject };
        if (this.snapshot.state === 'Searching') {
          if (this.awaitingBestMoveForSearchId !== null) {
            this.addBoundedSearchId(this.stoppedSearchIds, this.awaitingBestMoveForSearchId);
          }
          this.addBoundedSearchId(this.stoppedSearchIds, this.activeSearchId);
          this.lastBestMoveReceived = false;
          this.snapshot.bestMove = null;
          this.snapshot.ponder = null;
          this.snapshot.wasStopped = true;
          this.recordDiagnosticEvent({
            kind: 'search-stop',
            searchId: this.activeSearchId,
            fen: this.activeFen,
            sideToMove: this.activeSideToMove,
            reason: 'superseded-by-new-position',
          });
          this.setState('Stopping', null);
          this.send('stop');
        }
        this.clearStopTimer();
        this.stopTimer = setTimeout(() => {
          // Worker did not stop in time — respawn cleanly to prevent Stockfish internal `u[]` queue poisoning
          this.stopTimer = null;
          this.stopTimeouts += 1;
          this.awaitingBestMoveForSearchId = null;
          this.currentSearchStartedAt = 0;
          this.lastSearchStopTime = Date.now();
          this.recordDiagnosticEvent({
            kind: 'stop-timeout-respawn',
            searchId: this.activeSearchId,
            fen: this.activeFen,
            sideToMove: this.activeSideToMove,
            reason: `supersede stop timeout after ${this.stopTimeoutMs}ms`,
          });
          this.resolveAllBestMoveWaiters();
          this.resolveAllStopWaiters();
          if (this.pendingAnalyze && !this.destroyed) {
            const next = this.pendingAnalyze;
            this.pendingAnalyze = null;
            this.restart()
              .then(() => this.startSearchInternal(next.fen, next.options, next.owner))
              .then(next.resolve, next.reject);
          } else if (!this.destroyed) {
            this.stopRequestedDuringInit = true;
            this.restart().catch(() => {});
          }
        }, this.stopTimeoutMs);
      });
    }

    return this.startSearchInternal(fen, options, owner);
  }

  private async startSearchInternal(
    fen: string,
    options: Partial<EngineOptions>,
    owner?: string
  ): Promise<EngineSnapshot> {
    const searchId = ++this.activeSearchId;
    this.activeSearchOwner = owner ?? null;
    this.isStartingSearch = true;
    this.activeFen = fen;
    this.activeSideToMove = getSideToMoveFromFen(fen);
    this.activeMultiPV = Math.max(1, Math.min(4, options.multiPV ?? 1));
    this.activeOptionsKey = this.buildOptionsKey(options);
    this.rawLinesByPv.clear();
    this.sanPvCache.clear();
    this.linesDirty = false;
    // Clear previous search result immediately BEFORE waiting on isready so no stale bestMove can leak
    this.snapshot = {
      ...this.snapshot,
      searchId,
      fen,
      lines: [],
      depth: 0,
      seldepth: 0,
      nodes: 0,
      nps: 0,
      timeMs: 0,
      bestMove: null,
      ponder: null,
      isFinal: false,
      wasStopped: false,
      error: null,
      lastUpdated: Date.now(),
    };

    this.applyOptions({
      hashMB: options.hashMB,
      multiPV: this.activeMultiPV,
      skillLevel: options.skillLevel,
    });

    try {
      await this.waitForReady();
    } catch (err) {
      if (searchId === this.activeSearchId) {
        this.isStartingSearch = false;
      }
      throw err;
    }

    if (searchId !== this.activeSearchId || this.destroyed) {
      // Only clear isStartingSearch if no newer startSearchInternal is currently running
      if (this.awaitingBestMoveForSearchId === null) {
        this.isStartingSearch = false;
      }
      if (
        this.pendingAnalyze &&
        !this.destroyed &&
        !this.isStartingSearch &&
        this.awaitingBestMoveForSearchId === null &&
        this.snapshot.state !== 'Stopping' &&
        this.snapshot.state !== 'Searching'
      ) {
        const next = this.pendingAnalyze;
        this.pendingAnalyze = null;
        this.startSearchInternal(next.fen, next.options, next.owner).then(next.resolve, next.reject);
      }
      return this.getSnapshot();
    }

    this.isStartingSearch = false;
    this.awaitingBestMoveForSearchId = searchId;
    this.currentSearchStartedAt = Date.now();
    this.lastSearchStartTime = this.currentSearchStartedAt;
    this.lastSearchStopTime = 0;
    this.lastBestMoveReceived = false;
    this.infoLogSkipCounter = 0;
    this.snapshot = {
      ...this.snapshot,
      state: 'Searching',
      searchId,
      fen,
      lines: [],
      depth: 0,
      seldepth: 0,
      nodes: 0,
      nps: 0,
      timeMs: 0,
      bestMove: null,
      ponder: null,
      isFinal: false,
      wasStopped: false,
      error: null,
      lastUpdated: Date.now(),
    };
    this.recordDiagnosticEvent({
      kind: 'search-start',
      owner: owner ?? null,
      searchId,
      fen,
      sideToMove: this.activeSideToMove,
    });
    this.emit(true);

    this.send(`position fen ${fen}`);

    const goParts = ['go'];
    if (options.depth && options.depth > 0) {
      goParts.push('depth', String(Math.round(options.depth)));
    }
    if (options.moveTimeMs && options.moveTimeMs > 0) {
      goParts.push('movetime', String(Math.round(options.moveTimeMs)));
    }
    if (goParts.length === 1) {
      goParts.push('depth', '14');
    }

    return new Promise<EngineSnapshot>((resolve) => {
      const existing = this.bestMoveResolvers.get(searchId);
      if (existing) {
        // Preserve any coalesced callers attached during isStartingSearch!
        this.bestMoveResolvers.set(searchId, (snap) => {
          existing(snap);
          resolve(snap);
        });
      } else {
        this.bestMoveResolvers.set(searchId, resolve);
      }
      this.send(goParts.join(' '));
    });
  }

  public newGame() {
    this.lastTrackedFen = '';
    this.activeOptionsKey = '';
    this.send('ucinewgame');
  }

  private disposeWorkerOnly() {
    if (this.initTimer) {
      clearTimeout(this.initTimer);
      this.initTimer = null;
    }
    this.clearStopTimer();
    if (this.pendingEmitTimer) {
      clearTimeout(this.pendingEmitTimer);
      this.pendingEmitTimer = null;
    }
    this.settleReadyWaiters(new Error('Engine worker disposed.'));
    this.isStartingSearch = false;
    this.currentSearchStartedAt = 0;
    if (this.worker) {
      const deadWorker = this.worker;
      this.worker = null;
      this.workerGeneration += 1;
      deadWorker.onmessage = null;
      deadWorker.onerror = null;
      try {
        deadWorker.postMessage('quit');
      } catch {
        // Ignore
      }
      try {
        deadWorker.terminate();
      } catch {
        // Ignore
      }
      this.workersTerminated += 1;
    }
    this.awaitingBestMoveForSearchId = null;
    this.activeSearchOwner = null;
    this.initPromise = null;
    this.stopRequestedDuringInit = false;
    this.discardReadyOks = 0;
  }

  public destroy() {
    this.destroyed = true;
    this.activeSearchId += 1;
    this.rejectAllWaiters('Engine disposed.');
    this.disposeWorkerOnly();
    this.rawLinesByPv.clear();
    this.sanPvCache.clear();
    this.listeners.clear();
  }
}
