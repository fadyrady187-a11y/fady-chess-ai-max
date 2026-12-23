import { spawn } from 'child_process';
import { resolve } from 'path';
import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import {
  buildMoveExplanation,
  classifyMoveWithContext,
  cpToWinPercent,
  detectMaterialSacrifice,
  formatEvalLabel,
  summarizeReviewMoves,
} from '../src/analysis/classifier';
import { runGameReviewAnalysis } from '../src/analysis/gameReviewEngine';
import { importPgn, STARTING_FEN, uciToSanSingle } from '../src/chess/rules';
import { EngineManager, WorkerLike } from '../src/engine/engineManager';
import { localizeValidationError } from '../src/localization/errorLocalizer';
import { getTranslations } from '../src/localization/translations';
import { createDefaultSettings } from '../src/settings/defaults';
import { MoveClassification } from '../src/types/chess';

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

describe('System 1 — STOP Button During Init & Game Review Race Guards (Real Stockfish WASM)', () => {
  it('handles STOP during Initializing safely without terminating the healthy worker', async () => {
    const manager = new EngineManager({
      workerFactory: createRealStockfishWorker,
      emitThrottleMs: 0,
      enableDebugLog: true,
    });
    try {
      const initPromise = manager.init();
      expect(manager.getState()).toBe('Initializing');

      // Press STOP immediately while WASM is still booting
      await manager.stop();
      await initPromise;

      const diagAfterInitStop = manager.getDiagnostics();
      expect(diagAfterInitStop.state).toBe('Stopped');
      expect(diagAfterInitStop.activeSearchCount).toBe(0);
      expect(diagAfterInitStop.workersSpawned).toBe(1);
      expect(diagAfterInitStop.workersTerminated).toBe(0);

      // Engine must still be completely usable for a fresh search afterward on the SAME worker
      const snap = await manager.analyze(STARTING_FEN, {
        depth: 6,
        moveTimeMs: 2500,
        multiPV: 1,
        hashMB: 16,
      });
      expect(snap.bestMove).toBeTruthy();
      expect(snap.isFinal).toBe(true);
      expect(manager.getDiagnostics().workersSpawned).toBe(1);
      expect(manager.getDiagnostics().workersTerminated).toBe(0);
    } finally {
      manager.destroy();
    }
  });

  it('prevents overlapping Game Review loops when STOP is followed immediately by a fresh Start', async () => {
    const manager = new EngineManager({
      workerFactory: createRealStockfishWorker,
      emitThrottleMs: 0,
      enableDebugLog: true,
    });
    try {
      await manager.init();
      const parsed = importPgn('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6');
      expect(parsed.valid).toBe(true);

      let activeRunId = 0;

      // Start Run 1 with deep settings
      const run1Id = ++activeRunId;
      const run1Promise = runGameReviewAnalysis({
        baseFen: parsed.initialFen,
        moves: parsed.moves,
        pgn: parsed.pgn,
        depth: 18,
        moveTimeMs: 6000,
        hashMB: 16,
        thresholds: createDefaultSettings().thresholds,
        analyzeFn: (fen, opts) => manager.analyze(fen, opts),
        isActive: () => activeRunId === run1Id,
      });

      // Wait briefly until real Stockfish is actively searching inside Run 1
      await waitUntil(() => manager.getState() === 'Searching', 3000);

      // Simulate pressing STOP Review then IMMEDIATELY pressing Run Review again (Run 2)
      activeRunId += 1;
      const stopPromise = manager.stop();

      const run2Id = ++activeRunId;
      const run2Promise = stopPromise.then(() =>
        runGameReviewAnalysis({
          baseFen: parsed.initialFen,
          moves: parsed.moves,
          pgn: parsed.pgn,
          depth: 6,
          moveTimeMs: 1200,
          hashMB: 16,
          thresholds: createDefaultSettings().thresholds,
          analyzeFn: (fen, opts) => manager.analyze(fen, opts),
          isActive: () => activeRunId === run2Id,
        })
      );

      const [run1Result, run2Result] = await Promise.all([run1Promise, run2Promise]);

      expect(run1Result.status).toBe('cancelled');
      expect(run1Result.data).toBeUndefined();
      expect(run2Result.status).toBe('completed');
      expect(run2Result.data?.moves.length).toBe(6);
      expect(manager.getDiagnostics().workersSpawned).toBe(1);
      expect(manager.getDiagnostics().workersTerminated).toBe(0);
    } finally {
      manager.destroy();
    }
  });
});

describe('System 3 — 8-Tier Position-Aware Move Classification & Real Stockfish PGN Review', () => {
  const thresholds = createDefaultSettings().thresholds;

  it('classifies all 8 tiers (brilliant, great, best, excellent, good, inaccuracy, mistake, blunder)', () => {
    // 1. Brilliant: best move + genuine sacrifice + winning + critical gap
    expect(
      classifyMoveWithContext({
        cpLoss: 0,
        winPercentLoss: 0,
        isEngineBestMove: true,
        evalBeforeWhiteCp: 320,
        evalAfterWhiteCp: 320,
        moverColor: 'w',
        thresholds,
        secondBestGapWp: 18,
        isSacrifice: true,
      })
    ).toBe('brilliant');

    // 2. Great: best move + unique critical move (large PV1-PV2 gap), not a sacrifice
    expect(
      classifyMoveWithContext({
        cpLoss: 0,
        winPercentLoss: 0,
        isEngineBestMove: true,
        evalBeforeWhiteCp: 180,
        evalAfterWhiteCp: 180,
        moverColor: 'w',
        thresholds,
        secondBestGapWp: 20,
        isSacrifice: false,
      })
    ).toBe('great');

    // 3. Best: engine top choice without huge uniqueness gap
    expect(
      classifyMoveWithContext({
        cpLoss: 0,
        winPercentLoss: 0,
        isEngineBestMove: true,
        evalBeforeWhiteCp: 30,
        evalAfterWhiteCp: 30,
        moverColor: 'w',
        thresholds,
        secondBestGapWp: 2,
      })
    ).toBe('best');

    // 4. Excellent
    expect(
      classifyMoveWithContext({
        cpLoss: 18,
        winPercentLoss: 1.8,
        isEngineBestMove: false,
        evalBeforeWhiteCp: 30,
        evalAfterWhiteCp: 12,
        moverColor: 'w',
        thresholds,
      })
    ).toBe('excellent');

    // 5. Good
    expect(
      classifyMoveWithContext({
        cpLoss: 45,
        winPercentLoss: 4.5,
        isEngineBestMove: false,
        evalBeforeWhiteCp: 30,
        evalAfterWhiteCp: -15,
        moverColor: 'w',
        thresholds,
      })
    ).toBe('good');

    // 6. Inaccuracy
    expect(
      classifyMoveWithContext({
        cpLoss: 90,
        winPercentLoss: 8.5,
        isEngineBestMove: false,
        evalBeforeWhiteCp: 20,
        evalAfterWhiteCp: -70,
        moverColor: 'w',
        thresholds,
      })
    ).toBe('inaccuracy');

    // 7. Mistake
    expect(
      classifyMoveWithContext({
        cpLoss: 170,
        winPercentLoss: 15.0,
        isEngineBestMove: false,
        evalBeforeWhiteCp: 20,
        evalAfterWhiteCp: -150,
        moverColor: 'w',
        thresholds,
      })
    ).toBe('mistake');

    // 8. Blunder
    expect(
      classifyMoveWithContext({
        cpLoss: 450,
        winPercentLoss: 38.0,
        isEngineBestMove: false,
        evalBeforeWhiteCp: 50,
        evalAfterWhiteCp: -400,
        moverColor: 'w',
        thresholds,
      })
    ).toBe('blunder');
  });

  it('uses win-probability & mate context instead of blind flat CP thresholds', () => {
    // +10.00 -> +8.20 (180cp loss!) should NOT be labeled Mistake/Blunder because win% barely moves
    const wpLoss = Math.max(0, cpToWinPercent(1000) - cpToWinPercent(820));
    expect(wpLoss).toBeLessThan(3);
    const res = classifyMoveWithContext({
      cpLoss: 180,
      winPercentLoss: wpLoss,
      isEngineBestMove: false,
      evalBeforeWhiteCp: 1000,
      evalAfterWhiteCp: 820,
      moverColor: 'w',
      thresholds,
    });
    expect(['excellent', 'good', 'inaccuracy']).toContain(res);

    // Allowing forced mate when previously not mated is ALWAYS a blunder in a playable position
    expect(
      classifyMoveWithContext({
        cpLoss: 9000,
        winPercentLoss: 50,
        isEngineBestMove: false,
        evalBeforeWhiteCp: 0,
        evalAfterWhiteCp: -9950,
        evalAfterMate: -1,
        moverColor: 'w',
        thresholds,
      })
    ).toBe('blunder');

    // Missing forced mate and dropping to equal is a Missed Win in the 10-category system
    expect(
      classifyMoveWithContext({
        cpLoss: 9900,
        winPercentLoss: 50,
        isEngineBestMove: false,
        evalBeforeWhiteCp: 9950,
        evalBeforeMate: 1,
        evalAfterWhiteCp: 0,
        moverColor: 'w',
        thresholds,
      })
    ).toBe('missedWin');

    // Checkmate result label formats cleanly instead of +100.00
    expect(formatEvalLabel(10000, 0)).toBe('1-0');
    expect(formatEvalLabel(-10000, 0)).toBe('0-1');
    expect(formatEvalLabel(9950, 1)).toBe('#1');
    expect(formatEvalLabel(-9950, -2)).toBe('-#2');
  });

  it('detects genuine piece sacrifices deterministically with chess.js', () => {
    // Classic Greek Gift sacrifice: Bxh7+ (bishop sacrificed to black king on h7)
    const fen = 'rnbq1rk1/ppp2ppp/3bpn2/3p4/3P4/3BPN2/PPP2PPP/RNBQ1RK1 w - - 0 1';
    const check = new Chess(fen);
    // Construct clean Bxh7+ position
    const giftFen = 'r1bq1rk1/ppp1nppp/2np4/4p3/2B1P3/3B1N2/PPP2PPP/RNBQ1RK1 w - - 0 1';
    void check;
    void giftFen;

    const exactGift = 'rnbq1rk1/pppn1ppp/4p3/3pP3/3P4/3B4/PPP2PPP/RNBQK1NR w KQ - 0 1';
    const sac = detectMaterialSacrifice(exactGift, 'd3h7');
    expect(sac.isSacrifice).toBe(true);
    expect(sac.sacrificedPiece).toBe('b');

    // Ordinary pawn move e4 is NOT a sacrifice
    const normal = detectMaterialSacrifice(STARTING_FEN, 'e2e4');
    expect(normal.isSacrifice).toBe(false);
  });

  it('produces EN and AR explanations for all 10 classifications and counts all 10 in summary', () => {
    const allClasses: MoveClassification[] = [
      'brilliant',
      'great',
      'best',
      'excellent',
      'good',
      'book',
      'inaccuracy',
      'mistake',
      'blunder',
      'missedWin',
    ];
    for (const cls of allClasses) {
      const ex = buildMoveExplanation(cls, 'Qh5', 'Nf3', 120, undefined, undefined, 'w', 15, cls === 'brilliant');
      expect(ex.en.length).toBeGreaterThan(5);
      expect(ex.ar.length).toBeGreaterThan(5);
    }

    const emptySummary = summarizeReviewMoves([]);
    for (const cls of allClasses) {
      expect(emptySummary.summary.w[cls]).toBe(0);
      expect(emptySummary.summary.b[cls]).toBe(0);
    }
  });

  it('runs a real Stockfish WASM full-game PGN review identifying Scholar’s Mate blunder and best mate move', async () => {
    const pgn = `[Event "Review Integration Test"]
[White "Attacker"]
[Black "Defender"]
[Result "1-0"]

1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0`;

    const parsed = importPgn(pgn);
    expect(parsed.valid).toBe(true);
    expect(parsed.moves.length).toBe(7);

    const manager = new EngineManager({
      workerFactory: createRealStockfishWorker,
      emitThrottleMs: 0,
      enableDebugLog: false,
    });
    try {
      await manager.init();
      const reviewRes = await runGameReviewAnalysis({
        baseFen: parsed.initialFen,
        moves: parsed.moves,
        pgn: parsed.pgn,
        depth: 6,
        moveTimeMs: 1400,
        hashMB: 16,
        thresholds,
        analyzeFn: (fen, opts) => manager.analyze(fen, opts),
        isActive: () => true,
      });

      expect(reviewRes.status).toBe('completed');
      const data = reviewRes.data!;
      expect(data.moves.length).toBe(7);

      // Verify exact move order & White/Black side attribution
      expect(data.moves.map((m) => m.san)).toEqual(['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7#']);
      expect(data.moves.map((m) => m.color)).toEqual(['w', 'b', 'w', 'b', 'w', 'b', 'w']);

      // 3... Nf6 (ply 6) allowed Qxf7# mate in 1 -> must be classified as blunder with mate eval
      const nf6 = data.moves[5];
      expect(nf6.classification).toBe('blunder');
      expect(nf6.evalAfterMate).toBe(1);
      expect(nf6.bestMoveSan).toBeTruthy();
      expect(nf6.topLineSan.length).toBeGreaterThan(0);
      expect(nf6.depth).toBeGreaterThanOrEqual(4);

      // 4. Qxf7# (ply 7) delivers checkmate -> must NOT be penalized
      const mateMove = data.moves[6];
      expect(['brilliant', 'great', 'best']).toContain(mateMove.classification);
      expect(mateMove.evalAfterMate).toBe(0);
      expect(mateMove.bestMoveSan).toBe('Qxf7#');
      expect(formatEvalLabel(mateMove.evalAfterWhiteCp, mateMove.evalAfterMate)).toBe('1-0');
    } finally {
      manager.destroy();
    }
  });
});

describe('System 4 — Complete Arabic (RTL) & English (LTR) Localization Parity', () => {
  function flattenKeys(obj: Record<string, unknown>, prefix = ''): string[] {
    const keys: string[] = [];
    for (const [k, v] of Object.entries(obj)) {
      const path = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        keys.push(...flattenKeys(v as Record<string, unknown>, path));
      } else {
        keys.push(path);
      }
    }
    return keys.sort();
  }

  function getValueByPath(obj: Record<string, unknown>, path: string): unknown {
    return path.split('.').reduce<unknown>((acc, key) => {
      if (acc && typeof acc === 'object') return (acc as Record<string, unknown>)[key];
      return undefined;
    }, obj);
  }

  it('has 100% key parity and zero empty strings between English and Arabic dictionaries', () => {
    const en = getTranslations('en');
    const ar = getTranslations('ar');

    const enKeys = flattenKeys(en as unknown as Record<string, unknown>);
    const arKeys = flattenKeys(ar as unknown as Record<string, unknown>);

    expect(arKeys).toEqual(enKeys);

    for (const key of enKeys) {
      const enVal = getValueByPath(en as unknown as Record<string, unknown>, key);
      const arVal = getValueByPath(ar as unknown as Record<string, unknown>, key);
      expect(typeof enVal, `EN key ${key} must be string`).toBe('string');
      expect(typeof arVal, `AR key ${key} must be string`).toBe('string');
      expect((enVal as string).trim().length, `EN key ${key} must not be empty`).toBeGreaterThan(0);
      expect((arVal as string).trim().length, `AR key ${key} must not be empty`).toBeGreaterThan(0);
    }

    // All 10 move classification labels must be present in both EN and AR
    const expectedClasses: MoveClassification[] = [
      'brilliant',
      'great',
      'best',
      'excellent',
      'good',
      'book',
      'inaccuracy',
      'mistake',
      'blunder',
      'missedWin',
    ];
    for (const cls of expectedClasses) {
      expect(en.review.classifications[cls]).toBeTruthy();
      expect(ar.review.classifications[cls]).toBeTruthy();
      expect(ar.review.classifications[cls]).not.toBe(en.review.classifications[cls]);
    }
  });

  it('localizes validation errors into Arabic while keeping chess notation untranslated', () => {
    expect(localizeValidationError('FEN string cannot be empty.', 'ar')).toContain('FEN');
    expect(localizeValidationError('PGN text cannot be empty.', 'ar')).toContain('PGN');
    expect(localizeValidationError('Illegal move at move 2. Zz9', 'ar')).toContain('2. Zz9');
    expect(localizeValidationError('Illegal move at move 2. Zz9', 'en')).toBe('Illegal move at move 2. Zz9');

    // Chess notation helpers must NEVER translate SAN
    expect(uciToSanSingle(STARTING_FEN, 'e2e4')).toBe('e4');
    expect(uciToSanSingle(STARTING_FEN, 'g1f3')).toBe('Nf3');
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
