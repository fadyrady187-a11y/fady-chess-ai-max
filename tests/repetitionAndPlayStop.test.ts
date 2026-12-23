import { spawn } from 'child_process';
import { resolve } from 'path';
import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import {
  computeRepetitionDiagnostics,
  getPositionRepetitionKey,
  importPgn,
  STARTING_FEN,
} from '../src/chess/rules';
import { GameController, GameTermination } from '../src/chess/termination';
import { EngineManager, WorkerLike } from '../src/engine/engineManager';

const STOCKFISH_BIN = resolve(
  process.cwd(),
  'node_modules/stockfish/bin/stockfish-19-lite-single.js'
);

function createRealStockfishWorker(): WorkerLike {
  const proc = spawn(process.execPath, [STOCKFISH_BIN], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  const wrapper: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(msg: unknown) {
      if (proc.stdin.writable) {
        proc.stdin.write(`${String(msg)}\n`);
      }
    },
    terminate() {
      try {
        proc.stdin.end();
      } catch {
        // Ignore
      }
      proc.kill('SIGTERM');
    },
  };
  proc.stdout.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim() && wrapper.onmessage) {
        wrapper.onmessage({ data: line });
      }
    }
  });
  proc.on('error', (err) => {
    wrapper.onerror?.({ message: err.message, error: err });
  });
  return wrapper;
}

const THREEFOLD_CYCLE: Array<[string, string]> = [
  ['g1', 'f3'], ['g8', 'f6'],
  ['f3', 'g1'], ['f6', 'g8'],
  ['g1', 'f3'], ['g8', 'f6'],
  ['f3', 'g1'], ['f6', 'g8'],
];

const FIVEFOLD_CYCLE: Array<[string, string]> = [
  ...THREEFOLD_CYCLE,
  ['g1', 'f3'], ['g8', 'f6'],
  ['f3', 'g1'], ['f6', 'g8'],
  ['g1', 'f3'], ['g8', 'f6'],
  ['f3', 'g1'], ['f6', 'g8'],
];

describe('Draw by Repetition — Exact Sequence & Multi-Mode Verification', () => {
  it('ends automatically at threefold repetition on the exact 1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 sequence', () => {
    const controller = new GameController(STARTING_FEN, { autoClaimDraws: true });
    let endedTerm: GameTermination | null = null;
    let endEvents = 0;
    controller.subscribeGameEnded((term) => {
      endedTerm = term;
      endEvents += 1;
    });

    const startDiag = controller.getRepetitionDiagnostics();
    expect(startDiag.occurrences).toBe(1);
    expect(startDiag.threefoldClaimable).toBe(false);
    expect(startDiag.fivefoldAutomatic).toBe(false);

    THREEFOLD_CYCLE.forEach(([from, to], idx) => {
      const res = controller.move(from as never, to as never);
      expect(res, `ply ${idx + 1} (${from}-${to}) must be legal`).not.toBeNull();
    });

    const finalDiag = controller.getRepetitionDiagnostics();
    expect(finalDiag.occurrences).toBe(3);
    expect(finalDiag.halfMoveClock).toBe(8);
    expect(finalDiag.threefoldClaimable).toBe(true);
    expect(finalDiag.fivefoldAutomatic).toBe(false);
    expect(finalDiag.isOver).toBe(true);
    expect(finalDiag.result).toBe('1/2-1/2');
    expect(finalDiag.reasonKey).toBe('drawByRepetition');

    expect(endEvents).toBe(1);
    expect(endedTerm).not.toBeNull();
    expect((endedTerm as unknown as GameTermination).result).toBe('1/2-1/2');
    expect((endedTerm as unknown as GameTermination).reasonKey).toBe('drawByRepetition');

    // Further moves MUST be blocked once drawn
    expect(controller.move('e2', 'e4')).toBeNull();

    // PGN must record 1/2-1/2
    const pgn = controller.getPgn();
    expect(pgn).toContain('[Result "1/2-1/2"]');
    expect(pgn).toContain('1/2-1/2');
  });

  it('independently distinguishes claimable threefold (occ=3) from automatic fivefold (occ=5)', () => {
    const controller = new GameController(STARTING_FEN, { autoClaimDraws: false });

    for (let i = 0; i < 8; i++) {
      const [from, to] = FIVEFOLD_CYCLE[i];
      expect(controller.move(from as never, to as never)).not.toBeNull();
    }

    const atThree = controller.getRepetitionDiagnostics();
    expect(atThree.occurrences).toBe(3);
    expect(atThree.threefoldClaimable).toBe(true);
    expect(atThree.fivefoldAutomatic).toBe(false);
    expect(atThree.isOver).toBe(false);
    expect(controller.isGameOver()).toBe(false);

    // Continue through occurrence 4 -> still ongoing
    for (let i = 8; i < 12; i++) {
      const [from, to] = FIVEFOLD_CYCLE[i];
      expect(controller.move(from as never, to as never)).not.toBeNull();
    }
    const atFour = controller.getRepetitionDiagnostics();
    expect(atFour.occurrences).toBe(4);
    expect(atFour.fivefoldAutomatic).toBe(false);
    expect(atFour.isOver).toBe(false);

    // Complete occurrence 5 -> AUTOMATIC fivefold draw!
    for (let i = 12; i < 16; i++) {
      const [from, to] = FIVEFOLD_CYCLE[i];
      expect(controller.move(from as never, to as never)).not.toBeNull();
    }
    const atFive = controller.getRepetitionDiagnostics();
    expect(atFive.occurrences).toBe(5);
    expect(atFive.fivefoldAutomatic).toBe(true);
    expect(atFive.isOver).toBe(true);
    expect(atFive.result).toBe('1/2-1/2');
    expect(atFive.reasonKey).toBe('drawByFivefoldRepetition');
    expect(controller.move('e2', 'e4')).toBeNull();
    expect(controller.getPgn()).toContain('[Result "1/2-1/2"]');
  });

  it('detects repetition in Imported PGNs and Analysis history (even with custom starting FEN) and resets cleanly on New Game', () => {
    const pgn3 = `1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 *`;
    const parsed3 = importPgn(pgn3);
    expect(parsed3.valid).toBe(true);

    const diag3 = computeRepetitionDiagnostics(parsed3.initialFen, parsed3.moves, parsed3.moves.length);
    expect(diag3.diagnostics.occurrences).toBe(3);
    expect(diag3.diagnostics.threefoldClaimable).toBe(true);
    expect(diag3.diagnostics.fivefoldAutomatic).toBe(false);

    // Earlier ply (ply 4) only has 2 occurrences -> NOT threefold
    const diag2 = computeRepetitionDiagnostics(parsed3.initialFen, parsed3.moves, 4);
    expect(diag2.diagnostics.occurrences).toBe(2);
    expect(diag2.diagnostics.threefoldClaimable).toBe(false);

    // Imported 5-occurrence PGN -> automatic fivefold draw!
    const pgn5 = `1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 5. Nf3 Nf6 6. Ng1 Ng8 7. Nf3 Nf6 8. Ng1 Ng8 *`;
    const parsed5 = importPgn(pgn5);
    const diag5 = computeRepetitionDiagnostics(parsed5.initialFen, parsed5.moves, parsed5.moves.length);
    expect(diag5.diagnostics.occurrences).toBe(5);
    expect(diag5.diagnostics.fivefoldAutomatic).toBe(true);
    expect(diag5.status.isOver).toBe(true);
    expect(diag5.status.reasonKey).toBe('drawByFivefoldRepetition');

    // Custom starting FEN repetition (where chess.js header.FEN is empty on plain Chess(fen))
    const customFen = '4k3/8/8/8/8/8/8/4K2R w - - 0 1';
    const customCtrl = new GameController(customFen, { autoClaimDraws: false });
    const seq: Array<[string, string]> = [
      ['h1', 'h2'], ['e8', 'f8'],
      ['h2', 'h1'], ['f8', 'e8'],
      ['h1', 'h2'], ['e8', 'f8'],
      ['h2', 'h1'], ['f8', 'e8'],
      ['h1', 'h2'], ['e8', 'f8'],
      ['h2', 'h1'], ['f8', 'e8'],
      ['h1', 'h2'], ['e8', 'f8'],
      ['h2', 'h1'], ['f8', 'e8'],
    ];
    for (const [f, t] of seq) {
      expect(customCtrl.move(f as never, t as never)).not.toBeNull();
    }
    expect(customCtrl.getRepetitionDiagnostics().occurrences).toBe(5);
    expect(customCtrl.getStatus().reasonKey).toBe('drawByFivefoldRepetition');

    // Resetting for a new game MUST clear repetition history
    customCtrl.reset(STARTING_FEN);
    expect(customCtrl.isGameOver()).toBe(false);
    expect(customCtrl.getRepetitionDiagnostics().occurrences).toBe(1);
    expect(customCtrl.getRepetitionDiagnostics().halfMoveClock).toBe(0);
  });

  it('includes en passant square in position repetition key only when legally capturable', () => {
    // 1. e4: no black pawn can capture en passant -> excluded
    const noLegalEp = new Chess();
    noLegalEp.move('e4');
    expect(getPositionRepetitionKey(noLegalEp).endsWith(' -')).toBe(true);

    // Pinned illegal en passant: FEN explicitly contains d6, but White pawn e5 is pinned to king e1 by Black rook e7
    const pinnedEpFen = '4k3/4r3/8/3pP3/8/8/8/4K3 w - d6 0 1';
    const pinnedEp = new Chess(pinnedEpFen);
    expect(pinnedEp.moves({ verbose: true }).some((m) => m.flags.includes('e'))).toBe(false);
    expect(getPositionRepetitionKey(pinnedEp).endsWith(' -')).toBe(true);

    // 1. e4 a6 2. e5 d5: Black pawn just double-stepped beside White's e5 pawn -> legal EP d6 MUST be included
    const withLegalEp = new Chess();
    withLegalEp.move('e4');
    withLegalEp.move('a6');
    withLegalEp.move('e5');
    withLegalEp.move('d5');
    expect(getPositionRepetitionKey(withLegalEp).endsWith(' d6')).toBe(true);
  });
});

describe('Play Mode Stop & Resume Engine — Owner Isolation (Real Stockfish WASM)', () => {
  it('cancels strictly Play search on Stop, rejects stopped move, ignores foreign owner stop, and resumes with exactly one legal move', async () => {
    const manager = new EngineManager({
      workerFactory: createRealStockfishWorker,
      emitThrottleMs: 0,
      enableDebugLog: true,
    });
    const controller = new GameController(STARTING_FEN, { autoClaimDraws: true });

    try {
      await manager.init();

      // Human makes a legal move (1. e4)
      const humanMove = controller.move('e2', 'e4');
      expect(humanMove).not.toBeNull();
      const fenAfterHuman = controller.getFen();

      // Engine starts thinking for Black under owner 'play'
      const searchPromise = manager.analyze(
        fenAfterHuman,
        { depth: 18, moveTimeMs: 8000, multiPV: 1, hashMB: 16, skillLevel: 20 },
        'play'
      );

      // Wait until genuinely searching
      const waitStart = Date.now();
      while (manager.getState() !== 'Searching' && Date.now() - waitStart < 3000) {
        await new Promise((r) => setTimeout(r, 15));
      }
      expect(manager.getState()).toBe('Searching');

      // Foreign owner ('analysis') calling stop MUST NOT cancel Play's active search
      await manager.stop('analysis');
      expect(manager.getState()).toBe('Searching');

      // Play owner calls stop -> cancels the exact active search
      await manager.stop('play');
      const stoppedSnap = await searchPromise;
      expect(stoppedSnap.wasStopped).toBe(true);
      expect(stoppedSnap.bestMove).toBeNull();
      expect(manager.getState()).toBe('Stopped');

      // Board position and side to move MUST remain completely unchanged
      expect(controller.getFen()).toBe(fenAfterHuman);
      expect(controller.getTurn()).toBe('b');

      // Confirm no automatic restart occurs during idle wait
      await new Promise((r) => setTimeout(r, 250));
      expect(manager.getState()).toBe('Stopped');
      expect(controller.getMoves().length).toBe(1);

      // Resume Engine -> Stockfish makes strictly ONE legal response
      const resumeSnap = await manager.analyze(
        fenAfterHuman,
        { depth: 6, moveTimeMs: 1500, multiPV: 1, hashMB: 16, skillLevel: 20 },
        'play'
      );
      expect(resumeSnap.wasStopped).toBe(false);
      expect(resumeSnap.bestMove).toBeTruthy();

      const mv = resumeSnap.bestMove!;
      const applied = controller.move(
        mv.slice(0, 2) as never,
        mv.slice(2, 4) as never,
        mv.length >= 5 ? (mv[4] as never) : undefined
      );
      expect(applied).not.toBeNull();
      expect(controller.getMoves().length).toBe(2);
      expect(controller.getTurn()).toBe('w');

      const diag = manager.getDiagnostics();
      expect(diag.uciCommands.some((c) => c.text === 'stop')).toBe(true);
      expect(diag.stoppedBestMovesRejected).toBeGreaterThanOrEqual(1);
    } finally {
      manager.destroy();
    }
  });
});
