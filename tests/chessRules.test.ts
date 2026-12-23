import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import {
  buildPgn,
  getCapturedMaterial,
  getGameStatus,
  importPgn,
  needsPromotion,
  STARTING_FEN,
  validateFen,
} from '../src/chess/rules';

describe('Chess Rules & Validation', () => {
  it('validates legal and rejects illegal moves', () => {
    const chess = new Chess();
    const ok = chess.move({ from: 'e2', to: 'e4' });
    expect(ok?.san).toBe('e4');
    expect(() => chess.move({ from: 'e4', to: 'e6' })).toThrow();
  });

  it('detects check and checkmate (Fool’s Mate)', () => {
    const chess = new Chess();
    chess.move('f3');
    chess.move('e5');
    chess.move('g4');
    chess.move('Qh4#');
    const status = getGameStatus(chess);
    expect(status.isOver).toBe(true);
    expect(status.inCheck).toBe(true);
    expect(status.reasonKey).toBe('checkmate');
    expect(status.result).toBe('0-1');
    expect(status.winner).toBe('b');
    expect(status.checkSquare).toBe('e1');
  });

  it('detects stalemate correctly', () => {
    const chess = new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
    const status = getGameStatus(chess);
    expect(status.isOver).toBe(true);
    expect(status.reasonKey).toBe('stalemate');
    expect(status.result).toBe('1/2-1/2');
  });

  it('supports castling kingside and queenside', () => {
    const chess = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
    expect(chess.move('O-O')?.san).toBe('O-O');
    expect(chess.move('O-O-O')?.san).toBe('O-O-O');
  });

  it('supports en passant capture', () => {
    const chess = new Chess();
    chess.move('e4');
    chess.move('a6');
    chess.move('e5');
    chess.move('d5');
    const ep = chess.move({ from: 'e5', to: 'd6' });
    expect(ep?.flags).toContain('e');
  });

  it('detects and executes pawn promotion', () => {
    const chess = new Chess('8/4P3/8/8/8/8/8/4k2K w - - 0 1');
    expect(needsPromotion(chess, 'e7', 'e8')).toBe(true);
    const promo = chess.move({ from: 'e7', to: 'e8', promotion: 'q' });
    expect(promo?.san).toBe('e8=Q+');
  });

  it('detects insufficient material draws', () => {
    const chess = new Chess('8/8/8/4k3/8/8/4K3/8 w - - 0 1');
    const status = getGameStatus(chess);
    expect(status.isOver).toBe(true);
    expect(status.reasonKey).toBe('drawInsufficient');
  });

  it('validates FEN strings strictly and preserves counters/rights', () => {
    const valid = validateFen('rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2');
    expect(valid.valid).toBe(true);
    expect(valid.normalizedFen).toContain('w KQkq d6 0 2');

    expect(validateFen('').valid).toBe(false);
    expect(validateFen('invalid-fen').valid).toBe(false);
    expect(validateFen('8/8/8/8/8/8/8/8 w - - 0 1').valid).toBe(false);
  });

  it('imports valid PGN, exports PGN, and rejects corrupted PGN', () => {
    const sample = `[Event "Test Game"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0`;
    const res = importPgn(sample);
    expect(res.valid).toBe(true);
    expect(res.headers.White).toBe('Alice');
    expect(res.moves.length).toBe(6);

    const exported = buildPgn(res.moves, { White: 'Alice', Black: 'Bob' }, STARTING_FEN);
    expect(exported).toContain('Bb5');

    expect(importPgn('1. e4 e5 2. Zz9').valid).toBe(false);
    expect(importPgn('   ').valid).toBe(false);
  });

  it('computes captured material summary accurately', () => {
    const chess = new Chess('4k3/8/8/8/8/8/8/4K2Q w - - 0 1');
    const summary = getCapturedMaterial(chess);
    expect(summary.whiteAdvantage).toBe(9);
    expect(summary.whiteCaptured).toContain('q');
  });
});
