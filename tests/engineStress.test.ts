import path from 'path';
import { spawn } from 'child_process';
import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import { executeMove, STARTING_FEN } from '../src/chess/rules';
import { EngineManager, WorkerLike } from '../src/engine/engineManager';

function createTrackedMockWorker(opts?: {
  delayedReadyMs?: number;
  ignoreStop?: boolean;
}) {
  const sent: string[] = [];
  let terminated = false;
  let activeGoCount = 0;
  let maxConcurrentGo = 0;
  let goTotal = 0;
  let stopTotal = 0;

  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(raw: unknown) {
      const cmd = String(raw);
      sent.push(cmd);
      if (terminated) return;

      if (cmd === 'uci') {
        queueMicrotask(() => {
          if (terminated) return;
          worker.onmessage?.({ data: 'id name MockStockfish 19' });
          worker.onmessage?.({ data: 'uciok' });
        });
      } else if (cmd === 'isready') {
        const delay = opts?.delayedReadyMs ?? 0;
        if (delay > 0) {
          setTimeout(() => {
            if (!terminated) worker.onmessage?.({ data: 'readyok' });
          }, delay);
        } else {
          queueMicrotask(() => {
            if (!terminated) worker.onmessage?.({ data: 'readyok' });
          });
        }
      } else if (cmd.startsWith('go ')) {
        activeGoCount += 1;
        goTotal += 1;
        if (activeGoCount > maxConcurrentGo) {
          maxConcurrentGo = activeGoCount;
        }
      } else if (cmd === 'stop') {
        stopTotal += 1;
        if (opts?.ignoreStop) return;
        queueMicrotask(() => {
          if (terminated) return;
          if (activeGoCount > 0) activeGoCount -= 1;
          worker.onmessage?.({ data: 'bestmove e2e4' });
        });
      }
    },
    terminate() {
      terminated = true;
    },
  };

  return {
    worker,
    sent,
    isTerminated: () => terminated,
    getStats: () => ({
      activeGoCount,
      maxConcurrentGo,
      goTotal,
      stopTotal,
    }),
    finishGo: (move = 'e2e4') => {
      if (activeGoCount > 0) activeGoCount -= 1;
      worker.onmessage?.({ data: `bestmove ${move}` });
    },
    emit: (line: string) => worker.onmessage?.({ data: line }),
    crash: (msg = 'Simulated crash') => worker.onerror?.({ message: msg }),
  };
}

function makeTenFens(): string[] {
  const chess = new Chess();
  const moves = ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7'];
  const fens: string[] = [];
  for (const san of moves) {
    chess.move(san);
    fens.push(chess.fen());
  }
  return fens;
}

describe('Stockfish Performance & Lifecycle Stress Tests', () => {
  it('1. handles 10 consecutive position changes with zero overlapping go commands', async () => {
    const mock = createTrackedMockWorker();
    const manager = new EngineManager({
      workerFactory: () => mock.worker,
      emitThrottleMs: 0,
      stopTimeoutMs: 200,
    });

    try {
      await manager.init();
      const fens = makeTenFens();
      const promises: Array<Promise<unknown>> = [];

      for (const fen of fens) {
        promises.push(manager.analyze(fen, { depth: 12, multiPV: 1, hashMB: 16 }));
        await new Promise((r) => setTimeout(r, 8));
      }

      await new Promise((r) => setTimeout(r, 20));
      // Finish the final active search
      mock.finishGo('b8c6');

      await Promise.all(promises);
      const stats = mock.getStats();
      expect(stats.maxConcurrentGo).toBe(1);
      expect(manager.getSnapshot().fen).toBe(fens[fens.length - 1]);
      expect(manager.getDiagnostics().pendingBestMoveResolvers).toBe(0);
      expect(manager.getDiagnostics().pendingReadyWaiters).toBe(0);
      expect(manager.getDiagnostics().hasPendingAnalyze).toBe(false);
    } finally {
      manager.destroy();
    }
  });

  it('2. handles rapid consecutive move bursts inside a single tick with zero leaked promises', async () => {
    const mock = createTrackedMockWorker();
    const manager = new EngineManager({
      workerFactory: () => mock.worker,
      emitThrottleMs: 0,
      stopTimeoutMs: 150,
    });

    try {
      await manager.init();
      const fens = makeTenFens();
      const promises = fens.map((fen) => manager.analyze(fen, { depth: 10, multiPV: 1 }));

      await new Promise((r) => setTimeout(r, 25));
      mock.finishGo('d2d4');

      const results = await Promise.all(promises);
      expect(results).toHaveLength(10);
      expect(mock.getStats().maxConcurrentGo).toBe(1);
      expect(manager.getSnapshot().fen).toBe(fens[fens.length - 1]);
      expect(manager.getDiagnostics().pendingBestMoveResolvers).toBe(0);
      expect(manager.getDiagnostics().pendingStopResolvers).toBe(0);
    } finally {
      manager.destroy();
    }
  });

  it('3. handles repeated Start/Stop cycles including STOP mid-isready without sending stale go', async () => {
    const mock = createTrackedMockWorker({ delayedReadyMs: 25 });
    const manager = new EngineManager({
      workerFactory: () => mock.worker,
      emitThrottleMs: 0,
      readyTimeoutMs: 1000,
    });

    try {
      await manager.init();

      for (let i = 0; i < 5; i++) {
        const p = manager.analyze(STARTING_FEN, { depth: 12 });
        // Stop while startSearchInternal is still waiting on delayed isready
        await manager.stop();
        await p;
      }

      // Wait for all delayed readyok replies to flush
      await new Promise((r) => setTimeout(r, 60));

      // No `go` command should ever have slipped through after STOP
      expect(mock.getStats().goTotal).toBe(0);
      expect(manager.getState()).toBe('Stopped');
      expect(mock.isTerminated()).toBe(false);
    } finally {
      manager.destroy();
    }
  });

  it('4. cleans up Play worker on switch to Analysis and starts only one search on return', async () => {
    const workers: Array<ReturnType<typeof createTrackedMockWorker>> = [];
    const makeManager = () =>
      new EngineManager({
        workerFactory: () => {
          const w = createTrackedMockWorker();
          workers.push(w);
          return w.worker;
        },
        emitThrottleMs: 0,
      });

    // Mount Play -> start search -> switch to Analysis (unmount Play)
    const playEngine = makeManager();
    await playEngine.init();
    const playSearch = playEngine.analyze(STARTING_FEN, { depth: 8 });
    await new Promise((r) => setTimeout(r, 10));
    playEngine.destroy();
    await playSearch;
    expect(workers[0].isTerminated()).toBe(true);
    expect(playEngine.getDiagnostics().listenerCount).toBe(0);

    // Mount Analysis -> exactly 1 worker & 1 search
    const analysisEngine = makeManager();
    await analysisEngine.init();
    const analysisSearch = analysisEngine.analyze(STARTING_FEN, { depth: 12, multiPV: 1 });
    await new Promise((r) => setTimeout(r, 15));
    expect(workers[1].getStats().goTotal).toBe(1);
    expect(workers[1].getStats().maxConcurrentGo).toBe(1);
    workers[1].finishGo('e2e4');
    await analysisSearch;
    analysisEngine.destroy();
    expect(workers[1].isTerminated()).toBe(true);
  });

  it('5. changes Multi-PV live during analysis (1 -> 3 -> 2 -> 1) without overlapping searches', async () => {
    const mock = createTrackedMockWorker();
    const manager = new EngineManager({
      workerFactory: () => mock.worker,
      emitThrottleMs: 0,
    });

    try {
      await manager.init();
      const p1 = manager.analyze(STARTING_FEN, { depth: 12, multiPV: 1 });
      await new Promise((r) => setTimeout(r, 15));
      const p2 = manager.analyze(STARTING_FEN, { depth: 12, multiPV: 3 });
      await new Promise((r) => setTimeout(r, 15));
      const p3 = manager.analyze(STARTING_FEN, { depth: 12, multiPV: 2 });
      await new Promise((r) => setTimeout(r, 15));
      const p4 = manager.analyze(STARTING_FEN, { depth: 12, multiPV: 1 });
      await new Promise((r) => setTimeout(r, 20));
      mock.finishGo('e2e4');

      await Promise.all([p1, p2, p3, p4]);
      expect(mock.getStats().maxConcurrentGo).toBe(1);
      const pvCmds = mock.sent.filter((c) => c.startsWith('setoption name MultiPV value '));
      expect(pvCmds.length).toBeGreaterThanOrEqual(2);
      expect(pvCmds[pvCmds.length - 1]).toBe('setoption name MultiPV value 1');
    } finally {
      manager.destroy();
    }
  });

  it('6. restarts cleanly after Stop and clears state cleanly without killing a healthy worker', async () => {
    const mock = createTrackedMockWorker();
    const manager = new EngineManager({
      workerFactory: () => mock.worker,
      emitThrottleMs: 0,
    });

    try {
      await manager.init();
      const s1 = manager.analyze(STARTING_FEN, { depth: 12, multiPV: 1 });
      await new Promise((r) => setTimeout(r, 15));
      mock.emit('info depth 10 seldepth 12 multipv 1 score cp 28 nodes 50000 nps 250000 time 200 pv e2e4 e7e5');
      await manager.stop();
      await s1;

      expect(manager.getState()).toBe('Stopped');
      expect(manager.getSnapshot().lines).toHaveLength(1);
      expect(mock.isTerminated()).toBe(false);

      // Clear wipes lines, depth, nodes, bestMove, and SAN cache while keeping worker alive
      await manager.clear();
      expect(manager.getSnapshot().lines).toEqual([]);
      expect(manager.getSnapshot().depth).toBe(0);
      expect(manager.getSnapshot().nodes).toBe(0);
      expect(manager.getSnapshot().bestMove).toBeNull();
      expect(manager.getDiagnostics().sanCacheSize).toBe(0);
      expect(mock.isTerminated()).toBe(false);

      // Restart search immediately after Clear/Stop
      const s2 = manager.analyze(STARTING_FEN, { depth: 8, multiPV: 1 });
      await new Promise((r) => setTimeout(r, 15));
      mock.finishGo('d2d4');
      const snap2 = await s2;
      expect(snap2.bestMove).toBe('d2d4');
      expect(manager.getState()).toBe('Ready');
    } finally {
      manager.destroy();
    }
  });

  it('7. recovers cleanly from worker crash via restart()', async () => {
    const workers: Array<ReturnType<typeof createTrackedMockWorker>> = [];
    const manager = new EngineManager({
      workerFactory: () => {
        const w = createTrackedMockWorker();
        workers.push(w);
        return w.worker;
      },
      emitThrottleMs: 0,
    });

    try {
      await manager.init();
      const failing = manager.analyze(STARTING_FEN, { depth: 12 });
      await new Promise((r) => setTimeout(r, 10));
      workers[0].crash('WASM OOM');
      await failing;
      expect(manager.getState()).toBe('Error');
      expect(workers[0].isTerminated()).toBe(true);

      await manager.restart();
      expect(manager.getState()).toBe('Ready');

      const recovered = manager.analyze(STARTING_FEN, { depth: 6 });
      await new Promise((r) => setTimeout(r, 15));
      workers[1].finishGo('e2e4');
      const snap = await recovered;
      expect(snap.bestMove).toBe('e2e4');
      expect(manager.getState()).toBe('Ready');
    } finally {
      manager.destroy();
    }
  });

  it('8. creates and terminates exactly one worker per mount/unmount across 10 cycles', async () => {
    let created = 0;
    let terminated = 0;

    for (let i = 0; i < 10; i++) {
      const manager = new EngineManager({
        workerFactory: () => {
          created += 1;
          const m = createTrackedMockWorker();
          const origTerm = m.worker.terminate;
          m.worker.terminate = () => {
            terminated += 1;
            origTerm();
          };
          return m.worker;
        },
        emitThrottleMs: 0,
      });
      await manager.init();
      manager.destroy();
    }

    expect(created).toBe(10);
    expect(terminated).toBe(10);
  });

  it('9. throttles UI snapshots under heavy UCI info bursts and bounds SAN cache size', async () => {
    const mock = createTrackedMockWorker();
    const manager = new EngineManager({
      workerFactory: () => mock.worker,
      emitThrottleMs: 180,
    });

    let emitCount = 0;
    manager.subscribe(() => {
      emitCount += 1;
    });

    try {
      await manager.init();
      const p = manager.analyze(STARTING_FEN, { depth: 18, multiPV: 1 });
      await new Promise((r) => setTimeout(r, 15));
      emitCount = 0; // count only during info burst

      // Blast 200 UCI info lines back-to-back
      for (let i = 1; i <= 200; i++) {
        mock.emit(
          `info depth ${Math.min(18, 1 + (i % 15))} multipv 1 score cp ${i} nodes ${i * 1000} nps 500000 time ${i * 2} pv e2e4 e7e5 g1f3 b8c6`
        );
      }

      // Immediately after the synchronous burst, UI should NOT have received 200 updates!
      expect(emitCount).toBeLessThanOrEqual(2);

      // Final bestmove flushes the final result immediately
      mock.finishGo('e2e4');
      const finalSnap = await p;
      expect(finalSnap.bestMove).toBe('e2e4');
      expect(finalSnap.lines).toHaveLength(1);
      expect(finalSnap.lines[0].sanPv[0]).toBe('e4');
      expect(manager.getDiagnostics().sanCacheSize).toBeLessThanOrEqual(64);
    } finally {
      manager.destroy();
    }
  });

  it('10. executes consecutive moves, live Multi-PV changes, Stop, Clear, and Resume on real Stockfish 19 Lite WASM', async () => {
    const pkgJs = path.resolve(
      process.cwd(),
      'node_modules/stockfish/bin/stockfish-19-lite-single.js'
    );
    const proc = spawn(process.execPath, [pkgJs], { stdio: ['pipe', 'pipe', 'pipe'] });
    const nodeWorker: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage: (msg: unknown) => proc.stdin.write(`${String(msg)}\n`),
      terminate: () => proc.kill(),
    };

    let buffer = '';
    proc.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const l of lines) {
        if (l.trim()) nodeWorker.onmessage?.({ data: l });
      }
    });

    const manager = new EngineManager({
      workerFactory: () => nodeWorker,
      emitThrottleMs: 180,
      initTimeoutMs: 15000,
      readyTimeoutMs: 5000,
    });

    try {
      await manager.init();
      const chess = new Chess();
      const fens: string[] = [];
      for (const [from, to] of [
        ['e2', 'e4'],
        ['c7', 'c5'],
        ['g1', 'f3'],
        ['d7', 'd6'],
        ['d2', 'd4'],
      ] as const) {
        const res = executeMove(chess, from, to);
        expect(res).not.toBeNull();
        fens.push(res!.fen);
      }

      // Trigger 5 rapid consecutive real analyses on Stockfish 19 Lite WASM
      const rapid = fens.map((fen) =>
        manager.analyze(fen, { depth: 5, moveTimeMs: 400, multiPV: 1, hashMB: 16 })
      );
      const results = await Promise.all(rapid);
      const finalSnap = results[results.length - 1];
      expect(finalSnap.bestMove).toBeTruthy();

      // Switch Multi-PV 1 -> 2, stop, clear, then resume cleanly
      const pv2 = manager.analyze(fens[fens.length - 1], {
        depth: 5,
        moveTimeMs: 400,
        multiPV: 2,
        hashMB: 16,
      });
      await manager.stop();
      await pv2;
      await manager.clear();
      expect(manager.getSnapshot().lines).toEqual([]);

      const resumed = await manager.analyze(fens[fens.length - 1], {
        depth: 5,
        moveTimeMs: 500,
        multiPV: 1,
        hashMB: 16,
      });
      expect(resumed.bestMove).toBeTruthy();
      expect(manager.getState()).toBe('Ready');
    } finally {
      manager.destroy();
      proc.kill();
    }
  });
});
