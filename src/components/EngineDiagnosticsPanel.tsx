import React, { useEffect, useState } from 'react';
import { getSharedEngineDiagnostics, SharedEngineDiagnostics } from '../engine/engineService';

interface BrowserMemoryInfo {
  usedJSHeapSize: number;
  totalJSHeapSize: number;
}

function readBrowserMemory(): BrowserMemoryInfo | null {
  const perf = performance as Performance & { memory?: BrowserMemoryInfo };
  if (!perf?.memory) return null;
  return perf.memory;
}

function fmtTime(ts: number): string {
  if (!ts) return '—';
  const d = new Date(ts);
  return d.toISOString().slice(11, 23);
}

/**
 * Development-only Stockfish, UCI, PGN & memory diagnostics overlay.
 * Completely gated by `import.meta.env.DEV` at call sites so it is never
 * shipped or exposed in production builds.
 */
export const EngineDiagnosticsPanel: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<'state' | 'events' | 'uci' | 'errors'>('state');
  const [diag, setDiag] = useState<SharedEngineDiagnostics | null>(null);
  const [mem, setMem] = useState<BrowserMemoryInfo | null>(null);

  useEffect(() => {
    if (!open) return;
    const tick = () => {
      setDiag(getSharedEngineDiagnostics());
      setMem(readBrowserMemory());
    };
    tick();
    const id = setInterval(tick, 500);
    return () => clearInterval(id);
  }, [open]);

  if (!import.meta.env.DEV) return null;

  return (
    <div
      dir="ltr"
      className="fixed bottom-16 lg:bottom-3 left-3 z-40 text-[11px] font-mono"
    >
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="px-2 py-1 rounded bg-slate-900/85 text-emerald-300 border border-emerald-500/30 hover:bg-slate-800 shadow-sm"
        >
          Engine Diag
        </button>
      ) : (
        <div className="w-80 max-w-[92vw] rounded-lg bg-slate-950/95 text-slate-200 border border-slate-700 p-2.5 shadow-xl space-y-2">
          <div className="flex items-center justify-between border-b border-slate-800 pb-1">
            <span className="font-semibold text-emerald-400">Engine Diagnostics (DEV)</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-slate-400 hover:text-white px-1"
              aria-label="Close diagnostics"
            >
              ×
            </button>
          </div>

          <div className="flex gap-1 text-[10px]">
            {(['state', 'events', 'uci', 'errors'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setSection(tab)}
                className={`px-2 py-0.5 rounded uppercase ${
                  section === tab
                    ? 'bg-emerald-600/30 text-emerald-300 border border-emerald-500/40'
                    : 'bg-slate-900 text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          {!diag ? (
            <p className="text-slate-400">No engine initialized yet.</p>
          ) : section === 'state' ? (
            <div className="space-y-1">
              <Row label="Owner (tab/search)" value={`${diag.owner} / ${diag.activeSearchOwner ?? 'none'}`} />
              <Row label="State" value={diag.state} />
              <Row label="Side to move" value={diag.sideToMove === 'w' ? 'White (w)' : 'Black (b)'} />
              <Row label="Worker gen" value={String(diag.workerGeneration)} />
              <Row label="Active workers" value={`${diag.activeWorkers} (${diag.workersSpawned}/${diag.workersTerminated})`} />
              <Row label="Active search ID" value={String(diag.activeSearchId)} />
              <Row label="Active searches" value={String(diag.activeSearchCount)} />
              <Row label="Stop req / UCI stop" value={`${diag.stopRequestsReceived} / ${diag.uciStopCommandsSent}`} />
              <Row label="bestmove received" value={diag.bestMoveReceived ? 'YES' : 'NO'} />
              <Row label="Dup / Stop rej." value={`${diag.duplicateBestMovesRejected} / ${diag.stoppedBestMovesRejected}`} />
              <Row label="Search start" value={fmtTime(diag.searchStartTime)} />
              <Row label="Search stop" value={fmtTime(diag.searchStopTime)} />
              <Row label="Search duration" value={`${diag.currentSearchDurationMs} ms`} />
              <Row label="Responses / UI" value={`${diag.responsesReceived} / ${diag.uiUpdatesEmitted}`} />
              <Row label="Position changes" value={String(diag.positionChanges)} />
              <Row label="Stop timeouts" value={String(diag.stopTimeouts)} />
              <Row label="SAN cache" value={`${diag.sanCacheSize}/64`} />
              <Row
                label="Waiters (bm/stop/rdy)"
                value={`${diag.pendingBestMoveResolvers}/${diag.pendingStopResolvers}/${diag.pendingReadyWaiters}`}
              />
              {diag.currentFen && (
                <div className="pt-1 border-t border-slate-800">
                  <span className="text-slate-400 block">FEN:</span>
                  <span className="text-[10px] text-slate-200 break-all">{diag.currentFen}</span>
                </div>
              )}
              {mem && (
                <Row
                  label="JS Heap"
                  value={`${(mem.usedJSHeapSize / 1048576).toFixed(1)} / ${(mem.totalJSHeapSize / 1048576).toFixed(1)} MB`}
                />
              )}
            </div>
          ) : section === 'events' ? (
            <div className="space-y-1 max-h-56 overflow-y-auto thin-scroll text-[10px]">
              {diag.events.length === 0 ? (
                <p className="text-slate-500">No events recorded yet.</p>
              ) : (
                diag.events.slice(-25).reverse().map((e, i) => (
                  <div key={`${e.ts}-${i}`} className="border-b border-slate-800/70 pb-1">
                    <div className="flex items-center justify-between gap-1">
                      <span
                        className={
                          e.kind === 'bestmove-accepted'
                            ? 'text-emerald-400 font-semibold'
                            : e.kind === 'bestmove-rejected' || e.kind === 'stop-timeout-respawn'
                            ? 'text-amber-400 font-semibold'
                            : e.kind === 'game-over'
                            ? 'text-sky-400 font-semibold'
                            : 'text-slate-200'
                        }
                      >
                        {e.kind}
                      </span>
                      <span className="text-slate-500">[{fmtTime(e.ts)}]</span>
                    </div>
                    <p className="text-slate-300 break-all">
                      {e.owner ? `[${e.owner}] ` : ''}
                      {e.searchId !== undefined ? `#${e.searchId} ` : ''}
                      {e.workerGeneration !== undefined ? `w${e.workerGeneration} ` : ''}
                      {e.sideToMove ? `${e.sideToMove} ` : ''}
                      {e.move ? `mv=${e.move} ` : ''}
                      [{e.workerState}]
                      {e.reason ? ` — ${e.reason}` : ''}
                    </p>
                  </div>
                ))
              )}
            </div>
          ) : section === 'uci' ? (
            <div className="space-y-1.5 max-h-56 overflow-y-auto thin-scroll text-[10px]">
              <div>
                <p className="text-emerald-400 font-semibold mb-0.5">Commands sent ({diag.uciCommands.length})</p>
                {diag.uciCommands.slice(-10).reverse().map((e, i) => (
                  <p key={`${e.ts}-${i}`} className="text-slate-300 truncate">
                    [{fmtTime(e.ts)}] &gt; {e.text}
                  </p>
                ))}
              </div>
              <div className="border-t border-slate-800 pt-1">
                <p className="text-sky-400 font-semibold mb-0.5">Responses ({diag.uciResponses.length})</p>
                {diag.uciResponses.slice(-10).reverse().map((e, i) => (
                  <p key={`${e.ts}-${i}`} className={`${e.dir === 'err' ? 'text-red-400' : 'text-slate-300'} truncate`}>
                    [{fmtTime(e.ts)}] &lt; {e.text}
                  </p>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-1 max-h-48 overflow-y-auto thin-scroll text-[10px]">
              <Row label="Last worker error" value={diag.lastWorkerError ?? 'none'} />
              <div className="border-t border-slate-800 pt-1">
                <p className="text-amber-400 font-semibold mb-0.5">PGN errors ({diag.pgnErrors.length})</p>
                {diag.pgnErrors.length === 0 ? (
                  <p className="text-slate-500">None recorded.</p>
                ) : (
                  diag.pgnErrors.slice().reverse().map((e, i) => (
                    <p key={`${e.ts}-${i}`} className="text-red-300 break-words">
                      [{fmtTime(e.ts)}] {e.text}
                    </p>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const Row: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="flex items-center justify-between gap-2">
    <span className="text-slate-400 shrink-0">{label}</span>
    <span className="text-slate-100 tabular-nums truncate">{value}</span>
  </div>
);
