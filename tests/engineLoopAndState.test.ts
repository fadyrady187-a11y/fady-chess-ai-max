import { spawn } from 'child_process';
import { resolve } from 'path';
import { describe, expect, it, vi } from 'vitest';
import { STARTING_FEN, uciToMoveObj } from '../src/chess/rules';
import { GameController } from '../src/chess/termination';
import { EngineManager, WorkerLike } from '../src/engine/engineManager';
import { getTranslations } from '../src/localization/translations';

const STOCKFISH_BIN = resolve(
  process.cwd(),
  'node_modules/stockfish/bin/stockfish-19-lite-single.js'
);

function createRealStockfishWorker(): WorkerLike {
  const proc = spawn(process.execPath, [STOCKFISH_BIN], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  const wrapper: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(msg: unknown) {
      if (proc.stdin.writable) {
        proc.stdin.write(`${String(msg)}\n`);
      }
    },
    terminate() {
      try {
        proc.stdin.end();
      } catch {
        // Ignore
      }
      proc.kill('SIGTERM');
    },
  };
  proc.stdout.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim() && wrapper.onmessage) {
        wrapper.onmessage({ data: line });
      }
    }
  });
  proc.on('error', (err) => {
    wrapper.onerror?.({ message: err.message, error: err });
  });
  return wrapper;
}

describe('Engine Loop, Stop Recovery, and Auto-Claim Termination Regression Suite', () => {
  it('1 & 2. stops real Stockfish mid-search, rejects stopped bestmove, and resumes cleanly', async () => {
    const manager = new EngineManager({
      workerFactory: createRealStockfishWorker,
      emitThrottleMs: 0,
      enableDebugLog: true,
    });
    const ctrl = new GameController();
    try {
      await manager.init();
      expect(ctrl.move('e2', 'e4')).not.toBeNull();
      const fenAfterE4 = ctrl.getFen();

      const searchPromise = manager.analyze(fenAfterE4, {
        depth: 20,
        moveTimeMs: 12000,
        multiPV: 1,
        hashMB: 16,
      });

      // Wait until Stockfish is genuinely Searching
      await new Promise<void>((res) => {
        const unsub = manager.subscribe((s) => {
          if (s.state === 'Searching') {
            unsub();
            res();
          }
        });
      });

      await manager.stop();
      const stoppedSnap = await searchPromise;

      expect(manager.getState()).toBe('Stopped');
      expect(stoppedSnap.wasStopped).toBe(true);
      expect(stoppedSnap.bestMove).toBeNull();

      const diagAfterStop = manager.getDiagnostics();
      expect(diagAfterStop.activeSearchCount).toBe(0);
      expect(diagAfterStop.stoppedBestMovesRejected).toBeGreaterThanOrEqual(1);
      expect(diagAfterStop.events.some((e) => e.kind === 'search-stop')).toBe(true);
      expect(
        diagAfterStop.events.some(
          (e) => e.kind === 'bestmove-rejected' && e.reason === 'stopped'
        )
      ).toBe(true);

      // Stopped move must NOT modify the board
      expect(ctrl.getFen()).toBe(fenAfterE4);

      // Restart search after Stop and play a valid real Stockfish move
      const nextSnap = await manager.analyze(fenAfterE4, {
        depth: 6,
        moveTimeMs: 3000,
        multiPV: 1,
        hashMB: 16,
      });
      expect(nextSnap.wasStopped).toBe(false);
      expect(nextSnap.isFinal).toBe(true);
      expect(nextSnap.fen).toBe(fenAfterE4);
      expect(nextSnap.bestMove).toBeTruthy();

      const mv = uciToMoveObj(nextSnap.bestMove!);
      expect(mv).not.toBeNull();
      expect(ctrl.move(mv!.from, mv!.to, mv!.promotion)).not.toBeNull();
      expect(ctrl.getTurn()).toBe('w');
      expect(manager.getDiagnostics().workersSpawned).toBe(1);
      expect(manager.getDiagnostics().workersTerminated).toBe(0);
    } finally {
      manager.destroy();
    }
  });

  it('3. rejects duplicate bestmove messages and applies strictly one move', async () => {
    let createdWorker: WorkerLike | null = null;
    const manager = new EngineManager({
      workerFactory: () => {
        createdWorker = {
          onmessage: null,
          onerror: null,
          postMessage(msg: unknown) {
            const cmd = String(msg);
            if (cmd === 'uci') {
              queueMicrotask(() => {
                createdWorker?.onmessage?.({ data: 'id name MockSF\nuciok' });
              });
            } else if (cmd === 'isready') {
              queueMicrotask(() => {
                createdWorker?.onmessage?.({ data: 'readyok' });
              });
            } else if (cmd.startsWith('go ')) {
              queueMicrotask(() => {
                // Deliberately emit TWO bestmove lines for a single search!
                createdWorker?.onmessage?.({ data: 'bestmove e2e4' });
                createdWorker?.onmessage?.({ data: 'bestmove d2d4' });
              });
            }
          },
          terminate() {},
        };
        return createdWorker;
      },
      emitThrottleMs: 0,
      enableDebugLog: true,
    });

    const ctrl = new GameController();
    const appliedIds = new Set<number>();
    let movesApplied = 0;

    try {
      const snap = await manager.analyze(ctrl.getFen(), { depth: 4, moveTimeMs: 500 });
      expect(snap.bestMove).toBe('e2e4');
      expect(snap.wasStopped).toBe(false);

      // Apply first result and attempt to re-apply duplicate snapshot
      for (const candidate of [snap, { ...snap, bestMove: 'd2d4' }]) {
        if (
          !candidate.wasStopped &&
          candidate.isFinal &&
          candidate.fen === ctrl.getFen() &&
          !appliedIds.has(candidate.searchId) &&
          candidate.bestMove
        ) {
          const mv = uciToMoveObj(candidate.bestMove)!;
          if (ctrl.move(mv.from, mv.to, mv.promotion)) {
            appliedIds.add(candidate.searchId);
            movesApplied += 1;
          }
        }
      }

      expect(movesApplied).toBe(1);
      expect(ctrl.getMoves().length).toBe(1);
      expect(ctrl.getMoves()[0].san).toBe('e4');

      const diag = manager.getDiagnostics();
      expect(diag.duplicateBestMovesRejected).toBe(1);
      expect(
        diag.events.some(
          (e) =>
            e.kind === 'bestmove-rejected' &&
            e.reason === 'duplicate-or-unexpected' &&
            e.move === 'd2d4'
        )
      ).toBe(true);
    } finally {
      manager.destroy();
    }
  });

  it('4. prevents engine from playing twice in the same turn and blocks stale snapshot during isStartingSearch', async () => {
    let releaseReady: (() => void) | null = null;
    let workerRef: WorkerLike | null = null;
    let goCount = 0;

    const manager = new EngineManager({
      workerFactory: () => {
        let readyCount = 0;
        workerRef = {
          onmessage: null,
          onerror: null,
          postMessage(msg: unknown) {
            const cmd = String(msg);
            if (cmd === 'uci') {
              queueMicrotask(() => workerRef?.onmessage?.({ data: 'id name MockSF\nuciok' }));
            } else if (cmd === 'isready') {
              readyCount += 1;
              if (readyCount <= 1) {
                queueMicrotask(() => workerRef?.onmessage?.({ data: 'readyok' }));
              } else if (readyCount === 2) {
                queueMicrotask(() => workerRef?.onmessage?.({ data: 'readyok' }));
              } else {
                // Hold the second search's isready handshake open to test coalescing!
                releaseReady = () => workerRef?.onmessage?.({ data: 'readyok' });
              }
            } else if (cmd.startsWith('go ')) {
              goCount += 1;
              const mv = goCount === 1 ? 'e2e4' : 'c7c5';
              queueMicrotask(() => workerRef?.onmessage?.({ data: `bestmove ${mv}` }));
            }
          },
          terminate() {},
        };
        return workerRef;
      },
      emitThrottleMs: 0,
      enableDebugLog: true,
    });

    try {
      await manager.init();
      const snap1 = await manager.analyze(STARTING_FEN, { depth: 4, moveTimeMs: 500 });
      expect(snap1.bestMove).toBe('e2e4');

      const fen2 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
      // Start two overlapping calls for the exact same FEN during isStartingSearch
      const pA = manager.analyze(fen2, { depth: 4, moveTimeMs: 500 });
      const pB = manager.analyze(fen2, { depth: 4, moveTimeMs: 500 });

      // Neither may resolve early with the previous position's 'e2e4'!
      let pBResolvedEarly = false;
      pB.then(() => {
        pBResolvedEarly = true;
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(pBResolvedEarly).toBe(false);
      expect(releaseReady).not.toBeNull();

      releaseReady!();
      const [rA, rB] = await Promise.all([pA, pB]);

      expect(goCount).toBe(2);
      expect(rA.fen).toBe(fen2);
      expect(rB.fen).toBe(fen2);
      expect(rA.bestMove).toBe('c7c5');
      expect(rB.bestMove).toBe('c7c5');
      expect(rA.searchId).toBe(rB.searchId);
    } finally {
      manager.destroy();
    }
  });

  it('5. auto-claims threefold repetition on 1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8', () => {
    const ctrl = new GameController(); // autoClaimDraws defaults to true
    const ended = vi.fn();
    ctrl.subscribeGameEnded(ended);

    const sequence = [
      ['g1', 'f3'], ['g8', 'f6'],
      ['f3', 'g1'], ['f6', 'g8'],
      ['g1', 'f3'], ['g8', 'f6'],
      ['f3', 'g1'], ['f6', 'g8'],
    ] as const;

    for (const [from, to] of sequence) {
      expect(ctrl.move(from, to)).not.toBeNull();
    }

    expect(ctrl.isGameOver()).toBe(true);
    expect(ctrl.getResult()).toBe('1/2-1/2');
    expect(ctrl.getTermination()?.reasonKey).toBe('drawByRepetition');
    expect(ctrl.getTermination()?.kind).toBe('automatic');
    expect(ctrl.getTermination()?.pgnTermination).toBe('Draw by threefold repetition');
    expect(ended).toHaveBeenCalledTimes(1);

    const pgn = ctrl.getPgn();
    expect(pgn).toContain('[Result "1/2-1/2"]');
    expect(pgn).toContain('[Termination "Draw by threefold repetition"]');

    // No further moves allowed
    expect(ctrl.move('e2', 'e4')).toBeNull();

    // Auto-claim 50-move draw too
    const c50 = new GameController('4k2r/8/8/8/8/8/8/R3K3 w - - 99 60');
    expect(c50.move('a1', 'a2')).not.toBeNull();
    expect(c50.isGameOver()).toBe(true);
    expect(c50.getResult()).toBe('1/2-1/2');
    expect(c50.getTermination()?.reasonKey).toBe('drawBy50Move');
    expect(c50.getPgn()).toContain('[Result "1/2-1/2"]');
  });

  it('6 & 7. detects real checkmate and stalemate with exact EN/AR announcement copy', () => {
    const en = getTranslations('en');
    const ar = getTranslations('ar');
    expect(en.play.bannerCheckmateWhite).toBe('CHECKMATE — White wins');
    expect(en.play.bannerCheckmateBlack).toBe('CHECKMATE — Black wins');
    expect(`${en.play.bannerDrawPrefix} — ${en.play.reasonThreefold}`).toBe(
      'DRAW — Threefold repetition'
    );
    expect(`${en.play.bannerDrawPrefix} — ${en.play.reasonStalemate}`).toBe('DRAW — Stalemate');
    expect(ar.play.bannerCheckmateWhite.length).toBeGreaterThan(0);
    expect(ar.play.bannerCheckmateBlack.length).toBeGreaterThan(0);

    // Scholar's Mate
    const mateCtrl = new GameController();
    mateCtrl.move('e2', 'e4');
    mateCtrl.move('e7', 'e5');
    mateCtrl.move('f1', 'c4');
    mateCtrl.move('b8', 'c6');
    mateCtrl.move('d1', 'h5');
    mateCtrl.move('g8', 'f6');
    mateCtrl.move('h5', 'f7');
    expect(mateCtrl.isGameOver()).toBe(true);
    expect(mateCtrl.getResult()).toBe('1-0');
    expect(mateCtrl.getTermination()?.reasonKey).toBe('checkmate');
    expect(mateCtrl.getPgn()).toContain('[Result "1-0"]');

    // Stalemate
    const staleCtrl = new GameController('7k/5Q2/5K2/8/8/8/8/8 w - - 0 1');
    staleCtrl.move('f6', 'g6');
    expect(staleCtrl.isGameOver()).toBe(true);
    expect(staleCtrl.getResult()).toBe('1/2-1/2');
    expect(staleCtrl.getTermination()?.reasonKey).toBe('stalemate');
    expect(staleCtrl.getPgn()).toContain('[Result "1/2-1/2"]');
  });

  it('8, 9 & 10. stops real Stockfish on checkmate/draw, rejects stale responses, and starts a new game cleanly', async () => {
    const manager = new EngineManager({
      workerFactory: createRealStockfishWorker,
      emitThrottleMs: 0,
      enableDebugLog: true,
    });
    const ctrl = new GameController();
    try {
      await manager.init();

      // Start an active search, then finish the game via checkmate
      const searchPromise = manager.analyze(ctrl.getFen(), {
        depth: 18,
        moveTimeMs: 10000,
        multiPV: 1,
      });
      await new Promise<void>((res) => {
        const unsub = manager.subscribe((s) => {
          if (s.state === 'Searching') {
            unsub();
            res();
          }
        });
      });

      const sessionAtStart = ctrl.getSessionId();
      const fenAtStart = ctrl.getFen();

      ctrl.move('f2', 'f3');
      ctrl.move('e7', 'e5');
      ctrl.move('g2', 'g4');
      ctrl.move('d8', 'h4');
      expect(ctrl.isGameOver()).toBe(true);
      expect(ctrl.getResult()).toBe('0-1');

      // Stop Stockfish immediately on game end
      await manager.stop();
      const lateSnap = await searchPromise;
      expect(lateSnap.wasStopped).toBe(true);
      expect(lateSnap.bestMove).toBeNull();
      expect(manager.getDiagnostics().activeSearchCount).toBe(0);

      // Analyzing the finished checkmate FEN must immediately return Ready with no search started
      const mateFen = ctrl.getFen();
      const mateSnap = await manager.analyze(mateFen, { depth: 8, moveTimeMs: 1000 });
      expect(mateSnap.bestMove).toBeNull();
      expect(mateSnap.isFinal).toBe(true);
      expect(manager.getDiagnostics().activeSearchCount).toBe(0);

      // Stale response check cannot modify the finished game
      expect(ctrl.isSessionActive(sessionAtStart)).toBe(false);
      expect(fenAtStart).not.toBe(ctrl.getFen());
      expect(ctrl.move('e2', 'e4')).toBeNull();
      expect(ctrl.getFen()).toBe(mateFen);

      // Start a brand-new game cleanly
      ctrl.reset(STARTING_FEN);
      manager.newGame();
      expect(ctrl.isGameOver()).toBe(false);
      expect(ctrl.getFen()).toBe(STARTING_FEN);
      expect(ctrl.move('d2', 'd4')).not.toBeNull();

      const freshSnap = await manager.analyze(ctrl.getFen(), {
        depth: 5,
        moveTimeMs: 2500,
        multiPV: 1,
      });
      expect(freshSnap.wasStopped).toBe(false);
      expect(freshSnap.isFinal).toBe(true);
      expect(freshSnap.bestMove).toBeTruthy();
      expect(freshSnap.fen).toBe(ctrl.getFen());
    } finally {
      manager.destroy();
    }
  });

  it('11. terminates and recreates an unresponsive worker when stop() times out', async () => {
    let spawnCount = 0;
    let terminateCount = 0;
    const firstWorkerHolder: { current: WorkerLike | null } = { current: null };

    const manager = new EngineManager({
      workerFactory: () => {
        const id = ++spawnCount;
        let ignoreStop = id === 1;
        const worker: WorkerLike = {
          onmessage: null,
          onerror: null,
          postMessage(msg: unknown) {
            const cmd = String(msg);
            if (cmd === 'uci') {
              queueMicrotask(() => worker.onmessage?.({ data: `id name MockSF-${id}\nuciok` }));
            } else if (cmd === 'isready') {
              queueMicrotask(() => worker.onmessage?.({ data: 'readyok' }));
            } else if (cmd.startsWith('go ')) {
              if (!ignoreStop) {
                queueMicrotask(() => worker.onmessage?.({ data: 'bestmove g8f6' }));
              }
            } else if (cmd === 'stop') {
              // First worker hangs intentionally and ignores stop!
              if (!ignoreStop) {
                queueMicrotask(() => worker.onmessage?.({ data: 'bestmove 0000' }));
              }
            }
          },
          terminate() {
            terminateCount += 1;
            ignoreStop = false;
          },
        };
        if (id === 1) firstWorkerHolder.current = worker;
        return worker;
      },
      stopTimeoutMs: 120,
      emitThrottleMs: 0,
      enableDebugLog: true,
    });

    try {
      await manager.init();
      const hungSearch = manager.analyze(STARTING_FEN, { depth: 20, moveTimeMs: 30000 });
      await new Promise<void>((res) => {
        const unsub = manager.subscribe((s) => {
          if (s.state === 'Searching') {
            unsub();
            res();
          }
        });
      });

      const genBefore = manager.getWorkerGeneration();
      await manager.stop();
      const hungResult = await hungSearch;

      expect(hungResult.wasStopped).toBe(true);
      expect(hungResult.bestMove).toBeNull();
      expect(terminateCount).toBeGreaterThanOrEqual(1);
      expect(spawnCount).toBe(2);
      expect(manager.getWorkerGeneration()).toBeGreaterThan(genBefore);
      expect(manager.getState()).toBe('Stopped');

      const diag = manager.getDiagnostics();
      expect(diag.stopTimeouts).toBe(1);
      expect(diag.workersSpawned).toBe(2);
      expect(diag.workersTerminated).toBe(1);
      expect(diag.events.some((e) => e.kind === 'stop-timeout-respawn')).toBe(true);

      // Dying worker emitting a late bestmove MUST be completely ignored
      firstWorkerHolder.current?.onmessage?.({ data: 'bestmove h2h4' });
      expect(manager.getSnapshot().bestMove).toBeNull();

      // Fresh search on recreated worker works normally!
      const fenAfterE4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
      const recoveredSnap = await manager.analyze(fenAfterE4, { depth: 5, moveTimeMs: 1000 });
      expect(recoveredSnap.bestMove).toBe('g8f6');
      expect(recoveredSnap.wasStopped).toBe(false);
      expect(recoveredSnap.isFinal).toBe(true);
    } finally {
      manager.destroy();
    }
  });
});
