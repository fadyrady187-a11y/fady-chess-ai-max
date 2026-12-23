import React, { useEffect, useMemo, useRef } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
} from 'lucide-react';
import { formatEvalLabel } from '../analysis/classifier';
import { computeMoveListScrollTop } from './MoveList';
import { Color, MoveClassification, ReviewMove } from '../types/chess';

export type ReviewMoveFilter =
  | 'all'
  | 'w'
  | 'b'
  | 'brilliant'
  | 'great'
  | 'inaccuracy'
  | 'mistake'
  | 'blunder'
  | 'missedWin';

export interface ReviewMoveEntry {
  ply: number;
  moveNumber: number;
  color: Color;
  san: string;
  review?: ReviewMove;
}

interface ReviewMoveListProps {
  entries: ReviewMoveEntry[];
  currentPly: number;
  filter: ReviewMoveFilter;
  onFilterChange: (f: ReviewMoveFilter) => void;
  onSelectPly: (ply: number) => void;
  whiteName: string;
  blackName: string;
  labels: {
    moveWord: string;
    white: string;
    black: string;
    emptyText: string;
    noFilterMatches: string;
    startPos: string;
    filters: Record<ReviewMoveFilter, string>;
    classifications: Record<MoveClassification, string>;
    first: string;
    prev: string;
    next: string;
    last: string;
    prelimTag: string;
  };
}

const FILTER_ORDER: ReviewMoveFilter[] = [
  'all',
  'w',
  'b',
  'brilliant',
  'great',
  'inaccuracy',
  'mistake',
  'blunder',
  'missedWin',
];

const CLASS_BADGE_COLORS: Record<MoveClassification, string> = {
  brilliant: 'text-cyan-600 dark:text-cyan-400',
  great: 'text-sky-600 dark:text-sky-400',
  best: 'text-emerald-600 dark:text-emerald-400',
  excellent: 'text-emerald-500 dark:text-emerald-300',
  good: 'text-slate-600 dark:text-slate-300',
  book: 'text-amber-700 dark:text-amber-400',
  inaccuracy: 'text-amber-600 dark:text-amber-400',
  mistake: 'text-orange-600 dark:text-orange-400',
  blunder: 'text-red-600 dark:text-red-400',
  missedWin: 'text-rose-600 dark:text-rose-400',
};

const CLASS_BORDER_ACCENT: Record<MoveClassification, string> = {
  brilliant: 'border-s-cyan-500',
  great: 'border-s-sky-500',
  best: 'border-s-emerald-500',
  excellent: 'border-s-emerald-400',
  good: 'border-s-slate-300 dark:border-s-slate-600',
  book: 'border-s-amber-600',
  inaccuracy: 'border-s-amber-500',
  mistake: 'border-s-orange-500',
  blunder: 'border-s-red-500',
  missedWin: 'border-s-rose-500',
};

export function filterReviewMoveEntries(
  entries: ReviewMoveEntry[],
  filter: ReviewMoveFilter
): ReviewMoveEntry[] {
  if (filter === 'all') return entries;
  if (filter === 'w' || filter === 'b') {
    return entries.filter((e) => e.color === filter);
  }
  return entries.filter((e) => e.review?.classification === filter);
}

export const ReviewMoveList: React.FC<ReviewMoveListProps> = ({
  entries,
  currentPly,
  filter,
  onFilterChange,
  onSelectPly,
  whiteName,
  blackName,
  labels,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const activeBtnRef = useRef<HTMLButtonElement | null>(null);

  const filteredEntries = useMemo(
    () => filterReviewMoveEntries(entries, filter),
    [entries, filter]
  );

  // Group filtered entries by move number while preserving chronological order
  const groupedByMove = useMemo(() => {
    const groups: Array<{ moveNumber: number; items: ReviewMoveEntry[] }> = [];
    for (const entry of filteredEntries) {
      const last = groups[groups.length - 1];
      if (last && last.moveNumber === entry.moveNumber) {
        last.items.push(entry);
      } else {
        groups.push({ moveNumber: entry.moveNumber, items: [entry] });
      }
    }
    return groups;
  }, [filteredEntries]);

  // Keep selected move visible inside the move list container ONLY (never scroll page/window)
  useEffect(() => {
    if (currentPly <= 0) return;
    const container = scrollContainerRef.current;
    const activeEl = activeBtnRef.current;
    if (!container || !activeEl) return;

    const cRect = container.getBoundingClientRect();
    const aRect = activeEl.getBoundingClientRect();
    const nextScrollTop = computeMoveListScrollTop({
      containerTop: cRect.top,
      containerBottom: cRect.bottom,
      containerScrollTop: container.scrollTop,
      containerScrollHeight: container.scrollHeight,
      containerClientHeight: container.clientHeight,
      itemTop: aRect.top,
      itemBottom: aRect.bottom,
      paddingPx: 10,
    });
    if (nextScrollTop !== null) {
      container.scrollTop = nextScrollTop;
    }
  }, [currentPly, filter]);

  const currentEntry = currentPly > 0 ? entries[currentPly - 1] : null;
  const totalMoves = entries.length;

  return (
    <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl overflow-hidden">
      {/* Header with current move number & side */}
      <div className="px-3 py-2 border-b border-slate-200 dark:border-[#26303B] flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          {currentEntry ? (
            <>
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 border ${
                  currentEntry.color === 'w'
                    ? 'bg-white border-slate-400'
                    : 'bg-slate-900 border-slate-500 dark:bg-slate-950 dark:border-slate-400'
                }`}
                aria-hidden="true"
              />
              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {labels.moveWord}{' '}
                <span dir="ltr" className="font-mono tabular-nums">
                  {currentEntry.moveNumber}
                  {currentEntry.color === 'b' ? '...' : '.'} {currentEntry.san}
                </span>
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                · {currentEntry.color === 'w' ? labels.white : labels.black}
              </span>
            </>
          ) : (
            <span className="font-medium text-slate-500 dark:text-slate-400">
              {labels.startPos}
            </span>
          )}
        </div>
        <span dir="ltr" className="font-mono tabular-nums text-[11px] text-slate-400 shrink-0">
          {currentPly}/{totalMoves}
        </span>
      </div>

      {/* Filter bar (horizontally scrollable on mobile, zero page overflow) */}
      <div className="px-2 py-2 border-b border-slate-100 dark:border-[#202A34] flex items-center gap-1.5 overflow-x-auto thin-scroll">
        {FILTER_ORDER.map((f) => {
          const active = filter === f;
          const count =
            f === 'all'
              ? entries.length
              : filterReviewMoveEntries(entries, f).length;
          return (
            <button
              key={f}
              type="button"
              data-testid={`review-filter-${f}`}
              onClick={() => onFilterChange(f)}
              className={`px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors border ${
                active
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-slate-50 dark:bg-[#0F1419] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-[#26303B] hover:bg-slate-100 dark:hover:bg-[#1F2933]'
              }`}
            >
              {labels.filters[f]}
              {count > 0 && f !== 'all' ? (
                <span
                  dir="ltr"
                  className={`ms-1 font-mono tabular-nums text-[10px] ${
                    active ? 'text-white/85' : 'text-slate-400'
                  }`}
                >
                  {count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Grouped White/Black Move List */}
      <div
        ref={scrollContainerRef}
        data-testid="review-move-list-scroll"
        className="overflow-y-auto overscroll-contain thin-scroll max-h-80 sm:max-h-96 p-2 space-y-2"
      >
        {entries.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 px-2 py-6 text-center">
            {labels.emptyText}
          </p>
        ) : groupedByMove.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 px-2 py-6 text-center">
            {labels.noFilterMatches}
          </p>
        ) : (
          groupedByMove.map((group) => (
            <div
              key={group.moveNumber}
              className="rounded-lg border border-slate-100 dark:border-[#222C36] overflow-hidden"
            >
              <div className="px-2.5 py-1 bg-slate-50 dark:bg-[#121820] text-[10px] font-bold tracking-wide text-slate-500 dark:text-slate-400 uppercase flex items-center justify-between">
                <span>
                  {labels.moveWord}{' '}
                  <span dir="ltr" className="font-mono tabular-nums">
                    {group.moveNumber}
                  </span>
                </span>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-[#202A34]">
                {group.items.map((item) => {
                  const isActive = currentPly === item.ply;
                  const cls = item.review?.classification;
                  const evalLabel = item.review
                    ? formatEvalLabel(
                        item.review.evalAfterWhiteCp,
                        item.review.evalAfterMate
                      )
                    : null;
                  const isWhite = item.color === 'w';
                  const sideLabel = isWhite ? labels.white : labels.black;
                  const playerName = isWhite ? whiteName : blackName;

                  return (
                    <button
                      key={item.ply}
                      ref={isActive ? activeBtnRef : null}
                      type="button"
                      data-testid={`review-move-ply-${item.ply}`}
                      onClick={() => onSelectPly(item.ply)}
                      className={`w-full px-2.5 py-2 text-start flex items-center justify-between gap-2 transition-colors border-s-4 ${
                        cls
                          ? CLASS_BORDER_ACCENT[cls]
                          : 'border-s-transparent'
                      } ${
                        isActive
                          ? 'bg-emerald-600 text-white'
                          : 'bg-white dark:bg-[#171E26] hover:bg-slate-50 dark:hover:bg-[#1D2630] text-slate-800 dark:text-slate-100'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-2.5 h-2.5 rounded-full shrink-0 border ${
                            isWhite
                              ? 'bg-white border-slate-400'
                              : 'bg-slate-900 border-slate-500 dark:bg-slate-950 dark:border-slate-400'
                          }`}
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span
                              className={`text-[10px] font-bold uppercase ${
                                isActive
                                  ? 'text-white/85'
                                  : isWhite
                                  ? 'text-slate-600 dark:text-slate-300'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {sideLabel}
                            </span>
                            <span
                              dir="ltr"
                              className="font-mono text-xs font-bold tabular-nums"
                            >
                              {item.moveNumber}
                              {isWhite ? '.' : '...'} {item.san}
                            </span>
                          </div>
                          {playerName && (
                            <p
                              className={`text-[10px] truncate max-w-[140px] ${
                                isActive ? 'text-white/75' : 'text-slate-400 dark:text-slate-500'
                              }`}
                            >
                              {playerName}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-col items-end gap-0.5 shrink-0">
                        {cls && (
                          <span
                            className={`text-[11px] font-semibold leading-tight ${
                              isActive ? 'text-white' : CLASS_BADGE_COLORS[cls]
                            }`}
                          >
                            {labels.classifications[cls]}
                            {item.review?.analysisStage === 'preliminary' ? (
                              <span className="ms-1 text-[9px] opacity-75">
                                ({labels.prelimTag})
                              </span>
                            ) : null}
                          </span>
                        )}
                        {evalLabel && (
                          <span
                            dir="ltr"
                            className={`font-mono text-[11px] tabular-nums ${
                              isActive ? 'text-white/90' : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {evalLabel}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Mobile-friendly navigation bar */}
      <div
        dir="ltr"
        className="grid grid-cols-4 border-t border-slate-200 dark:border-[#26303B] divide-x divide-slate-200 dark:divide-[#26303B]"
      >
        <button
          type="button"
          data-testid="review-nav-first"
          onClick={() => onSelectPly(0)}
          disabled={currentPly <= 0}
          className="py-2.5 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1F2933] disabled:opacity-35 transition-colors"
          aria-label={labels.first}
        >
          <ChevronsLeft className="w-4 h-4" />
        </button>
        <button
          type="button"
          data-testid="review-nav-prev"
          onClick={() => onSelectPly(Math.max(0, currentPly - 1))}
          disabled={currentPly <= 0}
          className="py-2.5 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1F2933] disabled:opacity-35 transition-colors"
          aria-label={labels.prev}
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
        <button
          type="button"
          data-testid="review-nav-next"
          onClick={() => onSelectPly(Math.min(entries.length, currentPly + 1))}
          disabled={currentPly >= entries.length}
          className="py-2.5 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1F2933] disabled:opacity-35 transition-colors"
          aria-label={labels.next}
        >
          <ChevronRight className="w-4 h-4" />
        </button>
        <button
          type="button"
          data-testid="review-nav-last"
          onClick={() => onSelectPly(entries.length)}
          disabled={currentPly >= entries.length}
          className="py-2.5 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1F2933] disabled:opacity-35 transition-colors"
          aria-label={labels.last}
        >
          <ChevronsRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
