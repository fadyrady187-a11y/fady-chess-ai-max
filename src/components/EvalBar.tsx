import React from 'react';
import { formatEvalLabel } from '../analysis/classifier';
import { Color } from '../types/chess';

interface EvalBarProps {
  whiteCp: number;
  whiteMate?: number;
  orientation?: Color;
  horizontal?: boolean;
  label?: string;
}

/**
 * Computes White share [4..96]% using a smooth sigmoid curve clamped for clarity.
 */
function evalToPercent(whiteCp: number, whiteMate?: number): number {
  if (whiteMate !== undefined && whiteMate !== 0) {
    return whiteMate > 0 ? 97 : 3;
  }
  const clamped = Math.max(-1000, Math.min(1000, whiteCp));
  const pct = 50 + 50 * (2 / (1 + Math.exp(-0.004 * clamped)) - 1);
  return Math.max(4, Math.min(96, pct));
}

export const EvalBar: React.FC<EvalBarProps> = ({
  whiteCp,
  whiteMate,
  orientation = 'w',
  horizontal = false,
  label,
}) => {
  const whitePct = evalToPercent(whiteCp, whiteMate);
  const evalText = formatEvalLabel(whiteCp, whiteMate);
  const whiteWinning = whiteMate !== undefined ? whiteMate > 0 : whiteCp >= 0;

  if (horizontal) {
    return (
      <div
        dir="ltr"
        className="relative w-full h-6 rounded-md overflow-hidden border border-slate-300 dark:border-[#2B3642] bg-[#1E242B] flex items-center"
        title={label}
      >
        <div
          className="h-full bg-[#ECEFF1] transition-transform duration-300 ease-out origin-left"
          style={{ width: '100%', transform: `scaleX(${whitePct / 100})` }}
        />
        <span
          className={`absolute font-mono text-[11px] font-semibold tabular-nums px-2 ${
            whiteWinning ? 'left-0 text-[#141B22]' : 'right-0 text-[#F1F5F9]'
          }`}
        >
          {evalText}
        </span>
      </div>
    );
  }

  return (
    <div
      dir="ltr"
      className="relative w-7 sm:w-8 self-stretch min-h-[260px] rounded-md overflow-hidden border border-slate-300 dark:border-[#2B3642] bg-[#1C232A] shrink-0"
      title={label}
    >
      <div
        className={`absolute left-0 right-0 bg-[#ECEFF1] transition-transform duration-300 ease-out ${
          orientation === 'w' ? 'bottom-0 origin-bottom' : 'top-0 origin-top'
        }`}
        style={{
          height: '100%',
          transform: `scaleY(${whitePct / 100})`,
        }}
      />
      <span
        className={`absolute left-0 right-0 text-center font-mono text-[10px] font-semibold tabular-nums leading-none py-1.5 ${
          (whiteWinning && orientation === 'w') || (!whiteWinning && orientation === 'b')
            ? 'bottom-0 text-[#141B22]'
            : 'top-0 text-[#F1F5F9]'
        } ${!whiteWinning && orientation === 'w' ? 'text-[#F1F5F9]' : ''} ${
          whiteWinning && orientation === 'b' ? 'text-[#141B22]' : ''
        }`}
      >
        {evalText}
      </span>
    </div>
  );
};
