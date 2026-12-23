import React from 'react';
import { History, Play, Sparkles, Target, X } from 'lucide-react';
import { Translations } from '../localization/translations';
import { SavedAnalysisRecord, SavedGame } from '../types/chess';

interface ResumeBannerProps {
  t: Translations;
  unfinishedGame: SavedGame | null;
  lastReviewedGame: SavedGame | null;
  incompleteAnalysis: SavedAnalysisRecord | null;
  hasTrainingResume: boolean;
  onResumeGame: (gameId: string) => void;
  onResumeTraining: () => void;
  onOpenLastReview: (game: SavedGame) => void;
  onContinueAnalysis: (analysis: SavedAnalysisRecord) => void;
  onDismiss: () => void;
}

export const ResumeBanner: React.FC<ResumeBannerProps> = ({
  t,
  unfinishedGame,
  lastReviewedGame,
  incompleteAnalysis,
  hasTrainingResume,
  onResumeGame,
  onResumeTraining,
  onOpenLastReview,
  onContinueAnalysis,
  onDismiss,
}) => {
  if (!unfinishedGame && !lastReviewedGame && !incompleteAnalysis && !hasTrainingResume) {
    return null;
  }

  return (
    <section
      data-testid="resume-session-banner"
      className="mb-4 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] dark:bg-emerald-500/[0.08] px-4 py-3 flex flex-wrap items-center justify-between gap-3"
    >
      <div className="flex flex-wrap items-center gap-3 min-w-0">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300 shrink-0">
          <History className="w-4 h-4" />
          <span>{t.resume.title}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {unfinishedGame && (
            <button
              type="button"
              data-testid="resume-unfinished-game-btn"
              onClick={() => onResumeGame(unfinishedGame.id)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white transition-colors"
            >
              <Play className="w-3 h-3 fill-current" />
              {t.resume.unfinishedGame} ({unfinishedGame.movesCount})
            </button>
          )}

          {hasTrainingResume && (
            <button
              type="button"
              data-testid="resume-training-btn"
              onClick={onResumeTraining}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-emerald-500/35 bg-white dark:bg-[#171E26] hover:bg-emerald-50 dark:hover:bg-[#1E2832] text-emerald-800 dark:text-emerald-200 transition-colors"
            >
              <Target className="w-3 h-3" />
              {t.resume.lastTraining}
            </button>
          )}

          {incompleteAnalysis && (
            <button
              type="button"
              data-testid="resume-analysis-btn"
              onClick={() => onContinueAnalysis(incompleteAnalysis)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-sky-500/35 bg-white dark:bg-[#171E26] hover:bg-sky-50 dark:hover:bg-[#1E2832] text-sky-800 dark:text-sky-200 transition-colors"
            >
              <Sparkles className="w-3 h-3" />
              {t.resume.incompleteAnalysis}
            </button>
          )}

          {lastReviewedGame && !incompleteAnalysis && (
            <button
              type="button"
              data-testid="resume-review-btn"
              onClick={() => onOpenLastReview(lastReviewedGame)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-300 dark:border-[#32404E] bg-white dark:bg-[#171E26] hover:bg-slate-50 dark:hover:bg-[#1E2832] text-slate-700 dark:text-slate-200 transition-colors"
            >
              <Sparkles className="w-3 h-3" />
              {t.resume.lastReview}
            </button>
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={onDismiss}
        data-testid="resume-dismiss-btn"
        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/10 transition-colors shrink-0"
      >
        <X className="w-3.5 h-3.5" />
        {t.resume.dismiss}
      </button>
    </section>
  );
};
