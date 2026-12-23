import { Chess, Move } from 'chess.js';
import {
  buildDetailedMoveExplanation,
  classifyMoveWithContext,
  computeClassificationConfidence,
  cpToWinPercent,
  detectMaterialSacrifice,
  summarizeReviewMoves,
} from './classifier';
import {
  getPositionRepetitionKey,
  STARTING_FEN,
  uciToSanSingle,
} from '../chess/rules';
import { matchBookMoveAtPly } from '../openings/openingBook';
import {
  ClassificationThresholds,
  EngineOptions,
  EngineSnapshot,
  GameReviewData,
  ReviewAnalysisStage,
  ReviewMove,
  ReviewProfileConfig,
  ReviewProfileId,
} from '../types/chess';

export const REVIEW_PROFILES: Record<ReviewProfileId, ReviewProfileConfig> = {
  fast: {
    id: 'fast',
    depth: 8,
    moveTimeMs: 450,
    prelimDepth: 8,
    prelimMoveTimeMs: 450,
    multiPV: 2,
  },
  balanced: {
    id: 'balanced',
    depth: 12,
    moveTimeMs: 1000,
    prelimDepth: 7,
    prelimMoveTimeMs: 320,
    multiPV: 2,
  },
  deep: {
    id: 'deep',
    depth: 16,
    moveTimeMs: 2200,
    prelimDepth: 9,
    prelimMoveTimeMs: 500,
    multiPV: 2,
  },
};

export interface PositionEvaluation {
  whiteCp: number;
  whiteMate?: number;
  bestMoveUci: string | null;
  topLineSan: string[];
  depth: number;
  /** Win% gap between PV1 and PV2 from the side-to-move's perspective. */
  secondBestGapWp: number;
}

const MAX_EVAL_CACHE_ENTRIES = 768;
const sharedEvalCache = new Map<string, PositionEvaluation>();

/**
 * Builds a deterministic evaluation cache key.
 * Uses canonical FIDE position identity (placement + turn + castling + legally capturable EP)
 * when halfmove clock < 80 so transpositions reuse cached Stockfish evaluations safely.
 * Near the 50-move rule (>= 80), keeps full FEN to preserve draw-horizon accuracy.
 */
export function buildReviewEvalCacheKey(
  fen: string,
  depth: number,
  hashMB: number,
  multiPV = 2
): string {
  const parts = fen.trim().split(/\s+/);
  const halfMoveClock = Number.parseInt(parts[4] ?? '0', 10) || 0;
  let posKey = fen.trim();
  if (halfMoveClock < 80) {
    try {
      posKey = getPositionRepetitionKey(new Chess(fen));
    } catch {
      posKey = fen.trim();
    }
  }
  return `${posKey}|d${depth}|h${hashMB}|pv${multiPV}`;
}

export function clearReviewEvalCache(): void {
  sharedEvalCache.clear();
}

export function getReviewEvalCacheSize(): number {
  return sharedEvalCache.size;
}

function storeEvalInCache(key: string, evalData: PositionEvaluation): void {
  if (sharedEvalCache.has(key)) {
    sharedEvalCache.delete(key);
  } else if (sharedEvalCache.size >= MAX_EVAL_CACHE_ENTRIES) {
    const oldest = sharedEvalCache.keys().next().value;
    if (oldest !== undefined) sharedEvalCache.delete(oldest);
  }
  sharedEvalCache.set(key, evalData);
}

export interface RunGameReviewOptions {
  baseFen: string;
  moves: Move[];
  pgn: string;
  gameId?: string;
  depth: number;
  moveTimeMs?: number;
  profile?: ReviewProfileId;
  /** When true, runs a fast preliminary pass first (for balanced/deep), then upgrades to target depth. */
  progressive?: boolean;
  multiPV?: number;
  hashMB: number;
  thresholds: ClassificationThresholds;
  analyzeFn: (fen: string, options: Partial<EngineOptions>) => Promise<EngineSnapshot | null>;
  /** Return false if this review run was stopped or superseded by a newer run. */
  isActive: () => boolean;
  /** Disable shared evaluation cache if deterministic uncached testing is desired. */
  useCache?: boolean;
  /** Called after each position finishes with optional real ETA (ms) once >= 2 searches are timed. */
  onProgress?: (
    current: number,
    total: number,
    currentDepth: number,
    etaMs?: number,
    fromCache?: boolean,
    stage?: ReviewAnalysisStage
  ) => void;
  /** Called progressively as moves are analyzed so the UI displays live results immediately. */
  onPartialReview?: (data: GameReviewData, stage: ReviewAnalysisStage) => void;
}

export interface RunGameReviewResult {
  status: 'completed' | 'cancelled';
  data?: GameReviewData;
  completedPositions?: number;
}

function buildReviewedMoves(params: {
  baseFen: string;
  positions: Array<{ fen: string; move?: Move }>;
  moves: Move[];
  evals: Array<PositionEvaluation | undefined>;
  thresholds: ClassificationThresholds;
  stage: ReviewAnalysisStage;
}): ReviewMove[] {
  const { baseFen, positions, moves, evals, thresholds, stage } = params;
  const reviewedMoves: ReviewMove[] = [];
  const sanSoFar: string[] = [];
  const isStandardStart = baseFen === STARTING_FEN;

  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    sanSoFar.push(m.san);
    const before = evals[i];
    const after = evals[i + 1];
    if (!before || !after) break;

    const playedUci = `${m.from}${m.to}${m.promotion || ''}`;
    const isBest = Boolean(before.bestMoveUci && before.bestMoveUci === playedUci);

    const beforeMoverCp = m.color === 'w' ? before.whiteCp : -before.whiteCp;
    const afterMoverCp = m.color === 'w' ? after.whiteCp : -after.whiteCp;
    const cpLoss = Math.max(0, Math.round(beforeMoverCp - afterMoverCp));
    const evalDiffMoverCp = Math.round(afterMoverCp - beforeMoverCp);

    const beforeWin =
      m.color === 'w'
        ? cpToWinPercent(before.whiteCp)
        : 100 - cpToWinPercent(before.whiteCp);
    const afterWin =
      m.color === 'w'
        ? cpToWinPercent(after.whiteCp)
        : 100 - cpToWinPercent(after.whiteCp);
    const winPercentLoss = Math.max(0, Math.round((beforeWin - afterWin) * 10) / 10);

    const sac = detectMaterialSacrifice(positions[i].fen, playedUci);
    const isCheckmateMove = after.whiteMate === 0;
    const bookEntry = isStandardStart ? matchBookMoveAtPly(sanSoFar) : null;

    const classification = classifyMoveWithContext({
      cpLoss,
      winPercentLoss,
      isEngineBestMove: isBest,
      evalBeforeWhiteCp: before.whiteCp,
      evalAfterWhiteCp: after.whiteCp,
      evalBeforeMate: before.whiteMate,
      evalAfterMate: after.whiteMate,
      moverColor: m.color,
      thresholds,
      secondBestGapWp: before.secondBestGapWp,
      isSacrifice: sac.isSacrifice,
      isCheckmateMove,
      isBookMove: Boolean(bookEntry),
    });

    const confidence = computeClassificationConfidence({
      classification,
      depthBefore: before.depth,
      depthAfter: after.depth,
      winPercentLoss,
      analysisStage: stage,
      isCheckmateMove,
      isBookMove: Boolean(bookEntry),
    });

    const bestMoveSan = uciToSanSingle(positions[i].fen, before.bestMoveUci);
    const bestReplySan = uciToSanSingle(positions[i + 1].fen, after.bestMoveUci);
    const detailed = buildDetailedMoveExplanation({
      classification,
      playedSan: m.san,
      playedUci,
      bestSan: bestMoveSan,
      bestUci: before.bestMoveUci,
      fenBefore: positions[i].fen,
      evalBeforeWhiteCp: before.whiteCp,
      evalAfterWhiteCp: after.whiteCp,
      cpLoss,
      evalBeforeMate: before.whiteMate,
      evalAfterMate: after.whiteMate,
      color: m.color,
      secondBestGapWp: before.secondBestGapWp,
      isSacrifice: sac.isSacrifice,
      bookOpeningEco: bookEntry?.eco,
      bookOpeningName: bookEntry?.name,
      bookOpeningNameAr: bookEntry?.nameAr,
      bestReplySan,
    });

    reviewedMoves.push({
      ply: i + 1,
      moveNumber: Math.floor(i / 2) + 1,
      color: m.color,
      san: m.san,
      uci: playedUci,
      fenBefore: positions[i].fen,
      fenAfter: positions[i + 1].fen,
      bestMoveUci: before.bestMoveUci,
      bestMoveSan,
      evalBeforeWhiteCp: before.whiteCp,
      evalBeforeMate: before.whiteMate,
      evalAfterWhiteCp: after.whiteCp,
      evalAfterMate: after.whiteMate,
      cpLoss,
      winPercentLoss,
      classification,
      confidence,
      analysisStage: stage,
      explanation: detailed.en,
      explanationAr: detailed.ar,
      topLineSan: before.topLineSan,
      depth: before.depth,
      depthAfter: after.depth,
      secondBestGapWp: before.secondBestGapWp,
      isSacrifice: sac.isSacrifice,
      materialDelta: sac.materialDelta,
      bestReplySan,
      bestReplyLineSan: after.topLineSan,
      evalDiffMoverCp,
      isBookMove: Boolean(bookEntry),
      bookOpeningEco: bookEntry?.eco,
      bookOpeningName: bookEntry?.name,
      bookOpeningNameAr: bookEntry?.nameAr,
      whatWentWrong: detailed.whatWentWrong,
      whatWentWrongAr: detailed.whatWentWrongAr,
      whyBetter: detailed.whyBetter,
      whyBetterAr: detailed.whyBetterAr,
      opportunityMissed: detailed.opportunityMissed,
      opportunityMissedAr: detailed.opportunityMissedAr,
      opponentReplyText: detailed.opponentReplyText,
      opponentReplyTextAr: detailed.opponentReplyTextAr,
    });
  }

  return reviewedMoves;
}

function computeDepthStats(evals: Array<PositionEvaluation | undefined>): {
  min?: number;
  avg?: number;
  max?: number;
} {
  const depths = evals
    .filter((e): e is PositionEvaluation => Boolean(e && e.depth > 0))
    .map((e) => e.depth);
  if (depths.length === 0) return {};
  const min = Math.min(...depths);
  const max = Math.max(...depths);
  const avg = Math.round((depths.reduce((a, b) => a + b, 0) / depths.length) * 10) / 10;
  return { min, avg, max };
}

function assembleReviewData(params: {
  gameId?: string;
  pgn: string;
  reviewedMoves: ReviewMove[];
  evals: Array<PositionEvaluation | undefined>;
  totalMoves: number;
  targetDepth: number;
  moveTimeMs: number;
  profile: ReviewProfileId;
  stage: ReviewAnalysisStage;
  cacheHits: number;
  engineCalls: number;
}): GameReviewData {
  const {
    gameId,
    pgn,
    reviewedMoves,
    evals,
    totalMoves,
    targetDepth,
    moveTimeMs,
    profile,
    stage,
    cacheHits,
    engineCalls,
  } = params;
  const stats = summarizeReviewMoves(reviewedMoves);
  const depthStats = computeDepthStats(evals);
  return {
    gameId: gameId || undefined,
    pgn,
    moves: reviewedMoves,
    whiteAccuracy: stats.whiteAccuracy,
    blackAccuracy: stats.blackAccuracy,
    depth: targetDepth,
    depthReachedMin: depthStats.min,
    depthReachedAvg: depthStats.avg,
    depthReachedMax: depthStats.max,
    profile,
    moveTimeMs,
    analysisStage: stage,
    analyzedMovesCount: reviewedMoves.length,
    totalMovesCount: totalMoves,
    cacheHits,
    engineCalls,
    completedAt: Date.now(),
    summary: stats.summary,
    highlights: stats.highlights,
  };
}

/**
 * Evaluates a complete game move-by-move with Stockfish (Multi-PV 2) so that:
 * - Every move receives best move, eval before/after, opponent reply, PV continuation,
 *   actual depth reached, and classification confidence.
 * - Supports Fast / Balanced / Deep profiles and optional two-pass progressive refinement.
 * - Canonical position-key LRU cache avoids repeated searches for identical/transposed positions.
 * - Emits live partial reviews as moves complete so the UI updates progressively.
 * - Cancelling via `isActive()` stops cleanly without corrupting state or starting overlaps.
 */
export async function runGameReviewAnalysis(
  opts: RunGameReviewOptions
): Promise<RunGameReviewResult> {
  const {
    baseFen,
    moves,
    pgn,
    gameId,
    depth,
    moveTimeMs,
    profile = 'balanced',
    progressive = false,
    multiPV = 2,
    hashMB,
    thresholds,
    analyzeFn,
    isActive,
    useCache = true,
    onProgress,
    onPartialReview,
  } = opts;

  if (moves.length === 0) {
    throw new Error('Cannot review a game with no moves.');
  }

  const profileCfg = REVIEW_PROFILES[profile] ?? REVIEW_PROFILES.balanced;
  const safeDepth = Math.max(6, Math.min(18, Math.round(depth)));
  const safeTimeMs = moveTimeMs ?? profileCfg.moveTimeMs;
  const safeMultiPV = Math.max(1, Math.min(4, Math.round(multiPV)));

  const chess = new Chess(baseFen);
  const positions: Array<{ fen: string; move?: Move }> = [{ fen: chess.fen() }];
  for (const m of moves) {
    const applied = chess.move(m.san);
    if (!applied) {
      throw new Error(`Illegal move encountered during review: ${m.san}`);
    }
    positions.push({ fen: chess.fen(), move: m });
  }

  // Within-run deduplication avoids analyzing the exact same position twice in a single game
  // (e.g., move repetitions) even if external cache is disabled.
  const runMemo = new Map<string, PositionEvaluation>();
  let cacheHits = 0;
  let engineCalls = 0;

  const evaluatePass = async (params: {
    passDepth: number;
    passTimeMs: number;
    stage: ReviewAnalysisStage;
    existingEvals?: Array<PositionEvaluation | undefined>;
  }): Promise<{ cancelled: boolean; evals: PositionEvaluation[] }> => {
    const { passDepth, passTimeMs, stage, existingEvals } = params;
    const evals: Array<PositionEvaluation | undefined> = existingEvals
      ? [...existingEvals]
      : new Array(positions.length).fill(undefined);

    let uncachedCount = 0;
    let uncachedElapsedMs = 0;

    for (let i = 0; i < positions.length; i++) {
      if (!isActive()) {
        return { cancelled: true, evals: evals.filter(Boolean) as PositionEvaluation[] };
      }

      const fen = positions[i].fen;
      const cacheKey = buildReviewEvalCacheKey(fen, passDepth, hashMB, safeMultiPV);
      const posCheck = new Chess(fen);
      let fromCache = false;

      if (posCheck.isCheckmate()) {
        const winnerIsWhite = posCheck.turn() === 'b';
        evals[i] = {
          whiteCp: winnerIsWhite ? 10000 : -10000,
          whiteMate: 0,
          bestMoveUci: null,
          topLineSan: [],
          depth: 0,
          secondBestGapWp: 0,
        };
      } else if (posCheck.isDraw()) {
        evals[i] = {
          whiteCp: 0,
          bestMoveUci: null,
          topLineSan: [],
          depth: 0,
          secondBestGapWp: 0,
        };
      } else {
        // Reuse existing eval if already at or above target depth for this pass
        const already = evals[i];
        const memoHit = runMemo.get(cacheKey);
        const cacheHit = useCache ? sharedEvalCache.get(cacheKey) : undefined;

        if (already && already.depth >= passDepth) {
          fromCache = true;
          cacheHits += 1;
        } else if (cacheHit) {
          fromCache = true;
          cacheHits += 1;
          evals[i] = cacheHit;
          runMemo.set(cacheKey, cacheHit);
        } else if (memoHit) {
          fromCache = true;
          cacheHits += 1;
          evals[i] = memoHit;
        } else {
          const tStart = Date.now();
          const res = await analyzeFn(fen, {
            depth: passDepth,
            moveTimeMs: passTimeMs,
            multiPV: safeMultiPV,
            hashMB,
            skillLevel: 20,
          });
          engineCalls += 1;
          const elapsed = Math.max(1, Date.now() - tStart);
          if (!isActive() || !res) {
            return { cancelled: true, evals: evals.filter(Boolean) as PositionEvaluation[] };
          }
          if (res.wasStopped) {
            return { cancelled: true, evals: evals.filter(Boolean) as PositionEvaluation[] };
          }
          if (res.state === 'Error') {
            throw new Error(res.error || 'Stockfish engine encountered an error during review.');
          }

          const top = res.lines[0];
          const second = res.lines[1];
          const sideToMove = posCheck.turn();

          let secondBestGapWp = 0;
          if (top && second) {
            const topWin =
              sideToMove === 'w'
                ? cpToWinPercent(top.score.whiteCp)
                : 100 - cpToWinPercent(top.score.whiteCp);
            const secondWin =
              sideToMove === 'w'
                ? cpToWinPercent(second.score.whiteCp)
                : 100 - cpToWinPercent(second.score.whiteCp);
            secondBestGapWp = Math.max(0, Math.round((topWin - secondWin) * 10) / 10);
          }

          const evalEntry: PositionEvaluation = {
            whiteCp: top?.score.whiteCp ?? 0,
            whiteMate: top?.score.whiteMate,
            bestMoveUci: top?.bestMoveUci ?? res.bestMove ?? null,
            topLineSan: top?.sanPv ?? [],
            depth: top?.depth ?? res.depth ?? passDepth,
            secondBestGapWp,
          };
          evals[i] = evalEntry;
          runMemo.set(cacheKey, evalEntry);
          if (useCache) {
            storeEvalInCache(cacheKey, evalEntry);
          }
          uncachedCount += 1;
          uncachedElapsedMs += elapsed;
        }
      }

      if (i > 0) {
        const remaining = Math.max(0, positions.length - (i + 1));
        const etaMs =
          uncachedCount >= 2 && remaining > 0
            ? Math.round((uncachedElapsedMs / uncachedCount) * remaining)
            : undefined;
        onProgress?.(i, moves.length, evals[i]?.depth ?? passDepth, etaMs, fromCache, stage);

        if (onPartialReview) {
          const partialMoves = buildReviewedMoves({
            baseFen,
            positions,
            moves,
            evals,
            thresholds,
            stage: stage === 'completed' && i < moves.length ? 'preliminary' : stage,
          });
          if (partialMoves.length > 0) {
            onPartialReview(
              assembleReviewData({
                gameId,
                pgn,
                reviewedMoves: partialMoves,
                evals,
                totalMoves: moves.length,
                targetDepth: safeDepth,
                moveTimeMs: safeTimeMs,
                profile,
                stage: stage === 'completed' && i < moves.length ? 'preliminary' : stage,
                cacheHits,
                engineCalls,
              }),
              stage === 'completed' && i < moves.length ? 'preliminary' : stage
            );
          }
        }
      }
    }

    return { cancelled: false, evals: evals as PositionEvaluation[] };
  };

  let finalEvals: PositionEvaluation[] = [];
  const shouldRunPrelim = progressive && profileCfg.prelimDepth < safeDepth;

  if (shouldRunPrelim) {
    const prelimResult = await evaluatePass({
      passDepth: profileCfg.prelimDepth,
      passTimeMs: profileCfg.prelimMoveTimeMs,
      stage: 'preliminary',
    });
    if (prelimResult.cancelled || !isActive()) {
      return { status: 'cancelled', completedPositions: prelimResult.evals.length };
    }

    // Refine all positions to the target depth
    const finalResult = await evaluatePass({
      passDepth: safeDepth,
      passTimeMs: safeTimeMs,
      stage: 'completed',
      existingEvals: prelimResult.evals,
    });
    if (finalResult.cancelled || !isActive()) {
      return { status: 'cancelled', completedPositions: finalResult.evals.length };
    }
    finalEvals = finalResult.evals;
  } else {
    const singleResult = await evaluatePass({
      passDepth: safeDepth,
      passTimeMs: safeTimeMs,
      stage: 'completed',
    });
    if (singleResult.cancelled || !isActive()) {
      return { status: 'cancelled', completedPositions: singleResult.evals.length };
    }
    finalEvals = singleResult.evals;
  }

  if (!isActive()) {
    return { status: 'cancelled', completedPositions: positions.length };
  }

  const reviewedMoves = buildReviewedMoves({
    baseFen,
    positions,
    moves,
    evals: finalEvals,
    thresholds,
    stage: 'completed',
  });

  return {
    status: 'completed',
    completedPositions: positions.length,
    data: assembleReviewData({
      gameId,
      pgn,
      reviewedMoves,
      evals: finalEvals,
      totalMoves: moves.length,
      targetDepth: safeDepth,
      moveTimeMs: safeTimeMs,
      profile,
      stage: 'completed',
      cacheHits,
      engineCalls,
    }),
  };
}
