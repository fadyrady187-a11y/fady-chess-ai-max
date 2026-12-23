import path from 'path';
import { spawn } from 'child_process';
import { Chess } from 'chess.js';
import { afterEach, describe, expect, it } from 'vitest';
import { executeMove, getGameStatus, STARTING_FEN, uciToMoveObj } from '../src/chess/rules';
import { EngineManager, WorkerLike } from '../src/engine/engineManager';
import {
  acquireEngine,
  destroySharedEngine,
  getSharedEngineDiagnostics,
} from '../src/engine/engineService';

function spawnRealStockfishWorker() {
  const pkgJs = path.resolve(
    process.cwd(),
    'node_modules/stockfish/bin/stockfish-19-lite-single.js'
  );
  const proc = spawn(process.execPath, [pkgJs], { stdio: ['pipe', 'pipe', 'pipe'] });
  const worker: WorkerLike = {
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
      if (l.trim()) worker.onmessage?.({ data: l });
    }
  });

  return { worker, kill: () => proc.kill() };
}

function createMockWorker(opts?: { ignoreStop?: boolean }) {
  const sent: string[] = [];
  let terminated = false;
  let goTotal = 0;

  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(raw: unknown) {
      const cmd = String(raw);
      sent.push(cmd);
      if (terminated) return;
      if (cmd === 'uci') {
        queueMicrotask(() => {
          if (!terminated) {
            worker.onmessage?.({ data: 'id name MockSF19' });
            worker.onmessage?.({ data: 'uciok' });
          }
        });
      } else if (cmd === 'isready') {
        queueMicrotask(() => {
          if (!terminated) worker.onmessage?.({ data: 'readyok' });
        });
      } else if (cmd.startsWith('go ')) {
        goTotal += 1;
      } else if (cmd === 'stop') {
        if (opts?.ignoreStop) return;
        queueMicrotask(() => {
          if (!terminated) worker.onmessage?.({ data: 'bestmove e2e4' });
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
    getGoTotal: () => goTotal,
    finishGo: (mv = 'e2e4') => worker.onmessage?.({ data: `bestmove ${mv}` }),
  };
}

describe('Long-Game Freeze & Centralized Ownership Stress Suite', () => {
  afterEach(() => {
    destroySharedEngine();
  });

  it('plays a 60+ half-move real Stockfish 19 Lite WASM game + sparse endgames with zero progressive slowdown or leaks', async () => {
    const sf = spawnRealStockfishWorker();
    const manager = new EngineManager({
      workerFactory: () => sf.worker,
      emitThrottleMs: 180,
      initTimeoutMs: 15000,
      readyTimeoutMs: 5000,
      stopTimeoutMs: 2500,
    });

    try {
      await manager.init();
      const chess = new Chess();
      const earlyTimes: number[] = [];
      const lateTimes: number[] = [];
      let captures = 0;

      for (let ply = 1; ply <= 64; ply++) {
        const status = getGameStatus(chess);
        if (status.isOver) break;
        const t0 = performance.now();
        const snap = await manager.analyze(chess.fen(), {
          depth: 6,
          moveTimeMs: 400,
          multiPV: 1,
          hashMB: 16,
          skillLevel: 12,
        });
        const dt = performance.now() - t0;
        if (ply <= 20) earlyTimes.push(dt);
        if (ply > 40) lateTimes.push(dt);

        expect(snap.bestMove).toBeTruthy();
        const parsed = uciToMoveObj(snap.bestMove!);
        expect(parsed).not.toBeNull();
        const res = executeMove(chess, parsed!.from, parsed!.to, parsed!.promotion);
        expect(res, `Illegal move ${snap.bestMove} at ply ${ply}`).not.toBeNull();
        if (res!.isCapture) captures += 1;
      }

      expect(chess.history().length).toBeGreaterThanOrEqual(60);
      expect(captures).toBeGreaterThan(0);

      // Late-game latency must not balloon uncontrollably relative to opening
      const avgEarly = earlyTimes.reduce((a, b) => a + b, 0) / Math.max(1, earlyTimes.length);
      const avgLate = lateTimes.reduce((a, b) => a + b, 0) / Math.max(1, lateTimes.length);
      expect(avgLate).toBeLessThan(Math.max(250, avgEarly * 5));

      // Verify legal sparse endgames complete cleanly on the same warm worker
      for (const endgameFen of [
        '8/8/8/5k2/8/8/4Q3/4K3 w - - 0 60',
        '8/5k2/8/8/3R4/8/5P2/6K1 w - - 0 55',
        '8/8/4k3/8/4P3/4K3/8/8 w - - 0 80',
      ]) {
        const snap = await manager.analyze(endgameFen, {
          depth: 10,
          moveTimeMs: 800,
          multiPV: 1,
          hashMB: 16,
        });
        expect(snap.bestMove).toBeTruthy();
      }

      // Check bounded diagnostics & zero leaked waiters after 64+ plies & 3 endgames
      const diag = manager.getDiagnostics();
      expect(diag.activeWorkers).toBe(1);
      expect(diag.workersSpawned).toBe(1);
      expect(diag.workersTerminated).toBe(0);
      expect(diag.stopTimeouts).toBe(0);
      expect(diag.activeSearchCount).toBe(0);
      expect(diag.pendingBestMoveResolvers).toBe(0);
      expect(diag.pendingStopResolvers).toBe(0);
      expect(diag.pendingReadyWaiters).toBe(0);
      expect(diag.sanCacheSize).toBeLessThanOrEqual(64);
      expect(diag.uiUpdatesEmitted).toBeLessThanOrEqual(diag.responsesReceived);
    } finally {
      manager.destroy();
      sf.kill();
    }
  });

  it('runs 3 consecutive games without refreshing or recreating the Stockfish worker', async () => {
    const sf = spawnRealStockfishWorker();
    const manager = new EngineManager({
      workerFactory: () => sf.worker,
      emitThrottleMs: 180,
      initTimeoutMs: 15000,
    });

    try {
      await manager.init();
      for (let g = 0; g < 3; g++) {
        manager.newGame();
        const chess = new Chess();
        for (let ply = 0; ply < 16; ply++) {
          const snap = await manager.analyze(chess.fen(), {
            depth: 5,
            moveTimeMs: 300,
            multiPV: 1,
            hashMB: 16,
          });
          expect(snap.bestMove).toBeTruthy();
          const mv = uciToMoveObj(snap.bestMove!)!;
          expect(executeMove(chess, mv.from, mv.to, mv.promotion)).not.toBeNull();
        }
      }
      const diag = manager.getDiagnostics();
      expect(diag.workersSpawned).toBe(1);
      expect(diag.workersTerminated).toBe(0);
      expect(diag.pendingBestMoveResolvers).toBe(0);
      expect(diag.activeSearchCount).toBe(0);
    } finally {
      manager.destroy();
      sf.kill();
    }
  });

  it('enforces single-worker ownership across Play -> Analysis -> Review -> Play -> Analysis switches', async () => {
    const mocks: Array<ReturnType<typeof createMockWorker>> = [];
    const factory = () => {
      const m = createMockWorker();
      mocks.push(m);
      return m.worker;
    };

    const play = acquireEngine('play', { workerFactory: factory, emitThrottleMs: 0 });
    await play.init();
    const pPlay = play.analyze(STARTING_FEN, { depth: 10 });
    await new Promise((r) => setTimeout(r, 15));

    // Switch to Analysis: reuses the SAME worker and ignores stale Play calls
    const analysis = acquireEngine('analysis', { workerFactory: factory, emitThrottleMs: 0 });
    await pPlay;
    expect(mocks).toHaveLength(1);
    expect(mocks[0].isTerminated()).toBe(false);
    expect(await play.analyze('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1')).toBeNull();

    const pAnalysis = analysis.analyze('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', {
      depth: 10,
      multiPV: 1,
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(getSharedEngineDiagnostics()?.owner).toBe('analysis');
    expect(getSharedEngineDiagnostics()?.activeWorkers).toBe(1);

    // Switch to Review, then back to Analysis
    const review = acquireEngine('review', { workerFactory: factory, emitThrottleMs: 0 });
    await pAnalysis;
    review.release();
    const analysis2 = acquireEngine('analysis', { workerFactory: factory, emitThrottleMs: 0 });
    const pReturn = analysis2.analyze(STARTING_FEN, { depth: 8, multiPV: 1 });
    await new Promise((r) => setTimeout(r, 15));
    mocks[0].finishGo('d2d4');
    const snap = await pReturn;
    expect(snap?.bestMove).toBe('d2d4');
    analysis2.release();

    const diag = getSharedEngineDiagnostics()!;
    expect(diag.workersSpawned).toBe(1);
    expect(diag.workersTerminated).toBe(0);
    expect(diag.activeWorkers).toBe(1);
    expect(diag.pendingBestMoveResolvers).toBe(0);
  });

  it('coalesces duplicate analyze() calls for the exact same FEN + options into a single go command', async () => {
    const mock = createMockWorker();
    const manager = new EngineManager({
      workerFactory: () => mock.worker,
      emitThrottleMs: 0,
    });

    try {
      await manager.init();
      const opts = { depth: 12, multiPV: 1, hashMB: 16, skillLevel: 20 };
      const p1 = manager.analyze(STARTING_FEN, opts);
      await new Promise((r) => setTimeout(r, 15));
      const p2 = manager.analyze(STARTING_FEN, opts);
      await new Promise((r) => setTimeout(r, 10));

      expect(mock.getGoTotal()).toBe(1);
      mock.finishGo('e2e4');
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.bestMove).toBe('e2e4');
      expect(r2.bestMove).toBe('e2e4');
    } finally {
      manager.destroy();
    }
  });

  it('respawns a clean worker if stop() times out during supersede to prevent Stockfish internal queue poisoning', async () => {
    const mocks: Array<ReturnType<typeof createMockWorker>> = [];
    const manager = new EngineManager({
      workerFactory: () => {
        // First worker refuses to answer `stop`; second worker is healthy
        const m = createMockWorker({ ignoreStop: mocks.length === 0 });
        mocks.push(m);
        return m.worker;
      },
      stopTimeoutMs: 60,
      emitThrottleMs: 0,
    });

    try {
      await manager.init();
      const p1 = manager.analyze(STARTING_FEN, { depth: 12 });
      await new Promise((r) => setTimeout(r, 15));
      const fen2 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
      const p2 = manager.analyze(fen2, { depth: 8 });

      await new Promise((r) => setTimeout(r, 130));
      // Stuck worker #0 MUST be terminated and replaced by clean worker #1
      expect(mocks.length).toBe(2);
      expect(mocks[0].isTerminated()).toBe(true);
      expect(mocks[1].isTerminated()).toBe(false);

      mocks[1].finishGo('e7e5');
      await p1;
      const r2 = await p2;
      expect(r2.bestMove).toBe('e7e5');
      expect(manager.getDiagnostics().stopTimeouts).toBe(1);
      expect(manager.getDiagnostics().workersSpawned).toBe(2);
      expect(manager.getDiagnostics().workersTerminated).toBe(1);
    } finally {
      manager.destroy();
    }
  });

  it('distinguishes claimable threefold repetition from automatic fivefold repetition in authoritative game state', () => {
    const chess = new Chess();
    // Repeat Nf3 Nf6 Ng1 Ng8 twice -> 3rd occurrence of starting position (claimable)
    for (let i = 0; i < 2; i++) {
      expect(executeMove(chess, 'g1', 'f3')).not.toBeNull();
      expect(executeMove(chess, 'g8', 'f6')).not.toBeNull();
      expect(executeMove(chess, 'f3', 'g1')).not.toBeNull();
      expect(executeMove(chess, 'f6', 'g8')).not.toBeNull();
    }
    const threefold = getGameStatus(chess);
    expect(threefold.isOver).toBe(false);
    expect(threefold.drawKind).toBe('claimable');
    expect(threefold.canClaimThreefold).toBe(true);
    expect(threefold.repetitionCount).toBe(3);

    // Repeat two more cycles -> 5th occurrence (automatic FIDE draw)
    for (let i = 0; i < 2; i++) {
      expect(executeMove(chess, 'g1', 'f3')).not.toBeNull();
      expect(executeMove(chess, 'g8', 'f6')).not.toBeNull();
      expect(executeMove(chess, 'f3', 'g1')).not.toBeNull();
      expect(executeMove(chess, 'f6', 'g8')).not.toBeNull();
    }
    const fivefold = getGameStatus(chess);
    expect(fivefold.isOver).toBe(true);
    expect(fivefold.drawKind).toBe('automatic');
    expect(fivefold.reasonKey).toBe('drawByFivefoldRepetition');
    expect(fivefold.result).toBe('1/2-1/2');
  });
});
