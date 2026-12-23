import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  Clock,
  Database,
  History,
  Microscope,
  Play,
  Search,
  Sparkles,
  Target,
  Trash2,
} from 'lucide-react';
import { BackupRestorePanel } from '../components/BackupRestorePanel';
import { Modal } from '../components/Modal';
import { Translations } from '../localization/translations';
import { computeStatistics, computeTrainingSummary, getPlayerOutcome } from '../statistics/stats';
import { RestoreResult } from '../storage/backup';
import {
  BackupPayload,
  BackupValidationResult,
  DbIntegrityReport,
  Language,
  MoveClassification,
  PuzzleProgressRecord,
  SavedAnalysisRecord,
  SavedGame,
  TrainingMetaRecord,
} from '../types/chess';

type LibraryTab = 'overview' | 'games' | 'analyses' | 'training' | 'backup';

const CLASS_ORDER: MoveClassification[] = [
  'brilliant',
  'great',
  'best',
  'excellent',
  'good',
  'book',
  'inaccuracy',
  'mistake',
  'blunder',
  'missedWin',
];

const CLASS_COLOR: Record<MoveClassification, string> = {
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

function formatDuration(ms?: number): string {
  if (!ms || ms < 1000) return '—';
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  }
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

interface StatisticsPageProps {
  t: Translations;
  language?: Language;
  games: SavedGame[];
  analyses?: SavedAnalysisRecord[];
  puzzleProgress?: Record<string, PuzzleProgressRecord>;
  trainingMeta?: TrainingMetaRecord | null;
  storageError: string | null;
  onDeleteGame: (id: string) => Promise<boolean>;
  onDeleteAnalysis?: (id: string) => Promise<boolean>;
  onClearAll: () => Promise<boolean>;
  onResumeGame?: (gameId: string) => void;
  onNavigateReview: (pgn: string, gameId?: string) => void;
  onNavigateAnalysis: (fen: string, pgn: string) => void;
  onNavigateTraining?: () => void;
  onExportBackup?: () => Promise<boolean>;
  onPreviewBackup?: (rawText: string) => BackupValidationResult;
  onApplyBackup?: (payload: BackupPayload, mode: 'merge' | 'replace') => Promise<RestoreResult>;
  onCheckIntegrity?: () => Promise<DbIntegrityReport>;
  onRepairDuplicates?: () => Promise<number>;
  onAfterSettingsRestore?: (settings: NonNullable<BackupPayload['settings']>) => void;
}

export const StatisticsPage: React.FC<StatisticsPageProps> = ({
  t,
  language = 'en',
  games,
  analyses = [],
  puzzleProgress = {},
  trainingMeta = null,
  storageError,
  onDeleteGame,
  onDeleteAnalysis,
  onClearAll,
  onResumeGame,
  onNavigateReview,
  onNavigateAnalysis,
  onNavigateTraining,
  onExportBackup,
  onPreviewBackup,
  onApplyBackup,
  onCheckIntegrity,
  onRepairDuplicates,
  onAfterSettingsRestore,
}) => {
  const [subTab, setSubTab] = useState<LibraryTab>('overview');
  const [confirmClear, setConfirmClear] = useState(false);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [deleteAnalysisId, setDeleteAnalysisId] = useState<string | null>(null);

  // History search & filters
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'in-progress' | 'completed'>('all');
  const [resultFilter, setResultFilter] = useState<'all' | 'win' | 'draw' | 'loss'>('all');
  const [colorFilter, setColorFilter] = useState<'all' | 'w' | 'b'>('all');
  const [dateFilter, setDateFilter] = useState<'all' | '7d' | '30d' | '1y'>('all');

  const stats = useMemo(() => computeStatistics(games, analyses), [games, analyses]);
  const training = useMemo(
    () => computeTrainingSummary(puzzleProgress, trainingMeta),
    [puzzleProgress, trainingMeta]
  );

  const unfinishedGames = useMemo(
    () => games.filter((g) => g.result === '*' || g.status === 'in-progress'),
    [games]
  );

  const filteredGames = useMemo(() => {
    const q = query.trim().toLowerCase();
    const now = Date.now();
    const maxAge =
      dateFilter === '7d'
        ? 7 * 86_400_000
        : dateFilter === '30d'
        ? 30 * 86_400_000
        : dateFilter === '1y'
        ? 365 * 86_400_000
        : 0;

    return games.filter((g) => {
      const isUnfinished = g.result === '*' || g.status === 'in-progress';
      if (statusFilter === 'in-progress' && !isUnfinished) return false;
      if (statusFilter === 'completed' && isUnfinished) return false;

      if (colorFilter !== 'all' && g.playerColor !== colorFilter) return false;

      if (resultFilter !== 'all') {
        const outcome = getPlayerOutcome(g);
        if (outcome !== resultFilter) return false;
      }

      if (maxAge > 0 && now - g.createdAt > maxAge) return false;

      if (q) {
        const hay = `${g.whiteName} ${g.blackName} ${g.openingName ?? ''} ${g.openingEco ?? ''} ${g.resultReason}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });
  }, [games, query, statusFilter, resultFilter, colorFilter, dateFilter]);

  const totalFinished = stats.wins + stats.losses + stats.draws;
  const winPct = totalFinished > 0 ? (stats.wins / totalFinished) * 100 : 0;
  const drawPct = totalFinished > 0 ? (stats.draws / totalFinished) * 100 : 0;
  const lossPct = totalFinished > 0 ? (stats.losses / totalFinished) * 100 : 0;
  const locale = language === 'ar' ? 'ar' : 'en';

  const TABS: Array<{ id: LibraryTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'overview', label: t.library.tabOverview, icon: BarChart3 },
    { id: 'games', label: `${t.library.tabGames} (${games.length})`, icon: History },
    { id: 'analyses', label: `${t.library.tabAnalyses} (${analyses.length})`, icon: Sparkles },
    { id: 'training', label: t.library.tabTraining, icon: Target },
    { id: 'backup', label: t.library.tabBackup, icon: Database },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-900 dark:text-slate-100">
            {t.statistics.title}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {t.statistics.subtitle}
          </p>
        </div>

        {games.length > 0 && subTab === 'games' && (
          <button
            type="button"
            onClick={() => setConfirmClear(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold text-red-700 dark:text-red-400 bg-red-500/10 hover:bg-red-500/20 transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
            {t.statistics.clearHistory}
          </button>
        )}
      </div>

      {/* Sub-navigation bar */}
      <div className="flex items-center gap-1.5 overflow-x-auto thin-scroll border-b border-slate-200 dark:border-[#222B35] pb-2">
        {TABS.map(({ id, label, icon: Icon }) => {
          const active = subTab === id;
          return (
            <button
              key={id}
              type="button"
              data-testid={`library-tab-${id}`}
              onClick={() => setSubTab(id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                active
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-[#1E2731]'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              {label}
            </button>
          );
        })}
      </div>

      {storageError && (
        <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-700 dark:text-red-300">
          {storageError}
        </div>
      )}

      {/* ---------------- OVERVIEW TAB ---------------- */}
      {subTab === 'overview' && (
        <div className="space-y-6">
          {/* KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">{t.statistics.totalGames}</p>
              <p className="font-mono tabular-nums text-2xl font-bold text-slate-900 dark:text-white mt-1">
                {stats.totalGames}
              </p>
              {stats.unfinished > 0 && (
                <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-0.5">
                  {stats.unfinished} {t.library.unfinishedLabel}
                </p>
              )}
            </div>
            <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">{t.statistics.winRate}</p>
              <p dir="ltr" className="font-mono tabular-nums text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
                {totalFinished > 0 ? `${stats.winRate.toFixed(1)}%` : '—'}
              </p>
              <p className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {stats.wins}{t.statistics.shortW} · {stats.draws}{t.statistics.shortD} · {stats.losses}{t.statistics.shortL}
              </p>
            </div>
            <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">{t.statistics.avgAccuracy}</p>
              <p dir="ltr" className="font-mono tabular-nums text-2xl font-bold text-slate-900 dark:text-white mt-1">
                {stats.avgAccuracy !== null ? `${stats.avgAccuracy.toFixed(1)}%` : '—'}
              </p>
              {stats.improvementDelta !== null && (
                <p
                  dir="ltr"
                  className={`font-mono tabular-nums text-[11px] mt-0.5 ${
                    stats.improvementDelta >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-orange-600 dark:text-orange-400'
                  }`}
                >
                  {stats.improvementDelta >= 0 ? '+' : ''}
                  {stats.improvementDelta.toFixed(1)}% {t.library.trendLabel}
                </p>
              )}
            </div>
            <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">{t.library.trainingCompletion}</p>
              <p dir="ltr" className="font-mono tabular-nums text-2xl font-bold text-sky-600 dark:text-sky-400 mt-1">
                {training.completionPct.toFixed(0)}%
              </p>
              <p className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {training.completedPuzzles}/{training.totalPuzzles} · {training.successRate.toFixed(0)}% {t.training.successRate}
              </p>
            </div>
          </div>

          {unfinishedGames.length > 0 && onResumeGame && (
            <section className="bg-amber-500/[0.06] border border-amber-500/25 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-200">
                <Clock className="w-4 h-4 shrink-0" />
                <span>
                  {unfinishedGames.length} {t.library.unfinishedGamesAvailable}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onResumeGame(unfinishedGames[0].id)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                <Play className="w-3 h-3 fill-current" />
                {t.library.continueGame}
              </button>
            </section>
          )}

          {/* White vs Black & Move Classifications */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-5 space-y-4">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {t.library.whiteVsBlack}
              </h2>
              <div className="grid grid-cols-2 gap-3 text-xs">
                {[
                  { label: t.common.white, rec: stats.whiteRecord, dot: 'bg-white border-slate-400' },
                  { label: t.common.black, rec: stats.blackRecord, dot: 'bg-slate-900 border-slate-500' },
                ].map(({ label, rec, dot }) => (
                  <div key={label} className="rounded-lg bg-slate-50 dark:bg-[#12181F] border border-slate-200 dark:border-[#26303B] p-3 space-y-1.5">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                      <span className={`w-2.5 h-2.5 rounded-full border ${dot}`} />
                      {label}
                    </div>
                    <p dir="ltr" className="font-mono tabular-nums text-lg font-bold text-slate-900 dark:text-white">
                      {rec.games > 0 ? `${rec.winRate.toFixed(1)}%` : '—'}
                    </p>
                    <p className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                      {rec.wins}{t.statistics.shortW} · {rec.draws}{t.statistics.shortD} · {rec.losses}{t.statistics.shortL} ({rec.games})
                    </p>
                  </div>
                ))}
              </div>

              <div className="pt-2 border-t border-slate-100 dark:border-[#202A34] space-y-2">
                <div dir="ltr" className="flex h-3 w-full rounded-md overflow-hidden bg-slate-200 dark:bg-[#26303B]">
                  {winPct > 0 && <div style={{ width: `${winPct}%` }} className="bg-emerald-500" />}
                  {drawPct > 0 && <div style={{ width: `${drawPct}%` }} className="bg-slate-400" />}
                  {lossPct > 0 && <div style={{ width: `${lossPct}%` }} className="bg-red-500" />}
                </div>
                <div className="flex flex-wrap gap-4 text-[11px] text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                  <span>{t.statistics.wins}: {stats.wins} ({winPct.toFixed(0)}%)</span>
                  <span>{t.statistics.draws}: {stats.draws} ({drawPct.toFixed(0)}%)</span>
                  <span>{t.statistics.losses}: {stats.losses} ({lossPct.toFixed(0)}%)</span>
                </div>
              </div>
            </section>

            {/* Move Classification Totals across reviewed games */}
            <section className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {t.library.moveQualityTotals}
              </h2>
              <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                {CLASS_ORDER.map((cls) => (
                  <div key={cls} className="flex items-center justify-between gap-2 py-0.5 border-b border-slate-100 dark:border-[#1E2731]">
                    <span className={`font-medium truncate ${CLASS_COLOR[cls]}`}>
                      {t.review.classifications[cls]}
                    </span>
                    <span dir="ltr" className="font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">
                      {stats.classificationTotals[cls]}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* Openings & Accuracy Trend */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-5">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white mb-3">
                {t.statistics.topOpenings}
              </h2>
              {stats.topOpenings.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">{t.common.noData}</p>
              ) : (
                <div className="space-y-2">
                  {stats.topOpenings.map((op) => (
                    <div key={`${op.eco}-${op.name}`} className="flex items-center justify-between gap-3 text-xs">
                      <span className="truncate text-slate-800 dark:text-slate-200">
                        <span className="font-mono text-emerald-600 dark:text-emerald-400 mr-1.5">
                          {op.eco}
                        </span>
                        {op.name}
                      </span>
                      <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                        {op.games} · {op.wins}{t.statistics.shortW}/{op.draws}{t.statistics.shortD}/{op.losses}{t.statistics.shortL}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-5 flex flex-col">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white mb-3">
                {t.statistics.accuracyTrend}
              </h2>
              {stats.accuracyTrend.length === 0 ? (
                <div className="flex-1 flex items-center justify-center text-xs text-slate-500 dark:text-slate-400 py-8">
                  {t.statistics.noReviewedGames}
                </div>
              ) : (
                <div dir="ltr" className="w-full">
                  <svg viewBox="0 0 420 150" className="w-full h-auto block">
                    {[0, 50, 100].map((v) => {
                      const y = 130 - (v / 100) * 110;
                      return (
                        <g key={v}>
                          <line x1="28" y1={y} x2="408" y2={y} stroke="currentColor" className="text-slate-200 dark:text-slate-800" strokeDasharray="3 3" />
                          <text x="22" y={y + 3} textAnchor="end" fontSize="9" className="fill-slate-400 font-mono">
                            {v}
                          </text>
                        </g>
                      );
                    })}
                    {stats.accuracyTrend.length > 1 && (
                      <path
                        d={stats.accuracyTrend
                          .map((pt, idx) => {
                            const x = 34 + (idx / (stats.accuracyTrend.length - 1)) * 368;
                            const y = 130 - (pt.accuracy / 100) * 110;
                            return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
                          })
                          .join(' ')}
                        fill="none"
                        stroke="#10B981"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    )}
                    {stats.accuracyTrend.map((pt, idx) => {
                      const denom = Math.max(1, stats.accuracyTrend.length - 1);
                      const x = stats.accuracyTrend.length === 1 ? 218 : 34 + (idx / denom) * 368;
                      const y = 130 - (pt.accuracy / 100) * 110;
                      return <circle key={pt.gameId} cx={x} cy={y} r="3.5" fill="#10B981" />;
                    })}
                  </svg>
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      {/* ---------------- GAMES & HISTORY TAB ---------------- */}
      {subTab === 'games' && (
        <div className="space-y-4">
          {/* Search & Filters */}
          <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-3 flex flex-wrap items-center gap-2.5 text-xs">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute start-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t.library.searchPlaceholder}
                className="w-full ps-8 pe-3 py-1.5 rounded-lg bg-slate-50 dark:bg-[#0F1419] border border-slate-200 dark:border-[#26303B] text-slate-900 dark:text-slate-100"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | 'in-progress' | 'completed')}
              className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-[#0F1419] border border-slate-200 dark:border-[#26303B] text-slate-800 dark:text-slate-100"
            >
              <option value="all">{t.library.allStatuses}</option>
              <option value="in-progress">{t.library.unfinishedLabel}</option>
              <option value="completed">{t.library.completedLabel}</option>
            </select>

            <select
              value={resultFilter}
              onChange={(e) => setResultFilter(e.target.value as 'all' | 'win' | 'draw' | 'loss')}
              className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-[#0F1419] border border-slate-200 dark:border-[#26303B] text-slate-800 dark:text-slate-100"
            >
              <option value="all">{t.library.allResults}</option>
              <option value="win">{t.statistics.wins}</option>
              <option value="draw">{t.statistics.draws}</option>
              <option value="loss">{t.statistics.losses}</option>
            </select>

            <select
              value={colorFilter}
              onChange={(e) => setColorFilter(e.target.value as 'all' | 'w' | 'b')}
              className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-[#0F1419] border border-slate-200 dark:border-[#26303B] text-slate-800 dark:text-slate-100"
            >
              <option value="all">{t.library.allColors}</option>
              <option value="w">{t.common.white}</option>
              <option value="b">{t.common.black}</option>
            </select>

            <select
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value as 'all' | '7d' | '30d' | '1y')}
              className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-[#0F1419] border border-slate-200 dark:border-[#26303B] text-slate-800 dark:text-slate-100"
            >
              <option value="all">{t.library.allDates}</option>
              <option value="7d">{t.library.last7Days}</option>
              <option value="30d">{t.library.last30Days}</option>
              <option value="1y">{t.library.lastYear}</option>
            </select>
          </div>

          {filteredGames.length === 0 ? (
            <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-10 text-center">
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {games.length === 0 ? t.statistics.emptyHistory : t.library.noMatchingGames}
              </p>
            </div>
          ) : (
            <section className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-start">
                  <thead className="bg-slate-50 dark:bg-[#131920] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-[#26303B]">
                    <tr>
                      <th className="py-2.5 px-4 text-start font-medium">{t.common.date}</th>
                      <th className="py-2.5 px-4 text-start font-medium">{t.common.white} / {t.common.black}</th>
                      <th className="py-2.5 px-4 text-start font-medium">{t.common.opening}</th>
                      <th className="py-2.5 px-4 text-start font-medium">{t.common.result}</th>
                      <th className="py-2.5 px-4 text-start font-medium">{t.library.durationLabel}</th>
                      <th className="py-2.5 px-4 text-start font-medium">{t.common.accuracy}</th>
                      <th className="py-2.5 px-4 text-end font-medium">{t.common.actions}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#202A34]">
                    {filteredGames.map((g) => {
                      const outcome = getPlayerOutcome(g);
                      const isUnfinished = g.result === '*' || g.status === 'in-progress';
                      const acc =
                        g.playerColor === 'b'
                          ? g.blackAccuracy ?? g.review?.blackAccuracy
                          : g.whiteAccuracy ?? g.review?.whiteAccuracy;
                      return (
                        <tr key={g.id} className="hover:bg-slate-50/70 dark:hover:bg-[#1C252F]">
                          <td className="py-3 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {new Date(g.updatedAt || g.createdAt).toLocaleDateString(locale)}
                          </td>
                          <td className="py-3 px-4 text-slate-900 dark:text-slate-100 font-medium">
                            <div className="flex items-center gap-2">
                              <span>
                                {g.whiteName} <span className="text-slate-400">{t.common.vs}</span> {g.blackName}
                              </span>
                              {isUnfinished && (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300">
                                  {t.library.unfinishedLabel}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-slate-600 dark:text-slate-400 max-w-[180px] truncate">
                            {g.openingEco ? `${g.openingEco} · ${g.openingName}` : '—'}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap font-mono tabular-nums">
                            <span
                              className={
                                outcome === 'win'
                                  ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                                  : outcome === 'loss'
                                  ? 'text-red-600 dark:text-red-400 font-semibold'
                                  : 'text-slate-600 dark:text-slate-400'
                              }
                            >
                              {g.result}
                            </span>
                          </td>
                          <td dir="ltr" className="py-3 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {formatDuration(g.durationMs)}
                          </td>
                          <td dir="ltr" className="py-3 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            {typeof acc === 'number' ? `${acc.toFixed(1)}%` : '—'}
                          </td>
                          <td className="py-3 px-4 text-end whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              {isUnfinished && onResumeGame && g.source === 'vs-computer' && (
                                <button
                                  type="button"
                                  onClick={() => onResumeGame(g.id)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold"
                                  title={t.library.continueGame}
                                >
                                  <Play className="w-3 h-3 fill-current" />
                                  {t.library.continueGame}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => onNavigateReview(g.pgn, g.id)}
                                className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-[#24303B] text-emerald-600 dark:text-emerald-400"
                                title={t.statistics.openReview}
                              >
                                <Sparkles className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onNavigateAnalysis(g.finalFen, g.pgn)}
                                className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-[#24303B] text-slate-600 dark:text-slate-300"
                                title={t.statistics.openAnalysis}
                              >
                                <Microscope className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleteTargetId(g.id)}
                                className="p-1.5 rounded hover:bg-red-500/15 text-red-600 dark:text-red-400"
                                title={t.common.delete}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {/* ---------------- SAVED ANALYSES TAB ---------------- */}
      {subTab === 'analyses' && (
        <div className="space-y-4">
          {analyses.length === 0 ? (
            <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-10 text-center">
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {t.library.emptyAnalyses}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {analyses.map((a) => (
                <div
                  key={a.id}
                  className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-4 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                        {a.title || `${a.whiteName || t.common.white} ${t.common.vs} ${a.blackName || t.common.black}`}
                      </p>
                      <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                        {new Date(a.updatedAt).toLocaleString(locale)} · {a.profile} · d{a.depthReached}
                      </p>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-semibold shrink-0 ${
                        a.status === 'completed'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : a.status === 'preliminary'
                          ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                          : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {a.status === 'completed'
                        ? t.training.statusCompleted
                        : a.status === 'preliminary'
                        ? t.library.statusPreliminary
                        : t.library.statusIncomplete}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    <span>
                      {t.common.white}: {a.review.whiteAccuracy.toFixed(1)}% · {t.common.black}: {a.review.blackAccuracy.toFixed(1)}%
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onNavigateReview(a.pgn, a.gameId)}
                        className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-sans font-semibold"
                      >
                        {t.statistics.openReview}
                      </button>
                      {onDeleteAnalysis && (
                        <button
                          type="button"
                          onClick={() => setDeleteAnalysisId(a.id)}
                          className="p-1.5 rounded hover:bg-red-500/15 text-red-600 dark:text-red-400"
                          title={t.common.delete}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ---------------- TRAINING PROGRESS TAB ---------------- */}
      {subTab === 'training' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">{t.training.solved}</p>
              <p dir="ltr" className="font-mono tabular-nums text-2xl font-bold text-slate-900 dark:text-white mt-1">
                {training.completedPuzzles}/{training.totalPuzzles}
              </p>
            </div>
            <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">{t.training.successRate}</p>
              <p dir="ltr" className="font-mono tabular-nums text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
                {training.successRate.toFixed(1)}%
              </p>
            </div>
            <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">{t.training.streak}</p>
              <p dir="ltr" className="font-mono tabular-nums text-2xl font-bold text-slate-900 dark:text-white mt-1">
                {training.streak} <span className="text-xs text-slate-400">/ {training.bestStreak}</span>
              </p>
            </div>
            <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">{t.training.scoreLabel}</p>
              <p dir="ltr" className="font-mono tabular-nums text-2xl font-bold text-sky-600 dark:text-sky-400 mt-1">
                {training.totalScore}
              </p>
            </div>
          </div>

          <section className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {t.training.categoryProgress}
              </h2>
              {onNavigateTraining && (
                <button
                  type="button"
                  onClick={onNavigateTraining}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  {t.resume.lastTraining}
                </button>
              )}
            </div>
            <div className="space-y-3">
              {training.byCategory.map((cat) => (
                <div key={cat.category} className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="font-medium text-slate-800 dark:text-slate-200">
                      {t.training.categories[cat.category]}
                    </span>
                    <span dir="ltr" className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {cat.completed}/{cat.total} ({cat.pct.toFixed(0)}%) · {cat.successRate.toFixed(0)}% {t.training.successRate}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-[#26303B] overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 transition-all"
                      style={{ width: `${Math.min(100, cat.pct)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* ---------------- BACKUP & RESTORE TAB ---------------- */}
      {subTab === 'backup' && onExportBackup && onPreviewBackup && onApplyBackup && (
        <BackupRestorePanel
          t={t}
          language={language}
          gamesCount={games.length}
          analysesCount={analyses.length}
          puzzlesCount={Object.keys(puzzleProgress).length}
          onExportBackup={onExportBackup}
          onPreviewBackup={onPreviewBackup}
          onApplyBackup={onApplyBackup}
          onCheckIntegrity={onCheckIntegrity}
          onRepairDuplicates={onRepairDuplicates}
          onAfterSettingsRestore={onAfterSettingsRestore}
        />
      )}

      {/* Confirm Delete Single Game */}
      <Modal
        open={Boolean(deleteTargetId)}
        title={t.statistics.deleteConfirmTitle}
        onClose={() => setDeleteTargetId(null)}
        maxWidthClass="max-w-sm"
        closeLabel={t.common.close}
      >
        <p className="text-xs text-slate-600 dark:text-slate-400 mb-4">
          {t.statistics.deleteConfirmBody}
        </p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setDeleteTargetId(null)}
            className="px-4 py-2 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300"
          >
            {t.common.cancel}
          </button>
          <button
            type="button"
            onClick={async () => {
              if (deleteTargetId) await onDeleteGame(deleteTargetId);
              setDeleteTargetId(null);
            }}
            className="px-4 py-2 rounded-lg text-xs font-semibold bg-red-600 hover:bg-red-700 text-white"
          >
            {t.common.delete}
          </button>
        </div>
      </Modal>

      {/* Confirm Delete Single Analysis */}
      <Modal
        open={Boolean(deleteAnalysisId)}
        title={t.statistics.deleteConfirmTitle}
        onClose={() => setDeleteAnalysisId(null)}
        maxWidthClass="max-w-sm"
        closeLabel={t.common.close}
      >
        <p className="text-xs text-slate-600 dark:text-slate-400 mb-4">
          {t.library.deleteAnalysisBody}
        </p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setDeleteAnalysisId(null)}
            className="px-4 py-2 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300"
          >
            {t.common.cancel}
          </button>
          <button
            type="button"
            onClick={async () => {
              if (deleteAnalysisId && onDeleteAnalysis) await onDeleteAnalysis(deleteAnalysisId);
              setDeleteAnalysisId(null);
            }}
            className="px-4 py-2 rounded-lg text-xs font-semibold bg-red-600 hover:bg-red-700 text-white"
          >
            {t.common.delete}
          </button>
        </div>
      </Modal>

      {/* Confirm Clear All */}
      <Modal
        open={confirmClear}
        title={t.statistics.clearConfirmTitle}
        onClose={() => setConfirmClear(false)}
        maxWidthClass="max-w-sm"
        closeLabel={t.common.close}
      >
        <p className="text-xs text-slate-600 dark:text-slate-400 mb-4">
          {t.statistics.clearConfirmBody}
        </p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setConfirmClear(false)}
            className="px-4 py-2 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300"
          >
            {t.common.cancel}
          </button>
          <button
            type="button"
            onClick={async () => {
              await onClearAll();
              setConfirmClear(false);
            }}
            className="px-4 py-2 rounded-lg text-xs font-semibold bg-red-600 hover:bg-red-700 text-white"
          >
            {t.common.clear}
          </button>
        </div>
      </Modal>
    </div>
  );
};
