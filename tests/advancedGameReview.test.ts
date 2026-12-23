import { spawn } from 'child_process';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';
import {
  buildDetailedMoveExplanation,
  classifyMoveWithContext,
  summarizeReviewMoves,
} from '../src/analysis/classifier';
import {
  clearReviewEvalCache,
  getReviewEvalCacheSize,
  runGameReviewAnalysis,
} from '../src/analysis/gameReviewEngine';
import { importPgn } from '../src/chess/rules';
import { EngineManager, WorkerLike } from '../src/engine/engineManager';
import { getTranslations } from '../src/localization/translations';
import { matchBookMoveAtPly } from '../src/openings/openingBook';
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

const thresholds = createDefaultSettings().thresholds;

describe('Advanced Game Review System — 10-Category Rules & Localization', () => {
  it('exposes the exact required Arabic and English labels for all 10 classifications', () => {
    const en = getTranslations('en').review.classifications;
    const ar = getTranslations('ar').review.classifications;

    expect(en).toEqual({
      brilliant: 'Brilliant',
      great: 'Great',
      best: 'Best',
      excellent: 'Excellent',
      good: 'Good',
      book: 'Book',
      inaccuracy: 'Inaccuracy',
      mistake: 'Mistake',
      blunder: 'Blunder',
      missedWin: 'Missed Win',
    });

    expect(ar).toEqual({
      brilliant: 'مدهشة',
      great: 'رائعة',
      best: 'الأفضل',
      excellent: 'ممتازة',
      good: 'جيدة',
      book: 'افتتاحية معروفة',
      inaccuracy: 'غير دقيقة',
      mistake: 'خطأ',
      blunder: 'خطأ فادح',
      missedWin: 'فرصة فوز ضائعة',
    });
  });

  it('never labels an ordinary engine #1 move as Brilliant or Great, and enforces strict Missed Win rules', () => {
    // Ordinary #1 move with small gap and no sacrifice -> 'best', NOT 'brilliant' or 'great'
    const ordinaryBest = classifyMoveWithContext({
      cpLoss: 0,
      winPercentLoss: 0,
      isEngineBestMove: true,
      evalBeforeWhiteCp: 35,
      evalAfterWhiteCp: 35,
      moverColor: 'w',
      thresholds,
      secondBestGapWp: 2,
      isSacrifice: false,
      isCheckmateMove: false,
      isBookMove: false,
    });
    expect(ordinaryBest).toBe('best');

    // Genuine sacrifice + strong unique gap + non-lost position -> 'brilliant'
    const brilliant = classifyMoveWithContext({
      cpLoss: 0,
      winPercentLoss: 0,
      isEngineBestMove: true,
      evalBeforeWhiteCp: 260,
      evalAfterWhiteCp: 260,
      moverColor: 'w',
      thresholds,
      secondBestGapWp: 14,
      isSacrifice: true,
      isCheckmateMove: false,
      isBookMove: false,
    });
    expect(brilliant).toBe('brilliant');

    // Unique best move (PV1-PV2 gap >= 12% wp) without sacrifice -> 'great'
    const great = classifyMoveWithContext({
      cpLoss: 0,
      winPercentLoss: 0,
      isEngineBestMove: true,
      evalBeforeWhiteCp: 180,
      evalAfterWhiteCp: 180,
      moverColor: 'w',
      thresholds,
      secondBestGapWp: 15,
      isSacrifice: false,
      isCheckmateMove: false,
      isBookMove: false,
    });
    expect(great).toBe('great');

    // Dropping a forced mate (M3 -> +0.20) -> 'missedWin'
    const missedMate = classifyMoveWithContext({
      cpLoss: 500,
      winPercentLoss: 45,
      isEngineBestMove: false,
      evalBeforeWhiteCp: 9000,
      evalAfterWhiteCp: 20,
      evalBeforeMate: 3,
      moverColor: 'w',
      thresholds,
      secondBestGapWp: 30,
      isSacrifice: false,
      isCheckmateMove: false,
      isBookMove: false,
    });
    expect(missedMate).toBe('missedWin');

    // Verified opening book move -> 'book'
    const bookMove = classifyMoveWithContext({
      cpLoss: 10,
      winPercentLoss: 1,
      isEngineBestMove: false,
      evalBeforeWhiteCp: 30,
      evalAfterWhiteCp: 20,
      moverColor: 'w',
      thresholds,
      secondBestGapWp: 0,
      isSacrifice: false,
      isCheckmateMove: false,
      isBookMove: true,
    });
    expect(bookMove).toBe('book');
  });

  it('matches verified opening book prefixes strictly and excludes book moves from accuracy denominator', () => {
    const matched = matchBookMoveAtPly(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4']);
    expect(matched).not.toBeNull();
    expect(matched?.eco).toBe('C53');

    const unmatched = matchBookMoveAtPly(['e4', 'e5', 'Qh5']);
    expect(unmatched).toBeNull();

    const baseMove = {
      moveNumber: 1,
      fenBefore: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      fenAfter: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      bestMoveUci: 'e2e4',
      bestMoveSan: 'e4',
      evalBeforeWhiteCp: 30,
      evalAfterWhiteCp: 30,
      topLineSan: ['e4'],
      explanation: 'test',
      explanationAr: 'اختبار',
    };

    const stats = summarizeReviewMoves([
      {
        ...baseMove,
        ply: 1,
        color: 'w',
        san: 'e4',
        uci: 'e2e4',
        cpLoss: 0,
        winPercentLoss: 40, // Would ruin accuracy if book moves were included
        classification: 'book',
        isBookMove: true,
        bookOpeningEco: 'C53',
        bookOpeningName: 'Italian Game: Giuoco Piano',
        bookOpeningNameAr: 'الافتتاح الإيطالي: اللعبة الهادئة',
      },
      {
        ...baseMove,
        ply: 2,
        color: 'b',
        san: 'e5',
        uci: 'e7e5',
        cpLoss: 0,
        winPercentLoss: 0,
        classification: 'best',
      },
      {
        ...baseMove,
        ply: 3,
        moveNumber: 2,
        color: 'w',
        san: 'Nf3',
        uci: 'g1f3',
        cpLoss: 0,
        winPercentLoss: 0,
        classification: 'best',
      },
    ]);

    expect(stats.summary.w.book).toBe(1);
    expect(stats.summary.w.best).toBe(1);
    expect(stats.whiteAccuracy).toBeGreaterThan(99);
    expect(stats.highlights?.openingEco).toBe('C53');
    expect(stats.highlights?.overallSummaryEn).toBeTruthy();
    expect(stats.highlights?.overallSummaryAr).toBeTruthy();
  });

  it('produces factual, non-empty EN & AR structured explanations for errors', () => {
    const det = buildDetailedMoveExplanation({
      classification: 'blunder',
      playedSan: 'Nf6',
      playedUci: 'g8f6',
      bestSan: 'g6',
      bestUci: 'g7g6',
      fenBefore: 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3',
      evalBeforeWhiteCp: 10,
      evalAfterWhiteCp: 10000,
      cpLoss: 9990,
      evalAfterMate: 1,
      color: 'b',
      secondBestGapWp: 5,
      isSacrifice: false,
      bestReplySan: 'Qxf7#',
    });

    expect(det.en).toContain('Nf6');
    expect(det.ar).toContain('Nf6');
    expect(det.whatWentWrong).toBeTruthy();
    expect(det.whatWentWrongAr).toBeTruthy();
    expect(det.whyBetter).toContain('g6');
    expect(det.whyBetterAr).toContain('g6');
    expect(det.opponentReplyText).toContain('Qxf7#');
    expect(det.opponentReplyTextAr).toContain('Qxf7#');
  });

  it('handles invalid and unfinished PGN inputs properly', () => {
    const invalid = importPgn('1. e4 e5 2. Zz9 Nf6');
    expect(invalid.valid).toBe(false);
    expect(invalid.error).toBeTruthy();

    const unfinished = importPgn('1. e4 e5 2. Nf3 Nc6 *');
    expect(unfinished.valid).toBe(true);
    expect(unfinished.pgn).toContain('e4');
    expect(unfinished.moves.length).toBe(4);
    expect(unfinished.headers.Result === '*' || unfinished.headers.Result === undefined).toBe(true);
  });
});

describe('Advanced Game Review System — Real Stockfish WASM End-to-End Tests', () => {
  it('reviews an Italian Game opening with verified Book moves and complete White & Black summary', async () => {
    clearReviewEvalCache();
    const pgn = `[Event "Opening Book Review"]
[White "Player W"]
[Black "Player B"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d3 *`;

    const parsed = importPgn(pgn);
    expect(parsed.valid).toBe(true);
    expect(parsed.moves.length).toBe(9);

    const manager = new EngineManager({
      workerFactory: createRealStockfishWorker,
      emitThrottleMs: 0,
      enableDebugLog: false,
    });
    try {
      await manager.init();
      const res = await runGameReviewAnalysis({
        baseFen: parsed.initialFen,
        moves: parsed.moves,
        pgn: parsed.pgn,
        depth: 6,
        moveTimeMs: 1200,
        hashMB: 16,
        thresholds,
        analyzeFn: (fen, opts) => manager.analyze(fen, opts),
        isActive: () => true,
      });

      expect(res.status).toBe('completed');
      const data = res.data!;
      expect(data.moves.length).toBe(9);
      expect(data.moves.every((m) => m.classification === 'book')).toBe(true);
      expect(data.highlights?.openingEco).toBe('C53');
      expect(data.highlights?.openingName).toContain('Italian Game');
      expect(data.highlights?.openingNameAr).toContain('الإيطالي');
      expect(data.summary.w.book).toBe(5);
      expect(data.summary.b.book).toBe(4);
      expect(data.moves.every((m) => typeof m.evalDiffMoverCp === 'number')).toBe(true);
      expect(data.moves[0].bestReplySan).toBeTruthy();

      // Summary counts must cover all 10 categories
      const allCats: MoveClassification[] = [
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
      for (const c of allCats) {
        expect(typeof data.summary.w[c]).toBe('number');
        expect(typeof data.summary.b[c]).toBe('number');
      }
    } finally {
      manager.destroy();
    }
  });

  it('detects a real Stockfish blunder & missed mate opportunity cleanly', async () => {
    clearReviewEvalCache();
    // Black hangs mate in 1 (Qxf7#), and White plays a non-mate move (3. d3) missing Qxf7# -> missedWin
    const pgn = `[Event "Missed Win Test"]
[White "White"]
[Black "Black"]
[Result "*"]

1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. d3 *`;

    const parsed = importPgn(pgn);
    expect(parsed.valid).toBe(true);

    const manager = new EngineManager({
      workerFactory: createRealStockfishWorker,
      emitThrottleMs: 0,
      enableDebugLog: false,
    });
    try {
      await manager.init();
      const res = await runGameReviewAnalysis({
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

      expect(res.status).toBe('completed');
      const data = res.data!;
      // 3... Nf6 allows mate in 1
      expect(data.moves[5].classification).toBe('blunder');
      expect(data.moves[5].evalAfterMate).toBe(1);
      expect(data.moves[5].bestReplySan).toBe('Qxf7#');
      // 4. d3 misses mate in 1 (Qxf7#)
      expect(data.moves[6].classification).toBe('missedWin');
      expect(data.moves[6].bestMoveSan).toBe('Qxf7#');
      expect(data.moves[6].opportunityMissed).toBeTruthy();
      expect(data.moves[6].opportunityMissedAr).toBeTruthy();
      expect(data.highlights?.biggestMistake).toBeTruthy();
    } finally {
      manager.destroy();
    }
  });

  it('supports Stop & Resume with evaluation caching and zero overlapping searches', async () => {
    clearReviewEvalCache();
    expect(getReviewEvalCacheSize()).toBe(0);

    const pgn = `1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 *`;
    const parsed = importPgn(pgn);
    expect(parsed.valid).toBe(true);

    const manager = new EngineManager({
      workerFactory: createRealStockfishWorker,
      emitThrottleMs: 0,
      enableDebugLog: false,
    });
    try {
      await manager.init();

      // Run 1: cancel after 3 plies complete
      let active1 = true;
      let stoppedAt = 0;
      const run1 = await runGameReviewAnalysis({
        baseFen: parsed.initialFen,
        moves: parsed.moves,
        pgn: parsed.pgn,
        depth: 6,
        moveTimeMs: 1000,
        hashMB: 16,
        thresholds,
        useCache: true,
        analyzeFn: (fen, opts) => manager.analyze(fen, opts),
        isActive: () => active1,
        onProgress: (current) => {
          if (current >= 3) {
            stoppedAt = current;
            active1 = false;
          }
        },
      });

      expect(run1.status).toBe('cancelled');
      expect(stoppedAt).toBe(3);
      const cachedAfterStop = getReviewEvalCacheSize();
      expect(cachedAfterStop).toBeGreaterThanOrEqual(4);

      // Run 2: Resume using cache — first positions must resolve from cache!
      let cacheHits = 0;
      const run2 = await runGameReviewAnalysis({
        baseFen: parsed.initialFen,
        moves: parsed.moves,
        pgn: parsed.pgn,
        depth: 6,
        moveTimeMs: 1000,
        hashMB: 16,
        thresholds,
        useCache: true,
        analyzeFn: (fen, opts) => manager.analyze(fen, opts),
        isActive: () => true,
        onProgress: (_curr, _tot, _d, _eta, fromCache) => {
          if (fromCache) cacheHits += 1;
        },
      });

      expect(run2.status).toBe('completed');
      expect(cacheHits).toBeGreaterThanOrEqual(3);
      expect(run2.data?.moves.length).toBe(8);
    } finally {
      manager.destroy();
    }
  });
});
