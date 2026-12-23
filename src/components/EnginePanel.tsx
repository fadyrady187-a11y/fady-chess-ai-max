import React from 'react';
import { Play, RotateCcw, Square as StopIcon, AlertCircle, Trash2 } from 'lucide-react';
import { formatEvalLabel } from '../analysis/classifier';
import { Translations } from '../localization/translations';
import { EngineLine, EngineSnapshot } from '../types/chess';

interface EnginePanelProps {
  snapshot: EngineSnapshot;
  t: Translations;
  onStart: () => void;
  onStop: () => void;
  onClear?: () => void;
  onRestart: () => void;
  onSelectLine?: (line: EngineLine) => void;
  compact?: boolean;
}

function formatNodes(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export const EnginePanel: React.FC<EnginePanelProps> = ({
  snapshot,
  t,
  onStart,
  onStop,
  onClear,
  onRestart,
  onSelectLine,
  compact = false,
}) => {
  const isSearching = snapshot.state === 'Searching';
  const isStopping = snapshot.state === 'Stopping';
  const isInit = snapshot.state === 'Initializing';
  const isError = snapshot.state === 'Error';
  const isStopped = snapshot.state === 'Stopped';

  const topLine = snapshot.lines[0];
  const stateLabel = t.engine.state[snapshot.state];

  const stateColorClass = isError
    ? 'text-red-600 dark:text-red-400'
    : isSearching
    ? 'text-emerald-600 dark:text-emerald-400'
    : isStopping
    ? 'text-amber-600 dark:text-amber-400'
    : 'text-slate-600 dark:text-slate-400';

  return (
    <section
      aria-label={t.engine.panelTitle}
      className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl overflow-hidden"
    >
      {/* Header row with explicit state text & responsive STOP / Start button */}
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 dark:border-[#26303B]">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {t.engine.panelTitle}
            </h3>
            <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
            <span className={`text-xs font-medium whitespace-nowrap ${stateColorClass}`}>
              {stateLabel}
            </span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5 truncate">
            {t.engine.depth} {snapshot.depth}
            {snapshot.seldepth > snapshot.depth ? `/${snapshot.seldepth}` : ''}
            {' · '}
            {t.engine.nodes} {formatNodes(snapshot.nodes)}
            {snapshot.nps > 0 ? ` · ${formatNodes(snapshot.nps)} ${t.engine.nps}` : ''}
            {isStopped && snapshot.lines.length > 0 ? ` · ${t.engine.stoppedSnapshot}` : ''}
            {isSearching ? ` · ${t.engine.liveUpdating}` : ''}
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {onClear && (snapshot.lines.length > 0 || snapshot.depth > 0) && !isInit && (
            <button
              type="button"
              onClick={onClear}
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#222C36] transition-colors whitespace-nowrap shrink-0"
              aria-label={t.engine.clearAnalysis}
              title={t.engine.clearAnalysis}
              data-testid="engine-clear-btn"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          {isSearching || isStopping || isInit ? (
            <button
              type="button"
              onClick={onStop}
              disabled={isStopping}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-red-600 hover:bg-red-700 disabled:bg-red-600/60 text-white transition-colors whitespace-nowrap shrink-0"
              data-testid="engine-stop-btn"
            >
              <StopIcon className="w-3.5 h-3.5 fill-current" />
              {t.engine.stopAnalysis}
            </button>
          ) : isError ? (
            <button
              type="button"
              onClick={onRestart}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white transition-colors whitespace-nowrap shrink-0"
              data-testid="engine-retry-btn"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {t.engine.retryEngine}
            </button>
          ) : (
            <button
              type="button"
              onClick={onStart}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white transition-colors whitespace-nowrap shrink-0"
              data-testid="engine-start-btn"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              {isStopped ? t.engine.resumeAnalysis : t.engine.startAnalysis}
            </button>
          )}
        </div>
      </div>

      {/* Error Banner */}
      {isError && snapshot.error && (
        <div className="px-4 py-3 bg-red-500/10 border-b border-red-500/20 flex items-start gap-2.5 text-xs text-red-700 dark:text-red-300">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="leading-relaxed">{snapshot.error}</span>
        </div>
      )}

      {/* Primary Summary + Multi-PV Lines */}
      <div className={compact ? 'divide-y divide-slate-100 dark:divide-[#202A34]' : 'divide-y divide-slate-100 dark:divide-[#202A34]'}>
        {snapshot.lines.length === 0 ? (
          <div className="px-4 py-5 text-xs text-slate-500 dark:text-slate-400">
            {isInit
              ? t.common.loading
              : isSearching
              ? `${t.engine.liveUpdating}...`
              : t.engine.noLinesYet}
          </div>
        ) : (
          snapshot.lines.map((line) => {
            const evalLabel = formatEvalLabel(line.score.whiteCp, line.score.whiteMate);
            const isPositive =
              line.score.whiteMate !== undefined
                ? line.score.whiteMate > 0
                : line.score.whiteCp >= 0;

            return (
              <button
                key={line.multipv}
                type="button"
                onClick={() => onSelectLine?.(line)}
                className="w-full text-start px-4 py-2.5 hover:bg-slate-50 dark:hover:bg-[#1E2731] transition-colors flex items-start gap-3"
              >
                <span
                  dir="ltr"
                  className={`font-mono tabular-nums text-xs font-semibold w-14 shrink-0 pt-0.5 ${
                    isPositive
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {evalLabel}
                </span>
                <div className="min-w-0 flex-1">
                  <div
                    dir="ltr"
                    className="font-mono text-xs text-slate-800 dark:text-slate-200 leading-relaxed break-words"
                  >
                    {line.sanPv.length > 0 ? line.sanPv.join(' ') : line.pv.join(' ')}
                  </div>
                </div>
                <span
                  dir="ltr"
                  className="font-mono tabular-nums text-[11px] text-slate-400 shrink-0 pt-0.5"
                >
                  d{line.depth}
                </span>
              </button>
            );
          })
        )}

        {/* Best Move summary strip */}
        {topLine && !compact && (
          <div className="px-4 py-2 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-[#131920]">
            <span>
              {t.engine.bestMove}:{' '}
              <strong dir="ltr" className="font-mono text-slate-800 dark:text-slate-200">
                {topLine.sanPv[0] || snapshot.bestMove || '—'}
              </strong>
            </span>
            <span className="truncate">{t.engine.evalPerspective}</span>
          </div>
        )}
      </div>
    </section>
  );
};
