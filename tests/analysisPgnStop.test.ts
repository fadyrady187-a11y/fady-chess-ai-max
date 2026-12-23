import { describe, expect, it } from 'vitest';
import { spawn } from 'child_process';
import { resolve } from 'path';
import { Chess } from 'chess.js';
import {
  buildPgn,
  importPgn,
  looksLikeFen,
  STARTING_FEN,
} from '../src/chess/rules';
import { EngineManager, WorkerLike } from '../src/engine/engineManager';
import { EngineState } from '../src/types/chess';

const STOCKFISH_BIN = resolve(
  process.cwd(),
  'node_modules/stockfish/bin/stockfish-19-lite-single.js'
);

/** Real Stockfish 19 Lite WASM worker wrapper running in Node child process. */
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

describe('PGN Import, Validation & Export Suite', () => {
  it('imports a valid PGN with full headers, restores moves, and round-trips via export', () => {
    const raw = `[Event "FADY Championship"]
[Site "Online"]
[Date "2026.12.22"]
[White "Magnus"]
[Black "Stockfish"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 1-0`;

    const res = importPgn(raw);
    expect(res.valid).toBe(true);
    expect(res.headers.Event).toBe('FADY Championship');
    expect(res.headers.White).toBe('Magnus');
    expect(res.headers.Black).toBe('Stockfish');
    expect(res.headers.Result).toBe('1-0');
    expect(res.initialFen).toBe(STARTING_FEN);
    expect(res.moves.length).toBe(10);

    // Verify exact final FEN
    const expected = new Chess();
    ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7'].forEach((m) =>
      expected.move(m)
    );
    expect(res.finalFen).toBe(expected.fen());

    // Export and re-import round trip
    const exported = buildPgn(res.moves, res.headers, res.initialFen);
    const reimported = importPgn(exported);
    expect(reimported.valid).toBe(true);
    expect(reimported.moves.length).toBe(10);
    expect(reimported.finalFen).toBe(res.finalFen);
  });

  it('imports PGN with UTF-8 BOM, CRLF endings, brace comments, NAGs, and nested variations', () => {
    const messyPgn =
      '\uFEFF[Event "Annotated Game"]\r\n[White "Alice"]\r\n[Black "Bob"]\r\n[Result "*"]\r\n\r\n' +
      '1. e4 $1 { [%eval 0.25] [%clk 0:05:00] Strong opening } e5 { Symmetric reply } ' +
      '2. Nf3 (2. d4 exd4 3. Qxd4 Nc6) Nc6 3. Bc4 Bc5 *';

    const res = importPgn(messyPgn);
    expect(res.valid).toBe(true);
    expect(res.headers.Event).toBe('Annotated Game');
    expect(res.moves.length).toBe(6);
    expect(Object.keys(res.commentsByFen).length).toBe(2);
    expect(res.variationCount).toBe(1);
    expect(res.moves[0].san).toBe('e4');
    expect(res.moves[5].san).toBe('Bc5');
  });

  it('restores custom starting position when [FEN] header is present', () => {
    const customFen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
    const pgn = `[Event "Custom Start"]
[SetUp "1"]
[FEN "${customFen}"]
[Result "*"]

2. Nf3 Nc6 3. Bb5 *`;

    const res = importPgn(pgn);
    expect(res.valid).toBe(true);
    expect(res.initialFen).toBe(customFen);
    expect(res.moves.length).toBe(3);

    const check = new Chess(customFen);
    check.move('Nf3');
    check.move('Nc6');
    check.move('Bb5');
    expect(res.finalFen).toBe(check.fen());
  });

  it('imports a long 60+ half-move game accurately and preserves final board position', () => {
    const chess = new Chess();
    // Play 64 legal half-moves deterministically
    for (let ply = 0; ply < 64; ply++) {
      const legal = chess.moves();
      if (legal.length === 0) break;
      chess.move(legal[ply % legal.length]);
    }
    const longPgn = chess.pgn();
    const res = importPgn(longPgn);
    expect(res.valid).toBe(true);
    expect(res.moves.length).toBe(64);
    expect(res.finalFen).toBe(chess.fen());
  });

  it('rejects malformed PGN, empty PGN, invalid starting FEN, and raw FEN pasted as PGN', () => {
    expect(importPgn('').valid).toBe(false);
    expect(importPgn('   ').valid).toBe(false);
    expect(importPgn('1. e4 e5 2. Zz9').valid).toBe(false);
    expect(importPgn('hello world not chess').valid).toBe(false);

    // FEN pasted into PGN must return a clear hint instead of confusing syntax error
    expect(looksLikeFen(STARTING_FEN)).toBe(true);
    const fenAsPgn = importPgn(STARTING_FEN);
    expect(fenAsPgn.valid).toBe(false);
    expect(fenAsPgn.error?.toLowerCase()).toContain('fen');

    const badStartFenPgn = `[SetUp "1"]\n[FEN "8/8/8/8/8/8/8/8 w - - 0 1"]\n\n*`;
    expect(importPgn(badStartFenPgn).valid).toBe(false);
  });
});

describe('Real Stockfish 19 Lite WASM — Analysis & STOP Integration Tests', () => {
  it('analyzes starting position, custom mate-in-1 FEN, and Multi-PV lines with real Stockfish', async () => {
    const manager = new EngineManager({
      workerFactory: createRealStockfishWorker,
      emitThrottleMs: 0,
      enableDebugLog: true,
    });
    try {
      await manager.init();
      expect(manager.getState()).toBe('Ready');

      // 1. Starting position with Multi-PV 2
      const startSnap = await manager.analyze(STARTING_FEN, {
        depth: 8,
        moveTimeMs: 3000,
        multiPV: 2,
        hashMB: 16,
      });
      expect(startSnap.bestMove).toBeTruthy();
      expect(startSnap.depth).toBeGreaterThanOrEqual(6);
      expect(startSnap.nodes).toBeGreaterThan(100);
      expect(startSnap.lines.length).toBeGreaterThanOrEqual(2);
      expect(startSnap.lines[0].sanPv.length).toBeGreaterThan(0);

      // 2. Custom FEN (mate in 1: White Queen h5->f7#? Use simple Qh7#)
      const mateFen = '6k1/5ppp/6Q1/8/8/8/8/6K1 w - - 0 1';
      // Back-rank mate: Qe8#? No, Qg6 doesn't reach e8. Use 6k1/5ppp/8/8/8/8/1Q6/6K1 w - - 0 1 -> Qb8#
      const backRankFen = '6k1/5ppp/8/8/8/8/1Q6/6K1 w - - 0 1';
      const mateSnap = await manager.analyze(backRankFen, {
        depth: 6,
        moveTimeMs: 2500,
        multiPV: 1,
        hashMB: 16,
      });
      expect(mateSnap.bestMove).toBe('b2b8');
      expect(mateSnap.lines[0].score.type).toBe('mate');
      expect(mateSnap.lines[0].score.whiteMate).toBe(1);
      void mateFen;

      // 3. Restart analysis after completion
      const restartSnap = await manager.analyze(STARTING_FEN, {
        depth: 6,
        moveTimeMs: 2000,
        multiPV: 1,
        hashMB: 16,
      });
      expect(restartSnap.bestMove).toBeTruthy();
      expect(restartSnap.isFinal).toBe(true);
    } finally {
      manager.destroy();
    }
  });

  it('imports a PGN game, navigates backward/forward, and analyzes multiple positions with real Stockfish', async () => {
    const pgn = `[Event "Miniatures"]
[White "Player A"]
[Black "Player B"]
[Result "1-0"]

1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0`;

    const parsed = importPgn(pgn);
    expect(parsed.valid).toBe(true);
    expect(parsed.moves.length).toBe(7);

    const manager = new EngineManager({
      workerFactory: createRealStockfishWorker,
      emitThrottleMs: 0,
      enableDebugLog: true,
    });
    try {
      await manager.init();

      // Analyze ply 6 (before mate Qxf7#), step backward to ply 2, then forward to ply 7 (checkmate)
      const fenPly6 = parsed.moves[5].after;
      const fenPly2 = parsed.moves[1].after;
      const fenPly7 = parsed.moves[6].after;

      const evalPly6 = await manager.analyze(fenPly6, {
        depth: 6,
        moveTimeMs: 2500,
        multiPV: 1,
        hashMB: 16,
      });
      expect(evalPly6.bestMove).toBe('h5f7');
      expect(evalPly6.lines[0].score.type).toBe('mate');

      // Step backward
      const evalPly2 = await manager.analyze(fenPly2, {
        depth: 6,
        moveTimeMs: 2500,
        multiPV: 1,
        hashMB: 16,
      });
      expect(evalPly2.fen).toBe(fenPly2);
      expect(evalPly2.bestMove).toBeTruthy();

      // Step forward to terminal checkmate position (no active search left behind)
      const evalPly7 = await manager.analyze(fenPly7, {
        depth: 6,
        moveTimeMs: 1000,
        multiPV: 1,
        hashMB: 16,
      });
      expect(evalPly7.isFinal).toBe(true);
      expect(evalPly7.bestMove).toBeNull();
      expect(manager.getDiagnostics().activeSearchCount).toBe(0);
    } finally {
      manager.destroy();
    }
  });

  it('STOP genuinely stops an active deep search, Multi-PV search, repeated stops, and restarts cleanly without killing worker', async () => {
    const manager = new EngineManager({
      workerFactory: createRealStockfishWorker,
      emitThrottleMs: 0,
      enableDebugLog: true,
    });
    const states: EngineState[] = [];
    manager.subscribe((s) => {
      if (states[states.length - 1] !== s.state) {
        states.push(s.state);
      }
    });

    try {
      await manager.init();
      const initialSpawnCount = manager.getDiagnostics().workersSpawned;
      expect(initialSpawnCount).toBe(1);

      // 1. Start deep single-position search
      const searchPromise = manager.analyze(STARTING_FEN, {
        depth: 24,
        moveTimeMs: 20000,
        multiPV: 1,
        hashMB: 16,
      });

      // Wait until real Stockfish reports Searching
      await waitUntil(() => manager.getState() === 'Searching', 3000);
      expect(manager.getDiagnostics().activeSearchCount).toBe(1);

      // Press STOP
      await manager.stop();
      await searchPromise;

      const diagAfterStop = manager.getDiagnostics();
      expect(states).toContain('Stopping');
      expect(diagAfterStop.state).toBe('Stopped');
      expect(diagAfterStop.activeSearchCount).toBe(0);
      expect(diagAfterStop.bestMoveReceived).toBe(true);
      expect(diagAfterStop.searchStopTime).toBeGreaterThanOrEqual(diagAfterStop.searchStartTime);
      expect(diagAfterStop.uciCommands.some((c) => c.text === 'stop')).toBe(true);
      // Healthy worker MUST NOT have been terminated or respawned
      expect(diagAfterStop.workersSpawned).toBe(initialSpawnCount);
      expect(diagAfterStop.workersTerminated).toBe(0);

      // 2. Repeated STOP calls must be safe no-ops
      await manager.stop();
      await manager.stop();
      expect(manager.getDiagnostics().state).toBe('Stopped');
      expect(manager.getDiagnostics().activeSearchCount).toBe(0);

      // 3. Start Multi-PV deep search and STOP it cleanly
      const mpvPromise = manager.analyze(
        'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
        { depth: 22, moveTimeMs: 20000, multiPV: 3, hashMB: 16 }
      );
      await waitUntil(() => manager.getState() === 'Searching', 3000);
      await manager.stop();
      await mpvPromise;
      expect(manager.getDiagnostics().state).toBe('Stopped');
      expect(manager.getDiagnostics().activeSearchCount).toBe(0);
      expect(manager.getDiagnostics().workersTerminated).toBe(0);

      // 4. Restart analysis manually after stopping and verify real fresh result
      const afterRestart = await manager.analyze(STARTING_FEN, {
        depth: 6,
        moveTimeMs: 2500,
        multiPV: 1,
        hashMB: 16,
      });
      expect(afterRestart.bestMove).toBeTruthy();
      expect(afterRestart.isFinal).toBe(true);
      expect(manager.getDiagnostics().activeSearchCount).toBe(0);
      expect(manager.getDiagnostics().workersSpawned).toBe(1);
    } finally {
      manager.destroy();
    }
  });
});

async function waitUntil(pred: () => boolean, timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for condition.`);
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}
