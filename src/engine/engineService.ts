import { getEngineEmitThrottleMs } from '../settings/defaults';
import { EngineOptions, EngineSnapshot, EngineState } from '../types/chess';
import {
  DiagnosticEventEntry,
  EngineDiagnostics,
  EngineManager,
  EngineManagerConfig,
} from './engineManager';

export type EngineOwnerId = 'play' | 'analysis' | 'review' | 'shared';

export interface OwnedEngineHandle {
  owner: EngineOwnerId;
  token: number;
  subscribe: (listener: (snapshot: EngineSnapshot) => void) => () => void;
  init: () => Promise<void>;
  analyze: (fen: string, options?: Partial<EngineOptions>) => Promise<EngineSnapshot | null>;
  stop: () => Promise<void>;
  clear: () => Promise<void>;
  restart: () => Promise<void>;
  newGame: () => void;
  release: () => void;
  getSnapshot: () => EngineSnapshot;
}

export interface SharedEngineDiagnostics extends EngineDiagnostics {
  owner: EngineOwnerId | 'none';
  ownerToken: number;
}

let sharedManager: EngineManager | null = null;
let currentOwner: EngineOwnerId | 'none' = 'none';
let currentOwnerToken = 0;

function ensureSharedManager(configOverride?: EngineManagerConfig): EngineManager {
  if (!sharedManager) {
    sharedManager = new EngineManager(
      configOverride ?? {
        emitThrottleMs: getEngineEmitThrottleMs(),
      }
    );
  }
  return sharedManager;
}

/**
 * Centralized single-worker Stockfish coordinator.
 *
 * Ensures that Play, Analysis, and Game Review NEVER spawn competing Web Workers
 * or run overlapping searches. Switching tabs transfers ownership cleanly while
 * reusing the healthy worker in memory instead of thrashing mobile WASM heaps.
 */
export function acquireEngine(
  owner: EngineOwnerId = 'shared',
  configOverride?: EngineManagerConfig
): OwnedEngineHandle {
  const manager = ensureSharedManager(configOverride);
  const token = ++currentOwnerToken;
  const previousOwner = currentOwner;
  currentOwner = owner;

  // Cancel any prior owner's search immediately without terminating the healthy worker
  if (previousOwner !== 'none' && previousOwner !== owner) {
    manager.clear().catch(() => {});
  }

  const isActiveOwner = () => currentOwnerToken === token && sharedManager === manager;

  return {
    owner,
    token,
    getSnapshot: () => manager.getSnapshot(),
    subscribe: (listener) =>
      manager.subscribe((snap) => {
        if (isActiveOwner()) listener(snap);
      }),
    init: async () => {
      if (!isActiveOwner()) return;
      await manager.init();
    },
    analyze: async (fen, options) => {
      if (!isActiveOwner()) return null;
      return manager.analyze(fen, options, owner);
    },
    stop: async () => {
      if (!isActiveOwner()) return;
      await manager.stop(owner);
    },
    clear: async () => {
      if (!isActiveOwner()) return;
      await manager.clear();
    },
    restart: async () => {
      if (!isActiveOwner()) return;
      await manager.restart();
    },
    newGame: () => {
      if (!isActiveOwner()) return;
      manager.newGame();
    },
    release: () => {
      if (!isActiveOwner()) return;
      currentOwner = 'none';
      // Stop only this owner's in-flight search cleanly when leaving the page, keeping the worker warm!
      manager.stop(owner).catch(() => {});
    },
  };
}

export function recordSharedPgnError(message: string): void {
  if (sharedManager) {
    sharedManager.recordPgnError(message);
  }
}

export function recordSharedDiagnosticEvent(
  entry: Omit<DiagnosticEventEntry, 'ts' | 'workerState'> & { workerState?: EngineState }
): void {
  if (sharedManager) {
    sharedManager.recordDiagnosticEvent(entry);
  }
}

export function getSharedEngineDiagnostics(): SharedEngineDiagnostics | null {
  if (!sharedManager) return null;
  return {
    ...sharedManager.getDiagnostics(),
    owner: currentOwner,
    ownerToken: currentOwnerToken,
  };
}

export function destroySharedEngine() {
  currentOwner = 'none';
  currentOwnerToken += 1;
  if (sharedManager) {
    sharedManager.destroy();
    sharedManager = null;
  }
}
