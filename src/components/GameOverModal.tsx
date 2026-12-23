import React, { useMemo, useState } from 'react';
import { Move } from 'chess.js';
import { Check, Copy, Download, Microscope, RotateCcw, Sparkles } from 'lucide-react';
import { Chessboard } from './Chessboard';
import { Modal } from './Modal';
import { Translations } from '../localization/translations';
import { BoardThemeId, Color, GameResult, Square } from '../types/chess';

interface GameOverModalProps {
  open: boolean;
  onClose: () => void;
  t: Translations;
  result: Exclude<GameResult, '*'>;
  headlineOverride?: string;
  reasonText: string;
  finalFen: string;
  orientation: Color;
  boardTheme: BoardThemeId;
  checkSquare: Square | null;
  moves: Move[];
  pgn: string;
  savedGameId: string | null;
  onNewGame: () => void;
  onReviewGame: () => void;
  onAnalyzeGame: () => void;
}

export const GameOverModal: React.FC<GameOverModalProps> = ({
  open,
  onClose,
  t,
  result,
  headlineOverride,
  reasonText,
  finalFen,
  orientation,
  boardTheme,
  checkSquare,
  moves,
  pgn,
  savedGameId,
  onNewGame,
  onReviewGame,
  onAnalyzeGame,
}) => {
  const [copied, setCopied] = useState(false);

  const lastMove =
    moves.length > 0
      ? {
          from: moves[moves.length - 1].from as Square,
          to: moves[moves.length - 1].to as Square,
        }
      : null;

  const movePairs = useMemo(() => {
    const pairs: Array<{ num: number; w: string; b?: string }> = [];
    for (let i = 0; i < moves.length; i += 2) {
      pairs.push({
        num: Math.floor(i / 2) + 1,
        w: moves[i].san,
        b: moves[i + 1]?.san,
      });
    }
    return pairs;
  }, [moves]);

  const headline =
    headlineOverride ||
    (result === '1-0'
      ? t.play.whiteWins
      : result === '0-1'
      ? t.play.blackWins
      : t.play.drawResult);

  const accentClass =
    result === '1/2-1/2'
      ? 'text-amber-600 dark:text-amber-400'
      : 'text-emerald-600 dark:text-emerald-400';

  const handleCopyPgn = async () => {
    try {
      await navigator.clipboard.writeText(pgn);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const handleExportPgn = () => {
    try {
      const blob = new Blob([pgn], { type: 'application/x-chess-pgn;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `fady-chess-${new Date().toISOString().slice(0, 10)}.pgn`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      // Fallback ignored safely
    }
  };

  return (
    <Modal
      open={open}
      title={t.play.gameOver}
      onClose={onClose}
      maxWidthClass="max-w-lg"
      closeLabel={t.common.close}
    >
      <div className="space-y-4">
        {/* Result banner */}
        <div className="text-center space-y-1">
          <p className={`font-display text-2xl sm:text-3xl font-extrabold uppercase tracking-tight ${accentClass}`}>
            {headline}
          </p>
          <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
            {reasonText}
          </p>
          <p dir="ltr" className="text-xs font-mono font-semibold text-slate-500 dark:text-slate-400">
            {result}
          </p>
          {savedGameId && (
            <p className="text-xs text-emerald-600 dark:text-emerald-400 pt-0.5">
              {t.play.gameSaved}
            </p>
          )}
        </div>

        {/* Final position + Move history */}
        <div className="grid grid-cols-1 sm:grid-cols-[190px_minmax(0,1fr)] gap-3 items-start">
          <div className="space-y-1">
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {t.play.finalPosition}
            </p>
            <div className="w-[190px] max-w-full mx-auto rounded-lg overflow-hidden border border-slate-200 dark:border-[#26303B]">
              <Chessboard
                fen={finalFen}
                orientation={orientation}
                theme={boardTheme}
                showCoordinates={false}
                showLegalMoves={false}
                interactive={false}
                lastMove={lastMove}
                checkSquare={checkSquare}
                onMove={() => false}
              />
            </div>
          </div>

          <div className="space-y-1 min-w-0">
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {t.play.moveHistory} ({moves.length})
            </p>
            <div
              dir="ltr"
              className="h-[190px] overflow-y-auto thin-scroll rounded-lg border border-slate-200 dark:border-[#26303B] bg-slate-50 dark:bg-[#0F1419] p-2.5 text-xs font-mono"
            >
              {movePairs.length === 0 ? (
                <p className="text-slate-400 text-center py-6">{t.play.noMovesYet}</p>
              ) : (
                <div className="space-y-1">
                  {movePairs.map((pair) => (
                    <div key={pair.num} className="grid grid-cols-[28px_1fr_1fr] gap-1">
                      <span className="text-slate-400 tabular-nums">{pair.num}.</span>
                      <span className="text-slate-800 dark:text-slate-200">{pair.w}</span>
                      <span className="text-slate-800 dark:text-slate-200">{pair.b ?? ''}</span>
                    </div>
                  ))}
                  <div className="pt-1 border-t border-slate-200 dark:border-[#26303B] text-center font-semibold text-slate-600 dark:text-slate-300">
                    {result}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* PGN Export actions */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={handleCopyPgn}
            className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold border border-slate-200 dark:border-[#2B3642] bg-slate-50 dark:bg-[#0F1419] hover:bg-slate-100 dark:hover:bg-[#1F2933] text-slate-800 dark:text-slate-100 transition-colors"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? t.common.copied : t.play.copyPgn}
          </button>
          <button
            type="button"
            onClick={handleExportPgn}
            className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold border border-slate-200 dark:border-[#2B3642] bg-slate-50 dark:bg-[#0F1419] hover:bg-slate-100 dark:hover:bg-[#1F2933] text-slate-800 dark:text-slate-100 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            {t.play.exportPgn}
          </button>
        </div>

        {/* Primary & secondary CTAs */}
        <div className="grid grid-cols-1 gap-2 pt-1">
          <button
            type="button"
            onClick={onNewGame}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg text-sm font-semibold bg-emerald-600 hover:bg-emerald-700 text-white transition-colors"
          >
            <RotateCcw className="w-4 h-4" />
            {t.play.playAgain}
          </button>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onReviewGame}
              disabled={moves.length === 0}
              className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-[#222C36] hover:bg-slate-200 dark:hover:bg-[#2B3744] disabled:opacity-40 text-slate-900 dark:text-white transition-colors"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {t.play.reviewGame}
            </button>
            <button
              type="button"
              onClick={onAnalyzeGame}
              className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-[#222C36] hover:bg-slate-200 dark:hover:bg-[#2B3744] text-slate-900 dark:text-white transition-colors"
            >
              <Microscope className="w-3.5 h-3.5" />
              {t.play.analyzeGame}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
};
