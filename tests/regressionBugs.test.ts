import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Chess } from 'chess.js';
import path from 'path';
import { spawn } from 'child_process';
import { describe, expect, it } from 'vitest';
import { BOARD_FILES, isLightSquare } from '../src/chess/boardGeometry';
import {
  DRAG_THRESHOLD_PX,
  hasExceededDragThreshold,
  resolveSquareTap,
  shouldSuppressSyntheticClick,
} from '../src/chess/boardInteraction';
import { executeMove, needsPromotion, STARTING_FEN, uciToMoveObj } from '../src/chess/rules';
import { Chessboard } from '../src/components/Chessboard';
import { EngineManager, WorkerLike } from '../src/engine/engineManager';
import { BOARD_THEMES } from '../src/settings/defaults';
import { BoardThemeId, Color, Square } from '../src/types/chess';

/** Minimal controllable fake UCI worker for deterministic race/deadlock tests. */
function createMockWorker(options?: {
  ignoreIsReadyAfterInit?: boolean;
  ignoreStop?: boolean;
  autoReplyMove?: string;
}) {
  const sent: string[] = [];
  let terminated = false;
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(raw: unknown) {
      const cmd = String(raw);
      sent.push(cmd);
      if (terminated) return;
      if (cmd === 'uci') {
        queueMicrotask(() => {
          worker.onmessage?.({ data: 'id name MockStockfish' });
          worker.onmessage?.({ data: 'uciok' });
        });
      } else if (cmd === 'isready') {
        const initCount = sent.filter((s) => s === 'isready').length;
        if (options?.ignoreIsReadyAfterInit && initCount > 1) {
          return;
        }
        queueMicrotask(() => worker.onmessage?.({ data: 'readyok' }));
      } else if (cmd === 'stop') {
        if (options?.ignoreStop) return;
        queueMicrotask(() =>
          worker.onmessage?.({ data: `bestmove ${options?.autoReplyMove ?? 'e7e5'}` })
        );
      } else if (cmd.startsWith('go ')) {
        if (options?.autoReplyMove && !options.ignoreStop) {
          // Leave search open unless explicitly stopped or resolved
        }
      }
    },
    terminate() {
      terminated = true;
    },
  };
  return {
    worker,
    sent,
    isTerminated: () => terminated,
    emit: (line: string) => worker.onmessage?.({ data: line }),
    crash: (msg = 'Worker OOM') => worker.onerror?.({ message: msg }),
  };
}

function parseRenderedSquares(html: string): Array<{
  square: Square;
  dataColor: string;
  bg: string;
  label: string;
}> {
  const buttonRegex = /<button\b([^>]*)>/g;
  const squares: Array<{ square: Square; dataColor: string; bg: string; label: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = buttonRegex.exec(html)) !== null) {
    const attrs = m[1];
    const sqMatch = attrs.match(/data-square="([a-h][1-8])"/);
    if (!sqMatch) continue;
    const colorMatch = attrs.match(/data-color="(light|dark)"/);
    const bgMatch = attrs.match(/background-color:\s*([^;"']+)/i);
    const labelMatch = attrs.match(/aria-label="([^"]*)"/);
    squares.push({
      square: sqMatch[1] as Square,
      dataColor: colorMatch?.[1] ?? '',
      bg: (bgMatch?.[1] ?? '').trim().toUpperCase(),
      label: labelMatch?.[1] ?? '',
    });
  }
  return squares;
}

describe('Regression Suite — Chessboard 64 Square Colors (Rendered DOM)', () => {
  const themes = Object.keys(BOARD_THEMES) as BoardThemeId[];
  const orientations: Color[] = ['w', 'b'];

  for (const theme of themes) {
    for (const orientation of orientations) {
      it(`renders exact hex colors & orientation for ${theme} (${orientation})`, () => {
        const html = renderToStaticMarkup(
          React.createElement(Chessboard, {
            fen: STARTING_FEN,
            orientation,
            theme,
          })
        );
        const cells = parseRenderedSquares(html);
        expect(cells).toHaveLength(64);

        const palette = BOARD_THEMES[theme];
        const expectedLight = palette.light.toUpperCase();
        const expectedDark = palette.dark.toUpperCase();

        const bySq = new Map(cells.map((c) => [c.square, c]));
        expect(bySq.get('a1')?.dataColor).toBe('dark');
        expect(bySq.get('a1')?.bg).toBe(expectedDark);
        expect(bySq.get('h1')?.dataColor).toBe('light');
        expect(bySq.get('h1')?.bg).toBe(expectedLight);
        expect(bySq.get('a8')?.dataColor).toBe('light');
        expect(bySq.get('a8')?.bg).toBe(expectedLight);
        expect(bySq.get('h8')?.dataColor).toBe('dark');
        expect(bySq.get('h8')?.bg).toBe(expectedDark);

        // White queen on d1 (light), Black queen on d8 (dark)
        expect(bySq.get('d1')?.label).toBe('d1 White q');
        expect(bySq.get('d1')?.dataColor).toBe('light');
        expect(bySq.get('d8')?.label).toBe('d8 Black q');
        expect(bySq.get('d8')?.dataColor).toBe('dark');

        // Grid ordering matches orientation
        if (orientation === 'w') {
          expect(cells[0].square).toBe('a8');
          expect(cells[7].square).toBe('h8');
          expect(cells[56].square).toBe('a1');
          expect(cells[63].square).toBe('h1');
        } else {
          expect(cells[0].square).toBe('h1');
          expect(cells[7].square).toBe('a1');
          expect(cells[56].square).toBe('h8');
          expect(cells[63].square).toBe('a8');
        }

        // Every cell matches exact parity & opposite adjacent colors
        for (let f = 0; f < 8; f++) {
          for (let r = 1; r <= 8; r++) {
            const sq = `${BOARD_FILES[f]}${r}` as Square;
            const cell = bySq.get(sq)!;
            const light = isLightSquare(sq);
            expect(cell.dataColor).toBe(light ? 'light' : 'dark');
            expect(cell.bg).toBe(light ? expectedLight : expectedDark);
            if (f < 7) {
              const neighbor = bySq.get(`${BOARD_FILES[f + 1]}${r}` as Square)!;
              expect(neighbor.bg).not.toBe(cell.bg);
            }
            if (r < 8) {
              const neighbor = bySq.get(`${BOARD_FILES[f]}${r + 1}` as Square)!;
              expect(neighbor.bg).not.toBe(cell.bg);
            }
          }
        }
        expect(html).toContain('grid-cols-8');
        expect(html).toContain('grid-rows-8');
      });
    }
  }
});

describe('Regression Suite — Chessboard Click-to-Select & Capture State Machine', () => {
  it('selects on single tap, suppresses trailing synthetic click, and captures on second tap', () => {
    const chess = new Chess('rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2');
    const canPick = (sq: Square) => chess.get(sq)?.color === chess.turn();
    const isLegal = (from: Square, to: Square) =>
      chess.moves({ square: from, verbose: true }).some((m) => m.to === to);

    // 1. Short mouse press (1px jitter) does NOT cross drag threshold
    expect(hasExceededDragThreshold(100, 100, 101, 100, DRAG_THRESHOLD_PX)).toBe(false);
    // Genuine drag crosses threshold
    expect(hasExceededDragThreshold(100, 100, 108, 100, DRAG_THRESHOLD_PX)).toBe(true);

    // 2. First tap on e4 selects e4 (pointerUp executes once)
    const tap1 = resolveSquareTap({
      selectedSquare: null,
      tappedSquare: 'e4',
      interactive: true,
      canPickSquare: canPick,
      isLegalTarget: isLegal,
    });
    expect(tap1).toEqual({ kind: 'select', square: 'e4' });

    // 3. Trailing synthetic click emitted 20ms later MUST be suppressed so e4 is NOT deselected
    const suppressUntil = 1000 + 250;
    expect(shouldSuppressSyntheticClick(suppressUntil, 1020)).toBe(true);
    // Later independent click is NOT suppressed
    expect(shouldSuppressSyntheticClick(suppressUntil, 1300)).toBe(false);

    // 4. Second tap on enemy pawn d5 triggers capture move e4->d5
    const tap2 = resolveSquareTap({
      selectedSquare: 'e4',
      tappedSquare: 'd5',
      interactive: true,
      canPickSquare: canPick,
      isLegalTarget: isLegal,
    });
    expect(tap2).toEqual({ kind: 'move', from: 'e4', to: 'd5' });

    const cap = executeMove(chess, 'e4', 'd5');
    expect(cap?.isCapture).toBe(true);
    expect(chess.get('e4')).toBeUndefined();
    expect(chess.get('d5')).toEqual({ type: 'p', color: 'w' });
  });

  it('deselects on intentional double tap, supports en passant & promotion capture targeting', () => {
    // Double tap deselect
    const epChess = new Chess('rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2');
    const canPickEp = (sq: Square) => epChess.get(sq)?.color === epChess.turn();
    const isLegalEp = (from: Square, to: Square) =>
      epChess.moves({ square: from, verbose: true }).some((m) => m.to === to);

    expect(
      resolveSquareTap({
        selectedSquare: 'e5',
        tappedSquare: 'e5',
        interactive: true,
        canPickSquare: canPickEp,
        isLegalTarget: isLegalEp,
      })
    ).toEqual({ kind: 'deselect' });

    // En passant click capture e5 -> d6
    expect(
      resolveSquareTap({
        selectedSquare: 'e5',
        tappedSquare: 'd6',
        interactive: true,
        canPickSquare: canPickEp,
        isLegalTarget: isLegalEp,
      })
    ).toEqual({ kind: 'move', from: 'e5', to: 'd6' });

    // Promotion capture e7 -> d8 triggers promotion flow
    const promoChess = new Chess('3r2k1/4P3/8/8/8/8/8/4K3 w - - 0 1');
    const canPickPromo = (sq: Square) => promoChess.get(sq)?.color === promoChess.turn();
    const isLegalPromo = (from: Square, to: Square) =>
      promoChess.moves({ square: from, verbose: true }).some((m) => m.to === to);

    expect(
      resolveSquareTap({
        selectedSquare: 'e7',
        tappedSquare: 'd8',
        interactive: true,
        canPickSquare: canPickPromo,
        isLegalTarget: isLegalPromo,
      })
    ).toEqual({ kind: 'move', from: 'e7', to: 'd8' });
    expect(needsPromotion(promoChess, 'e7', 'd8')).toBe(true);

    // Clicking another friendly piece switches selection smoothly
    const startChess = new Chess();
    const canPickStart = (sq: Square) => startChess.get(sq)?.color === startChess.turn();
    const isLegalStart = (from: Square, to: Square) =>
      startChess.moves({ square: from, verbose: true }).some((m) => m.to === to);

    expect(
      resolveSquareTap({
        selectedSquare: 'e2',
        tappedSquare: 'g1',
        interactive: true,
        canPickSquare: canPickStart,
        isLegalTarget: isLegalStart,
      })
    ).toEqual({ kind: 'select', square: 'g1' });
  });
});

describe('Regression Suite — EngineManager Deadlocks & Capture Races', () => {
  it('resolves aborted analyze() promise when stop() times out instead of hanging forever', async () => {
    const manager = new EngineManager({
      workerFactory: () => createMockWorker({ ignoreStop: true }).worker,
      stopTimeoutMs: 60,
      readyTimeoutMs: 200,
      initTimeoutMs: 500,
      emitThrottleMs: 0,
    });

    try {
      await manager.init();
      const searchPromise = manager.analyze(STARTING_FEN, { depth: 12 });
      // Wait for search to start
      await new Promise((r) => setTimeout(r, 20));
      expect(manager.getState()).toBe('Searching');

      await manager.stop();
      expect(manager.getState()).toBe('Stopped');

      // BUG REPRODUCTION: Previously searchPromise never settled after stop timeout!
      const outcome = await Promise.race([
        searchPromise.then(() => 'resolved'),
        new Promise<string>((r) => setTimeout(() => r('HUNG'), 200)),
      ]);
      expect(outcome).toBe('resolved');
    } finally {
      manager.destroy();
    }
  });

  it('rejects waitForReady() cleanly on timeout when worker stops replying to isready', async () => {
    const mock = createMockWorker({ ignoreIsReadyAfterInit: true });
    const manager = new EngineManager({
      workerFactory: () => mock.worker,
      readyTimeoutMs: 80,
      emitThrottleMs: 0,
    });

    try {
      await manager.init();
      // BUG REPRODUCTION: Previously analyze() hung forever at await waitForReady()!
      const outcome = await Promise.race([
        manager
          .analyze(STARTING_FEN, { depth: 6 })
          .then(() => 'resolved')
          .catch((e: Error) => `rejected:${e.message}`),
        new Promise<string>((r) => setTimeout(() => r('HUNG'), 250)),
      ]);
      expect(outcome.startsWith('rejected:')).toBe(true);
      expect(manager.getState()).toBe('Error');
    } finally {
      manager.destroy();
    }
  });

  it('rejects waitForReady() immediately when worker crashes mid-handshake', async () => {
    const mock = createMockWorker({ ignoreIsReadyAfterInit: true });
    const manager = new EngineManager({
      workerFactory: () => mock.worker,
      readyTimeoutMs: 5000,
      emitThrottleMs: 0,
    });

    try {
      await manager.init();
      const analyzePromise = manager.analyze(STARTING_FEN, { depth: 6 });
      await new Promise((r) => setTimeout(r, 15));
      mock.crash('Simulated WASM trap');

      const outcome = await Promise.race([
        analyzePromise
          .then(() => 'resolved')
          .catch((e: Error) => `rejected:${e.message}`),
        new Promise<string>((r) => setTimeout(() => r('HUNG'), 250)),
      ]);
      expect(outcome).toContain('rejected:');
      expect(manager.getState()).toBe('Error');
    } finally {
      manager.destroy();
    }
  });

  it('settles prior search and cancels worker cleanly when analyze(checkmateFen) arrives mid-search', async () => {
    const mock = createMockWorker({ ignoreStop: true });
    const manager = new EngineManager({
      workerFactory: () => mock.worker,
      stopTimeoutMs: 100,
      readyTimeoutMs: 200,
      emitThrottleMs: 0,
    });

    try {
      await manager.init();
      const firstSearch = manager.analyze(STARTING_FEN, { depth: 12 });
      await new Promise((r) => setTimeout(r, 20));
      expect(manager.getState()).toBe('Searching');

      // Checkmate position after Qxa8#
      const mateFen = 'Q5k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1';
      const mateSnap = await manager.analyze(mateFen, { depth: 10 });
      expect(mateSnap.state).toBe('Ready');
      expect(mateSnap.bestMove).toBeNull();
      expect(mock.sent).toContain('stop');

      // First search MUST settle promptly rather than leaking forever
      const firstOutcome = await Promise.race([
        firstSearch.then(() => 'resolved'),
        new Promise<string>((r) => setTimeout(() => r('HUNG'), 200)),
      ]);
      expect(firstOutcome).toBe('resolved');
    } finally {
      manager.destroy();
    }
  });

  it('handles rapid consecutive capture analyze() calls without leaking hung promises', async () => {
    const mock = createMockWorker({ ignoreStop: false });
    const manager = new EngineManager({
      workerFactory: () => mock.worker,
      stopTimeoutMs: 100,
      readyTimeoutMs: 200,
      emitThrottleMs: 0,
    });

    try {
      await manager.init();
      const fen1 = 'rnbqkbnr/ppp1pppp/8/3P4/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2';
      const fen2 = 'rnb1kbnr/ppp1pppp/8/3q4/8/2N5/PPPP1PPP/R1BQKBNR b KQkq - 1 3';
      const fen3 = 'rnb1kbnr/ppp1pppp/8/8/8/2N5/PPPP1PPP/R1BQKBNR w KQkq - 0 4';

      const p1 = manager.analyze(fen1, { depth: 10 });
      await new Promise((r) => setTimeout(r, 15));
      const p2 = manager.analyze(fen2, { depth: 10 });
      const p3 = manager.analyze(fen3, { depth: 10 });

      await new Promise((r) => setTimeout(r, 30));
      mock.emit('bestmove b1c3');

      const [r1, r2, r3] = await Promise.race([
        Promise.all([p1, p2, p3]),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('HUNG')), 400)),
      ]);
      expect(r1).toBeTruthy();
      expect(r2).toBeTruthy();
      expect(r3.bestMove).toBe('b1c3');
      expect(r3.fen).toBe(fen3);
      expect(manager.getState()).toBe('Ready');
    } finally {
      manager.destroy();
    }
  });

  it('runs a multi-capture game loop against real Stockfish 19 Lite WASM with zero hangs', async () => {
    const pkgJs = path.resolve(
      process.cwd(),
      'node_modules/stockfish/bin/stockfish-19-lite-single.js'
    );
    const proc = spawn(process.execPath, [pkgJs], { stdio: ['pipe', 'pipe', 'pipe'] });
    const nodeWorker: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage: (msg: unknown) => proc.stdin.write(`${String(msg)}\n`),
      terminate: () => proc.kill(),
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
      readyTimeoutMs: 5000,
    });

    try {
      await manager.init();
      const chess = new Chess();

      // Player plays 1. e4, then engine replies, play up to a forced capture sequence
      executeMove(chess, 'e2', 'e4');
      const r1 = await manager.analyze(chess.fen(), { depth: 5, moveTimeMs: 600, skillLevel: 10 });
      expect(r1.bestMove).toBeTruthy();
      const m1 = uciToMoveObj(r1.bestMove!)!;
      expect(executeMove(chess, m1.from, m1.to, m1.promotion)).not.toBeNull();

      // Set up a fresh capture position (Scandinavian exd5 + Black reply + another capture)
      const capGame = new Chess();
      executeMove(capGame, 'e2', 'e4');
      executeMove(capGame, 'd7', 'd5');
      expect(executeMove(capGame, 'e4', 'd5')?.isCapture).toBe(true);

      const rCap1 = await manager.analyze(capGame.fen(), {
        depth: 5,
        moveTimeMs: 600,
        skillLevel: 10,
      });
      expect(rCap1.bestMove).toBeTruthy();
      const mc1 = uciToMoveObj(rCap1.bestMove!)!;
      expect(executeMove(capGame, mc1.from, mc1.to, mc1.promotion)).not.toBeNull();
      expect(capGame.turn()).toBe('w');

      // En passant capture followed immediately by real Stockfish reply
      const epGame = new Chess('rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2');
      const ep = executeMove(epGame, 'e5', 'd6');
      expect(ep?.isEnPassant).toBe(true);
      expect(epGame.get('d5')).toBeUndefined();
      const rEp = await manager.analyze(epGame.fen(), {
        depth: 5,
        moveTimeMs: 600,
        skillLevel: 10,
      });
      expect(rEp.bestMove).toBeTruthy();
      const mEp = uciToMoveObj(rEp.bestMove!)!;
      expect(executeMove(epGame, mEp.from, mEp.to, mEp.promotion)).not.toBeNull();
      expect(epGame.turn()).toBe('w');

      // Promotion capture check (Q/R/B/N) followed by Stockfish reply
      const promoGame = new Chess('3r2k1/4P3/8/8/8/8/8/4K3 w - - 0 1');
      const promo = executeMove(promoGame, 'e7', 'd8', 'q');
      expect(promo?.isPromotionCapture).toBe(true);
      const rPromo = await manager.analyze(promoGame.fen(), {
        depth: 5,
        moveTimeMs: 600,
        skillLevel: 10,
      });
      expect(rPromo.bestMove).toBeTruthy();
      const mPromo = uciToMoveObj(rPromo.bestMove!)!;
      expect(executeMove(promoGame, mPromo.from, mPromo.to, mPromo.promotion)).not.toBeNull();
    } finally {
      manager.destroy();
      proc.kill();
    }
  });
});
