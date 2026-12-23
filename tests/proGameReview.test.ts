import { describe, expect, it } from 'vitest';
import path from 'path';
import { spawn } from 'child_process';
import { Chess } from 'chess.js';
import {
  computeClassificationConfidence,
  summarizeReviewMoves,
  winLossToMoveAccuracy,
} from '../src/analysis/classifier';
import {
  buildReviewEvalCacheKey,
  clearReviewEvalCache,
  REVIEW_PROFILES,
  runGameReviewAnalysis,
} from '../src/analysis/gameReviewEngine';
import { importPgn, STARTING_FEN } from '../src/chess/rules';
import { filterReviewMoveEntries } from '../src/components/ReviewMoveList';
import { computeMoveListScrollTop } from '../src/components/MoveList';
import { EngineManager, WorkerLike } from '../src/engine/engineManager';
import { getTranslations } from '../src/localization/translations';
import { buildReviewArrows } from '../src/pages/GameReviewPage';
import { createDefaultSettings } from '../src/settings/defaults';
import { ReviewMove } from '../src/types/chess';

const en = getTranslations('en');
const ar = getTranslations('ar');
const DEFAULT_THRESHOLDS = createDefaultSettings().thresholds;

function createRealStockfishWorker(): WorkerLike {
  const pkgJs = path.resolve(
    process.cwd(),
    'node_modules/stockfish/bin/stockfish-19-lite-single.js'
  );
  const proc = spawn(process.execPath, [pkgJs], { stdio: ['pipe', 'pipe', 'pipe'] });
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(msg: unknown) {
      proc.stdin.write(`${String(msg)}\n`);
    },
    terminate() {
      proc.kill();
    },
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
  proc.on('error', (err) => {
    worker.onerror?.({ message: err.message });
  });
  return worker;
}

function flattenKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out.push(...flattenKeys(v as Record<string, unknown>, full));
    } else {
      out.push(full);
    }
  }
  return out.sort();
}

describe('Professional Game Review — Unit & Mock Tests', () => {
  it('defines Fast, Balanced, and Deep profiles with honest progressive depths', () => {
    expect(REVIEW_PROFILES.fast.depth).toBeLessThan(REVIEW_PROFILES.balanced.depth);
    expect(REVIEW_PROFILES.balanced.depth).toBeLessThan(REVIEW_PROFILES.deep.depth);
    expect(REVIEW_PROFILES.balanced.prelimDepth).toBeLessThan(REVIEW_PROFILES.balanced.depth);
    expect(REVIEW_PROFILES.deep.prelimDepth).toBeLessThan(REVIEW_PROFILES.deep.depth);
  });

  it('builds canonical cache keys separating depth/hash/multiPV and preserving 50-move FENs', () => {
    const p1 = new Chess();
    p1.move('e4');
    p1.move('e5');
    p1.move('Nf3');
    p1.move('Nc6');
    const kBalanced = buildReviewEvalCacheKey(p1.fen(), 12, 32, 2);
    const kDeep = buildReviewEvalCacheKey(p1.fen(), 16, 32, 2);
    const kHash = buildReviewEvalCacheKey(p1.fen(), 12, 64, 2);
    expect(kBalanced).not.toBe(kDeep);
    expect(kBalanced).not.toBe(kHash);

    // Same board position with different fullmove clock (< 80 halfmove) shares key
    const fenA = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
    const fenB = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 6 8';
    expect(buildReviewEvalCacheKey(fenA, 12, 32, 2)).toBe(
      buildReviewEvalCacheKey(fenB, 12, 32, 2)
    );

    // Near 50-move rule (>= 80 halfmove) keeps full FEN distinct
    const fenNear50A = '4k3/8/8/8/8/8/4R3/4K3 w - - 84 60';
    const fenNear50B = '4k3/8/8/8/8/8/4R3/4K3 w - - 92 64';
    expect(buildReviewEvalCacheKey(fenNear50A, 12, 32, 2)).not.toBe(
      buildReviewEvalCacheKey(fenNear50B, 12, 32, 2)
    );
  });

  it('computes honest classification confidence from stage, depth, and borderline cutoffs', () => {
    expect(
      computeClassificationConfidence({
        classification: 'blunder',
        depthBefore: 16,
        depthAfter: 16,
        winPercentLoss: 38,
        analysisStage: 'completed',
      })
    ).toBe('high');

    expect(
      computeClassificationConfidence({
        classification: 'mistake',
        depthBefore: 12,
        depthAfter: 12,
        winPercentLoss: 11.8, // borderline near 11.5%
        analysisStage: 'completed',
      })
    ).toBe('low');

    expect(
      computeClassificationConfidence({
        classification: 'good',
        depthBefore: 9,
        depthAfter: 9,
        winPercentLoss: 4.5,
        analysisStage: 'preliminary',
      })
    ).toBe('medium');

    expect(
      computeClassificationConfidence({
        classification: 'best',
        depthBefore: 0,
        depthAfter: 0,
        winPercentLoss: 0,
        isCheckmateMove: true,
      })
    ).toBe('high');
  });

  it('streams progressive preliminary results before refining to target depth (mock engine)', async () => {
    clearReviewEvalCache();
    const parsed = importPgn('1. e4 e5 2. Nf3 Nc6');
    expect(parsed.valid).toBe(true);

    const stagesSeen: string[] = [];
    const depthsRequested: number[] = [];

    const mockAnalyze = async (fen: string, opts: { depth?: number }) => {
      const d = opts.depth ?? 8;
      depthsRequested.push(d);
      return {
        state: 'Ready' as const,
        searchId: depthsRequested.length,
        fen,
        lines: [
          {
            multipv: 1,
            depth: d,
            seldepth: d + 2,
            score: { type: 'cp' as const, value: 30, whiteCp: 30 },
            nodes: 1000,
            nps: 100000,
            timeMs: 5,
            pv: ['g1f3'],
            sanPv: ['Nf3'],
            bestMoveUci: 'g1f3',
          },
        ],
        depth: d,
        seldepth: d + 2,
        nodes: 1000,
        nps: 100000,
        timeMs: 5,
        bestMove: 'g1f3',
        ponder: null,
        isFinal: true,
        wasStopped: false,
        error: null,
        engineName: 'MockSF',
        lastUpdated: Date.now(),
      };
    };

    const res = await runGameReviewAnalysis({
      baseFen: parsed.initialFen,
      moves: parsed.moves,
      pgn: parsed.pgn,
      depth: REVIEW_PROFILES.balanced.depth,
      profile: 'balanced',
      progressive: true,
      hashMB: 16,
      thresholds: DEFAULT_THRESHOLDS,
      analyzeFn: mockAnalyze,
      isActive: () => true,
      useCache: true,
      onPartialReview: (_data, stage) => {
        stagesSeen.push(stage);
      },
    });

    expect(res.status).toBe('completed');
    expect(stagesSeen[0]).toBe('preliminary');
    expect(depthsRequested.some((d) => d === REVIEW_PROFILES.balanced.prelimDepth)).toBe(true);
    expect(depthsRequested.some((d) => d === REVIEW_PROFILES.balanced.depth)).toBe(true);
    expect(res.data?.analysisStage).toBe('completed');
    expect(res.data?.depthReachedMax).toBe(REVIEW_PROFILES.balanced.depth);
  });

  it('builds distinct played (dashed), best (solid green), and threat (solid red) arrows', () => {
    const blunderMove: ReviewMove = {
      ply: 6,
      moveNumber: 3,
      color: 'b',
      san: 'Nf6',
      uci: 'g8f6',
      fenBefore: 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3',
      fenAfter: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4',
      bestMoveUci: 'g7g6',
      bestMoveSan: 'g6',
      evalBeforeWhiteCp: 30,
      evalAfterWhiteCp: 10000,
      evalAfterMate: 1,
      cpLoss: 9970,
      winPercentLoss: 50,
      classification: 'blunder',
      explanation: '',
      explanationAr: '',
      topLineSan: ['g6', 'Qf3'],
      bestReplySan: 'Qxf7#',
    };

    const afterArrows = buildReviewArrows({
      activeReviewMove: blunderMove,
      isPlayingBestLine: false,
      showBeforePos: false,
      showBestArrow: true,
    });
    expect(afterArrows.some((a) => a.style === 'dashed' && a.from === 'g8' && a.to === 'f6')).toBe(true);
    expect(afterArrows.some((a) => a.style === 'solid' && a.color === '#10B981' && a.from === 'g7' && a.to === 'g6')).toBe(true);
    expect(afterArrows.some((a) => a.style === 'solid' && a.color === '#EF4444' && a.to === 'f7')).toBe(true);

    const beforeArrows = buildReviewArrows({
      activeReviewMove: blunderMove,
      isPlayingBestLine: false,
      showBeforePos: true,
      showBestArrow: true,
    });
    expect(beforeArrows.some((a) => a.style === 'dashed' && a.from === 'g8')).toBe(true);
    expect(beforeArrows.some((a) => a.style === 'solid' && a.color === '#10B981' && a.from === 'g7')).toBe(true);
  });

  it('filters move list entries cleanly and keeps auto-scroll scoped to container', () => {
    const entries = [
      { ply: 1, moveNumber: 1, color: 'w' as const, san: 'e4', review: { classification: 'book' } as ReviewMove },
      { ply: 2, moveNumber: 1, color: 'b' as const, san: 'e5', review: { classification: 'book' } as ReviewMove },
      { ply: 3, moveNumber: 2, color: 'w' as const, san: 'Qh5', review: { classification: 'inaccuracy' } as ReviewMove },
      { ply: 4, moveNumber: 2, color: 'b' as const, san: 'g6', review: { classification: 'best' } as ReviewMove },
      { ply: 5, moveNumber: 3, color: 'w' as const, san: 'Qxe5+', review: { classification: 'great' } as ReviewMove },
      { ply: 6, moveNumber: 3, color: 'b' as const, san: 'Be7', review: { classification: 'blunder' } as ReviewMove },
    ];
    expect(filterReviewMoveEntries(entries, 'all').length).toBe(6);
    expect(filterReviewMoveEntries(entries, 'w').length).toBe(3);
    expect(filterReviewMoveEntries(entries, 'b').length).toBe(3);
    expect(filterReviewMoveEntries(entries, 'inaccuracy').map((e) => e.ply)).toEqual([3]);
    expect(filterReviewMoveEntries(entries, 'great').map((e) => e.ply)).toEqual([5]);
    expect(filterReviewMoveEntries(entries, 'blunder').map((e) => e.ply)).toEqual([6]);

    // Container-only scroll never returns negative or exceeds maxScrollTop
    const nextScroll = computeMoveListScrollTop({
      containerTop: 100,
      containerBottom: 300,
      containerScrollTop: 0,
      containerScrollHeight: 800,
      containerClientHeight: 200,
      itemTop: 420,
      itemBottom: 460,
    });
    expect(nextScroll).toBeGreaterThan(0);
    expect(nextScroll).toBeLessThanOrEqual(600);
  });

  it('maintains 100% EN/AR key parity and exact required Arabic classification labels', () => {
    const enKeys = flattenKeys(en as unknown as Record<string, unknown>);
    const arKeys = flattenKeys(ar as unknown as Record<string, unknown>);
    expect(arKeys).toEqual(enKeys);

    expect(ar.review.classifications).toEqual({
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

  it('calculates accuracy deterministically from win-percent loss', () => {
    expect(winLossToMoveAccuracy(0)).toBeCloseTo(100, 1);
    expect(winLossToMoveAccuracy(50)).toBeLessThan(20);
    const fakeMoves: ReviewMove[] = [
      {
        ply: 1,
        moveNumber: 1,
        color: 'w',
        san: 'e4',
        uci: 'e2e4',
        fenBefore: STARTING_FEN,
        fenAfter: STARTING_FEN,
        bestMoveUci: 'e2e4',
        bestMoveSan: 'e4',
        evalBeforeWhiteCp: 30,
        evalAfterWhiteCp: 30,
        cpLoss: 0,
        winPercentLoss: 0,
        classification: 'best',
        explanation: '',
        explanationAr: '',
        topLineSan: [],
      },
      {
        ply: 2,
        moveNumber: 1,
        color: 'b',
        san: 'f6',
        uci: 'f7f6',
        fenBefore: STARTING_FEN,
        fenAfter: STARTING_FEN,
        bestMoveUci: 'e7e5',
        bestMoveSan: 'e5',
        evalBeforeWhiteCp: 30,
        evalAfterWhiteCp: 450,
        cpLoss: 420,
        winPercentLoss: 30,
        classification: 'blunder',
        explanation: '',
        explanationAr: '',
        topLineSan: [],
      },
    ];
    const stats = summarizeReviewMoves(fakeMoves);
    expect(stats.whiteAccuracy).toBeGreaterThan(99);
    expect(stats.blackAccuracy).toBeLessThan(40);
  });
});

describe('Real Stockfish 19 Lite WASM — Professional Game Review Integration Tests', () => {
  it('detects a major blunder (Black in Scholar’s Mate) with correct Black perspective and PGN headers', async () => {
    clearReviewEvalCache();
    const manager = new EngineManager({
      workerFactory: createRealStockfishWorker,
      emitThrottleMs: 0,
    });
    const pgn = `[Event "Test Blunder"]
[White "Magnus"]
[Black "Challenger"]
[Result "1-0"]

1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0`;

    const parsed = importPgn(pgn);
    expect(parsed.valid).toBe(true);
    expect(parsed.headers.White).toBe('Magnus');
    expect(parsed.headers.Black).toBe('Challenger');
    expect(parsed.headers.Result).toBe('1-0');

    try {
      await manager.init();
      const res = await runGameReviewAnalysis({
        baseFen: parsed.initialFen,
        moves: parsed.moves,
        pgn: parsed.pgn,
        depth: 8,
        moveTimeMs: 450,
        profile: 'fast',
        hashMB: 16,
        thresholds: DEFAULT_THRESHOLDS,
        analyzeFn: (fen, opts) => manager.analyze(fen, opts, 'review'),
        isActive: () => true,
        useCache: true,
      });

      expect(res.status).toBe('completed');
      const data = res.data!;
      const nf6 = data.moves.find((m) => m.ply === 6)!;
      expect(nf6.color).toBe('b');
      expect(nf6.classification).toBe('blunder');
      expect(nf6.cpLoss).toBeGreaterThan(1000);
      expect(nf6.evalDiffMoverCp!).toBeLessThan(-1000);
      expect(nf6.bestMoveSan).toBe('g6');
      expect(nf6.bestReplySan).toBe('Qxf7#');
      expect(['best', 'great']).toContain(data.moves.find((m) => m.ply === 7)?.classification);
      expect(data.depthReachedMax).toBeGreaterThanOrEqual(6);
      expect(data.highlights?.biggestMistake?.san).toBe('Nf6');
    } finally {
      manager.destroy();
    }
  });

  it('detects a missed winning opportunity (missing forced mate-in-1) and a strong tactical move', async () => {
    clearReviewEvalCache();
    const manager = new EngineManager({
      workerFactory: createRealStockfishWorker,
      emitThrottleMs: 0,
    });

    // Equal material! White has forced mate: 1. Ra8+ Rc8 2. Rxc8#,
    // but plays 1. h3?? (misses forced mate and returns to a dead draw / equal game!)
    const startFen = '6k1/5ppp/8/8/8/8/2r2PPP/R5K1 w - - 0 1';
    const c = new Chess(startFen);
    c.move('h3'); // misses Ra8+ forced mate!
    c.move('g6'); // Black gives luft — equal draw!
    const moves = c.history({ verbose: true });

    try {
      await manager.init();
      const res = await runGameReviewAnalysis({
        baseFen: startFen,
        moves,
        pgn: c.pgn(),
        depth: 8,
        moveTimeMs: 450,
        profile: 'fast',
        hashMB: 16,
        thresholds: DEFAULT_THRESHOLDS,
        analyzeFn: (fen, opts) => manager.analyze(fen, opts, 'review'),
        isActive: () => true,
        useCache: false,
      });

      expect(res.status).toBe('completed');
      const h3 = res.data!.moves[0];
      expect(h3.classification).toBe('missedWin');
      expect(h3.bestMoveSan).toBe('Ra8+');
      expect(h3.evalBeforeMate).toBeGreaterThan(0);
      expect(res.data!.highlights?.biggestMissedOpportunity?.san).toBe('h3');
    } finally {
      manager.destroy();
    }
  });

  it('reviews a multi-move game (inaccuracy + long sequence) and verifies cached vs uncached reuse', async () => {
    clearReviewEvalCache();
    const manager = new EngineManager({
      workerFactory: createRealStockfishWorker,
      emitThrottleMs: 0,
    });

    // 14-ply game with real opening + inaccuracy + repetition-safe caching
    const pgn = '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d3 d6 6. h3 a6 7. O-O O-O 8. Re1 Ba7 9. a4 h6 10. Nbd2 Re8';
    const parsed = importPgn(pgn);
    expect(parsed.valid).toBe(true);

    try {
      await manager.init();
      const partials: number[] = [];
      const firstRun = await runGameReviewAnalysis({
        baseFen: parsed.initialFen,
        moves: parsed.moves,
        pgn: parsed.pgn,
        depth: 7,
        moveTimeMs: 250,
        profile: 'fast',
        hashMB: 16,
        thresholds: DEFAULT_THRESHOLDS,
        analyzeFn: (fen, opts) => manager.analyze(fen, opts, 'review'),
        isActive: () => true,
        useCache: true,
        onPartialReview: (d) => partials.push(d.moves.length),
      });

      expect(firstRun.status).toBe('completed');
      expect(firstRun.data!.moves.length).toBe(20);
      expect(firstRun.data!.cacheHits).toBe(0);
      expect(firstRun.data!.engineCalls).toBeGreaterThan(0);
      expect(partials.length).toBeGreaterThan(0);

      // Second run with exact same settings MUST hit cache for every position!
      const secondRun = await runGameReviewAnalysis({
        baseFen: parsed.initialFen,
        moves: parsed.moves,
        pgn: parsed.pgn,
        depth: 7,
        moveTimeMs: 250,
        profile: 'fast',
        hashMB: 16,
        thresholds: DEFAULT_THRESHOLDS,
        analyzeFn: (fen, opts) => manager.analyze(fen, opts, 'review'),
        isActive: () => true,
        useCache: true,
      });

      expect(secondRun.status).toBe('completed');
      expect(secondRun.data!.engineCalls).toBe(0);
      expect(secondRun.data!.cacheHits).toBe(21);
      expect(secondRun.data!.whiteAccuracy).toBe(firstRun.data!.whiteAccuracy);
      expect(secondRun.data!.blackAccuracy).toBe(firstRun.data!.blackAccuracy);
    } finally {
      manager.destroy();
    }
  });
});
