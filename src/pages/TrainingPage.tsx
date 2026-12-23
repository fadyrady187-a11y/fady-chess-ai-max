import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock,
  Eye,
  Lightbulb,
  Microscope,
  RotateCcw,
} from 'lucide-react';
import { chessAudio } from '../chess/audio';
import { getGameStatus } from '../chess/rules';
import { Chessboard } from '../components/Chessboard';
import { Translations } from '../localization/translations';
import { computeTrainingSummary } from '../statistics/stats';
import {
  getAllPuzzleProgressFromDb,
  loadTrainingMetaFromDb,
  savePuzzleProgressToDb,
  saveTrainingMetaToDb,
} from '../storage/db';
import { TACTICAL_PUZZLES } from '../training/puzzles';
import {
  AppSettings,
  PieceType,
  PuzzleCategory,
  PuzzleDifficulty,
  PuzzleProgressRecord,
  Square,
  TrainingMetaRecord,
} from '../types/chess';

interface TrainingPageProps {
  settings: AppSettings;
  t: Translations;
  puzzleProgress?: Record<string, PuzzleProgressRecord>;
  trainingMeta?: TrainingMetaRecord | null;
  onSavePuzzleProgress?: (
    record: PuzzleProgressRecord,
    nextMeta?: TrainingMetaRecord
  ) => Promise<boolean>;
  onSaveTrainingMeta?: (meta: TrainingMetaRecord) => Promise<boolean>;
  onTrainingActivity?: (puzzleId: string, category: PuzzleCategory | 'all', difficulty: PuzzleDifficulty | 'all') => void;
  onNavigateAnalysis: (fen: string) => void;
}

const CATEGORIES: Array<PuzzleCategory | 'all'> = [
  'all',
  'checkmate',
  'fork',
  'pin',
  'skewer',
  'discovered',
  'defensive',
  'material',
  'endgame',
];

const DIFFICULTIES: Array<PuzzleDifficulty | 'all'> = [
  'all',
  'beginner',
  'intermediate',
  'advanced',
];

export const TrainingPage: React.FC<TrainingPageProps> = ({
  settings,
  t,
  puzzleProgress,
  trainingMeta,
  onSavePuzzleProgress,
  onSaveTrainingMeta,
  onTrainingActivity,
  onNavigateAnalysis,
}) => {
  const [category, setCategory] = useState<PuzzleCategory | 'all'>(
    trainingMeta?.currentCategory ?? 'all'
  );
  const [difficulty, setDifficulty] = useState<PuzzleDifficulty | 'all'>(
    trainingMeta?.currentDifficulty ?? 'all'
  );
  const [puzzleIdx, setPuzzleIdx] = useState(trainingMeta?.currentPuzzleIdx ?? 0);
  const [localProgress, setLocalProgress] = useState<Record<string, PuzzleProgressRecord>>(
    puzzleProgress ?? {}
  );
  const [streak, setStreak] = useState(trainingMeta?.streak ?? 0);
  const [bestStreak, setBestStreak] = useState(trainingMeta?.bestStreak ?? 0);
  const [totalScore, setTotalScore] = useState(trainingMeta?.totalScore ?? 0);
  const hydratedRef = useRef(false);

  const [fen, setFen] = useState(TACTICAL_PUZZLES[0].fen);
  const [stepIdx, setStepIdx] = useState(0);
  const [feedback, setFeedback] = useState<'idle' | 'correct' | 'wrong' | 'solved' | 'revealed'>('idle');
  const [showHint, setShowHint] = useState(false);
  const [lastMove, setLastMove] = useState<{ from: Square; to: Square } | null>(null);

  // Sync external props when parent finishes loading from IndexedDB
  useEffect(() => {
    if (puzzleProgress) setLocalProgress(puzzleProgress);
  }, [puzzleProgress]);

  useEffect(() => {
    if (hydratedRef.current) return;
    if (trainingMeta) {
      hydratedRef.current = true;
      setCategory(trainingMeta.currentCategory ?? 'all');
      setDifficulty(trainingMeta.currentDifficulty ?? 'all');
      setStreak(trainingMeta.streak ?? 0);
      setBestStreak(trainingMeta.bestStreak ?? 0);
      setTotalScore(trainingMeta.totalScore ?? 0);

      const list = TACTICAL_PUZZLES.filter((p) => {
        if (trainingMeta.currentCategory !== 'all' && p.category !== trainingMeta.currentCategory) return false;
        if (trainingMeta.currentDifficulty !== 'all' && p.difficulty !== trainingMeta.currentDifficulty) return false;
        return true;
      });
      const idxById = list.findIndex((p) => p.id === trainingMeta.currentPuzzleId);
      if (idxById >= 0) {
        setPuzzleIdx(idxById);
      } else {
        setPuzzleIdx(
          Math.max(0, Math.min(trainingMeta.currentPuzzleIdx ?? 0, Math.max(0, list.length - 1)))
        );
      }
      return;
    }

    // Fallback direct load if TrainingPage is mounted standalone
    Promise.all([getAllPuzzleProgressFromDb(), loadTrainingMetaFromDb()])
      .then(([map, meta]) => {
        if (!puzzleProgress) setLocalProgress(map);
        if (meta && !hydratedRef.current) {
          hydratedRef.current = true;
          setCategory(meta.currentCategory ?? 'all');
          setDifficulty(meta.currentDifficulty ?? 'all');
          setStreak(meta.streak ?? 0);
          setBestStreak(meta.bestStreak ?? 0);
          setTotalScore(meta.totalScore ?? 0);
          setPuzzleIdx(meta.currentPuzzleIdx ?? 0);
        }
      })
      .catch(() => {});
  }, [trainingMeta, puzzleProgress]);

  const progressMap = localProgress;

  const filteredPuzzles = useMemo(() => {
    return TACTICAL_PUZZLES.filter((p) => {
      if (category !== 'all' && p.category !== category) return false;
      if (difficulty !== 'all' && p.difficulty !== difficulty) return false;
      return true;
    });
  }, [category, difficulty]);

  const safeIdx =
    filteredPuzzles.length > 0
      ? Math.max(0, Math.min(puzzleIdx, filteredPuzzles.length - 1))
      : 0;
  const activePuzzle = filteredPuzzles[safeIdx] ?? TACTICAL_PUZZLES[0];

  useEffect(() => {
    setFen(activePuzzle.fen);
    setStepIdx(0);
    setFeedback('idle');
    setShowHint(false);
    setLastMove(null);
  }, [activePuzzle]);

  const persistMeta = (patch: Partial<TrainingMetaRecord>) => {
    const nextMeta: TrainingMetaRecord = {
      id: 'training-meta',
      currentCategory: patch.currentCategory ?? category,
      currentDifficulty: patch.currentDifficulty ?? difficulty,
      currentPuzzleId: patch.currentPuzzleId ?? activePuzzle.id,
      currentPuzzleIdx: patch.currentPuzzleIdx ?? safeIdx,
      streak: patch.streak ?? streak,
      bestStreak: patch.bestStreak ?? bestStreak,
      totalScore: patch.totalScore ?? totalScore,
      lastActivityAt: Date.now(),
    };
    if (onSaveTrainingMeta) {
      void onSaveTrainingMeta(nextMeta);
    } else {
      void saveTrainingMetaToDb(nextMeta).catch(() => {});
    }
    onTrainingActivity?.(
      nextMeta.currentPuzzleId,
      nextMeta.currentCategory,
      nextMeta.currentDifficulty
    );
    return nextMeta;
  };

  const handleCategoryChange = (nextCat: PuzzleCategory | 'all') => {
    setCategory(nextCat);
    setPuzzleIdx(0);
    const list = TACTICAL_PUZZLES.filter((p) => {
      if (nextCat !== 'all' && p.category !== nextCat) return false;
      if (difficulty !== 'all' && p.difficulty !== difficulty) return false;
      return true;
    });
    persistMeta({
      currentCategory: nextCat,
      currentPuzzleIdx: 0,
      currentPuzzleId: list[0]?.id ?? activePuzzle.id,
    });
  };

  const handleDifficultyChange = (nextDiff: PuzzleDifficulty | 'all') => {
    setDifficulty(nextDiff);
    setPuzzleIdx(0);
    const list = TACTICAL_PUZZLES.filter((p) => {
      if (category !== 'all' && p.category !== category) return false;
      if (nextDiff !== 'all' && p.difficulty !== nextDiff) return false;
      return true;
    });
    persistMeta({
      currentDifficulty: nextDiff,
      currentPuzzleIdx: 0,
      currentPuzzleId: list[0]?.id ?? activePuzzle.id,
    });
  };

  const goToIndex = (nextIdx: number) => {
    if (filteredPuzzles.length === 0) return;
    const bounded = (nextIdx + filteredPuzzles.length) % filteredPuzzles.length;
    setPuzzleIdx(bounded);
    const nextPuzzle = filteredPuzzles[bounded];
    if (nextPuzzle) {
      persistMeta({ currentPuzzleIdx: bounded, currentPuzzleId: nextPuzzle.id });
    }
  };

  const puzzleChess = useMemo(() => {
    try {
      return new Chess(fen);
    } catch {
      return new Chess();
    }
  }, [fen]);

  const orientation = useMemo(() => {
    try {
      return new Chess(activePuzzle.fen).turn();
    } catch {
      return 'w' as const;
    }
  }, [activePuzzle.fen]);

  const checkSquare = getGameStatus(puzzleChess).checkSquare;

  const summary = useMemo(
    () =>
      computeTrainingSummary(progressMap, {
        id: 'training-meta',
        currentCategory: category,
        currentDifficulty: difficulty,
        currentPuzzleId: activePuzzle.id,
        currentPuzzleIdx: safeIdx,
        streak,
        bestStreak,
        totalScore,
        lastActivityAt: Date.now(),
      }),
    [progressMap, category, difficulty, activePuzzle.id, safeIdx, streak, bestStreak, totalScore]
  );

  const activeProgress = progressMap[activePuzzle.id];
  const activeStatus = activeProgress?.solved
    ? 'completed'
    : activeProgress && (activeProgress.attempts > 0 || activeProgress.hintsUsed > 0)
    ? 'in-progress'
    : 'not-started';

  const recordAttempt = async (solved: boolean, hintDelta = 0) => {
    const prev = progressMap[activePuzzle.id];
    const isAnswer = hintDelta === 0;
    const scoreDelta = isAnswer && solved ? (showHint ? 5 : 10) : 0;
    const nextStreak = isAnswer ? (solved ? streak + 1 : 0) : streak;
    const nextBestStreak = Math.max(bestStreak, nextStreak);
    const nextTotalScore = totalScore + scoreDelta;

    const nextRecord: PuzzleProgressRecord = {
      puzzleId: activePuzzle.id,
      solved: Boolean(prev?.solved || solved),
      attempts: (prev?.attempts ?? 0) + (isAnswer ? 1 : 0),
      correctCount: (prev?.correctCount ?? 0) + (isAnswer && solved ? 1 : 0),
      wrongCount: (prev?.wrongCount ?? 0) + (isAnswer && !solved ? 1 : 0),
      score: (prev?.score ?? 0) + scoreDelta,
      hintsUsed: (prev?.hintsUsed ?? 0) + hintDelta,
      category: activePuzzle.category,
      difficulty: activePuzzle.difficulty,
      solvedAt: solved ? prev?.solvedAt ?? Date.now() : prev?.solvedAt,
      lastPlayedAt: Date.now(),
    };

    const nextMeta: TrainingMetaRecord = {
      id: 'training-meta',
      currentCategory: category,
      currentDifficulty: difficulty,
      currentPuzzleId: activePuzzle.id,
      currentPuzzleIdx: safeIdx,
      streak: nextStreak,
      bestStreak: nextBestStreak,
      totalScore: nextTotalScore,
      lastActivityAt: Date.now(),
    };

    setLocalProgress((m) => ({ ...m, [activePuzzle.id]: nextRecord }));
    if (isAnswer) {
      setStreak(nextStreak);
      setBestStreak(nextBestStreak);
      setTotalScore(nextTotalScore);
    }

    if (onSavePuzzleProgress) {
      await onSavePuzzleProgress(nextRecord, nextMeta);
    } else {
      savePuzzleProgressToDb(nextRecord).catch(() => {});
      saveTrainingMetaToDb(nextMeta).catch(() => {});
    }
    onTrainingActivity?.(activePuzzle.id, category, difficulty);
  };

  const handleMove = (from: Square, to: Square, promotion?: PieceType): boolean => {
    if (feedback === 'solved' || feedback === 'revealed') return false;
    const expectedSan = activePuzzle.solution[stepIdx];
    if (!expectedSan) return false;

    const c = new Chess(fen);
    let mv;
    try {
      mv = c.move({ from, to, promotion });
    } catch {
      return false;
    }
    if (!mv) return false;

    if (mv.san === expectedSan) {
      setFen(c.fen());
      setLastMove({ from: mv.from as Square, to: mv.to as Square });
      const nextStep = stepIdx + 1;

      if (nextStep >= activePuzzle.solution.length) {
        setFeedback('solved');
        chessAudio.correct(settings.soundEnabled);
        void recordAttempt(true);
        if (settings.trainingAutoAdvance && filteredPuzzles.length > 1) {
          setTimeout(() => goToIndex(safeIdx + 1), 1100);
        }
      } else {
        setFeedback('correct');
        chessAudio.move(settings.soundEnabled);
        setStepIdx(nextStep);

        const replySan = activePuzzle.solution[nextStep];
        if (replySan) {
          setTimeout(() => {
            const replyChess = new Chess(c.fen());
            const replyMv = replyChess.move(replySan);
            if (replyMv) {
              setFen(replyChess.fen());
              setLastMove({ from: replyMv.from as Square, to: replyMv.to as Square });
              setStepIdx(nextStep + 1);
              if (nextStep + 1 >= activePuzzle.solution.length) {
                setFeedback('solved');
                void recordAttempt(true);
                if (settings.trainingAutoAdvance && filteredPuzzles.length > 1) {
                  setTimeout(() => goToIndex(safeIdx + 1), 1100);
                }
              }
            }
          }, 420);
        }
      }
      return true;
    }

    setFeedback('wrong');
    chessAudio.wrong(settings.soundEnabled);
    void recordAttempt(false);
    return false;
  };

  const handleShowSolution = () => {
    const c = new Chess(activePuzzle.fen);
    let last: { from: Square; to: Square } | null = null;
    for (const san of activePuzzle.solution) {
      const mv = c.move(san);
      if (mv) last = { from: mv.from as Square, to: mv.to as Square };
    }
    setFen(c.fen());
    setLastMove(last);
    setFeedback('revealed');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-900 dark:text-slate-100">
            {t.training.title}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {t.training.subtitle}
          </p>
        </div>

        {/* Clean performance metadata */}
        <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-400">
          <span>
            {t.training.solved}:{' '}
            <strong dir="ltr" className="font-mono tabular-nums text-slate-900 dark:text-white">
              {summary.completedPuzzles}/{summary.totalPuzzles} ({summary.completionPct.toFixed(0)}%)
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {t.training.streak}:{' '}
            <strong dir="ltr" className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
              {streak}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {t.training.scoreLabel}:{' '}
            <strong dir="ltr" className="font-mono tabular-nums text-slate-900 dark:text-white">
              {summary.totalScore}
            </strong>
          </span>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <select
          value={category}
          onChange={(e) => handleCategoryChange(e.target.value as PuzzleCategory | 'all')}
          className="px-3 py-2 rounded-lg text-xs font-medium bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] text-slate-900 dark:text-slate-100"
        >
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c === 'all' ? t.training.allCategories : t.training.categories[c]}
            </option>
          ))}
        </select>

        <select
          value={difficulty}
          onChange={(e) => handleDifficultyChange(e.target.value as PuzzleDifficulty | 'all')}
          className="px-3 py-2 rounded-lg text-xs font-medium bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] text-slate-900 dark:text-slate-100"
        >
          {DIFFICULTIES.map((d) => (
            <option key={d} value={d}>
              {d === 'all' ? t.training.allDifficulties : t.training.difficulties[d]}
            </option>
          ))}
        </select>

        {/* Compact overall progress bar */}
        <div className="flex items-center gap-2 ms-auto min-w-[160px]">
          <div className="flex-1 h-2 bg-slate-200 dark:bg-[#26303B] rounded-full overflow-hidden">
            <div
              className="h-full bg-emerald-500 transition-all duration-300"
              style={{ width: `${Math.min(100, summary.completionPct)}%` }}
            />
          </div>
          <span dir="ltr" className="font-mono tabular-nums text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            {summary.completionPct.toFixed(0)}%
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,560px)_360px] gap-6 items-start">
        <div className="w-full max-w-[560px] mx-auto space-y-3">
          <Chessboard
            fen={fen}
            orientation={orientation}
            theme={settings.boardTheme}
            showCoordinates={settings.showCoordinates}
            showLegalMoves={settings.showLegalMoves}
            interactive={feedback !== 'solved' && feedback !== 'revealed'}
            allowedColor={orientation}
            lastMove={lastMove}
            checkSquare={checkSquare}
            onMove={handleMove}
            promotionTitle={t.play.promoteTitle}
          />

          {/* Interactive Lesson Strip showing Completed / In Progress / Not Started */}
          <div className="flex flex-wrap gap-1.5">
            {filteredPuzzles.map((p, idx) => {
              const rec = progressMap[p.id];
              const isSolved = Boolean(rec?.solved);
              const isInProg = !isSolved && Boolean(rec && (rec.attempts > 0 || rec.hintsUsed > 0));
              const isActive = idx === safeIdx;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => goToIndex(idx)}
                  title={`${idx + 1}. ${settings.language === 'ar' ? p.titleAr : p.title}`}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-mono tabular-nums border transition-colors ${
                    isActive
                      ? 'border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold'
                      : isSolved
                      ? 'border-emerald-500/30 bg-emerald-500/8 text-emerald-700 dark:text-emerald-400'
                      : isInProg
                      ? 'border-amber-500/30 bg-amber-500/8 text-amber-700 dark:text-amber-300'
                      : 'border-slate-200 dark:border-[#26303B] bg-white dark:bg-[#171E26] text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {isSolved ? (
                    <CheckCircle2 className="w-3 h-3" />
                  ) : isInProg ? (
                    <Clock className="w-3 h-3" />
                  ) : (
                    <Circle className="w-2.5 h-2.5" />
                  )}
                  {idx + 1}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-4">
          <section className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-5 space-y-4">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <div className="flex items-center gap-2">
                  <span className="font-mono tabular-nums">
                    {t.training.puzzleNumber} {safeIdx + 1}/{filteredPuzzles.length}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{t.training.categories[activePuzzle.category]}</span>
                  <span aria-hidden="true">·</span>
                  <span>{t.training.difficulties[activePuzzle.difficulty]}</span>
                </div>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                    activeStatus === 'completed'
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : activeStatus === 'in-progress'
                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      : 'bg-slate-100 dark:bg-[#222C36] text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {activeStatus === 'completed'
                    ? t.training.statusCompleted
                    : activeStatus === 'in-progress'
                    ? t.training.statusInProgress
                    : t.training.statusNotStarted}
                </span>
              </div>
              <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white mt-1">
                {settings.language === 'ar' ? activePuzzle.titleAr : activePuzzle.title}
              </h2>
              <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400 mt-1">
                {orientation === 'w' ? t.common.white : t.common.black} {t.training.toMove}
                {activeProgress && activeProgress.attempts > 0 ? (
                  <span className="text-slate-500 dark:text-slate-400 font-normal ms-2">
                    ({t.training.attemptsLabel}: {activeProgress.attempts})
                  </span>
                ) : null}
              </p>
            </div>

            {feedback !== 'idle' && (
              <div
                className={`p-3 rounded-lg text-xs leading-relaxed ${
                  feedback === 'solved' || feedback === 'correct'
                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                    : feedback === 'wrong'
                    ? 'bg-red-500/12 text-red-700 dark:text-red-300 border border-red-500/25'
                    : 'bg-slate-100 dark:bg-[#222C36] text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-[#2E3A47]'
                }`}
              >
                <p className="font-semibold">
                  {feedback === 'solved'
                    ? t.training.puzzleSolved
                    : feedback === 'correct'
                    ? t.training.correctMove
                    : feedback === 'wrong'
                    ? t.training.wrongMove
                    : activePuzzle.solution.join(' ')}
                </p>
                {(feedback === 'solved' || feedback === 'revealed') && (
                  <p className="mt-1">
                    {settings.language === 'ar'
                      ? activePuzzle.explanationAr
                      : activePuzzle.explanation}
                  </p>
                )}
              </div>
            )}

            {showHint && (
              <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-lg p-3 leading-relaxed">
                {settings.language === 'ar' ? activePuzzle.hintAr : activePuzzle.hint}
              </p>
            )}

            {/* Controls */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  if (!showHint) void recordAttempt(false, 1);
                  setShowHint(true);
                }}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-[#222C36] hover:bg-slate-200 dark:hover:bg-[#2B3744] text-slate-800 dark:text-slate-100"
              >
                <Lightbulb className="w-3.5 h-3.5" />
                {t.training.hint}
              </button>
              <button
                type="button"
                onClick={handleShowSolution}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-[#222C36] hover:bg-slate-200 dark:hover:bg-[#2B3744] text-slate-800 dark:text-slate-100"
              >
                <Eye className="w-3.5 h-3.5" />
                {t.training.showSolution}
              </button>
              <button
                type="button"
                onClick={() => {
                  setFen(activePuzzle.fen);
                  setStepIdx(0);
                  setFeedback('idle');
                  setLastMove(null);
                }}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-[#222C36] hover:bg-slate-200 dark:hover:bg-[#2B3744] text-slate-800 dark:text-slate-100"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {t.training.retry}
              </button>
              <button
                type="button"
                onClick={() => onNavigateAnalysis(activePuzzle.fen)}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-[#222C36] hover:bg-slate-200 dark:hover:bg-[#2B3744] text-slate-800 dark:text-slate-100"
              >
                <Microscope className="w-3.5 h-3.5" />
                {t.training.analyzeWithEngine}
              </button>
            </div>

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-[#26303B]">
              <button
                type="button"
                onClick={() => goToIndex(safeIdx - 1)}
                disabled={filteredPuzzles.length <= 1}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#222C36] disabled:opacity-40"
              >
                <ChevronLeft className="w-4 h-4 rtl:rotate-180" />
                {t.training.prevPuzzle}
              </button>
              <button
                type="button"
                onClick={() => goToIndex(safeIdx + 1)}
                disabled={filteredPuzzles.length <= 1}
                className="inline-flex items-center gap-1 px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-40"
              >
                {t.training.nextPuzzle}
                <ChevronRight className="w-4 h-4 rtl:rotate-180" />
              </button>
            </div>
          </section>

          {/* Per-Category Progress Snapshot */}
          <section className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-4 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-900 dark:text-white">
                {t.training.categoryProgress}
              </span>
              <span dir="ltr" className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                {t.training.successRate}: {summary.successRate.toFixed(0)}%
              </span>
            </div>
            <div className="space-y-2">
              {summary.byCategory.map((cat) => (
                <button
                  key={cat.category}
                  type="button"
                  onClick={() => handleCategoryChange(cat.category)}
                  className="w-full text-start space-y-1 hover:opacity-85 transition-opacity"
                >
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-700 dark:text-slate-300">
                      {t.training.categories[cat.category]}
                    </span>
                    <span dir="ltr" className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {cat.completed}/{cat.total}
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-[#26303B] overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 transition-all"
                      style={{ width: `${Math.min(100, cat.pct)}%` }}
                    />
                  </div>
                </button>
              ))}
            </div>
          </section>

          <p className="text-[11px] text-slate-500 dark:text-slate-400 px-1">
            {t.training.progressSaved}
          </p>
        </div>
      </div>
    </div>
  );
};
