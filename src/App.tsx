import React, { useCallback, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Gamepad2,
  Languages,
  Microscope,
  Moon,
  Settings,
  Sparkles,
  Sun,
  Target,
  X,
} from 'lucide-react';
import { EngineDiagnosticsPanel } from './components/EngineDiagnosticsPanel';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ResumeBanner } from './components/ResumeBanner';
import { useGames } from './hooks/useGames';
import { useSettings } from './hooks/useSettings';
import { getTranslations } from './localization/translations';
import { AnalysisPage } from './pages/AnalysisPage';
import { GameReviewPage } from './pages/GameReviewPage';
import { OpeningsPage } from './pages/OpeningsPage';
import { PlayPage } from './pages/PlayPage';
import { SettingsPage } from './pages/SettingsPage';
import { StatisticsPage } from './pages/StatisticsPage';
import { TrainingPage } from './pages/TrainingPage';
import { PendingHandoff, SavedAnalysisRecord, SavedGame, TabId } from './types/chess';

const NAV_ITEMS: Array<{ id: TabId; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'play', icon: Gamepad2 },
  { id: 'analysis', icon: Microscope },
  { id: 'review', icon: Sparkles },
  { id: 'openings', icon: BookOpen },
  { id: 'training', icon: Target },
  { id: 'statistics', icon: BarChart3 },
  { id: 'settings', icon: Settings },
];

export default function App() {
  const {
    settings,
    storageError: settingsError,
    clearStorageError: clearSettingsError,
    updateSettings,
    replaceSettings,
    resetSettings,
  } = useSettings();
  const {
    games,
    analyses,
    puzzleProgress,
    trainingMeta,
    sessionState,
    storageError: gamesError,
    clearStorageError: clearGamesError,
    saveGame,
    deleteGame,
    clearAllGames,
    saveAnalysis,
    deleteAnalysis,
    savePuzzleProgress,
    saveTrainingMeta,
    updateSessionState,
    exportBackup,
    previewBackup,
    applyBackup,
    checkIntegrity,
    repairDuplicates,
  } = useGames();

  const [activeTab, setActiveTab] = useState<TabId>('play');
  const [handoff, setHandoff] = useState<PendingHandoff | null>(null);
  const [resumeDismissedLocal, setResumeDismissedLocal] = useState(false);

  const t = getTranslations(settings.language);
  const combinedStorageError = gamesError || settingsError;

  const selectTab = useCallback(
    (tab: TabId) => {
      setActiveTab(tab);
      void updateSessionState({ lastTab: tab });
    },
    [updateSessionState]
  );

  const navigateToReview = useCallback(
    (pgn: string, gameId?: string) => {
      setHandoff({
        tab: 'review',
        pgn,
        gameId,
        nonce: Date.now(),
      });
      setActiveTab('review');
      void updateSessionState({ lastTab: 'review', lastReviewedGameId: gameId ?? null });
    },
    [updateSessionState]
  );

  const navigateToAnalysis = useCallback(
    (fen: string, pgn?: string) => {
      setHandoff({
        tab: 'analysis',
        fen,
        pgn,
        nonce: Date.now(),
      });
      setActiveTab('analysis');
      void updateSessionState({ lastTab: 'analysis' });
    },
    [updateSessionState]
  );

  const navigateToResumeGame = useCallback(
    (gameId: string) => {
      setHandoff({
        tab: 'play',
        resumeGameId: gameId,
        nonce: Date.now(),
      });
      setResumeDismissedLocal(true);
      setActiveTab('play');
      void updateSessionState({ lastTab: 'play', unfinishedGameId: gameId });
    },
    [updateSessionState]
  );

  const unfinishedGame = useMemo(() => {
    if (sessionState.unfinishedGameId) {
      const exact = games.find(
        (g) => g.id === sessionState.unfinishedGameId && (g.result === '*' || g.status === 'in-progress')
      );
      if (exact) return exact;
    }
    return (
      games.find(
        (g) => g.source === 'vs-computer' && (g.result === '*' || g.status === 'in-progress')
      ) ?? null
    );
  }, [games, sessionState.unfinishedGameId]);

  const lastReviewedGame = useMemo(() => {
    if (sessionState.lastReviewedGameId) {
      return games.find((g) => g.id === sessionState.lastReviewedGameId) ?? null;
    }
    return games.find((g) => Boolean(g.review)) ?? null;
  }, [games, sessionState.lastReviewedGameId]);

  const incompleteAnalysis = useMemo(() => {
    if (sessionState.incompleteAnalysisId) {
      const exact = analyses.find(
        (a) => a.id === sessionState.incompleteAnalysisId && a.status === 'incomplete'
      );
      if (exact) return exact;
    }
    return analyses.find((a) => a.status === 'incomplete') ?? null;
  }, [analyses, sessionState.incompleteAnalysisId]);

  const hasTrainingResume = Boolean(
    trainingMeta?.currentPuzzleId || sessionState.lastTrainingPuzzleId
  );

  const resumeGameObj: SavedGame | null = useMemo(() => {
    if (handoff?.tab !== 'play' || !handoff.resumeGameId) return null;
    return games.find((g) => g.id === handoff.resumeGameId) ?? null;
  }, [games, handoff]);

  // Hide banner if user dismissed it after the most recent activity
  const showResumeBanner =
    !resumeDismissedLocal &&
    (!sessionState.dismissedResumeAt ||
      (unfinishedGame && unfinishedGame.updatedAt > sessionState.dismissedResumeAt)) &&
    Boolean(unfinishedGame || lastReviewedGame || incompleteAnalysis || hasTrainingResume);

  const handleDismissResume = useCallback(() => {
    setResumeDismissedLocal(true);
    void updateSessionState({ dismissedResumeAt: Date.now() });
  }, [updateSessionState]);

  const handleContinueIncompleteAnalysis = useCallback(
    (rec: SavedAnalysisRecord) => {
      setResumeDismissedLocal(true);
      navigateToReview(rec.pgn, rec.gameId);
    },
    [navigateToReview]
  );

  const handleUnfinishedGameChange = useCallback(
    (gameId: string | null) => {
      void updateSessionState({ unfinishedGameId: gameId });
    },
    [updateSessionState]
  );

  const handleReviewSessionChange = useCallback(
    (lastGameId: string | null, incompleteId: string | null) => {
      void updateSessionState({
        lastReviewedGameId: lastGameId,
        incompleteAnalysisId: incompleteId,
      });
    },
    [updateSessionState]
  );

  const handleTrainingActivity = useCallback(
    (puzzleId: string, category: typeof sessionState.lastTrainingCategory, difficulty: typeof sessionState.lastTrainingDifficulty) => {
      void updateSessionState({
        lastTrainingPuzzleId: puzzleId,
        lastTrainingCategory: category,
        lastTrainingDifficulty: difficulty,
      });
    },
    [updateSessionState]
  );

  return (
    <ErrorBoundary
      title={t.errors.boundaryTitle}
      body={t.errors.boundaryBody}
      reloadLabel={t.errors.reload}
    >
      <div className="min-h-screen flex flex-col bg-[#F5F7F9] dark:bg-[#0F1419] text-[#141B22] dark:text-[#E8EEF4]">
        {/* Top Bar: single row, responsive, clean navigation typography */}
        <header className="sticky top-0 z-30 h-14 border-b border-slate-200 dark:border-[#222B35] bg-white/95 dark:bg-[#131920]/95 backdrop-blur-sm">
          <div className="max-w-[1380px] mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-6">
            <button
              type="button"
              onClick={() => selectTab('play')}
              className="font-display text-sm sm:text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
            >
              {t.brand}
            </button>

            <nav
              className="hidden lg:flex items-center gap-6 h-full"
              aria-label={t.nav.mainNavigation}
            >
              {NAV_ITEMS.map(({ id }) => {
                const active = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => selectTab(id)}
                    className={`relative h-full flex items-center text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                      active
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                    aria-current={active ? 'page' : undefined}
                  >
                    {t.tabs[id]}
                    {active && (
                      <span
                        aria-hidden="true"
                        className="absolute bottom-0 left-0 right-0 h-0.5 bg-emerald-500 rounded-t"
                      />
                    )}
                  </button>
                );
              })}
            </nav>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() =>
                  updateSettings({ language: settings.language === 'en' ? 'ar' : 'en' })
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1F2933] transition-colors whitespace-nowrap shrink-0"
                aria-label={t.nav.toggleLanguage}
                title={settings.language === 'en' ? 'العربية' : 'English'}
              >
                <Languages className="w-3.5 h-3.5" />
                {settings.language === 'en' ? 'AR' : 'EN'}
              </button>
              <button
                type="button"
                onClick={() =>
                  updateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })
                }
                className="p-2 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1F2933] transition-colors shrink-0"
                aria-label={t.nav.toggleTheme}
                title={settings.theme === 'dark' ? t.settings.light : t.settings.dark}
              >
                {settings.theme === 'dark' ? (
                  <Sun className="w-4 h-4" />
                ) : (
                  <Moon className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>
        </header>

        {/* Main Workspace Container */}
        <main className="flex-1 max-w-[1380px] w-full mx-auto px-4 sm:px-6 pt-5 pb-24 lg:pb-10">
          {combinedStorageError && (
            <div className="mb-4 p-3 rounded-xl bg-red-500/10 border border-red-500/25 flex items-center justify-between gap-3 text-xs text-red-700 dark:text-red-300">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{combinedStorageError}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  clearGamesError();
                  clearSettingsError();
                }}
                className="p-1 rounded hover:bg-red-500/20 shrink-0"
                aria-label={t.common.close}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {showResumeBanner && activeTab === 'play' && (
            <ResumeBanner
              t={t}
              unfinishedGame={unfinishedGame}
              lastReviewedGame={lastReviewedGame}
              incompleteAnalysis={incompleteAnalysis}
              hasTrainingResume={hasTrainingResume}
              onResumeGame={navigateToResumeGame}
              onResumeTraining={() => {
                setResumeDismissedLocal(true);
                selectTab('training');
              }}
              onOpenLastReview={(game) => {
                setResumeDismissedLocal(true);
                navigateToReview(game.pgn, game.id);
              }}
              onContinueAnalysis={handleContinueIncompleteAnalysis}
              onDismiss={handleDismissResume}
            />
          )}

          {activeTab === 'play' && (
            <PlayPage
              settings={settings}
              t={t}
              resumeGame={resumeGameObj}
              resumeNonce={handoff?.tab === 'play' ? handoff.nonce : undefined}
              onSaveGame={saveGame}
              onUnfinishedGameChange={handleUnfinishedGameChange}
              onNavigateReview={navigateToReview}
              onNavigateAnalysis={navigateToAnalysis}
            />
          )}

          {activeTab === 'analysis' && (
            <AnalysisPage
              settings={settings}
              t={t}
              initialFen={handoff?.tab === 'analysis' ? handoff.fen : undefined}
              initialPgn={handoff?.tab === 'analysis' ? handoff.pgn : undefined}
              handoffNonce={handoff?.tab === 'analysis' ? handoff.nonce : undefined}
              onSaveGame={saveGame}
              onNavigateReview={(pgn) => navigateToReview(pgn)}
            />
          )}

          {activeTab === 'review' && (
            <GameReviewPage
              settings={settings}
              t={t}
              games={games}
              analyses={analyses}
              initialPgn={handoff?.tab === 'review' ? handoff.pgn : undefined}
              initialGameId={handoff?.tab === 'review' ? handoff.gameId : undefined}
              handoffNonce={handoff?.tab === 'review' ? handoff.nonce : undefined}
              onSaveGame={saveGame}
              onSaveAnalysis={saveAnalysis}
              onReviewSessionChange={handleReviewSessionChange}
              onNavigateAnalysis={navigateToAnalysis}
            />
          )}

          {activeTab === 'openings' && (
            <OpeningsPage
              settings={settings}
              t={t}
              onNavigateAnalysis={navigateToAnalysis}
            />
          )}

          {activeTab === 'training' && (
            <TrainingPage
              settings={settings}
              t={t}
              puzzleProgress={puzzleProgress}
              trainingMeta={trainingMeta}
              onSavePuzzleProgress={savePuzzleProgress}
              onSaveTrainingMeta={saveTrainingMeta}
              onTrainingActivity={handleTrainingActivity}
              onNavigateAnalysis={(fen) => navigateToAnalysis(fen)}
            />
          )}

          {activeTab === 'statistics' && (
            <StatisticsPage
              t={t}
              language={settings.language}
              games={games}
              analyses={analyses}
              puzzleProgress={puzzleProgress}
              trainingMeta={trainingMeta}
              storageError={gamesError}
              onDeleteGame={deleteGame}
              onDeleteAnalysis={deleteAnalysis}
              onClearAll={clearAllGames}
              onResumeGame={navigateToResumeGame}
              onNavigateReview={navigateToReview}
              onNavigateAnalysis={navigateToAnalysis}
              onNavigateTraining={() => selectTab('training')}
              onExportBackup={exportBackup}
              onPreviewBackup={previewBackup}
              onApplyBackup={applyBackup}
              onCheckIntegrity={checkIntegrity}
              onRepairDuplicates={repairDuplicates}
              onAfterSettingsRestore={replaceSettings}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsPage
              settings={settings}
              t={t}
              onUpdate={updateSettings}
              onReplaceSettings={replaceSettings}
              onReset={resetSettings}
              gamesCount={games.length}
              analysesCount={analyses.length}
              puzzlesCount={Object.keys(puzzleProgress).length}
              onExportBackup={exportBackup}
              onPreviewBackup={previewBackup}
              onApplyBackup={applyBackup}
              onCheckIntegrity={checkIntegrity}
              onRepairDuplicates={repairDuplicates}
            />
          )}
        </main>

        <nav
          className="lg:hidden fixed bottom-0 left-0 right-0 z-30 border-t border-slate-200 dark:border-[#222B35] bg-white/95 dark:bg-[#131920]/95 backdrop-blur-sm pb-safe"
          aria-label={t.nav.mobileNavigation}
        >
          <div className="flex items-center justify-between overflow-x-auto thin-scroll px-1">
            {NAV_ITEMS.map(({ id, icon: Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => selectTab(id)}
                  className={`flex-1 min-w-[54px] flex flex-col items-center justify-center gap-0.5 py-2 px-1 text-[10px] font-medium whitespace-nowrap transition-colors ${
                    active
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                  aria-current={active ? 'page' : undefined}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate max-w-[64px]">{t.tabs[id]}</span>
                </button>
              );
            })}
          </div>
        </nav>
        {import.meta.env.DEV && <EngineDiagnosticsPanel />}
      </div>
    </ErrorBoundary>
  );
}
