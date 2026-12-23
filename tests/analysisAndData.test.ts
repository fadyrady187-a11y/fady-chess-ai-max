import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import {
  classifyByCpLoss,
  cpToWinPercent,
  winLossToMoveAccuracy,
} from '../src/analysis/classifier';
import { OPENING_BOOK, identifyOpening } from '../src/openings/openingBook';
import { createDefaultSettings } from '../src/settings/defaults';
import { computeStatistics } from '../src/statistics/stats';
import { TACTICAL_PUZZLES } from '../src/training/puzzles';
import { SavedGame } from '../src/types/chess';

describe('Analysis Classifier & Accuracy', () => {
  const thresholds = createDefaultSettings().thresholds;

  it('classifies moves accurately using documented cp-loss thresholds', () => {
    expect(classifyByCpLoss(0, true, thresholds)).toBe('best');
    expect(classifyByCpLoss(8, false, thresholds)).toBe('best');
    expect(classifyByCpLoss(20, false, thresholds)).toBe('excellent');
    expect(classifyByCpLoss(45, false, thresholds)).toBe('good');
    expect(classifyByCpLoss(85, false, thresholds)).toBe('inaccuracy');
    expect(classifyByCpLoss(160, false, thresholds)).toBe('mistake');
    expect(classifyByCpLoss(320, false, thresholds)).toBe('blunder');
  });

  it('computes bounded logistic win% and move accuracy', () => {
    expect(cpToWinPercent(0)).toBeCloseTo(50, 1);
    expect(cpToWinPercent(500)).toBeGreaterThan(80);
    expect(cpToWinPercent(-500)).toBeLessThan(20);
    expect(winLossToMoveAccuracy(0)).toBeGreaterThan(99);
    expect(winLossToMoveAccuracy(40)).toBeLessThan(30);
    expect(winLossToMoveAccuracy(200)).toBeGreaterThanOrEqual(0);
  });
});

describe('Opening Book Legal Move Verification', () => {
  it('contains only valid, legal move sequences across all ECO entries', () => {
    for (const op of OPENING_BOOK) {
      const chess = new Chess();
      for (const san of op.moves) {
        const mv = chess.move(san);
        expect(mv, `Illegal move ${san} in opening ${op.id}`).toBeTruthy();
      }
      const identified = identifyOpening(op.moves);
      expect(identified?.eco).toBe(op.eco);
    }
  });
});

describe('Tactical Puzzles Legal Solution Verification', () => {
  it('verifies every puzzle FEN and SAN solution sequence using chess.js', () => {
    expect(TACTICAL_PUZZLES.length).toBeGreaterThanOrEqual(12);
    for (const puzzle of TACTICAL_PUZZLES) {
      const chess = new Chess(puzzle.fen);
      expect(puzzle.solution.length, `Empty solution in ${puzzle.id}`).toBeGreaterThan(0);
      for (const san of puzzle.solution) {
        const mv = chess.move(san);
        expect(mv, `Illegal solution move "${san}" in puzzle "${puzzle.id}"`).toBeTruthy();
        expect(mv.san, `Non-canonical SAN "${san}" in puzzle "${puzzle.id}" (got "${mv.san}")`).toBe(san);
      }
    }
  });
});

describe('Real Statistics Engine', () => {
  it('computes win rate, outcomes, openings, and average accuracy from real games only', () => {
    const mockGames: SavedGame[] = [
      {
        id: 'g1',
        createdAt: 1000,
        updatedAt: 1000,
        source: 'vs-computer',
        playerColor: 'w',
        whiteName: 'You',
        blackName: 'Stockfish',
        result: '1-0',
        resultReason: 'checkmate',
        pgn: '1. e4 e5',
        initialFen: '',
        finalFen: '',
        movesCount: 2,
        openingEco: 'C53',
        openingName: 'Italian Game: Giuoco Piano',
        whiteAccuracy: 90,
      },
      {
        id: 'g2',
        createdAt: 2000,
        updatedAt: 2000,
        source: 'vs-computer',
        playerColor: 'b',
        whiteName: 'Stockfish',
        blackName: 'You',
        result: '1/2-1/2',
        resultReason: 'stalemate',
        pgn: '1. d4 d5',
        initialFen: '',
        finalFen: '',
        movesCount: 2,
        openingEco: 'D37',
        openingName: "Queen's Gambit Declined",
        blackAccuracy: 80,
      },
      {
        id: 'g3',
        createdAt: 3000,
        updatedAt: 3000,
        source: 'vs-computer',
        playerColor: 'w',
        whiteName: 'You',
        blackName: 'Stockfish',
        result: '0-1',
        resultReason: 'resigned',
        pgn: '1. e4 c5',
        initialFen: '',
        finalFen: '',
        movesCount: 2,
        openingEco: 'C53',
        openingName: 'Italian Game: Giuoco Piano',
      },
    ];

    const stats = computeStatistics(mockGames);
    expect(stats.totalGames).toBe(3);
    expect(stats.wins).toBe(1);
    expect(stats.draws).toBe(1);
    expect(stats.losses).toBe(1);
    expect(stats.winRate).toBeCloseTo(33.3, 1);
    expect(stats.avgAccuracy).toBeCloseTo(85, 1);
    expect(stats.topOpenings[0].eco).toBe('C53');
    expect(stats.topOpenings[0].games).toBe(2);
  });
});
