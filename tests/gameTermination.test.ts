import { describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';
import { STARTING_FEN } from '../src/chess/rules';
import {
  canSideCheckmate,
  GameController,
  resolveTimeoutTermination,
} from '../src/chess/termination';

/** Helper that verifies resetting to a brand new game works cleanly after any termination. */
function assertCanStartNewGame(ctrl: GameController): void {
  const prevSession = ctrl.getSessionId();
  expect(ctrl.isGameOver()).toBe(true);
  expect(ctrl.isSessionActive(prevSession)).toBe(false);

  // Additional moves and undo must be rejected after game ends
  expect(ctrl.move('e2', 'e4')).toBeNull();
  expect(ctrl.undo()).toBe(false);

  ctrl.reset(STARTING_FEN);
  expect(ctrl.getSessionId()).toBe(prevSession + 1);
  expect(ctrl.isSessionActive(prevSession)).toBe(false);
  expect(ctrl.isSessionActive(ctrl.getSessionId())).toBe(true);
  expect(ctrl.isGameOver()).toBe(false);
  expect(ctrl.getResult()).toBe('*');
  expect(ctrl.getMoves().length).toBe(0);
  expect(ctrl.getFen()).toBe(STARTING_FEN);
  expect(ctrl.getPgn()).toContain('[Result "*"]');

  // First move in new game succeeds cleanly
  expect(ctrl.move('e2', 'e4')).not.toBeNull();
  expect(ctrl.getMoves().length).toBe(1);
}

describe('Complete FIDE Game Termination System', () => {
  it('detects White checkmating Black (Scholar’s Mate), emits once, saves PGN 1-0, and starts a new game', () => {
    const ctrl = new GameController();
    const ended = vi.fn();
    ctrl.subscribeGameEnded(ended);

    ctrl.move('e2', 'e4');
    ctrl.move('e7', 'e5');
    ctrl.move('f1', 'c4');
    ctrl.move('b8', 'c6');
    ctrl.move('d1', 'h5');
    ctrl.move('g8', 'f6');
    const mateMove = ctrl.move('h5', 'f7');

    expect(mateMove).not.toBeNull();
    expect(mateMove!.status.reasonKey).toBe('checkmate');
    expect(ctrl.isGameOver()).toBe(true);
    expect(ctrl.getResult()).toBe('1-0');

    const term = ctrl.getTermination();
    expect(term?.reasonKey).toBe('checkmate');
    expect(term?.winner).toBe('w');
    expect(term?.loser).toBe('b');
    expect(term?.kind).toBe('automatic');

    // Duplicate notification prevention
    expect(ended).toHaveBeenCalledTimes(1);
    expect(ctrl.resign('w')).toBe(false);
    expect(ctrl.agreeDraw()).toBe(false);
    expect(ctrl.flagTimeout('b')).toBe(false);
    expect(ended).toHaveBeenCalledTimes(1);

    const pgn = ctrl.getPgn();
    expect(pgn).toContain('[Result "1-0"]');
    expect(pgn).toContain('[Termination "White won by checkmate"]');
    expect(pgn.trim().endsWith('1-0')).toBe(true);

    // Final position preserved even after rejected move attempt
    const finalFen = ctrl.getFen();
    expect(ctrl.move('e8', 'f7')).toBeNull();
    expect(ctrl.getFen()).toBe(finalFen);

    assertCanStartNewGame(ctrl);
  });

  it('detects Black checkmating White (Fool’s Mate), emits once, saves PGN 0-1, and starts a new game', () => {
    const ctrl = new GameController();
    const ended = vi.fn();
    ctrl.subscribeGameEnded(ended);

    ctrl.move('f2', 'f3');
    ctrl.move('e7', 'e5');
    ctrl.move('g2', 'g4');
    const mateMove = ctrl.move('d8', 'h4');

    expect(mateMove).not.toBeNull();
    expect(ctrl.isGameOver()).toBe(true);
    expect(ctrl.getResult()).toBe('0-1');
    expect(ctrl.getTermination()?.winner).toBe('b');
    expect(ctrl.getTermination()?.reasonKey).toBe('checkmate');
    expect(ended).toHaveBeenCalledTimes(1);

    const pgn = ctrl.getPgn();
    expect(pgn).toContain('[Result "0-1"]');
    expect(pgn).toContain('[Termination "Black won by checkmate"]');
    expect(pgn.trim().endsWith('0-1')).toBe(true);

    assertCanStartNewGame(ctrl);
  });

  it('detects automatic stalemate draw (1/2-1/2) and starts a new game', () => {
    // 1 move away from stalemate: Qc6 stalls Black king on a8
    const ctrl = new GameController('k7/8/1Q6/8/8/8/8/7K w - - 0 1');
    // Actually move Qb6 -> c7? No, Kc8? Use standard stalemate setup: Ka8, Qb6, Kb6? Wait: Kf7/Qg6 -> Qg7 is mate, Qc6/Kh8/Kf6.
    // Verified: Black king h8, White king g6, White queen f6 -> Qg7#? No, Qg6? Let's put Black king h8, White king g6, White queen e7 -> Qf8#? Wait: g6+f7 stalemate after Qf7? No, f7 is protected by g6 -> Kh8 stalemate? Wait: after move Qd7 -> f7 is free. Use 7k/5Q2/5K2/8/8/8/8/8 w - - 0 1 -> Kg6 gives stalemate!
    ctrl.reset('7k/5Q2/5K2/8/8/8/8/8 w - - 0 1');
    const ended = vi.fn();
    ctrl.subscribeGameEnded(ended);

    const mv = ctrl.move('f6', 'g6');
    expect(mv).not.toBeNull();
    expect(ctrl.isGameOver()).toBe(true);
    expect(ctrl.getResult()).toBe('1/2-1/2');
    expect(ctrl.getTermination()?.reasonKey).toBe('stalemate');
    expect(ctrl.getTermination()?.kind).toBe('automatic');
    expect(ended).toHaveBeenCalledTimes(1);

    const pgn = ctrl.getPgn();
    expect(pgn).toContain('[Result "1/2-1/2"]');
    expect(pgn).toContain('[Termination "Draw by stalemate"]');

    assertCanStartNewGame(ctrl);
  });

  it('treats threefold repetition as CLAIMABLE when autoClaimDraws is false and terminates as 1/2-1/2 when claimed', () => {
    const ctrl = new GameController(STARTING_FEN, { autoClaimDraws: false });
    const ended = vi.fn();
    ctrl.subscribeGameEnded(ended);

    // Cannot claim before threefold
    expect(ctrl.claimThreefoldDraw()).toBe(false);

    // Repeat Nf3 Nf6 Ng1 Ng8 twice => starting position occurs 3 times
    for (let i = 0; i < 2; i++) {
      expect(ctrl.move('g1', 'f3')).not.toBeNull();
      expect(ctrl.move('g8', 'f6')).not.toBeNull();
      expect(ctrl.move('f3', 'g1')).not.toBeNull();
      expect(ctrl.move('f6', 'g8')).not.toBeNull();
    }

    const status = ctrl.getStatus();
    expect(status.isOver).toBe(false);
    expect(status.drawKind).toBe('claimable');
    expect(status.canClaimThreefold).toBe(true);
    expect(status.repetitionCount).toBe(3);
    expect(ended).toHaveBeenCalledTimes(0);

    // Claim draw explicitly
    expect(ctrl.claimThreefoldDraw()).toBe(true);
    expect(ctrl.isGameOver()).toBe(true);
    expect(ctrl.getResult()).toBe('1/2-1/2');
    expect(ctrl.getTermination()?.reasonKey).toBe('drawByRepetition');
    expect(ctrl.getTermination()?.kind).toBe('claim');
    expect(ended).toHaveBeenCalledTimes(1);

    const pgn = ctrl.getPgn();
    expect(pgn).toContain('[Result "1/2-1/2"]');
    expect(pgn).toContain('[Termination "Draw by threefold repetition"]');

    assertCanStartNewGame(ctrl);
  });

  it('detects fivefold repetition as an AUTOMATIC draw (1/2-1/2) per FIDE Article 9.6.1', () => {
    const ctrl = new GameController(STARTING_FEN, { autoClaimDraws: false });
    const ended = vi.fn();
    ctrl.subscribeGameEnded(ended);

    // 4 full knight-shuffle cycles => starting position occurs 5 times
    for (let i = 0; i < 4; i++) {
      expect(ctrl.move('g1', 'f3')).not.toBeNull();
      expect(ctrl.move('g8', 'f6')).not.toBeNull();
      expect(ctrl.move('f3', 'g1')).not.toBeNull();
      expect(ctrl.move('f6', 'g8')).not.toBeNull();
    }

    expect(ctrl.isGameOver()).toBe(true);
    expect(ctrl.getResult()).toBe('1/2-1/2');
    expect(ctrl.getTermination()?.reasonKey).toBe('drawByFivefoldRepetition');
    expect(ctrl.getTermination()?.kind).toBe('automatic');
    expect(ended).toHaveBeenCalledTimes(1);

    const pgn = ctrl.getPgn();
    expect(pgn).toContain('[Result "1/2-1/2"]');
    expect(pgn).toContain('[Termination "Draw by fivefold repetition"]');

    assertCanStartNewGame(ctrl);
  });

  it('distinguishes 50-move rule (claimable when autoClaimDraws is false) from 75-move rule (automatic)', () => {
    // Half-move clock = 99 -> 1 quiet move reaches 100 (50 moves per side, claimable)
    const ctrl = new GameController('4k2r/8/8/8/8/8/8/R3K3 w - - 99 60', { autoClaimDraws: false });
    const ended = vi.fn();
    ctrl.subscribeGameEnded(ended);

    expect(ctrl.claimFiftyMoveDraw()).toBe(false);
    expect(ctrl.move('a1', 'a2')).not.toBeNull();

    const s50 = ctrl.getStatus();
    expect(s50.isOver).toBe(false);
    expect(s50.drawKind).toBe('claimable');
    expect(s50.canClaimFiftyMove).toBe(true);
    expect(s50.halfMoveClock).toBe(100);
    expect(ended).toHaveBeenCalledTimes(0);

    // Claiming 50-move rule ends the game cleanly
    expect(ctrl.claimFiftyMoveDraw()).toBe(true);
    expect(ctrl.isGameOver()).toBe(true);
    expect(ctrl.getResult()).toBe('1/2-1/2');
    expect(ctrl.getTermination()?.reasonKey).toBe('drawBy50Move');
    expect(ctrl.getTermination()?.kind).toBe('claim');
    expect(ctrl.getPgn()).toContain('[Result "1/2-1/2"]');
    expect(ctrl.getPgn()).toContain('[Termination "Draw by 50-move rule"]');
    assertCanStartNewGame(ctrl);

    // Now test 75-move rule (half-move clock = 149 -> 1 quiet move reaches 150, AUTOMATIC)
    const ctrl75 = new GameController('4k2r/8/8/8/8/8/8/R3K3 w - - 149 85');
    const ended75 = vi.fn();
    ctrl75.subscribeGameEnded(ended75);

    expect(ctrl75.move('a1', 'a2')).not.toBeNull();
    expect(ctrl75.isGameOver()).toBe(true);
    expect(ctrl75.getResult()).toBe('1/2-1/2');
    expect(ctrl75.getTermination()?.reasonKey).toBe('drawBy75Move');
    expect(ctrl75.getTermination()?.kind).toBe('automatic');
    expect(ended75).toHaveBeenCalledTimes(1);

    const pgn75 = ctrl75.getPgn();
    expect(pgn75).toContain('[Result "1/2-1/2"]');
    expect(pgn75).toContain('[Termination "Draw by 75-move rule"]');
    assertCanStartNewGame(ctrl75);
  });

  it('gives checkmate priority over the 50-move and 75-move rules per FIDE Article 9.6.2', () => {
    // White Queen delivers back-rank mate on the 150th half-move!
    const ctrl = new GameController('6k1/5ppp/8/8/8/8/1Q6/6K1 w - - 149 85');
    const mv = ctrl.move('b2', 'b8');
    expect(mv).not.toBeNull();
    expect(ctrl.isGameOver()).toBe(true);
    expect(ctrl.getResult()).toBe('1-0');
    expect(ctrl.getTermination()?.reasonKey).toBe('checkmate');
    expect(ctrl.getTermination()?.winner).toBe('w');
  });

  it('detects insufficient material draws automatically (K vs K, K+N vs K, K+B vs K, same-color bishops)', () => {
    const cases = [
      '8/8/8/4k3/8/8/4K3/8 w - - 0 1',       // K vs K
      '8/8/8/4k3/8/8/4KN2/8 w - - 0 1',      // K+N vs K
      '8/8/8/4k3/8/8/4KB2/8 w - - 0 1',      // K+B vs K
      '8/8/8/4kb2/8/8/4KB2/8 w - - 0 1',     // K+B vs K+B (same color: f5=dark? f=6,5->11 odd=light; f2=6,2->8 even=dark — wait verify!)
    ];
    // Fix last case to guarantee same-color bishops: c1 (dark) and f4 (dark)
    cases[3] = '8/8/8/4k3/5b2/8/4K3/2B5 w - - 0 1';

    for (const fen of cases) {
      const ctrl = new GameController(fen);
      expect(ctrl.isGameOver()).toBe(true);
      expect(ctrl.getResult()).toBe('1/2-1/2');
      expect(ctrl.getTermination()?.reasonKey).toBe('drawInsufficient');
      expect(ctrl.getTermination()?.kind).toBe('automatic');
      expect(ctrl.getPgn()).toContain('[Result "1/2-1/2"]');
      assertCanStartNewGame(ctrl);
    }
  });

  it('supports draw by agreement (1/2-1/2) and starts a new game cleanly', () => {
    const ctrl = new GameController();
    const ended = vi.fn();
    ctrl.subscribeGameEnded(ended);

    ctrl.move('e2', 'e4');
    ctrl.move('e7', 'e5');
    expect(ctrl.agreeDraw()).toBe(true);
    expect(ctrl.isGameOver()).toBe(true);
    expect(ctrl.getResult()).toBe('1/2-1/2');
    expect(ctrl.getTermination()?.reasonKey).toBe('drawByAgreement');
    expect(ctrl.getTermination()?.kind).toBe('agreement');
    expect(ended).toHaveBeenCalledTimes(1);

    const pgn = ctrl.getPgn();
    expect(pgn).toContain('[Result "1/2-1/2"]');
    expect(pgn).toContain('[Termination "Draw by agreement"]');

    assertCanStartNewGame(ctrl);
  });

  it('supports resignation by both White (0-1) and Black (1-0) with updated PGN and new game reset', () => {
    const ctrlW = new GameController();
    ctrlW.move('e2', 'e4');
    expect(ctrlW.resign('w')).toBe(true);
    expect(ctrlW.getResult()).toBe('0-1');
    expect(ctrlW.getTermination()?.reasonKey).toBe('resignation');
    expect(ctrlW.getTermination()?.winner).toBe('b');
    expect(ctrlW.getTermination()?.loser).toBe('w');
    expect(ctrlW.getPgn()).toContain('[Result "0-1"]');
    expect(ctrlW.getPgn()).toContain('[Termination "White resigned"]');
    assertCanStartNewGame(ctrlW);

    const ctrlB = new GameController();
    ctrlB.move('e2', 'e4');
    ctrlB.move('e7', 'e5');
    expect(ctrlB.resign('b')).toBe(true);
    expect(ctrlB.getResult()).toBe('1-0');
    expect(ctrlB.getTermination()?.reasonKey).toBe('resignation');
    expect(ctrlB.getTermination()?.winner).toBe('w');
    expect(ctrlB.getTermination()?.loser).toBe('b');
    expect(ctrlB.getPgn()).toContain('[Result "1-0"]');
    expect(ctrlB.getPgn()).toContain('[Termination "Black resigned"]');
    assertCanStartNewGame(ctrlB);
  });

  it('resolves timeout terminations accurately based on whether the opponent can checkmate (FIDE Article 6.9)', () => {
    // 1. White flags while Black has a Queen -> Black wins 0-1
    const c1 = new GameController('4k2q/8/8/8/8/8/8/4K3 w - - 0 1');
    expect(canSideCheckmate(c1.getChess(), 'b')).toBe(true);
    expect(c1.flagTimeout('w')).toBe(true);
    expect(c1.getResult()).toBe('0-1');
    expect(c1.getTermination()?.reasonKey).toBe('timeout');
    expect(c1.getTermination()?.winner).toBe('b');
    expect(c1.getPgn()).toContain('[Result "0-1"]');
    assertCanStartNewGame(c1);

    // 2. Black flags while White has a Rook -> White wins 1-0
    const c2 = new GameController('4k3/8/8/8/8/8/8/R3K3 b - - 0 1');
    expect(canSideCheckmate(c2.getChess(), 'w')).toBe(true);
    expect(c2.flagTimeout('b')).toBe(true);
    expect(c2.getResult()).toBe('1-0');
    expect(c2.getTermination()?.reasonKey).toBe('timeout');
    expect(c2.getTermination()?.winner).toBe('w');
    expect(c2.getPgn()).toContain('[Result "1-0"]');
    assertCanStartNewGame(c2);

    // 3. White flags while Black has ONLY a King -> Draw 1/2-1/2 (opponent cannot checkmate)
    const c3 = new GameController('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1');
    expect(canSideCheckmate(c3.getChess(), 'b')).toBe(false);
    expect(c3.flagTimeout('w')).toBe(true);
    expect(c3.getResult()).toBe('1/2-1/2');
    expect(c3.getTermination()?.reasonKey).toBe('timeoutInsufficientMaterial');
    expect(c3.getTermination()?.winner).toBeNull();
    expect(c3.getPgn()).toContain('[Result "1/2-1/2"]');
    assertCanStartNewGame(c3);

    // 4. Black flags while White has K+N, Black has a Pawn (helpmate IS possible!) -> White wins 1-0
    const matePossible = new Chess('4k3/4p3/8/8/8/8/4KN2/8 b - - 0 1');
    const rPossible = resolveTimeoutTermination(matePossible, 'b');
    expect(rPossible.result).toBe('1-0');
    expect(rPossible.reasonKey).toBe('timeout');

    // 5. Black flags while White has K+B, Black has ONLY same-color bishop -> Draw 1/2-1/2
    const oppSameColorBishop = new Chess('4k3/8/8/5b2/8/8/4K3/2B5 b - - 0 1');
    // Wait: check if c1 & f5 have same color using chess.js
    const c1Color = oppSameColorBishop.squareColor('c1');
    const f5Color = oppSameColorBishop.squareColor('f5');
    if (c1Color === f5Color) {
      expect(canSideCheckmate(oppSameColorBishop, 'w')).toBe(false);
    } else {
      // f4 is dark, c1 is dark
      const sameColor = new Chess('4k3/8/8/8/5b2/8/4K3/2B5 b - - 0 1');
      expect(canSideCheckmate(sameColor, 'w')).toBe(false);
      expect(resolveTimeoutTermination(sameColor, 'b').result).toBe('1/2-1/2');
    }
  });
});
