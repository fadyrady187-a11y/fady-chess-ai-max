import { useCallback, useEffect, useRef, useState } from 'react';
import { acquireEngine, EngineOwnerId, OwnedEngineHandle } from '../engine/engineService';
import { EngineOptions, EngineSnapshot } from '../types/chess';

const INITIAL_SNAP: EngineSnapshot = {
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
  error: null,
  engineName: 'Stockfish 19 WASM',
  lastUpdated: Date.now(),
};

/**
 * React hook leasing the centralized single Stockfish 19 WASM worker.
 * Switching pages transfers ownership cleanly and cancels the prior page's
 * search without tearing down and respawning the healthy WebAssembly worker.
 */
export function useEngine(autoInit = true, owner: EngineOwnerId = 'shared') {
  const handleRef = useRef<OwnedEngineHandle | null>(null);
  const [snapshot, setSnapshot] = useState<EngineSnapshot>(INITIAL_SNAP);

  useEffect(() => {
    const handle = acquireEngine(owner);
    handleRef.current = handle;
    const unsub = handle.subscribe((next) => {
      setSnapshot(next);
    });

    if (autoInit) {
      handle.init().catch(() => {
        // Error state is already reflected in snapshot
      });
    }

    return () => {
      unsub();
      handle.release();
      handleRef.current = null;
    };
  }, [autoInit, owner]);

  const analyze = useCallback(
    async (fen: string, options?: Partial<EngineOptions>) => {
      if (!handleRef.current) return null;
      return handleRef.current.analyze(fen, options);
    },
    []
  );

  const stop = useCallback(async () => {
    if (!handleRef.current) return;
    await handleRef.current.stop();
  }, []);

  const clear = useCallback(async () => {
    if (!handleRef.current) return;
    await handleRef.current.clear();
  }, []);

  const restart = useCallback(async () => {
    if (!handleRef.current) return;
    await handleRef.current.restart();
  }, []);

  const newGame = useCallback(() => {
    handleRef.current?.newGame();
  }, []);

  return {
    snapshot,
    analyze,
    stop,
    clear,
    restart,
    newGame,
  };
}
