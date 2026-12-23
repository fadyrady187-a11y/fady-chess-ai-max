import React from 'react';
import { formatEvalLabel } from '../analysis/classifier';
import { ReviewMove } from '../types/chess';

interface EvalGraphProps {
  moves: ReviewMove[];
  selectedPly: number;
  onSelectPly: (ply: number) => void;
  title?: string;
}

function clampGraphEval(whiteCp: number, mate?: number): number {
  if (mate !== undefined && mate !== 0) return mate > 0 ? 700 : -700;
  return Math.max(-700, Math.min(700, whiteCp));
}

export const EvalGraph: React.FC<EvalGraphProps> = ({
  moves,
  selectedPly,
  onSelectPly,
  title = 'Evaluation graph',
}) => {
  if (moves.length === 0) return null;

  const width = 640;
  const height = 136;
  const padX = 10;
  const padY = 12;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;
  const midY = padY + innerH / 2;

  const points: Array<{ ply: number; x: number; y: number; val: number; mate?: number; classification?: ReviewMove['classification'] }> = [
    {
      ply: 0,
      x: padX,
      y: midY - (clampGraphEval(moves[0].evalBeforeWhiteCp, moves[0].evalBeforeMate) / 700) * (innerH / 2),
      val: moves[0].evalBeforeWhiteCp,
      mate: moves[0].evalBeforeMate,
    },
  ];

  moves.forEach((m, idx) => {
    const x = padX + ((idx + 1) / moves.length) * innerW;
    const clamped = clampGraphEval(m.evalAfterWhiteCp, m.evalAfterMate);
    const y = midY - (clamped / 700) * (innerH / 2);
    points.push({
      ply: m.ply,
      x,
      y,
      val: m.evalAfterWhiteCp,
      mate: m.evalAfterMate,
      classification: m.classification,
    });
  });

  const linePath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${midY.toFixed(1)} L ${points[0].x.toFixed(1)} ${midY.toFixed(1)} Z`;

  const selectedPt = points.find((p) => p.ply === selectedPly) ?? points[0];

  return (
    <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-3">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-medium text-slate-600 dark:text-slate-400">{title}</span>
        <span dir="ltr" className="font-mono tabular-nums text-xs font-semibold text-slate-800 dark:text-slate-200">
          {formatEvalLabel(selectedPt.val, selectedPt.mate)}
        </span>
      </div>
      <div dir="ltr" className="w-full overflow-hidden">
        <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto block" role="img" aria-label={title}>
          <rect x={padX} y={padY} width={innerW} height={innerH} fill="currentColor" className="text-slate-900/5 dark:text-black/25" rx="4" />
          <line x1={padX} y1={midY} x2={width - padX} y2={midY} stroke="currentColor" className="text-slate-300 dark:text-slate-700" strokeDasharray="3 3" />
          <path d={areaPath} fill="rgba(16, 185, 129, 0.22)" />
          <path d={linePath} fill="none" stroke="#10B981" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />

          {/* Selected ply vertical indicator */}
          <line
            x1={selectedPt.x}
            y1={padY}
            x2={selectedPt.x}
            y2={height - padY}
            stroke="#F59E0B"
            strokeWidth="1.5"
          />

          {/* Interactive hit points & notable move markers */}
          {points.map((p) => {
            const isNotable =
              p.classification === 'brilliant' ||
              p.classification === 'great' ||
              p.classification === 'blunder' ||
              p.classification === 'missedWin' ||
              p.classification === 'mistake';
            const isSel = p.ply === selectedPly;
            const dotColor =
              p.classification === 'brilliant'
                ? '#06B6D4'
                : p.classification === 'great'
                ? '#0EA5E9'
                : p.classification === 'book'
                ? '#B45309'
                : p.classification === 'blunder'
                ? '#EF4444'
                : p.classification === 'missedWin'
                ? '#F43F5E'
                : p.classification === 'mistake'
                ? '#F59E0B'
                : '#10B981';

            return (
              <g
                key={p.ply}
                onClick={() => onSelectPly(p.ply)}
                className="cursor-pointer"
              >
                <rect
                  x={p.x - Math.max(4, innerW / Math.max(2, points.length * 2))}
                  y={0}
                  width={Math.max(8, innerW / Math.max(1, points.length))}
                  height={height}
                  fill="transparent"
                />
                {(isNotable || isSel) && (
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={isSel ? 4.5 : 3.2}
                    fill={isSel ? '#F59E0B' : dotColor}
                    stroke="#0F1419"
                    strokeWidth="1"
                  />
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};
