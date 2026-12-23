import React, { useEffect, useRef } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
} from 'lucide-react';
import { MoveClassification } from '../types/chess';

export interface MoveListItem {
  ply: number;
  san: string;
  classification?: MoveClassification;
}

interface MoveListProps {
  moves: MoveListItem[];
  currentPly: number;
  onSelectPly: (ply: number) => void;
  emptyText?: string;
  showNav?: boolean;
  maxHeightClass?: string;
  navLabels?: {
    first: string;
    prev: string;
    next: string;
    last: string;
  };
}

const CLASS_STYLES: Record<MoveClassification, { symbol: string; color: string }> = {
  brilliant: { symbol: '!!', color: 'text-cyan-600 dark:text-cyan-400' },
  great: { symbol: '!', color: 'text-sky-600 dark:text-sky-400' },
  best: { symbol: '★', color: 'text-emerald-600 dark:text-emerald-400' },
  excellent: { symbol: '', color: 'text-emerald-500 dark:text-emerald-300' },
  good: { symbol: '', color: '' },
  book: { symbol: 'BK', color: 'text-amber-700 dark:text-amber-400' },
  inaccuracy: { symbol: '?!', color: 'text-amber-600 dark:text-amber-400' },
  mistake: { symbol: '?', color: 'text-orange-600 dark:text-orange-400' },
  blunder: { symbol: '??', color: 'text-red-600 dark:text-red-400' },
  missedWin: { symbol: 'MW', color: 'text-rose-600 dark:text-rose-400' },
};

/**
 * Computes a new `scrollTop` strictly for the move list's own scrollable container.
 * Never scrolls ancestor containers or `window`, preventing mobile viewport jumps
 * when a move is played or an engine reply arrives.
 * Returns `null` when no scroll adjustment is needed.
 */
export function computeMoveListScrollTop(params: {
  containerTop: number;
  containerBottom: number;
  containerScrollTop: number;
  containerScrollHeight: number;
  containerClientHeight: number;
  itemTop: number;
  itemBottom: number;
  paddingPx?: number;
}): number | null {
  const {
    containerTop,
    containerBottom,
    containerScrollTop,
    containerScrollHeight,
    containerClientHeight,
    itemTop,
    itemBottom,
    paddingPx = 6,
  } = params;

  if (containerScrollHeight <= containerClientHeight + 1) {
    return null;
  }

  const maxScrollTop = Math.max(0, containerScrollHeight - containerClientHeight);
  const clamp = (v: number) => Math.max(0, Math.min(maxScrollTop, v));

  if (itemTop < containerTop + paddingPx) {
    return clamp(containerScrollTop + (itemTop - containerTop - paddingPx));
  }
  if (itemBottom > containerBottom - paddingPx) {
    return clamp(containerScrollTop + (itemBottom - containerBottom + paddingPx));
  }
  return null;
}

export const MoveList: React.FC<MoveListProps> = ({
  moves,
  currentPly,
  onSelectPly,
  emptyText = 'No moves yet.',
  showNav = true,
  maxHeightClass = 'max-h-56',
  navLabels,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (currentPly <= 0) return;
    const container = scrollContainerRef.current;
    const activeEl = activeRef.current;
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
    });
    if (nextScrollTop !== null) {
      container.scrollTop = nextScrollTop;
    }
  }, [currentPly]);

  const rows: Array<{ moveNum: number; white: MoveListItem; black?: MoveListItem }> = [];
  for (let i = 0; i < moves.length; i += 2) {
    rows.push({
      moveNum: Math.floor(i / 2) + 1,
      white: moves[i],
      black: moves[i + 1],
    });
  }

  const renderMoveBtn = (item: MoveListItem) => {
    const active = currentPly === item.ply;
    const cls = item.classification ? CLASS_STYLES[item.classification] : null;
    return (
      <button
        ref={active ? activeRef : null}
        type="button"
        onClick={() => onSelectPly(item.ply)}
        className={`w-full text-start px-2 py-1 rounded font-mono text-xs tabular-nums transition-colors flex items-center justify-between gap-1 ${
          active
            ? 'bg-emerald-600 text-white font-semibold'
            : 'hover:bg-slate-100 dark:hover:bg-[#222C36] text-slate-800 dark:text-slate-200'
        }`}
      >
        <span>{item.san}</span>
        {cls?.symbol && (
          <span className={`text-[10px] font-bold ${active ? 'text-white/90' : cls.color}`}>
            {cls.symbol}
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl overflow-hidden">
      <div
        ref={scrollContainerRef}
        dir="ltr"
        className={`overflow-y-auto overscroll-contain thin-scroll p-2 ${maxHeightClass}`}
      >
        {rows.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 px-2 py-4 text-center">
            {emptyText}
          </p>
        ) : (
          <table className="w-full border-collapse">
            <tbody>
              {rows.map((r) => (
                <tr key={r.moveNum}>
                  <td className="w-9 font-mono text-[11px] tabular-nums text-slate-400 px-1.5 py-0.5 select-none">
                    {r.moveNum}.
                  </td>
                  <td className="w-[44%] pr-1 py-0.5">{renderMoveBtn(r.white)}</td>
                  <td className="w-[44%] py-0.5">{r.black ? renderMoveBtn(r.black) : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {showNav && (
        <div
          dir="ltr"
          className="grid grid-cols-4 border-t border-slate-200 dark:border-[#26303B] divide-x divide-slate-200 dark:divide-[#26303B]"
        >
          <button
            type="button"
            onClick={() => onSelectPly(0)}
            disabled={currentPly <= 0}
            className="py-2 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1F2933] disabled:opacity-35 transition-colors"
            aria-label={navLabels?.first ?? 'First move'}
          >
            <ChevronsLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onSelectPly(Math.max(0, currentPly - 1))}
            disabled={currentPly <= 0}
            className="py-2 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1F2933] disabled:opacity-35 transition-colors"
            aria-label={navLabels?.prev ?? 'Previous move'}
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onSelectPly(Math.min(moves.length, currentPly + 1))}
            disabled={currentPly >= moves.length}
            className="py-2 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1F2933] disabled:opacity-35 transition-colors"
            aria-label={navLabels?.next ?? 'Next move'}
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onSelectPly(moves.length)}
            disabled={currentPly >= moves.length}
            className="py-2 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1F2933] disabled:opacity-35 transition-colors"
            aria-label={navLabels?.last ?? 'Last move'}
          >
            <ChevronsRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
};
