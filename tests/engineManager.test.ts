import { describe, expect, it } from 'vitest';
import path from 'path';
import { spawn } from 'child_process';
import { EngineManager, WorkerLike } from '../src/engine/engineManager';
import { STARTING_FEN } from '../src/chess/rules';

class MockStockfishWorker implements WorkerLike {
  public onmessage: ((ev: { data: unknown }) => void) | null = null;
  public onerror: ((ev: { message?: string; error?: unknown }) => void) | null = null;
  public sent: string[] = [];
  public terminated = false;
  private searching = false;

  postMessage(message: unknown) {
    const cmd = String(message);
    this.sent.push(cmd);

    if (cmd === 'uci') {
      setTimeout(() => {
        this.emit('id name MockStockfish');
        this.emit('uciok');
      }, 5);
    } else if (cmd === 'isready') {
      setTimeout(() => this.emit('readyok'), 5);
    } else if (cmd.startsWith('go ')) {
      this.searching = true;
      setTimeout(() => {
        if (!this.searching) return;
        this.emit('info depth 10 seldepth 12 multipv 1 score cp 28 nodes 12000 nps 240000 pv e2e4 e7e5');
        this.emit('info depth 10 seldepth 12 multipv 2 score cp 15 nodes 12000 nps 240000 pv d2d4 d7d5');
      }, 10);
    } else if (cmd === 'stop') {
      if (this.searching) {
        this.searching = false;
        setTimeout(() => this.emit('bestmove e2e4 ponder e7e5'), 10);
      }
    }
  }

  public emit(line: string) {
    this.onmessage?.({ data: line });
  }

  public crash(msg = 'Simulated worker crash') {
    this.onerror?.({ message: msg });
  }

  terminate() {
    this.terminated = true;
  }
}

describe('EngineManager State Machine', () => {
  it('initializes, streams Multi-PV info, stops cleanly, and restarts without recreating worker', async () => {
    const worker = new MockStockfishWorker();
    const manager = new EngineManager({
      workerFactory: () => worker,
      emitThrottleMs: 0,
    });

    await manager.init();
    expect(manager.getState()).toBe('Ready');

    const states: string[] = [];
    manager.subscribe((s) => states.push(s.state));

    // Start search (don't await bestmove yet)
    const searchPromise = manager.analyze(STARTING_FEN, { depth: 20, multiPV: 2 });
    await new Promise((r) => setTimeout(r, 40));

    const midSnap = manager.getSnapshot();
    expect(midSnap.state).toBe('Searching');
    expect(midSnap.lines.length).toBe(2);
    expect(midSnap.bestMove).toBe('e2e4');

    // STOP cleanly
    await manager.stop();
    await searchPromise;

    const stoppedSnap = manager.getSnapshot();
    expect(stoppedSnap.state).toBe('Stopped');
    expect(stoppedSnap.isFinal).toBe(true);
    expect(stoppedSnap.lines.length).toBe(2); // Preserves last completed lines
    expect(worker.terminated).toBe(false); // Never kills worker on STOP!

    // Reject stale info lines arriving after STOP
    const prevDepth = stoppedSnap.depth;
    worker.emit('info depth 99 multipv 1 score cp 999 pv h2h4');
    expect(manager.getSnapshot().depth).toBe(prevDepth);

    // Can immediately start a new search afterwards
    const secondPromise = manager.analyze(STARTING_FEN, { depth: 12, multiPV: 1 });
    await new Promise((r) => setTimeout(r, 30));
    expect(manager.getState()).toBe('Searching');
    await manager.stop();
    await secondPromise;
    expect(manager.getState()).toBe('Stopped');

    manager.destroy();
  });

  it('transitions to Error on worker crash and recovers on restart()', async () => {
    let instances = 0;
    let current!: MockStockfishWorker;
    const manager = new EngineManager({
      workerFactory: () => {
        instances++;
        current = new MockStockfishWorker();
        return current;
      },
      emitThrottleMs: 0,
    });

    await manager.init();
    expect(instances).toBe(1);
    current.crash('Out of memory');
    expect(manager.getState()).toBe('Error');
    expect(manager.getSnapshot().error).toContain('Out of memory');

    await manager.restart();
    expect(instances).toBe(2);
    expect(manager.getState()).toBe('Ready');
    manager.destroy();
  });
});

describe('Real Stockfish 19 WASM Integration Test', () => {
  it('runs the actual stockfish-19-lite-single.js engine and solves mate-in-1', async () => {
    const fs = await import('fs');
    const publicJs = path.resolve(process.cwd(), 'public/engine/stockfish-19-lite-single.js');
    const publicWasm = path.resolve(process.cwd(), 'public/engine/stockfish-19-lite-single.wasm');
    const pkgJs = path.resolve(process.cwd(), 'node_modules/stockfish/bin/stockfish-19-lite-single.js');
    const pkgWasm = path.resolve(process.cwd(), 'node_modules/stockfish/bin/stockfish-19-lite-single.wasm');

    // Verify browser assets exist in public/engine and match the installed package
    expect(fs.existsSync(publicJs)).toBe(true);
    expect(fs.existsSync(publicWasm)).toBe(true);
    expect(fs.statSync(publicJs).size).toBe(fs.statSync(pkgJs).size);
    expect(fs.statSync(publicWasm).size).toBe(fs.statSync(pkgWasm).size);

    // Run real Stockfish 19 WASM inside a child Node process as a WorkerLike bridge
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
    proc.on('error', (err) => {
      nodeWorker.onerror?.({ message: err.message });
    });

    const manager = new EngineManager({
      workerFactory: () => nodeWorker,
      emitThrottleMs: 0,
      initTimeoutMs: 15000,
    });

    try {
      await manager.init();
      expect(manager.getState()).toBe('Ready');
      expect(manager.getSnapshot().engineName.toLowerCase()).toContain('stockfish');

      // Back rank mate in 1: Ra8#
      const snap = await manager.analyze('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1', {
        depth: 8,
        multiPV: 1,
        hashMB: 16,
      });

      expect(snap.isFinal).toBe(true);
      expect(snap.bestMove).toBe('a1a8');
      expect(snap.lines.length).toBeGreaterThanOrEqual(1);
      expect(snap.lines[0].score.type).toBe('mate');
      expect(snap.lines[0].score.whiteMate).toBe(1);
    } finally {
      manager.destroy();
      proc.kill();
    }
  });
});
