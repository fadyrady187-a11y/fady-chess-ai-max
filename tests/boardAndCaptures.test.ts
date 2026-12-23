import { describe, expect, it } from 'vitest';
import { Chess } from 'chess.js';
import path from 'path';
import { spawn } from 'child_process';
import {
  BOARD_FILES,
  getOrderedBoardCells,
  isLightSquare,
  squareToGridCoords,
} from '../src/chess/boardGeometry';
import {
  executeMove,
  getCapturedMaterial,
  STARTING_FEN,
  uciToMoveObj,
} from '../src/chess/rules';
import { EngineManager, WorkerLike } from '../src/engine/engineManager';
import { Square } from '../src/types/chess';

describe('Mandatory Chessboard Orientation & All 64 Square Colors', () => {
  it('assigns exact standard colors to all 64 squares (a1 dark, h1 light, a8 light, h8 dark)', () => {
    expect(isLightSquare('a1')).toBe(false);
    expect(isLightSquare('h1')).toBe(true);
    expect(isLightSquare('a8')).toBe(true);
    expect(isLightSquare('h8')).toBe(false);

    // Every single square must match standard parity and differ from all orthogonal neighbors
    let lightCount = 0;
    let darkCount = 0;

    for (let f = 0; f < 8; f++) {
      for (let r = 1; r <= 8; r++) {
        const sq = `${BOARD_FILES[f]}${r}` as Square;
        const light = isLightSquare(sq);
        const expectedLight = (f + (r - 1)) % 2 === 1;
        expect(light, `Square ${sq} color mismatch`).toBe(expectedLight);

        if (light) lightCount++;
        else darkCount++;

        // Right neighbor
        if (f < 7) {
          const right = `${BOARD_FILES[f + 1]}${r}` as Square;
          expect(isLightSquare(right), `${sq} and ${right} must differ`).toBe(!light);
        }
        // Upper neighbor
        if (r < 8) {
          const up = `${BOARD_FILES[f]}${r + 1}` as Square;
          expect(isLightSquare(up), `${sq} and ${up} must differ`).toBe(!light);
        }
      }
    }

    expect(lightCount).toBe(32);
    expect(darkCount).toBe(32);
  });

  it('orders White orientation with Black at top, White at bottom, and queens on d1/d8', () => {
    const whiteView = getOrderedBoardCells('w');
    expect(whiteView).toHaveLength(64);
    expect(whiteView[0].square).toBe('a8');
    expect(whiteView[7].square).toBe('h8');
    expect(whiteView[56].square).toBe('a1');
    expect(whiteView[63].square).toBe('h1');

    // Verify grid coords match visual cell indices
    expect(squareToGridCoords('d1', 'w')).toEqual({ col: 3, row: 7 }); // bottom row
    expect(squareToGridCoords('d8', 'w')).toEqual({ col: 3, row: 0 }); // top row

    // Verify starting pieces on standard coordinates
    const chess = new Chess(STARTING_FEN);
    expect(chess.get('d1')).toEqual({ type: 'q', color: 'w' });
    expect(chess.get('e1')).toEqual({ type: 'k', color: 'w' });
    expect(chess.get('d8')).toEqual({ type: 'q', color: 'b' });
    expect(chess.get('e8')).toEqual({ type: 'k', color: 'b' });
    expect(chess.get('d1')?.color).toBe('w');
    expect(isLightSquare('d1')).toBe(true); // White queen starts on light square
    expect(isLightSquare('d8')).toBe(false); // Black queen starts on dark square
  });

  it('preserves exact colors for all 64 squares when flipped to Black orientation', () => {
    const blackView = getOrderedBoardCells('b');
    expect(blackView).toHaveLength(64);
    expect(blackView[0].square).toBe('h1');
    expect(blackView[7].square).toBe('a1');
    expect(blackView[56].square).toBe('h8');
    expect(blackView[63].square).toBe('a8');

    for (const cell of blackView) {
      expect(cell.isLight).toBe(isLightSquare(cell.square));
    }
  });
});

describe('Mandatory Capture System Acceptance Tests', () => {
  it('handles normal captures for both sides, updates board/FEN/history/turn', () => {
    const chess = new Chess();
    expect(executeMove(chess, 'e2', 'e4')?.nextTurn).toBe('b');
    expect(executeMove(chess, 'd7', 'd5')?.nextTurn).toBe('w');

    // White captures d5 pawn
    const wCap = executeMove(chess, 'e4', 'd5');
    expect(wCap).not.toBeNull();
    expect(wCap!.isCapture).toBe(true);
    expect(wCap!.capturedPiece).toBe('p');
    expect(wCap!.nextTurn).toBe('b');
    expect(chess.get('e4')).toBeUndefined();
    expect(chess.get('d5')).toEqual({ type: 'p', color: 'w' });
    expect(chess.history()).toEqual(['e4', 'd5', 'exd5']);

    // Black captures d5 pawn with queen
    const bCap = executeMove(chess, 'd8', 'd5');
    expect(bCap).not.toBeNull();
    expect(bCap!.isCapture).toBe(true);
    expect(bCap!.capturedPiece).toBe('p');
    expect(bCap!.nextTurn).toBe('w');
    expect(chess.get('d8')).toBeUndefined();
    expect(chess.get('d5')).toEqual({ type: 'q', color: 'b' });
    expect(chess.history()).toEqual(['e4', 'd5', 'exd5', 'Qxd5']);
  });

  it('handles en passant capture atomically (removes bypassed pawn & switches turn)', () => {
    const chess = new Chess();
    executeMove(chess, 'e2', 'e4');
    executeMove(chess, 'a7', 'a6');
    executeMove(chess, 'e4', 'e5');
    executeMove(chess, 'd7', 'd5');

    const ep = executeMove(chess, 'e5', 'd6');
    expect(ep).not.toBeNull();
    expect(ep!.isCapture).toBe(true);
    expect(ep!.isEnPassant).toBe(true);
    expect(ep!.capturedPiece).toBe('p');
    expect(ep!.nextTurn).toBe('b');
    expect(chess.get('e5')).toBeUndefined();
    expect(chess.get('d5')).toBeUndefined(); // Bypassed pawn MUST be removed!
    expect(chess.get('d6')).toEqual({ type: 'p', color: 'w' });
    expect(getCapturedMaterial(chess).whiteAdvantage).toBe(1);
  });

  it('handles promotion captures for both White and Black', () => {
    // White pawn e7 captures Black rook on d8 and promotes to queen
    const whiteChess = new Chess('3r2k1/4P3/8/8/8/8/8/4K3 w - - 0 1');
    const wp = executeMove(whiteChess, 'e7', 'd8', 'q');
    expect(wp).not.toBeNull();
    expect(wp!.isCapture).toBe(true);
    expect(wp!.isPromotion).toBe(true);
    expect(wp!.isPromotionCapture).toBe(true);
    expect(wp!.capturedPiece).toBe('r');
    expect(wp!.nextTurn).toBe('b');
    expect(whiteChess.get('e7')).toBeUndefined();
    expect(whiteChess.get('d8')).toEqual({ type: 'q', color: 'w' });

    // Black pawn a2 captures White knight on b1 and promotes to rook
    const blackChess = new Chess('4k3/8/8/8/8/8/p7/1N2K3 b - - 0 1');
    const bp = executeMove(blackChess, 'a2', 'b1', 'r');
    expect(bp).not.toBeNull();
    expect(bp!.isPromotionCapture).toBe(true);
    expect(bp!.capturedPiece).toBe('n');
    expect(bp!.nextTurn).toBe('w');
    expect(blackChess.get('b1')).toEqual({ type: 'r', color: 'b' });
  });

  it('handles multiple consecutive captures with accurate board state, material, and history', () => {
    const chess = new Chess();
    // Play a sharp tactical sequence with 5 consecutive captures
    const sequence: Array<[Square, Square]> = [
      ['e2', 'e4'],
      ['d7', 'd5'],
      ['e4', 'd5'], // capture 1 (white)
      ['g8', 'f6'],
      ['c2', 'c4'],
      ['e7', 'e6'],
      ['d5', 'e6'], // capture 2 (white)
      ['c8', 'e6'], // capture 3 (black)
      ['d2', 'd4'],
      ['f8', 'b4'],
      ['b1', 'c3'],
      ['f6', 'e4'],
      ['d1', 'c2'],
      ['d8', 'd4'], // capture 4 (black)
      ['g1', 'f3'],
      ['b4', 'c3'], // capture 5 (black)
      ['b2', 'c3'], // capture 6 (white)
      ['d4', 'c3'], // capture 7 (black)
      ['c2', 'c3'], // capture 8 (white)
      ['e4', 'c3'], // capture 9 (black)
    ];

    let captureCount = 0;
    for (const [from, to] of sequence) {
      const turnBefore = chess.turn();
      const res = executeMove(chess, from, to);
      expect(res, `Move ${from}-${to} should be legal`).not.toBeNull();
      expect(res!.nextTurn).toBe(turnBefore === 'w' ? 'b' : 'w');
      if (res!.isCapture) captureCount++;
    }

    expect(captureCount).toBe(9);
    expect(chess.history()).toHaveLength(sequence.length);
    expect(chess.get('c3')).toEqual({ type: 'n', color: 'b' });
    expect(chess.get('c2')).toBeUndefined();
    expect(chess.get('d1')).toBeUndefined();
    expect(chess.get('d8')).toBeUndefined();
  });

  it('detects checkmate immediately after a capture', () => {
    const chess = new Chess('r5k1/5ppp/8/8/4Q3/8/5PPP/6K1 w - - 0 1');
    const res = executeMove(chess, 'e4', 'a8');
    expect(res).not.toBeNull();
    expect(res!.isCapture).toBe(true);
    expect(res!.status.isOver).toBe(true);
    expect(res!.status.reasonKey).toBe('checkmate');
    expect(res!.status.result).toBe('1-0');
    expect(res!.move.san).toBe('Qxa8#');
  });

  it('triggers a valid real Stockfish 19 WASM response immediately after a capture', async () => {
    const pkgJs = path.resolve(
      process.cwd(),
      'node_modules/stockfish/bin/stockfish-19-lite-single.js'
    );
    const proc = spawn(process.execPath, [pkgJs], { stdio: ['pipe', 'pipe', 'pipe'] });
    const nodeWorker: WorkerLike = {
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
        if (l.trim()) nodeWorker.onmessage?.({ data: l });
      }
    });

    const manager = new EngineManager({
      workerFactory: () => nodeWorker,
      emitThrottleMs: 0,
      initTimeoutMs: 15000,
    });

    try {
      await manager.init();

      // Authoritative game state executes player's capture
      const chess = new Chess();
      executeMove(chess, 'e2', 'e4');
      executeMove(chess, 'd7', 'd5');
      const cap = executeMove(chess, 'e4', 'd5');
      expect(cap?.isCapture).toBe(true);
      expect(chess.turn()).toBe('b');

      // Synchronize new post-capture FEN to real Stockfish engine
      const snap = await manager.analyze(cap!.fen, {
        depth: 6,
        moveTimeMs: 1000,
        multiPV: 1,
        hashMB: 16,
      });

      expect(snap.bestMove).toBeTruthy();
      const mvObj = uciToMoveObj(snap.bestMove!);
      expect(mvObj).not.toBeNull();

      // Apply engine reply through the same authoritative executor
      const engineRes = executeMove(chess, mvObj!.from, mvObj!.to, mvObj!.promotion);
      expect(engineRes, `Stockfish reply ${snap.bestMove} must be legal`).not.toBeNull();
      expect(engineRes!.nextTurn).toBe('w');
      expect(chess.history()).toHaveLength(4);
    } finally {
      manager.destroy();
      proc.kill();
    }
  });
});
