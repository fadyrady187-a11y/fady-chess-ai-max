import { Chess, Move } from 'chess.js';
import { Color, GameResult, PieceType, Square } from '../types/chess';

export const STARTING_FEN =
  'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export interface FenValidationResult {
  valid: boolean;
  error?: string;
  normalizedFen?: string;
}

export interface PgnImportResult {
  valid: boolean;
  error?: string;
  headers: Record<string, string>;
  initialFen: string;
  finalFen: string;
  moves: Move[];
  pgn: string;
  /** Comments keyed by position FEN from chess.js getComments() */
  commentsByFen: Record<string, string>;
  /** Number of inline variations detected in raw PGN text */
  variationCount: number;
}

export function validateFen(fen: string): FenValidationResult {
  const trimmed = fen.trim();
  if (!trimmed) {
    return { valid: false, error: 'FEN string cannot be empty.' };
  }
  try {
    const chess = new Chess();
    chess.load(trimmed);
    return { valid: true, normalizedFen: chess.fen() };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : 'Invalid FEN position.',
    };
  }
}

/**
 * Heuristic check to avoid confusing a raw FEN string with PGN movetext.
 */
export function looksLikeFen(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed || trimmed.includes('[') || trimmed.includes('\n')) return false;
  const parts = trimmed.split(/\s+/);
  if (parts.length < 1 || parts.length > 6) return false;
  const ranks = parts[0].split('/');
  if (ranks.length !== 8) return false;
  return /^[prnbqkPRNBQK1-8/]+$/.test(parts[0]);
}

function emptyPgnResult(error: string): PgnImportResult {
  return {
    valid: false,
    error,
    headers: {},
    initialFen: STARTING_FEN,
    finalFen: STARTING_FEN,
    moves: [],
    pgn: '',
    commentsByFen: {},
    variationCount: 0,
  };
}

/**
 * Normalizes real-world PGN text (UTF-8 BOM, CRLF line endings, non-breaking spaces).
 */
export function normalizePgnText(raw: string): string {
  return raw
    .replace(/^\uFEFF+/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00A0/g, ' ')
    .trim();
}

export function importPgn(pgnText: string): PgnImportResult {
  const cleaned = normalizePgnText(pgnText);
  if (!cleaned) {
    return emptyPgnResult('PGN text cannot be empty.');
  }

  // Explicitly distinguish FEN accidentally pasted into PGN import
  if (looksLikeFen(cleaned)) {
    return emptyPgnResult(
      'This input looks like a FEN position, not a PGN game. Use "Load FEN" instead.'
    );
  }

  try {
    const chess = new Chess();
    chess.loadPgn(cleaned, { strict: false });

    const headers: Record<string, string> = {};
    const rawHeaders = chess.getHeaders();
    for (const [k, v] of Object.entries(rawHeaders)) {
      if (v !== undefined) headers[k] = String(v);
    }

    const initialFen = headers.FEN ? headers.FEN : STARTING_FEN;
    const normalizedFenCheck = validateFen(initialFen);
    if (!normalizedFenCheck.valid || !normalizedFenCheck.normalizedFen) {
      return emptyPgnResult(
        `PGN contains an invalid starting FEN: ${normalizedFenCheck.error || 'Malformed FEN'}`
      );
    }

    const moves = chess.history({ verbose: true });

    // Explicitly verify every parsed move replays legally from initialFen
    const verifier = new Chess(normalizedFenCheck.normalizedFen);
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      try {
        const applied = verifier.move(m.san);
        if (!applied) {
          const moveNo = Math.floor(i / 2) + 1;
          return emptyPgnResult(`Illegal move at move ${moveNo}${i % 2 === 1 ? '...' : '.'} ${m.san}`);
        }
      } catch {
        const moveNo = Math.floor(i / 2) + 1;
        return emptyPgnResult(`Illegal move at move ${moveNo}${i % 2 === 1 ? '...' : '.'} ${m.san}`);
      }
    }

    // Collect comments indexed by FEN via verified chess.js API
    const commentsByFen: Record<string, string> = {};
    for (const entry of chess.getComments()) {
      const text = entry.comment?.trim();
      if (text) {
        commentsByFen[entry.fen] = text;
      }
    }

    // Count variation parentheses outside of {...} brace comments
    const withoutComments = cleaned.replace(/\{[^}]*\}/g, '');
    const variationCount = (withoutComments.match(/\(/g) ?? []).length;

    return {
      valid: true,
      headers,
      initialFen: normalizedFenCheck.normalizedFen,
      finalFen: verifier.fen(),
      moves,
      pgn: chess.pgn({ maxWidth: 80 }),
      commentsByFen,
      variationCount,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Invalid PGN notation.';
    const friendly =
      rawMsg.toLowerCase().includes('invalid move')
        ? `Invalid move syntax in PGN: ${rawMsg}`
        : `Malformed PGN syntax: ${rawMsg}`;
    return emptyPgnResult(friendly);
  }
}

export function buildPgn(
  moves: Move[],
  headers: Record<string, string> = {},
  initialFen: string = STARTING_FEN
): string {
  const chess = new Chess(initialFen);
  if (initialFen !== STARTING_FEN) {
    chess.setHeader('SetUp', '1');
    chess.setHeader('FEN', initialFen);
  }
  for (const m of moves) {
    chess.move(m.san);
  }
  // Apply headers AFTER replaying moves so authoritative Result/Termination always win
  for (const [k, v] of Object.entries(headers)) {
    chess.setHeader(k, v);
  }
  return chess.pgn({ maxWidth: 80 });
}

export function getFenAtPly(
  moves: Array<{ san: string }>,
  ply: number,
  initialFen: string = STARTING_FEN
): string {
  const chess = new Chess(initialFen);
  const clamped = Math.max(0, Math.min(ply, moves.length));
  for (let i = 0; i < clamped; i++) {
    chess.move(moves[i].san);
  }
  return chess.fen();
}

export function uciToMoveObj(uci: string): {
  from: Square;
  to: Square;
  promotion?: PieceType;
} | null {
  if (!uci || uci.length < 4) return null;
  const from = uci.slice(0, 2) as Square;
  const to = uci.slice(2, 4) as Square;
  const promotion =
    uci.length >= 5 ? (uci[4].toLowerCase() as PieceType) : undefined;
  return { from, to, promotion };
}

export function uciLineToSan(fen: string, uciMoves: string[], maxPlies = 10): string[] {
  const out: string[] = [];
  try {
    const chess = new Chess(fen);
    const limit = Math.min(uciMoves.length, maxPlies);
    for (let i = 0; i < limit; i++) {
      const parsed = uciToMoveObj(uciMoves[i]);
      if (!parsed) break;
      const mv = chess.move(parsed);
      if (!mv) break;
      out.push(mv.san);
    }
  } catch {
    return out;
  }
  return out;
}

export function uciToSanSingle(fen: string, uci: string | null): string | null {
  if (!uci) return null;
  const arr = uciLineToSan(fen, [uci], 1);
  return arr[0] ?? null;
}

export function needsPromotion(chess: Chess, from: Square, to: Square): boolean {
  const piece = chess.get(from);
  if (!piece || piece.type !== 'p') return false;
  const rank = to[1];
  const isPromoRank = (piece.color === 'w' && rank === '8') || (piece.color === 'b' && rank === '1');
  if (!isPromoRank) return false;
  const legalMoves = chess.moves({ square: from, verbose: true });
  return legalMoves.some((m) => m.to === to && Boolean(m.promotion));
}

export interface GameStatusInfo {
  isOver: boolean;
  result: GameResult;
  reasonKey:
    | 'ongoing'
    | 'checkmate'
    | 'stalemate'
    | 'drawByRepetition'
    | 'drawByFivefoldRepetition'
    | 'drawBy50Move'
    | 'drawBy75Move'
    | 'drawInsufficient'
    | 'drawByAgreement'
    | 'resignation'
    | 'timeout'
    | 'timeoutInsufficientMaterial';
  winner: Color | null;
  inCheck: boolean;
  checkSquare: Square | null;
  drawKind: 'none' | 'automatic' | 'claimable';
  canClaimThreefold: boolean;
  canClaimFiftyMove: boolean;
  repetitionCount: number;
  halfMoveClock: number;
}

export interface RepetitionDiagnostics {
  fen: string;
  positionKey: string;
  occurrences: number;
  halfMoveClock: number;
  threefoldClaimable: boolean;
  fivefoldAutomatic: boolean;
  isDrawByFiftyMove: boolean;
  isDrawBySeventyFiveMove: boolean;
  isOver: boolean;
  result: GameResult;
  reasonKey: GameStatusInfo['reasonKey'];
}

/**
 * Computes the canonical FIDE Article 9.2 position identity key:
 *   1. Piece placement
 *   2. Side to move
 *   3. Castling availability
 *   4. En passant target square ONLY when a legal en passant capture exists
 *
 * Intentionally excludes halfmove clock and fullmove number.
 */
export function getPositionRepetitionKey(chess: Chess): string {
  const parts = chess.fen().split(' ');
  const placement = parts[0] ?? '';
  const turn = parts[1] ?? 'w';
  const castling = parts[2] ?? '-';
  const rawEp = parts[3] ?? '-';

  let effectiveEp = '-';
  if (rawEp !== '-') {
    // Only include en passant when at least one legal en passant capture is actually available
    const hasLegalEp = chess.moves({ verbose: true }).some((m) => m.flags.includes('e'));
    if (hasLegalEp) {
      effectiveEp = rawEp;
    }
  }

  return `${placement} ${turn} ${castling} ${effectiveEp}`;
}

/**
 * Replays a complete move list from `initialFen` and counts exact occurrences of every
 * canonical position identity (including the starting position before ply 1).
 */
export function computeRepetitionMap(
  initialFen: string,
  moves: Array<{ san: string }>,
  upToPly?: number
): {
  counts: Map<string, number>;
  currentKey: string;
  currentOccurrences: number;
  chess: Chess;
} {
  const chess = new Chess(initialFen);
  const counts = new Map<string, number>();

  const startKey = getPositionRepetitionKey(chess);
  counts.set(startKey, 1);

  const limit =
    upToPly === undefined
      ? moves.length
      : Math.max(0, Math.min(upToPly, moves.length));

  for (let i = 0; i < limit; i++) {
    const mv = chess.move(moves[i].san);
    if (!mv) break;
    const key = getPositionRepetitionKey(chess);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const currentKey = getPositionRepetitionKey(chess);
  const currentOccurrences = counts.get(currentKey) ?? 1;
  return { counts, currentKey, currentOccurrences, chess };
}

/**
 * Evaluates authoritative board status strictly following FIDE rules via chess.js:
 * - Automatic terminations: checkmate, stalemate, insufficient material, 75-move rule, 5-fold repetition.
 * - Claimable draws (ongoing until claimed or auto-claimed by GameController): threefold repetition, 50-move rule.
 *
 * Pass `initialFenOverride` and/or `repetitionCountOverride` when evaluating positions
 * whose history starts from a custom FEN or is tracked incrementally.
 */
export function getGameStatus(
  chess: Chess,
  options?: { initialFenOverride?: string; repetitionCountOverride?: number }
): GameStatusInfo {
  const inCheck = chess.inCheck();
  let checkSquare: Square | null = null;
  if (inCheck) {
    const turn = chess.turn();
    const board = chess.board();
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const cell = board[r][c];
        if (cell && cell.type === 'k' && cell.color === turn) {
          checkSquare = cell.square;
        }
      }
    }
  }

  const parts = chess.fen().split(' ');
  const parsedClock = Number.parseInt(parts[4] ?? '0', 10);
  const halfMoveClock = Number.isFinite(parsedClock) && parsedClock >= 0 ? parsedClock : 0;

  let repetitionCount = 1;
  if (typeof options?.repetitionCountOverride === 'number' && options.repetitionCountOverride >= 1) {
    repetitionCount = options.repetitionCountOverride;
  } else {
    // Always count exact position-key occurrences across full history (never trust FEN alone)
    const headers = chess.getHeaders();
    const initialFen =
      options?.initialFenOverride ?? (headers.FEN ? String(headers.FEN) : STARTING_FEN);
    const history = chess.history({ verbose: true });
    if (history.length > 0) {
      try {
        const targetKey = getPositionRepetitionKey(chess);
        const replay = new Chess(initialFen);
        let exactCount = getPositionRepetitionKey(replay) === targetKey ? 1 : 0;
        for (const mv of history) {
          replay.move(mv.san);
          if (getPositionRepetitionKey(replay) === targetKey) exactCount += 1;
        }
        repetitionCount = Math.max(1, exactCount);
      } catch {
        repetitionCount = chess.isThreefoldRepetition() ? 3 : 1;
      }
    } else if (chess.isThreefoldRepetition()) {
      repetitionCount = 3;
    }
  }

  if (chess.isCheckmate()) {
    const winner: Color = chess.turn() === 'w' ? 'b' : 'w';
    return {
      isOver: true,
      result: winner === 'w' ? '1-0' : '0-1',
      reasonKey: 'checkmate',
      winner,
      inCheck: true,
      checkSquare,
      drawKind: 'none',
      canClaimThreefold: false,
      canClaimFiftyMove: false,
      repetitionCount,
      halfMoveClock,
    };
  }
  if (chess.isStalemate()) {
    return {
      isOver: true,
      result: '1/2-1/2',
      reasonKey: 'stalemate',
      winner: null,
      inCheck: false,
      checkSquare: null,
      drawKind: 'automatic',
      canClaimThreefold: false,
      canClaimFiftyMove: false,
      repetitionCount,
      halfMoveClock,
    };
  }
  if (chess.isInsufficientMaterial()) {
    return {
      isOver: true,
      result: '1/2-1/2',
      reasonKey: 'drawInsufficient',
      winner: null,
      inCheck: false,
      checkSquare: null,
      drawKind: 'automatic',
      canClaimThreefold: false,
      canClaimFiftyMove: false,
      repetitionCount,
      halfMoveClock,
    };
  }
  if (halfMoveClock >= 150) {
    return {
      isOver: true,
      result: '1/2-1/2',
      reasonKey: 'drawBy75Move',
      winner: null,
      inCheck,
      checkSquare,
      drawKind: 'automatic',
      canClaimThreefold: false,
      canClaimFiftyMove: false,
      repetitionCount,
      halfMoveClock,
    };
  }
  if (repetitionCount >= 5) {
    return {
      isOver: true,
      result: '1/2-1/2',
      reasonKey: 'drawByFivefoldRepetition',
      winner: null,
      inCheck,
      checkSquare,
      drawKind: 'automatic',
      canClaimThreefold: false,
      canClaimFiftyMove: false,
      repetitionCount,
      halfMoveClock,
    };
  }

  const canClaimThreefold = repetitionCount >= 3;
  const canClaimFiftyMove = chess.isDrawByFiftyMoves() || halfMoveClock >= 100;

  return {
    isOver: false,
    result: '*',
    reasonKey: 'ongoing',
    winner: null,
    inCheck,
    checkSquare,
    drawKind: canClaimThreefold || canClaimFiftyMove ? 'claimable' : 'none',
    canClaimThreefold,
    canClaimFiftyMove,
    repetitionCount,
    halfMoveClock,
  };
}

/**
 * Computes full repetition diagnostics for any ply by replaying history from `initialFen`.
 * Used by Analysis Studio, Imported PGNs, Game Review, and temporary diagnostic readouts.
 */
export function computeRepetitionDiagnostics(
  initialFen: string,
  moves: Array<{ san: string }>,
  upToPly?: number
): { chess: Chess; status: GameStatusInfo; diagnostics: RepetitionDiagnostics } {
  const { currentKey, currentOccurrences, chess } = computeRepetitionMap(
    initialFen,
    moves,
    upToPly
  );
  const status = getGameStatus(chess, {
    initialFenOverride: initialFen,
    repetitionCountOverride: currentOccurrences,
  });
  return {
    chess,
    status,
    diagnostics: {
      fen: chess.fen(),
      positionKey: currentKey,
      occurrences: currentOccurrences,
      halfMoveClock: status.halfMoveClock,
      threefoldClaimable: currentOccurrences >= 3,
      fivefoldAutomatic: currentOccurrences >= 5,
      isDrawByFiftyMove: status.halfMoveClock >= 100,
      isDrawBySeventyFiveMove: status.halfMoveClock >= 150,
      isOver: status.isOver,
      result: status.result,
      reasonKey: status.reasonKey,
    },
  };
}

const PIECE_VALUES: Record<PieceType, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 0,
};

export interface MaterialSummary {
  whiteCaptured: PieceType[];
  blackCaptured: PieceType[];
  whiteAdvantage: number;
}

export interface ExecutedMoveResult {
  move: Move;
  fen: string;
  uci: string;
  isCapture: boolean;
  isEnPassant: boolean;
  isPromotion: boolean;
  isPromotionCapture: boolean;
  capturedPiece: PieceType | null;
  nextTurn: Color;
  status: GameStatusInfo;
}

/**
 * Authoritative move execution helper backed by chess.js.
 * Atomically validates legality, removes captured/en-passant pieces,
 * handles promotion captures, switches turn, and computes game status.
 */
export function executeMove(
  chess: Chess,
  from: Square,
  to: Square,
  promotion?: PieceType
): ExecutedMoveResult | null {
  try {
    const move = chess.move({ from, to, promotion });
    if (!move) return null;
    const isCapture = Boolean(move.captured);
    const isEnPassant = move.flags.includes('e');
    const isPromotion = Boolean(move.promotion);
    return {
      move,
      fen: chess.fen(),
      uci: `${move.from}${move.to}${move.promotion ?? ''}`,
      isCapture,
      isEnPassant,
      isPromotion,
      isPromotionCapture: isCapture && isPromotion,
      capturedPiece: (move.captured as PieceType | undefined) ?? null,
      nextTurn: chess.turn(),
      status: getGameStatus(chess),
    };
  } catch {
    return null;
  }
}

export function getCapturedMaterial(chess: Chess): MaterialSummary {
  const initialCounts: Record<PieceType, number> = {
    p: 8,
    n: 2,
    b: 2,
    r: 2,
    q: 1,
    k: 1,
  };
  const currentW: Record<PieceType, number> = { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 };
  const currentB: Record<PieceType, number> = { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 };
  let sumW = 0;
  let sumB = 0;

  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell) continue;
      if (cell.color === 'w') {
        currentW[cell.type] += 1;
        sumW += PIECE_VALUES[cell.type];
      } else {
        currentB[cell.type] += 1;
        sumB += PIECE_VALUES[cell.type];
      }
    }
  }

  const whiteCaptured: PieceType[] = [];
  const blackCaptured: PieceType[] = [];
  const order: PieceType[] = ['q', 'r', 'b', 'n', 'p'];

  for (const pt of order) {
    const missingBlack = Math.max(0, initialCounts[pt] - currentB[pt]);
    for (let i = 0; i < missingBlack; i++) whiteCaptured.push(pt);
    const missingWhite = Math.max(0, initialCounts[pt] - currentW[pt]);
    for (let i = 0; i < missingWhite; i++) blackCaptured.push(pt);
  }

  return {
    whiteCaptured,
    blackCaptured,
    whiteAdvantage: sumW - sumB,
  };
}
