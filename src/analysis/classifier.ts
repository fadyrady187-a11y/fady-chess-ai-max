import { Chess } from 'chess.js';
import {
  ClassificationConfidence,
  ClassificationThresholds,
  Color,
  EngineScore,
  MoveClassification,
  PieceType,
  ReviewAnalysisStage,
  ReviewMove,
  Square,
} from '../types/chess';

const PIECE_VALUES: Record<PieceType, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 0,
};

/**
 * Convert centipawns (White perspective) into win probability [0..100]
 * using the standard logistic win-expectancy curve.
 */
export function cpToWinPercent(whiteCp: number): number {
  const clamped = Math.max(-2000, Math.min(2000, whiteCp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
}

/**
 * Convert a mate score (positive = White mates, negative = Black mates)
 * into a large centipawn proxy for loss/graph comparisons.
 */
export function mateToWhiteCp(mate: number): number {
  if (mate > 0) {
    return Math.max(1500, 10000 - mate * 50);
  }
  return Math.min(-1500, -10000 - mate * 50);
}

/**
 * Compute normalized White-perspective score from a UCI score token.
 */
export function normalizeScore(
  type: 'cp' | 'mate',
  value: number,
  sideToMove: Color
): EngineScore {
  const sign = sideToMove === 'w' ? 1 : -1;
  if (type === 'mate') {
    const whiteMate = value * sign;
    return {
      type: 'mate',
      value,
      whiteMate,
      whiteCp: value === 0 ? (sideToMove === 'w' ? -10000 : 10000) : mateToWhiteCp(whiteMate),
    };
  }
  return {
    type: 'cp',
    value,
    whiteCp: value * sign,
  };
}

/**
 * Compute single-move accuracy percentage [0..100] from win-percent loss.
 * Documented formula independent of Chess.com / Lichess proprietary models.
 */
export function winLossToMoveAccuracy(winPercentLoss: number): number {
  const loss = Math.max(0, winPercentLoss);
  const acc = 103.1668 * Math.exp(-0.04354 * loss) - 3.1669;
  return Math.max(0, Math.min(100, acc));
}

/**
 * Legacy centipawn-loss-only classifier preserved for backward compatibility
 * and simple threshold-only comparisons.
 */
export function classifyByCpLoss(
  cpLoss: number,
  isEngineBestMove: boolean,
  thresholds: ClassificationThresholds
): MoveClassification {
  if (isEngineBestMove || cpLoss <= thresholds.bestMaxLoss) {
    return 'best';
  }
  if (cpLoss <= thresholds.excellentMaxLoss) {
    return 'excellent';
  }
  if (cpLoss <= thresholds.goodMaxLoss) {
    return 'good';
  }
  if (cpLoss <= thresholds.inaccuracyMaxLoss) {
    return 'inaccuracy';
  }
  if (cpLoss <= thresholds.mistakeMaxLoss) {
    return 'mistake';
  }
  return 'blunder';
}

function getSideMaterialTotal(chess: Chess, color: Color): number {
  let total = 0;
  for (const row of chess.board()) {
    for (const cell of row) {
      if (cell && cell.color === color) {
        total += PIECE_VALUES[cell.type];
      }
    }
  }
  return total;
}

export interface SacrificeDetection {
  isSacrifice: boolean;
  /** Change in mover material minus opponent material after the move (negative if sacrificing/hanging). */
  materialDelta: number;
  sacrificedPiece: PieceType | null;
}

/**
 * Detects whether a legal move genuinely sacrifices a piece (non-pawn, value >= 3)
 * onto a square attacked by an opponent piece such that capturing it wins material
 * for the opponent (either undefended or attacked by a lower-value piece), and
 * the move didn't simply capture equal or greater material first.
 *
 * Purely deterministic chess.js geometry — zero randomness.
 */
export function detectMaterialSacrifice(
  fenBefore: string,
  uciMove: string
): SacrificeDetection {
  try {
    if (!uciMove || uciMove.length < 4) {
      return { isSacrifice: false, materialDelta: 0, sacrificedPiece: null };
    }
    const chess = new Chess(fenBefore);
    const mover = chess.turn();
    const opp: Color = mover === 'w' ? 'b' : 'w';
    const beforeDiff = getSideMaterialTotal(chess, mover) - getSideMaterialTotal(chess, opp);

    const from = uciMove.slice(0, 2) as Square;
    const to = uciMove.slice(2, 4) as Square;
    const promotion = uciMove.length >= 5 ? (uciMove[4].toLowerCase() as PieceType) : undefined;

    const mv = chess.move({ from, to, promotion });
    if (!mv) {
      return { isSacrifice: false, materialDelta: 0, sacrificedPiece: null };
    }

    const afterDiff = getSideMaterialTotal(chess, mover) - getSideMaterialTotal(chess, opp);
    const materialDelta = afterDiff - beforeDiff;

    // A genuine piece sacrifice involves offering a minor piece, rook, or queen
    // (or leaving a valuable piece en prise when playing a winning tactical blow)
    const movedValue = PIECE_VALUES[mv.piece as PieceType] ?? 0;
    const capturedValue = mv.captured ? (PIECE_VALUES[mv.captured as PieceType] ?? 0) : 0;

    if (movedValue >= 3 && capturedValue < movedValue) {
      // Check opponent legal replies that capture on the destination square
      const oppReplies = chess.moves({ verbose: true });
      const capturesOnTarget = oppReplies.filter((r) => r.to === to && r.captured);
      if (capturesOnTarget.length > 0) {
        const minAttackerValue = Math.min(
          ...capturesOnTarget.map((r) => PIECE_VALUES[r.piece as PieceType] ?? 9)
        );
        const isDefended = chess.isAttacked(to, mover);
        if (!isDefended || minAttackerValue < movedValue) {
          return {
            isSacrifice: true,
            materialDelta,
            sacrificedPiece: mv.piece as PieceType,
          };
        }
      }
    }

    // Check for passive/deflected piece sacrifice (e.g., offering another undefended piece
    // with value >= 3 while moving a different piece) — only if mover didn't already win >= 3
    if (capturedValue < 3 && !chess.isCheckmate()) {
      const oppCaptures = chess
        .moves({ verbose: true })
        .filter((r) => r.captured && r.to !== to);
      for (const cap of oppCaptures) {
        const targetVal = PIECE_VALUES[cap.captured as PieceType] ?? 0;
        const attackerVal = PIECE_VALUES[cap.piece as PieceType] ?? 9;
        if (targetVal >= 3 && targetVal - capturedValue >= 2) {
          const defended = chess.isAttacked(cap.to as Square, mover);
          if (!defended || attackerVal < targetVal) {
            // Confirm it wasn't just already safely exchanged in a losing position
            return {
              isSacrifice: true,
              materialDelta,
              sacrificedPiece: cap.captured as PieceType,
            };
          }
        }
      }
    }

    return { isSacrifice: false, materialDelta, sacrificedPiece: null };
  } catch {
    return { isSacrifice: false, materialDelta: 0, sacrificedPiece: null };
  }
}

export interface MoveClassificationContext {
  cpLoss: number;
  winPercentLoss: number;
  isEngineBestMove: boolean;
  evalBeforeWhiteCp: number;
  evalAfterWhiteCp: number;
  evalBeforeMate?: number;
  evalAfterMate?: number;
  moverColor: Color;
  thresholds: ClassificationThresholds;
  /** Win% gap between the top engine line and the 2nd-best engine line (from Multi-PV 2). */
  secondBestGapWp?: number;
  /** True when `detectMaterialSacrifice` confirmed a real piece sacrifice. */
  isSacrifice?: boolean;
  /** True when the move delivers immediate checkmate. */
  isCheckmateMove?: boolean;
  /** True strictly when the move matches a verified line in the bundled ECO opening book. */
  isBookMove?: boolean;
}

/**
 * Position- and evaluation-aware 10-tier move classifier:
 * Brilliant (!!), Great (!), Best, Excellent, Good, Book, Inaccuracy (?!),
 * Mistake (?), Blunder (??), Missed Win.
 *
 * Uses win-probability loss, mate transitions, verified opening book prefixes,
 * material sacrifice verification, and Stockfish Multi-PV 2 uniqueness gap.
 * Zero randomness — every classification is strictly reproducible.
 */
export function classifyMoveWithContext(ctx: MoveClassificationContext): MoveClassification {
  const {
    cpLoss,
    winPercentLoss,
    isEngineBestMove,
    evalBeforeWhiteCp,
    evalAfterWhiteCp,
    evalBeforeMate,
    evalAfterMate,
    moverColor,
    thresholds,
    secondBestGapWp = 0,
    isSacrifice = false,
    isCheckmateMove = false,
    isBookMove = false,
  } = ctx;

  const sign = moverColor === 'w' ? 1 : -1;
  const beforeWin =
    moverColor === 'w' ? cpToWinPercent(evalBeforeWhiteCp) : 100 - cpToWinPercent(evalBeforeWhiteCp);
  const afterWin =
    moverColor === 'w' ? cpToWinPercent(evalAfterWhiteCp) : 100 - cpToWinPercent(evalAfterWhiteCp);
  const beforeMoverCp = evalBeforeWhiteCp * sign;

  const moverHadMate =
    evalBeforeMate !== undefined && evalBeforeMate !== 0 && evalBeforeMate * sign > 0;
  const moverHasMate =
    isCheckmateMove ||
    (evalAfterMate !== undefined && evalAfterMate * sign > 0);
  const oppHadMate =
    evalBeforeMate !== undefined && evalBeforeMate !== 0 && evalBeforeMate * sign < 0;
  const oppHasMate =
    evalAfterMate !== undefined && evalAfterMate * sign < 0;

  // 1. Allowing a brand-new forced mate sequence when it wasn't forced before
  if (!oppHadMate && oppHasMate && !isEngineBestMove) {
    return beforeWin < 5 ? 'mistake' : 'blunder';
  }

  // 2. Book move: verified opening prefix from OPENING_BOOK that doesn't blunder mate/win
  if (isBookMove && winPercentLoss <= 10 && !oppHasMate) {
    return 'book';
  }

  // 3. Missing a forced mate or clearly winning position -> Missed Win
  if (moverHadMate && !moverHasMate && !isEngineBestMove) {
    if (afterWin < 82) return 'missedWin';
    return 'inaccuracy';
  }
  const hadClearWin = beforeWin >= 78 || beforeMoverCp >= 280;
  if (
    hadClearWin &&
    !isEngineBestMove &&
    !moverHasMate &&
    !oppHasMate &&
    winPercentLoss >= 18 &&
    afterWin <= 66
  ) {
    return 'missedWin';
  }

  const nearBest =
    isEngineBestMove ||
    (cpLoss <= thresholds.bestMaxLoss && winPercentLoss <= 1.5);

  // 4. Brilliant (!!): genuine material sacrifice that matches Stockfish's best move
  //    in a winning or saving position where the move is tactically critical.
  //    Never awarded just for being Stockfish's first choice.
  if (
    nearBest &&
    isSacrifice &&
    (afterWin >= 55 || moverHasMate) &&
    (secondBestGapWp >= 8 || moverHasMate || (beforeWin < 45 && afterWin >= 50))
  ) {
    return 'brilliant';
  }

  // 5. Great (!): unique/critical move that clearly outperforms the 2nd-best engine move
  //    (saving a draw/win or finding a unique tactical blow, not trivially up +10).
  const isUniqueCriticalMove =
    secondBestGapWp >= 12 &&
    afterWin >= 42 &&
    (beforeWin - secondBestGapWp < 85 || moverHasMate);
  const isMajorTurnaround = beforeWin < 42 && afterWin >= 55 && secondBestGapWp >= 10;

  if (nearBest && (isUniqueCriticalMove || isMajorTurnaround)) {
    return 'great';
  }

  // 6. Best
  if (nearBest || winPercentLoss <= 1.0) {
    return 'best';
  }

  // 7. Position-aware tiers blending win-probability loss & configured CP-loss thresholds
  const isExtremePosition = beforeWin >= 95 || beforeWin <= 5;

  if (
    winPercentLoss <= 2.8 ||
    (cpLoss <= thresholds.excellentMaxLoss && winPercentLoss <= 4.5)
  ) {
    return 'excellent';
  }

  if (
    winPercentLoss <= 6.2 ||
    (cpLoss <= thresholds.goodMaxLoss && winPercentLoss <= 8.5)
  ) {
    return 'good';
  }

  if (
    winPercentLoss <= 11.5 ||
    (cpLoss <= thresholds.inaccuracyMaxLoss && !isExtremePosition) ||
    (isExtremePosition && winPercentLoss <= 15)
  ) {
    return 'inaccuracy';
  }

  if (
    winPercentLoss <= 20.0 ||
    (cpLoss <= thresholds.mistakeMaxLoss && !isExtremePosition)
  ) {
    return 'mistake';
  }

  return 'blunder';
}

/**
 * Estimates honest classification confidence based on:
 * - analysis stage (preliminary passes are never rated 'high'),
 * - actual Stockfish search depth reached,
 * - proximity of win-percent loss to category cutoffs.
 */
export function computeClassificationConfidence(params: {
  classification: MoveClassification;
  depthBefore: number;
  depthAfter: number;
  winPercentLoss: number;
  analysisStage?: ReviewAnalysisStage;
  isCheckmateMove?: boolean;
  isBookMove?: boolean;
}): ClassificationConfidence {
  const {
    classification,
    depthBefore,
    depthAfter,
    winPercentLoss,
    analysisStage = 'completed',
    isCheckmateMove = false,
    isBookMove = false,
  } = params;

  if (isCheckmateMove || (isBookMove && classification === 'book')) {
    return 'high';
  }

  const effectiveDepth = Math.min(depthBefore || 0, depthAfter || depthBefore || 0);
  const cutoffs = [1.0, 2.8, 6.2, 11.5, 20.0];
  const minCutoffDist = Math.min(...cutoffs.map((c) => Math.abs(winPercentLoss - c)));
  const isBorderline =
    classification !== 'best' &&
    classification !== 'brilliant' &&
    classification !== 'great' &&
    minCutoffDist <= 1.2;

  if (analysisStage === 'preliminary') {
    if (effectiveDepth >= 8 && !isBorderline) return 'medium';
    return 'low';
  }

  if (effectiveDepth >= 13 && !isBorderline) {
    return 'high';
  }
  if (effectiveDepth >= 9) {
    return isBorderline ? 'low' : 'medium';
  }
  return 'low';
}

export function formatEvalLabel(whiteCp: number, whiteMate?: number): string {
  if (whiteMate === 0) {
    return whiteCp >= 0 ? '1-0' : '0-1';
  }
  if (whiteMate !== undefined) {
    return whiteMate > 0 ? `#${whiteMate}` : `-#${Math.abs(whiteMate)}`;
  }
  const pawns = whiteCp / 100;
  const sign = pawns > 0 ? '+' : '';
  return `${sign}${pawns.toFixed(2)}`;
}

const CENTER_SQUARES = new Set<string>(['d4', 'e4', 'd5', 'e5']);
const WHITE_HOME_MINORS = new Set<string>(['b1', 'g1', 'c1', 'f1']);
const BLACK_HOME_MINORS = new Set<string>(['b8', 'g8', 'c8', 'f8']);

const PIECE_NAME_EN: Record<PieceType, string> = {
  p: 'pawn',
  n: 'knight',
  b: 'bishop',
  r: 'rook',
  q: 'queen',
  k: 'king',
};

const PIECE_NAME_AR: Record<PieceType, string> = {
  p: 'البيدق',
  n: 'الحصان',
  b: 'الفيل',
  r: 'الرخ',
  q: 'الوزير',
  k: 'الملك',
};

interface MoveFactualReasons {
  whyEn: string[];
  whyAr: string[];
  wrongEn: string[];
  wrongAr: string[];
}

/**
 * Extracts ONLY verifiable chess facts directly from chess.js geometry.
 * Never fabricates positional or tactical claims.
 */
function inspectMoveFacts(
  fenBefore: string,
  playedUci: string,
  bestUci: string | null,
  bestReplySan?: string | null
): MoveFactualReasons {
  const res: MoveFactualReasons = { whyEn: [], whyAr: [], wrongEn: [], wrongAr: [] };
  try {
    // 1. Check verifiable qualities of the recommended best move
    if (bestUci && bestUci.length >= 4 && bestUci !== playedUci) {
      const cBest = new Chess(fenBefore);
      const from = bestUci.slice(0, 2) as Square;
      const to = bestUci.slice(2, 4) as Square;
      const promo = bestUci.length >= 5 ? (bestUci[4].toLowerCase() as PieceType) : undefined;
      const mover = cBest.turn();
      const mv = cBest.move({ from, to, promotion: promo });
      if (mv) {
        if (mv.flags.includes('k') || mv.flags.includes('q')) {
          res.whyEn.push('gets the king to safety and activates the rook');
          res.whyAr.push('يؤمّن سلامة الملك وينشّط الرخ');
        }
        if (mv.promotion) {
          res.whyEn.push(`promotes the pawn to a ${PIECE_NAME_EN[mv.promotion as PieceType]}`);
          res.whyAr.push(`يرقّي البيدق إلى ${PIECE_NAME_AR[mv.promotion as PieceType]}`);
        }
        if (cBest.isCheckmate()) {
          res.whyEn.push('delivers immediate checkmate');
          res.whyAr.push('ينفّذ كش مات فورياً');
        } else if (cBest.inCheck()) {
          res.whyEn.push('gives check and seizes the initiative');
          res.whyAr.push('يعطي كش ويكسب المبادرة');
        }
        if (mv.captured) {
          res.whyEn.push(
            `captures the opponent's ${PIECE_NAME_EN[mv.captured as PieceType]} on ${to}`
          );
          res.whyAr.push(`يأسر ${PIECE_NAME_AR[mv.captured as PieceType]} على مربع ${to}`);
        }
        const homeSet = mover === 'w' ? WHITE_HOME_MINORS : BLACK_HOME_MINORS;
        if ((mv.piece === 'n' || mv.piece === 'b') && homeSet.has(from)) {
          res.whyEn.push(`develops the ${PIECE_NAME_EN[mv.piece as PieceType]} to ${to}`);
          res.whyAr.push(`يطوّر ${PIECE_NAME_AR[mv.piece as PieceType]} إلى مربع ${to}`);
        }
        if (CENTER_SQUARES.has(to) && !mv.captured) {
          res.whyEn.push(`controls the central square ${to}`);
          res.whyAr.push(`يسيطر على المربع المركزي ${to}`);
        }
      }
    }

    // 2. Check verifiable issues caused by the played move
    if (playedUci && playedUci.length >= 4) {
      const cPlayed = new Chess(fenBefore);
      const from = playedUci.slice(0, 2) as Square;
      const to = playedUci.slice(2, 4) as Square;
      const promo = playedUci.length >= 5 ? (playedUci[4].toLowerCase() as PieceType) : undefined;
      const mover = cPlayed.turn();
      const opp: Color = mover === 'w' ? 'b' : 'w';
      const mv = cPlayed.move({ from, to, promotion: promo });
      if (mv) {
        const movedVal = PIECE_VALUES[mv.piece as PieceType] ?? 0;
        if (movedVal >= 3 && !cPlayed.isCheckmate()) {
          const attackedByOpp = cPlayed.isAttacked(to, opp);
          const defendedByMe = cPlayed.isAttacked(to, mover);
          if (attackedByOpp && !defendedByMe) {
            res.wrongEn.push(
              `leaves the ${PIECE_NAME_EN[mv.piece as PieceType]} undefended on ${to}`
            );
            res.wrongAr.push(`يترك ${PIECE_NAME_AR[mv.piece as PieceType]} بلا حماية على ${to}`);
          } else if (attackedByOpp && defendedByMe) {
            const oppCaptures = cPlayed
              .moves({ verbose: true })
              .filter((r) => r.to === to && r.captured);
            if (oppCaptures.length > 0) {
              const minAtt = Math.min(
                ...oppCaptures.map((r) => PIECE_VALUES[r.piece as PieceType] ?? 9)
              );
              if (minAtt < movedVal) {
                res.wrongEn.push(
                  `places the ${PIECE_NAME_EN[mv.piece as PieceType]} where a lower-value piece attacks it`
                );
                res.wrongAr.push(`يضع ${PIECE_NAME_AR[mv.piece as PieceType]} تحت تهديد قطعة أقل قيمة`);
              }
            }
          }
        }
        // Check if opponent's engine reply directly captures one of our pieces or gives check
        if (bestReplySan) {
          const cAfter = new Chess(cPlayed.fen());
          try {
            const replyMv = cAfter.move(bestReplySan);
            if (replyMv) {
              if (cAfter.isCheckmate()) {
                res.wrongEn.push(`allows checkmate via ${replyMv.san}`);
                res.wrongAr.push(`يسمح بكش مات عبر ${replyMv.san}`);
              } else if (replyMv.captured && (PIECE_VALUES[replyMv.captured as PieceType] ?? 0) >= 3) {
                res.wrongEn.push(
                  `allows ${replyMv.san} winning the ${PIECE_NAME_EN[replyMv.captured as PieceType]} on ${replyMv.to}`
                );
                res.wrongAr.push(
                  `يسمح بالنقلة ${replyMv.san} وأسر ${PIECE_NAME_AR[replyMv.captured as PieceType]} على ${replyMv.to}`
                );
              } else if (cAfter.inCheck()) {
                res.wrongEn.push(`allows a strong check with ${replyMv.san}`);
                res.wrongAr.push(`يسمح بكش قوي عبر ${replyMv.san}`);
              }
            }
          } catch {
            // Ignore reply parse error
          }
        }
      }
    }
  } catch {
    return res;
  }
  return res;
}

export interface DetailedMoveExplanation {
  en: string;
  ar: string;
  whatWentWrong?: string;
  whatWentWrongAr?: string;
  whyBetter?: string;
  whyBetterAr?: string;
  opportunityMissed?: string;
  opportunityMissedAr?: string;
  opponentReplyText?: string;
  opponentReplyTextAr?: string;
}

export interface DetailedExplanationParams {
  classification: MoveClassification;
  playedSan: string;
  playedUci: string;
  bestSan: string | null;
  bestUci: string | null;
  fenBefore: string;
  evalBeforeWhiteCp: number;
  evalAfterWhiteCp: number;
  cpLoss: number;
  evalBeforeMate?: number;
  evalAfterMate?: number;
  color: Color;
  secondBestGapWp?: number;
  isSacrifice?: boolean;
  bookOpeningName?: string;
  bookOpeningNameAr?: string;
  bookOpeningEco?: string;
  bestReplySan?: string | null;
}

/**
 * Generates structured, strictly factual EN/AR explanations using real Stockfish
 * evaluations and chess.js geometry — never inventing unfounded statements.
 */
export function buildDetailedMoveExplanation(
  params: DetailedExplanationParams
): DetailedMoveExplanation {
  const {
    classification,
    playedSan,
    playedUci,
    bestSan,
    bestUci,
    fenBefore,
    evalBeforeWhiteCp,
    evalAfterWhiteCp,
    cpLoss,
    evalBeforeMate,
    evalAfterMate,
    color,
    secondBestGapWp,
    isSacrifice,
    bookOpeningName,
    bookOpeningNameAr,
    bookOpeningEco,
    bestReplySan,
  } = params;

  const pawnsLost = (Math.max(0, cpLoss) / 100).toFixed(2);
  const bestLabel = bestSan && bestSan !== playedSan ? bestSan : null;
  const evalIfBestLabel = formatEvalLabel(evalBeforeWhiteCp, evalBeforeMate);
  const evalAfterLabel = formatEvalLabel(evalAfterWhiteCp, evalAfterMate);
  const gapStr =
    secondBestGapWp && secondBestGapWp >= 8
      ? Math.round(secondBestGapWp).toString()
      : null;

  const facts = inspectMoveFacts(fenBefore, playedUci, bestUci, bestReplySan);

  const opponentReplyText = bestReplySan
    ? `Opponent's best reply: ${bestReplySan}.`
    : undefined;
  const opponentReplyTextAr = bestReplySan
    ? `أفضل رد للخصم: ${bestReplySan}.`
    : undefined;

  if (classification === 'book') {
    const label = bookOpeningEco && bookOpeningName ? `${bookOpeningEco} ${bookOpeningName}` : 'opening theory';
    const labelAr =
      bookOpeningEco && bookOpeningNameAr ? `${bookOpeningEco} ${bookOpeningNameAr}` : 'افتتاحية معروفة';
    return {
      en: `${playedSan} is a recognized book move in ${label}.`,
      ar: `النقلة ${playedSan} نقلة افتتاحية معروفة ضمن ${labelAr}.`,
    };
  }

  // Forced mate missed
  if (
    evalBeforeMate !== undefined &&
    evalBeforeMate !== 0 &&
    evalAfterMate === undefined
  ) {
    const hadMate = (color === 'w' && evalBeforeMate > 0) || (color === 'b' && evalBeforeMate < 0);
    if (hadMate && bestLabel) {
      return {
        en: `You played ${playedSan}, missing a forced checkmate (${evalIfBestLabel}). Better move: ${bestLabel} (eval after played: ${evalAfterLabel}).`,
        ar: `لعبت ${playedSan} وأضعت كش مات إجبارياً (${evalIfBestLabel}). البديل الأفضل: ${bestLabel} (التقييم بعد النقلة: ${evalAfterLabel}).`,
        whatWentWrong: `Allowed the opponent to escape a forced checkmate sequence.`,
        whatWentWrongAr: `سمحت للخصم بالنجاة من تسلسل كش مات إجباري.`,
        whyBetter: `${bestLabel} maintains the forced mating attack (${evalIfBestLabel}).`,
        whyBetterAr: `${bestLabel} تحافظ على هجوم المات الإجباري (${evalIfBestLabel}).`,
        opportunityMissed: `Forced checkmate (${evalIfBestLabel}) starting with ${bestLabel}.`,
        opportunityMissedAr: `كش مات إجباري (${evalIfBestLabel}) يبدأ بالنقلة ${bestLabel}.`,
        opponentReplyText,
        opponentReplyTextAr,
      };
    }
  }

  // Forced mate allowed
  if (
    evalAfterMate !== undefined &&
    evalAfterMate !== 0 &&
    (evalBeforeMate === undefined || evalBeforeMate === 0)
  ) {
    const allowedMate = (color === 'w' && evalAfterMate < 0) || (color === 'b' && evalAfterMate > 0);
    if (allowedMate && bestLabel) {
      return {
        en: `You played ${playedSan}, allowing a forced checkmate (${evalAfterLabel}). Better move: ${bestLabel} (${evalIfBestLabel}).`,
        ar: `لعبت ${playedSan} وسمحت بكش مات إجباري (${evalAfterLabel}). البديل الأفضل: ${bestLabel} (${evalIfBestLabel}).`,
        whatWentWrong: `Walked into a forced checkmate sequence (${evalAfterLabel}).`,
        whatWentWrongAr: `أوقعت نفسك في تسلسل كش مات إجباري (${evalAfterLabel}).`,
        whyBetter: `${bestLabel} avoided immediate checkmate (${evalIfBestLabel}).`,
        whyBetterAr: `${bestLabel} كانت تتفادى المات الفوري (${evalIfBestLabel}).`,
        opponentReplyText,
        opponentReplyTextAr,
      };
    }
  }

  switch (classification) {
    case 'brilliant':
      return {
        en: isSacrifice
          ? `Brilliant piece sacrifice! ${playedSan} is Stockfish's top choice and maintains a decisive tactical edge (${evalAfterLabel}).`
          : `Brilliant tactical move! ${playedSan} finds a critical idea (${evalAfterLabel}).`,
        ar: isSacrifice
          ? `تضحية مدهشة! النقلة ${playedSan} هي الخيار الأول لستوكفيش وتحقق أفضلية تكتيكية حاسمة (${evalAfterLabel}).`
          : `نقلة تكتيكية مدهشة! النقلة ${playedSan} تجد فكرة حاسمة (${evalAfterLabel}).`,
      };
    case 'great':
      return {
        en: gapStr
          ? `Great find! ${playedSan} was the critical move (about ${gapStr}% better win expectancy than the next alternative).`
          : `Great find! ${playedSan} was the key move preserving the position.`,
        ar: gapStr
          ? `نقلة رائعة! ${playedSan} كانت النقلة الحاسمة (أفضل بنحو ${gapStr}% في احتمالية الفوز من البديل التالي).`
          : `نقلة رائعة! ${playedSan} كانت النقلة الأهم للحفاظ على الموقف.`,
      };
    case 'best':
      return {
        en: `${playedSan} matches Stockfish's strongest recommendation (${evalAfterLabel}).`,
        ar: `النقلة ${playedSan} تطابق أقوى ترشيح لمحرك ستوكفيش (${evalAfterLabel}).`,
      };
    case 'excellent':
      return {
        en: bestLabel
          ? `Strong move with negligible evaluation change (-${pawnsLost}). Engine slightly preferred ${bestLabel} (${evalIfBestLabel} vs ${evalAfterLabel}).`
          : `Strong move with negligible evaluation change (-${pawnsLost}).`,
        ar: bestLabel
          ? `نقلة ممتازة بتغير طفيف جداً في التقييم (-${pawnsLost}). فضّل المحرك ${bestLabel} بفارق بسيط (${evalIfBestLabel} مقابل ${evalAfterLabel}).`
          : `نقلة ممتازة بتغير طفيف جداً في التقييم (-${pawnsLost}).`,
      };
    case 'good':
      return {
        en: bestLabel
          ? `Solid move maintaining a reasonable position. ${bestLabel} was slightly stronger (${evalIfBestLabel} instead of ${evalAfterLabel}).`
          : `Solid move maintaining a reasonable position (-${pawnsLost}).`,
        ar: bestLabel
          ? `نقلة جيدة تحافظ على وضع متماسك. النقلة ${bestLabel} كانت أقوى قليلاً (${evalIfBestLabel} بدلاً من ${evalAfterLabel}).`
          : `نقلة جيدة تحافظ على وضع متماسك (-${pawnsLost}).`,
      };
    case 'inaccuracy':
    case 'mistake':
    case 'blunder':
    case 'missedWin': {
      const labelEn =
        classification === 'missedWin'
          ? 'a missed winning opportunity'
          : classification === 'blunder'
          ? 'a blunder'
          : classification === 'mistake'
          ? 'a mistake'
          : 'an inaccuracy';
      const labelAr =
        classification === 'missedWin'
          ? 'فرصة فوز ضائعة'
          : classification === 'blunder'
          ? 'خطأ فادحاً'
          : classification === 'mistake'
          ? 'خطأً'
          : 'نقلة غير دقيقة';

      const summaryEn = bestLabel
        ? `You played ${playedSan}, which was ${labelEn}. Better move: ${bestLabel}. If you had played ${bestLabel}, Stockfish evaluates the position at ${evalIfBestLabel} instead of ${evalAfterLabel}.`
        : `You played ${playedSan}, which was ${labelEn} (-${pawnsLost}).`;
      const summaryAr = bestLabel
        ? `لعبت ${playedSan}، وكانت ${labelAr}. البديل الأفضل: ${bestLabel}. لو لعبت ${bestLabel} لقيّم ستوكفيش الموقف عند ${evalIfBestLabel} بدلاً من ${evalAfterLabel}.`
        : `لعبت ${playedSan}، وكانت ${labelAr} (-${pawnsLost}).`;

      const whatWentWrong =
        facts.wrongEn.length > 0
          ? `${playedSan} ${facts.wrongEn.join(' and ')}.`
          : `Dropped ${pawnsLost} pawns of evaluation (${evalIfBestLabel} → ${evalAfterLabel}).`;
      const whatWentWrongAr =
        facts.wrongAr.length > 0
          ? `النقلة ${playedSan} ${facts.wrongAr.join(' و')}.`
          : `فقدان ${pawnsLost} بيدق من التقييم (${evalIfBestLabel} ← ${evalAfterLabel}).`;

      const whyBetter =
        bestLabel && facts.whyEn.length > 0
          ? `${bestLabel} ${facts.whyEn.join(', ')}.`
          : bestLabel
          ? `The engine variation favors ${bestLabel} (${evalIfBestLabel} vs ${evalAfterLabel}); see the continuation line below for details.`
          : undefined;
      const whyBetterAr =
        bestLabel && facts.whyAr.length > 0
          ? `النقلة ${bestLabel} ${facts.whyAr.join('، ')}.`
          : bestLabel
          ? `تفضّل تفريعة المحرك النقلة ${bestLabel} (${evalIfBestLabel} مقابل ${evalAfterLabel})؛ راجع خط الاستمرار أدناه.`
          : undefined;

      const opportunityMissed =
        classification === 'missedWin' && bestLabel
          ? `A winning advantage (${evalIfBestLabel}) was available with ${bestLabel}.`
          : bestLabel && gapStr
          ? `${bestLabel} was strongly preferred (+${gapStr}% win expectancy over the next line).`
          : undefined;
      const opportunityMissedAr =
        classification === 'missedWin' && bestLabel
          ? `كانت هناك فرصة فوز واضحة (${evalIfBestLabel}) عبر النقلة ${bestLabel}.`
          : bestLabel && gapStr
          ? `النقلة ${bestLabel} كانت تتفوق بوضوح (+${gapStr}% في احتمالية الفوز عن البديل التالي).`
          : undefined;

      return {
        en: summaryEn,
        ar: summaryAr,
        whatWentWrong,
        whatWentWrongAr,
        whyBetter,
        whyBetterAr,
        opportunityMissed,
        opportunityMissedAr,
        opponentReplyText,
        opponentReplyTextAr,
      };
    }
  }
}

/**
 * Backward-compatible simple explanation helper.
 */
export function buildMoveExplanation(
  classification: MoveClassification,
  playedSan: string,
  bestSan: string | null,
  cpLoss: number,
  evalBeforeMate?: number,
  evalAfterMate?: number,
  color?: Color,
  secondBestGapWp?: number,
  isSacrifice?: boolean
): { en: string; ar: string } {
  const det = buildDetailedMoveExplanation({
    classification,
    playedSan,
    playedUci: '',
    bestSan,
    bestUci: null,
    fenBefore: '',
    evalBeforeWhiteCp: 0,
    evalAfterWhiteCp: -Math.max(0, cpLoss),
    cpLoss,
    evalBeforeMate,
    evalAfterMate,
    color: color ?? 'w',
    secondBestGapWp,
    isSacrifice,
  });
  return { en: det.en, ar: det.ar };
}

export function summarizeReviewMoves(moves: ReviewMove[]): {
  whiteAccuracy: number;
  blackAccuracy: number;
  summary: {
    w: Record<MoveClassification, number>;
    b: Record<MoveClassification, number>;
  };
  highlights: {
    bestMoveOfGame?: {
      ply: number;
      moveNumber: number;
      color: Color;
      san: string;
      classification: MoveClassification;
      evalLabel: string;
    };
    biggestMistake?: {
      ply: number;
      moveNumber: number;
      color: Color;
      san: string;
      classification: MoveClassification;
      cpLoss: number;
      winPercentLoss: number;
      bestMoveSan: string | null;
    };
    biggestMissedOpportunity?: {
      ply: number;
      moveNumber: number;
      color: Color;
      san: string;
      bestMoveSan: string | null;
      evalBeforeLabel: string;
      evalAfterLabel: string;
      winPercentLoss: number;
    };
    bestTacticalOpportunity?: {
      ply: number;
      moveNumber: number;
      color: Color;
      san: string;
      bestMoveSan: string;
      gapWp: number;
      found: boolean;
    };
    openingEco?: string;
    openingName?: string;
    openingNameAr?: string;
    overallSummaryEn: string;
    overallSummaryAr: string;
  };
} {
  const emptyCounts = (): Record<MoveClassification, number> => ({
    brilliant: 0,
    great: 0,
    best: 0,
    excellent: 0,
    good: 0,
    book: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
    missedWin: 0,
  });

  const wCounts = emptyCounts();
  const bCounts = emptyCounts();
  let wAccSum = 0;
  let wMoves = 0;
  let bAccSum = 0;
  let bMoves = 0;
  let wAllAccSum = 0;
  let wAllMoves = 0;
  let bAllAccSum = 0;
  let bAllMoves = 0;

  let bestRank = -1;
  let bestMoveOfGame: ReviewMove | null = null;
  let biggestMistake: ReviewMove | null = null;
  let biggestMissedOpportunity: ReviewMove | null = null;
  let bestTacticalOpportunity: ReviewMove | null = null;
  let lastBook: ReviewMove | null = null;

  const BEST_CLASS_RANK: Partial<Record<MoveClassification, number>> = {
    brilliant: 4,
    great: 3,
    best: 2,
    excellent: 1,
  };

  for (const m of moves) {
    const acc = winLossToMoveAccuracy(m.winPercentLoss);
    if (m.color === 'w') {
      wCounts[m.classification] += 1;
      wAllAccSum += acc;
      wAllMoves += 1;
      if (m.classification !== 'book') {
        wAccSum += acc;
        wMoves += 1;
      }
    } else {
      bCounts[m.classification] += 1;
      bAllAccSum += acc;
      bAllMoves += 1;
      if (m.classification !== 'book') {
        bAccSum += acc;
        bMoves += 1;
      }
    }

    if (m.isBookMove && m.bookOpeningEco) {
      lastBook = m;
    }

    const rank = BEST_CLASS_RANK[m.classification] ?? 0;
    if (rank > 0) {
      const score = rank * 100 + (m.secondBestGapWp ?? 0);
      if (score > bestRank) {
        bestRank = score;
        bestMoveOfGame = m;
      }
    }

    if (
      m.classification === 'blunder' ||
      m.classification === 'missedWin' ||
      m.classification === 'mistake' ||
      m.classification === 'inaccuracy'
    ) {
      if (
        !biggestMistake ||
        m.winPercentLoss > biggestMistake.winPercentLoss ||
        (m.winPercentLoss === biggestMistake.winPercentLoss && m.cpLoss > biggestMistake.cpLoss)
      ) {
        biggestMistake = m;
      }
    }

    if (
      m.classification === 'missedWin' &&
      (!biggestMissedOpportunity || m.winPercentLoss > biggestMissedOpportunity.winPercentLoss)
    ) {
      biggestMissedOpportunity = m;
    }

    if (
      m.bestMoveSan &&
      (m.secondBestGapWp ?? 0) >= 8 &&
      (!bestTacticalOpportunity || (m.secondBestGapWp ?? 0) > (bestTacticalOpportunity.secondBestGapWp ?? 0))
    ) {
      bestTacticalOpportunity = m;
    }
  }

  const whiteAccuracy =
    wMoves > 0
      ? Math.round((wAccSum / wMoves) * 10) / 10
      : wAllMoves > 0
      ? Math.round((wAllAccSum / wAllMoves) * 10) / 10
      : 0;
  const blackAccuracy =
    bMoves > 0
      ? Math.round((bAccSum / bMoves) * 10) / 10
      : bAllMoves > 0
      ? Math.round((bAllAccSum / bAllMoves) * 10) / 10
      : 0;

  const totalSeriousW = wCounts.blunder + wCounts.missedWin + wCounts.mistake;
  const totalSeriousB = bCounts.blunder + bCounts.missedWin + bCounts.mistake;

  const overallSummaryEn = `White played at ${whiteAccuracy.toFixed(1)}% accuracy (${totalSeriousW} major error${totalSeriousW === 1 ? '' : 's'}) and Black played at ${blackAccuracy.toFixed(1)}% accuracy (${totalSeriousB} major error${totalSeriousB === 1 ? '' : 's'}).`;
  const overallSummaryAr = `لعب الأبيض بدقة ${whiteAccuracy.toFixed(1)}% (${totalSeriousW} خطأ مؤثر) ولعب الأسود بدقة ${blackAccuracy.toFixed(1)}% (${totalSeriousB} خطأ مؤثر).`;

  return {
    whiteAccuracy,
    blackAccuracy,
    summary: { w: wCounts, b: bCounts },
    highlights: {
      bestMoveOfGame: bestMoveOfGame
        ? {
            ply: bestMoveOfGame.ply,
            moveNumber: bestMoveOfGame.moveNumber,
            color: bestMoveOfGame.color,
            san: bestMoveOfGame.san,
            classification: bestMoveOfGame.classification,
            evalLabel: formatEvalLabel(
              bestMoveOfGame.evalAfterWhiteCp,
              bestMoveOfGame.evalAfterMate
            ),
          }
        : undefined,
      biggestMistake: biggestMistake
        ? {
            ply: biggestMistake.ply,
            moveNumber: biggestMistake.moveNumber,
            color: biggestMistake.color,
            san: biggestMistake.san,
            classification: biggestMistake.classification,
            cpLoss: biggestMistake.cpLoss,
            winPercentLoss: biggestMistake.winPercentLoss,
            bestMoveSan: biggestMistake.bestMoveSan,
          }
        : undefined,
      biggestMissedOpportunity: biggestMissedOpportunity
        ? {
            ply: biggestMissedOpportunity.ply,
            moveNumber: biggestMissedOpportunity.moveNumber,
            color: biggestMissedOpportunity.color,
            san: biggestMissedOpportunity.san,
            bestMoveSan: biggestMissedOpportunity.bestMoveSan,
            evalBeforeLabel: formatEvalLabel(
              biggestMissedOpportunity.evalBeforeWhiteCp,
              biggestMissedOpportunity.evalBeforeMate
            ),
            evalAfterLabel: formatEvalLabel(
              biggestMissedOpportunity.evalAfterWhiteCp,
              biggestMissedOpportunity.evalAfterMate
            ),
            winPercentLoss: biggestMissedOpportunity.winPercentLoss,
          }
        : undefined,
      bestTacticalOpportunity:
        bestTacticalOpportunity && bestTacticalOpportunity.bestMoveSan
          ? {
              ply: bestTacticalOpportunity.ply,
              moveNumber: bestTacticalOpportunity.moveNumber,
              color: bestTacticalOpportunity.color,
              san: bestTacticalOpportunity.san,
              bestMoveSan: bestTacticalOpportunity.bestMoveSan,
              gapWp: bestTacticalOpportunity.secondBestGapWp ?? 0,
              found:
                bestTacticalOpportunity.san === bestTacticalOpportunity.bestMoveSan ||
                bestTacticalOpportunity.classification === 'brilliant' ||
                bestTacticalOpportunity.classification === 'great' ||
                bestTacticalOpportunity.classification === 'best',
            }
          : undefined,
      openingEco: lastBook?.bookOpeningEco,
      openingName: lastBook?.bookOpeningName,
      openingNameAr: lastBook?.bookOpeningNameAr,
      overallSummaryEn,
      overallSummaryAr,
    },
  };
}
