import { describe, expect, it } from 'vitest';
import { parseUciLine } from '../src/engine/uciParser';

describe('UCI Parser', () => {
  it('parses id, uciok, and readyok tokens', () => {
    expect(parseUciLine('id name Stockfish 19')).toEqual({
      kind: 'id',
      field: 'name',
      value: 'Stockfish 19',
    });
    expect(parseUciLine('uciok')).toEqual({ kind: 'uciok' });
    expect(parseUciLine('readyok')).toEqual({ kind: 'readyok' });
  });

  it('parses full Multi-PV info line with centipawn score', () => {
    const msg = parseUciLine(
      'info depth 18 seldepth 24 multipv 2 score cp 42 nodes 512000 nps 1024000 time 500 pv e2e4 e7e5 g1f3',
      'w'
    );
    expect(msg.kind).toBe('info');
    if (msg.kind === 'info') {
      expect(msg.depth).toBe(18);
      expect(msg.seldepth).toBe(24);
      expect(msg.multipv).toBe(2);
      expect(msg.nodes).toBe(512000);
      expect(msg.nps).toBe(1024000);
      expect(msg.score?.type).toBe('cp');
      expect(msg.score?.whiteCp).toBe(42);
      expect(msg.pv).toEqual(['e2e4', 'e7e5', 'g1f3']);
      expect(msg.isBound).toBe(false);
    }
  });

  it('normalizes score perspective correctly for Black to move', () => {
    const cpMsg = parseUciLine('info depth 12 multipv 1 score cp 150 pv d7d5', 'b');
    expect(cpMsg.kind === 'info' && cpMsg.score?.whiteCp).toBe(-150);

    const mateMsg = parseUciLine('info depth 10 multipv 1 score mate 2 pv h4f2', 'b');
    expect(mateMsg.kind === 'info' && mateMsg.score?.whiteMate).toBe(-2);
  });

  it('flags upperbound/lowerbound info messages', () => {
    const msg = parseUciLine('info depth 14 score cp 85 lowerbound nodes 10000 pv e2e4', 'w');
    expect(msg.kind === 'info' && msg.isBound).toBe(true);
  });

  it('parses bestmove with ponder and handles (none)', () => {
    expect(parseUciLine('bestmove e2e4 ponder e7e5')).toEqual({
      kind: 'bestmove',
      move: 'e2e4',
      ponder: 'e7e5',
    });
    expect(parseUciLine('bestmove (none)')).toEqual({
      kind: 'bestmove',
      move: null,
      ponder: null,
    });
  });
});
