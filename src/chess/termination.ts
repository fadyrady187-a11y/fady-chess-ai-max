import { Chess, Move } from 'chess.js';
import { Color, GameResult, PieceType, Square } from '../types/chess';
import {
  buildPgn,
  executeMove,
  ExecutedMoveResult,
  GameStatusInfo,
  getGameStatus,
  getPositionRepetitionKey,
  RepetitionDiagnostics,
  STARTING_FEN,
} from './rules';

export type TerminationReasonKey = GameStatusInfo['reasonKey'];

export type DrawKind = 'none' | 'automatic' | 'claimable';

export interface GameTermination {
  reasonKey: TerminationReasonKey;
  result: Exclude<GameResult, '*'>;
  winner: Color | null;
  /** Side that resigned or ran out of time, if applicable */
  loser: Color | null;
  /** Whether termination happened automatically by rule vs claim/manual/external */
  kind: 'automatic' | 'claim' | 'agreement' | 'resignation' | 'timeout';
  pgnTermination: string;
  finalFen: string;
  endedAt: number;
}

export type AuthoritativeStatus = GameStatusInfo;

export interface TimeControlPreset {
  id: string;
  label: string;
  baseSeconds: number;
  incrementSeconds: number;
}

export const TIME_CONTROLS: TimeControlPreset[] = [
  { id: 'untimed', label: 'Untimed', baseSeconds: 0, incrementSeconds: 0 },
  { id: '1+0', label: '1+0', baseSeconds: 60, incrementSeconds: 0 },
  { id: '3+0', label: '3+0', baseSeconds: 180, incrementSeconds: 0 },
  { id: '3+2', label: '3+2', baseSeconds: 180, incrementSeconds: 2 },
  { id: '5+0', label: '5+0', baseSeconds: 300, incrementSeconds: 0 },
  { id: '10+0', label: '10+0', baseSeconds: 600, incrementSeconds: 0 },
];

export function isAutomaticDrawReason(key: TerminationReasonKey): boolean {
  return (
    key === 'stalemate' ||
    key === 'drawInsufficient' ||
    key === 'drawByFivefoldRepetition' ||
    key === 'drawBy75Move'
  );
}

export function isClaimableDrawReason(key: TerminationReasonKey): boolean {
  return key === 'drawByRepetition' || key === 'drawBy50Move';
}

/**
 * Extracts the half-move clock directly from chess.js FEN (field index 4).
 */
export function getHalfMoveClock(chess: Chess): number {
  const parts = chess.fen().split(' ');
  const parsed = Number.parseInt(parts[4] ?? '0', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

/**
 * Evaluates authoritative board status strictly following FIDE rules using
 * verified chess.js APIs (delegated to the single implementation in rules.ts).
 */
export function evaluatePositionStatus(
  chess: Chess,
  options?: { initialFenOverride?: string; repetitionCountOverride?: number }
): AuthoritativeStatus {
  return getGameStatus(chess, options);
}

interface SideMaterial {
  p: number;
  n: number;
  b: number;
  r: number;
  q: number;
  bishopColors: Set<'light' | 'dark'>;
}

function inspectSideMaterial(chess: Chess, side: Color): SideMaterial {
  const mat: SideMaterial = {
    p: 0,
    n: 0,
    b: 0,
    r: 0,
    q: 0,
    bishopColors: new Set(),
  };

  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell || cell.color !== side || cell.type === 'k') continue;
      mat[cell.type] += 1;
      if (cell.type === 'b') {
        const sqColor = chess.squareColor(cell.square);
        if (sqColor) mat.bishopColors.add(sqColor);
      }
    }
  }
  return mat;
}

/**
 * Determines whether `side` can theoretically deliver checkmate through ANY
 * sequence of legal moves against the opponent (FIDE Article 6.9 / timeout rules).
 */
export function canSideCheckmate(chess: Chess, side: Color): boolean {
  const opponent: Color = side === 'w' ? 'b' : 'w';
  const own = inspectSideMaterial(chess, side);
  const opp = inspectSideMaterial(chess, opponent);

  // Pawns, rooks, or queens can always checkmate (pawns can promote)
  if (own.p > 0 || own.r > 0 || own.q > 0) return true;

  // Two or more bishops on opposite colors, bishop + knight, or two+ knights can mate
  if (own.bishopColors.size >= 2) return true;
  if (own.b >= 1 && own.n >= 1) return true;
  if (own.n >= 2) return true;

  // Only king left: cannot checkmate under any legal sequence
  if (own.b === 0 && own.n === 0) return false;

  // Single bishop (or same-color bishops only): can helpmate if opponent has
  // a knight, pawn, rook, queen, or bishop of the opposite square color.
  if (own.b >= 1 && own.n === 0) {
    if (opp.p > 0 || opp.n > 0 || opp.r > 0 || opp.q > 0) return true;
    for (const oppColor of opp.bishopColors) {
      if (!own.bishopColors.has(oppColor)) return true;
    }
    return false;
  }

  // Single knight: can helpmate if opponent has any non-king piece to block escape squares
  if (own.n === 1 && own.b === 0) {
    return opp.p + opp.n + opp.b + opp.r + opp.q > 0;
  }

  return false;
}

export function resolveTimeoutTermination(
  chess: Chess,
  flaggedSide: Color
): GameTermination {
  const winnerCandidate: Color = flaggedSide === 'w' ? 'b' : 'w';
  const canMate = canSideCheckmate(chess, winnerCandidate);

  if (canMate) {
    const sideLabel = flaggedSide === 'w' ? 'White' : 'Black';
    return {
      reasonKey: 'timeout',
      result: winnerCandidate === 'w' ? '1-0' : '0-1',
      winner: winnerCandidate,
      loser: flaggedSide,
      kind: 'timeout',
      pgnTermination: `${sideLabel} ran out of time`,
      finalFen: chess.fen(),
      endedAt: Date.now(),
    };
  }

  const sideLabel = flaggedSide === 'w' ? 'White' : 'Black';
  return {
    reasonKey: 'timeoutInsufficientMaterial',
    result: '1/2-1/2',
    winner: null,
    loser: flaggedSide,
    kind: 'timeout',
    pgnTermination: `${sideLabel} ran out of time vs insufficient material`,
    finalFen: chess.fen(),
    endedAt: Date.now(),
  };
}

function buildAutomaticTermination(
  chess: Chess,
  status: AuthoritativeStatus
): GameTermination | null {
  if (!status.isOver || status.result === '*') return null;

  const pgnMap: Record<string, string> = {
    checkmate: status.winner === 'w' ? 'White won by checkmate' : 'Black won by checkmate',
    stalemate: 'Draw by stalemate',
    drawInsufficient: 'Draw by insufficient material',
    drawByFivefoldRepetition: 'Draw by fivefold repetition',
    drawBy75Move: 'Draw by 75-move rule',
  };

  return {
    reasonKey: status.reasonKey,
    result: status.result,
    winner: status.winner,
    loser: status.winner ? (status.winner === 'w' ? 'b' : 'w') : null,
    kind: 'automatic',
    pgnTermination: pgnMap[status.reasonKey] ?? status.reasonKey,
    finalFen: chess.fen(),
    endedAt: Date.now(),
  };
}

export type GameEndedListener = (termination: GameTermination, sessionId: number) => void;

export interface GameControllerOptions {
  /**
   * Automatically claim valid threefold repetition and 50-move rule draws
   * after every legal move so games never continue repeating indefinitely.
   * Defaults to `true`. Set `false` to require explicit manual claims.
   */
  autoClaimDraws?: boolean;
}

/**
 * Single authoritative chess game controller backed by chess.js.
 *
 * Guarantees:
 *   - One source of truth for board state, moves, and termination.
 *   - Rejects all moves and undo operations once the game has ended.
 *   - Fires termination notifications strictly once per game session.
 *   - Increments `sessionId` on `reset()` so stale async engine responses are rejected.
 *   - Preserves final position, move history, and PGN `[Result]` / `[Termination]` headers.
 */
export class GameController {
  private chess: Chess;
  private initialFen: string;
  private termination: GameTermination | null = null;
  private sessionId = 1;
  private notifiedSessionId = 0;
  private autoClaimDraws: boolean;
  private listeners = new Set<GameEndedListener>();
  private repetitionCounts = new Map<string, number>();
  private positionKeyHistory: string[] = [];

  constructor(initialFen: string = STARTING_FEN, options: GameControllerOptions = {}) {
    this.initialFen = initialFen;
    this.autoClaimDraws = options.autoClaimDraws ?? true;
    this.chess = new Chess(initialFen);
    this.initRepetitionTracking();
    this.syncIfAutomaticOver(false);
  }

  private initRepetitionTracking(): void {
    this.repetitionCounts.clear();
    this.positionKeyHistory = [];
    const startKey = getPositionRepetitionKey(this.chess);
    this.positionKeyHistory.push(startKey);
    this.repetitionCounts.set(startKey, 1);
  }

  private getCurrentPositionKey(): string {
    return (
      this.positionKeyHistory[this.positionKeyHistory.length - 1] ??
      getPositionRepetitionKey(this.chess)
    );
  }

  private getCurrentRepetitionCount(): number {
    const key = this.getCurrentPositionKey();
    return this.repetitionCounts.get(key) ?? 1;
  }

  private syncIfAutomaticOver(afterMove: boolean): void {
    if (this.termination) return;
    const status = evaluatePositionStatus(this.chess, {
      initialFenOverride: this.initialFen,
      repetitionCountOverride: this.getCurrentRepetitionCount(),
    });
    const autoTerm = buildAutomaticTermination(this.chess, status);
    if (autoTerm) {
      this.lockTermination(autoTerm);
      return;
    }
    if (afterMove && this.autoClaimDraws) {
      if (status.canClaimThreefold) {
        this.lockTermination({
          reasonKey: 'drawByRepetition',
          result: '1/2-1/2',
          winner: null,
          loser: null,
          kind: 'automatic',
          pgnTermination: 'Draw by threefold repetition',
          finalFen: this.chess.fen(),
          endedAt: Date.now(),
        });
      } else if (status.canClaimFiftyMove) {
        this.lockTermination({
          reasonKey: 'drawBy50Move',
          result: '1/2-1/2',
          winner: null,
          loser: null,
          kind: 'automatic',
          pgnTermination: 'Draw by 50-move rule',
          finalFen: this.chess.fen(),
          endedAt: Date.now(),
        });
      }
    }
  }

  private lockTermination(term: GameTermination): boolean {
    if (this.termination) return false;
    this.termination = term;
    if (this.notifiedSessionId !== this.sessionId) {
      this.notifiedSessionId = this.sessionId;
      for (const listener of this.listeners) {
        listener(term, this.sessionId);
      }
    }
    return true;
  }

  subscribeGameEnded(listener: GameEndedListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getChess(): Chess {
    return this.chess;
  }

  getInitialFen(): string {
    return this.initialFen;
  }

  getFen(): string {
    return this.chess.fen();
  }

  getTurn(): Color {
    return this.chess.turn();
  }

  getMoves(): Move[] {
    return this.chess.history({ verbose: true });
  }

  getSessionId(): number {
    return this.sessionId;
  }

  isSessionActive(sessionId: number): boolean {
    return sessionId === this.sessionId && this.termination === null;
  }

  isGameOver(): boolean {
    return this.termination !== null;
  }

  getTermination(): GameTermination | null {
    return this.termination;
  }

  getResult(): GameResult {
    return this.termination ? this.termination.result : '*';
  }

  getStatus(): AuthoritativeStatus {
    const boardStatus = evaluatePositionStatus(this.chess, {
      initialFenOverride: this.initialFen,
      repetitionCountOverride: this.getCurrentRepetitionCount(),
    });
    if (this.termination) {
      return {
        ...boardStatus,
        isOver: true,
        result: this.termination.result,
        reasonKey: this.termination.reasonKey,
        winner: this.termination.winner,
        drawKind: isAutomaticDrawReason(this.termination.reasonKey)
          ? 'automatic'
          : isClaimableDrawReason(this.termination.reasonKey)
          ? 'claimable'
          : 'none',
        canClaimThreefold: false,
        canClaimFiftyMove: false,
      };
    }
    return boardStatus;
  }

  getRepetitionDiagnostics(): RepetitionDiagnostics {
    const positionKey = this.getCurrentPositionKey();
    const occurrences = this.getCurrentRepetitionCount();
    const status = this.getStatus();
    return {
      fen: this.chess.fen(),
      positionKey,
      occurrences,
      halfMoveClock: status.halfMoveClock,
      threefoldClaimable: occurrences >= 3,
      fivefoldAutomatic: occurrences >= 5,
      isDrawByFiftyMove: status.halfMoveClock >= 100,
      isDrawBySeventyFiveMove: status.halfMoveClock >= 150,
      isOver: status.isOver,
      result: status.result,
      reasonKey: status.reasonKey,
    };
  }

  /**
   * Executes a legal move if the game is still active.
   * Returns `null` if the game is already over or the move is illegal.
   */
  move(from: Square, to: Square, promotion?: PieceType): ExecutedMoveResult | null {
    if (this.termination !== null) return null;
    const res = executeMove(this.chess, from, to, promotion);
    if (!res) return null;
    const key = getPositionRepetitionKey(this.chess);
    this.positionKeyHistory.push(key);
    this.repetitionCounts.set(key, (this.repetitionCounts.get(key) ?? 0) + 1);
    this.syncIfAutomaticOver(true);
    return {
      ...res,
      status: this.getStatus(),
    };
  }

  /**
   * Claims a draw by threefold repetition per FIDE Article 9.2.
   * Returns `true` only if the game is ongoing and repetition count >= 3.
   */
  claimThreefoldDraw(): boolean {
    if (this.termination !== null) return false;
    const status = evaluatePositionStatus(this.chess, {
      initialFenOverride: this.initialFen,
      repetitionCountOverride: this.getCurrentRepetitionCount(),
    });
    if (!status.canClaimThreefold) return false;
    return this.lockTermination({
      reasonKey: 'drawByRepetition',
      result: '1/2-1/2',
      winner: null,
      loser: null,
      kind: 'claim',
      pgnTermination: 'Draw by threefold repetition',
      finalFen: this.chess.fen(),
      endedAt: Date.now(),
    });
  }

  /**
   * Claims a draw by the fifty-move rule per FIDE Article 9.3.
   * Returns `true` only if the game is ongoing and half-move clock >= 100.
   */
  claimFiftyMoveDraw(): boolean {
    if (this.termination !== null) return false;
    const status = evaluatePositionStatus(this.chess, {
      initialFenOverride: this.initialFen,
      repetitionCountOverride: this.getCurrentRepetitionCount(),
    });
    if (!status.canClaimFiftyMove) return false;
    return this.lockTermination({
      reasonKey: 'drawBy50Move',
      result: '1/2-1/2',
      winner: null,
      loser: null,
      kind: 'claim',
      pgnTermination: 'Draw by 50-move rule',
      finalFen: this.chess.fen(),
      endedAt: Date.now(),
    });
  }

  /**
   * Ends the game as a draw by mutual agreement.
   */
  agreeDraw(): boolean {
    if (this.termination !== null) return false;
    return this.lockTermination({
      reasonKey: 'drawByAgreement',
      result: '1/2-1/2',
      winner: null,
      loser: null,
      kind: 'agreement',
      pgnTermination: 'Draw by agreement',
      finalFen: this.chess.fen(),
      endedAt: Date.now(),
    });
  }

  /**
   * Ends the game by resignation of `side`.
   */
  resign(side: Color): boolean {
    if (this.termination !== null) return false;
    const winner: Color = side === 'w' ? 'b' : 'w';
    const sideLabel = side === 'w' ? 'White' : 'Black';
    return this.lockTermination({
      reasonKey: 'resignation',
      result: winner === 'w' ? '1-0' : '0-1',
      winner,
      loser: side,
      kind: 'resignation',
      pgnTermination: `${sideLabel} resigned`,
      finalFen: this.chess.fen(),
      endedAt: Date.now(),
    });
  }

  /**
   * Ends the game when `flaggedSide`'s clock expires.
   * Checks opponent mating material per FIDE Article 6.9.
   */
  flagTimeout(flaggedSide: Color): boolean {
    if (this.termination !== null) return false;
    const term = resolveTimeoutTermination(this.chess, flaggedSide);
    return this.lockTermination(term);
  }

  /**
   * Undoes moves while the game is still active. Rejected once terminated so
   * finished games preserve their authoritative final state.
   */
  undo(plies = 1): boolean {
    if (this.termination !== null) return false;
    let undone = false;
    for (let i = 0; i < plies; i++) {
      if (this.chess.undo()) {
        undone = true;
        if (this.positionKeyHistory.length > 1) {
          const popped = this.positionKeyHistory.pop()!;
          const nextCount = (this.repetitionCounts.get(popped) ?? 1) - 1;
          if (nextCount <= 0) this.repetitionCounts.delete(popped);
          else this.repetitionCounts.set(popped, nextCount);
        }
      } else {
        break;
      }
    }
    return undone;
  }

  /**
   * Exports authoritative PGN including up-to-date `[Result]` and `[Termination]` headers.
   */
  getPgn(extraHeaders: Record<string, string> = {}): string {
    const result = this.getResult();
    const headers: Record<string, string> = {
      ...extraHeaders,
      Result: result,
    };
    if (this.termination) {
      headers.Termination = this.termination.pgnTermination;
    }
    return buildPgn(this.getMoves(), headers, this.initialFen);
  }

  /**
   * Cleanly initializes a brand new game session, clearing termination state,
   * resetting repetition history, and invalidating any prior async session tokens.
   */
  reset(initialFen: string = STARTING_FEN): void {
    this.sessionId += 1;
    this.initialFen = initialFen;
    this.chess = new Chess(initialFen);
    this.termination = null;
    this.initRepetitionTracking();
    this.syncIfAutomaticOver(false);
  }

  /**
   * Restores an in-progress (or finished) game from an initial FEN and SAN move list,
   * rebuilding exact position repetition history without firing premature termination events.
   */
  restoreFromMoves(initialFen: string, movesSan: string[]): boolean {
    try {
      const tempChess = new Chess(initialFen || STARTING_FEN);
      const nextHistory: string[] = [getPositionRepetitionKey(tempChess)];
      const nextCounts = new Map<string, number>([[nextHistory[0], 1]]);

      for (const san of movesSan) {
        const mv = tempChess.move(san);
        if (!mv) return false;
        const key = getPositionRepetitionKey(tempChess);
        nextHistory.push(key);
        nextCounts.set(key, (nextCounts.get(key) ?? 0) + 1);
      }

      this.sessionId += 1;
      this.initialFen = initialFen || STARTING_FEN;
      this.chess = tempChess;
      this.termination = null;
      this.positionKeyHistory = nextHistory;
      this.repetitionCounts = nextCounts;
      this.notifiedSessionId = this.sessionId;
      this.syncIfAutomaticOver(false);
      return true;
    } catch {
      return false;
    }
  }
}
