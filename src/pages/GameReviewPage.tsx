import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess, Move } from 'chess.js';
import {
  AlertCircle,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Microscope,
  Play,
  RotateCcw,
  Sparkles,
  Square as StopIcon,
} from 'lucide-react';
import { formatEvalLabel } from '../analysis/classifier';
import { REVIEW_PROFILES, runGameReviewAnalysis } from '../analysis/gameReviewEngine';
import {
  computeRepetitionDiagnostics,
  getGameStatus,
  importPgn,
  STARTING_FEN,
  uciToMoveObj,
} from '../chess/rules';
import { Chessboard } from '../components/Chessboard';
import { EvalGraph } from '../components/EvalGraph';
import {
  ReviewMoveFilter,
  ReviewMoveList,
} from '../components/ReviewMoveList';
import { recordSharedDiagnosticEvent, recordSharedPgnError } from '../engine/engineService';
import { useEngine } from '../hooks/useEngine';
import { localizeValidationError } from '../localization/errorLocalizer';
import { Translations } from '../localization/translations';
import { computePgnHash } from '../storage/db';
import {
  AppSettings,
  BoardArrow,
  Color,
  GameReviewData,
  MoveClassification,
  ReviewAnalysisStage,
  ReviewMove,
  ReviewProfileId,
  SavedAnalysisRecord,
  SavedGame,
  Square,
} from '../types/chess';

interface GameReviewPageProps {
  settings: AppSettings;
  t: Translations;
  games: SavedGame[];
  analyses?: SavedAnalysisRecord[];
  initialPgn?: string;
  initialGameId?: string;
  handoffNonce?: number;
  onSaveGame: (game: SavedGame, options?: { matchByFingerprint?: boolean; skipStatsRefresh?: boolean }) => Promise<boolean>;
  onSaveAnalysis?: (record: SavedAnalysisRecord) => Promise<boolean>;
  onReviewSessionChange?: (lastGameId: string | null, incompleteAnalysisId: string | null) => void;
  onNavigateAnalysis: (fen: string, pgn?: string) => void;
}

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

const PROFILE_ORDER: ReviewProfileId[] = ['fast', 'balanced', 'deep'];

const CLASS_TEXT_COLOR: Record<MoveClassification, string> = {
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

const CONFIDENCE_STYLE: Record<'high' | 'medium' | 'low', string> = {
  high: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
  medium: 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/25',
  low: 'bg-slate-500/12 text-slate-600 dark:text-slate-300 border-slate-500/25',
};

function formatEta(etaMs: number | undefined, suffix: string): string | null {
  if (etaMs === undefined || !Number.isFinite(etaMs) || etaMs <= 0) return null;
  const totalSec = Math.max(1, Math.ceil(etaMs / 1000));
  if (totalSec < 60) return `~${totalSec}s ${suffix}`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `~${mins}m ${secs}s ${suffix}`;
}

function formatMoverEvalDiff(cp: number | undefined): string | null {
  if (cp === undefined || !Number.isFinite(cp)) return null;
  const val = cp / 100;
  if (Math.abs(val) < 0.005) return '0.00';
  return `${val > 0 ? '+' : ''}${val.toFixed(2)}`;
}

function isErrorClassification(cls: MoveClassification): boolean {
  return cls === 'inaccuracy' || cls === 'mistake' || cls === 'blunder' || cls === 'missedWin';
}

/**
 * Pure arrow builder exported for deterministic unit testing.
 * Visually separates:
 * - Played move: dashed arrow (amber/red on error, slate otherwise)
 * - Best alternative: solid emerald arrow (#10B981)
 * - Opponent punishing reply (on played position error): solid red arrow (#EF4444)
 */
export function buildReviewArrows(params: {
  activeReviewMove: ReviewMove | null;
  isPlayingBestLine: boolean;
  showBeforePos: boolean;
  showBestArrow: boolean;
}): BoardArrow[] {
  const { activeReviewMove, isPlayingBestLine, showBeforePos, showBestArrow } = params;
  if (!activeReviewMove || isPlayingBestLine) return [];
  const out: BoardArrow[] = [];
  const isError = isErrorClassification(activeReviewMove.classification);
  const playedMv = uciToMoveObj(activeReviewMove.uci);
  const bestMv = activeReviewMove.bestMoveUci
    ? uciToMoveObj(activeReviewMove.bestMoveUci)
    : null;
  const isSameAsBest =
    Boolean(activeReviewMove.bestMoveUci) &&
    activeReviewMove.bestMoveUci === activeReviewMove.uci;

  if (showBeforePos) {
    // Comparing on position BEFORE the move: both played and best originate legally here
    if (playedMv && !isSameAsBest) {
      out.push({
        from: playedMv.from,
        to: playedMv.to,
        color: isError ? '#F59E0B' : '#64748B',
        opacity: 0.78,
        style: 'dashed',
        strokeWidth: 11,
      });
    }
    if (bestMv && showBestArrow) {
      out.push({
        from: bestMv.from,
        to: bestMv.to,
        color: '#10B981',
        opacity: 0.92,
        style: 'solid',
        strokeWidth: 15,
      });
    }
    return out;
  }

  // Viewing position AFTER the played move
  if (playedMv) {
    out.push({
      from: playedMv.from,
      to: playedMv.to,
      color:
        activeReviewMove.classification === 'blunder' ||
        activeReviewMove.classification === 'missedWin'
          ? '#DC2626'
          : isError
          ? '#F59E0B'
          : activeReviewMove.classification === 'brilliant' ||
            activeReviewMove.classification === 'great'
          ? '#0EA5E9'
          : '#64748B',
      opacity: isError ? 0.75 : 0.45,
      style: 'dashed',
      strokeWidth: 11,
    });
  }

  // Show engine's best alternative arrow distinctly in solid emerald
  if (bestMv && !isSameAsBest && showBestArrow) {
    out.push({
      from: bestMv.from,
      to: bestMv.to,
      color: '#10B981',
      opacity: 0.88,
      style: 'solid',
      strokeWidth: 14,
    });
  }

  // On mistakes/blunders/inaccuracies/missed wins, show opponent's punishing reply in red
  if (isError && activeReviewMove.bestReplySan) {
    try {
      const c = new Chess(activeReviewMove.fenAfter);
      const reply = c.move(activeReviewMove.bestReplySan);
      if (reply) {
        out.push({
          from: reply.from as Square,
          to: reply.to as Square,
          color: '#EF4444',
          opacity: 0.85,
          style: 'solid',
          strokeWidth: 13,
        });
      }
    } catch {
      // Ignore invalid reply SAN safely
    }
  }

  return out;
}

export const GameReviewPage: React.FC<GameReviewPageProps> = ({
  settings,
  t,
  games,
  analyses = [],
  initialPgn,
  initialGameId,
  handoffNonce,
  onSaveGame,
  onSaveAnalysis,
  onReviewSessionChange,
  onNavigateAnalysis,
}) => {
  const { snapshot, analyze, stop, restart } = useEngine(true, 'review');

  const [pgnText, setPgnText] = useState<string>('');
  const [pgnHeaders, setPgnHeaders] = useState<Record<string, string>>({});
  const [selectedGameId, setSelectedGameId] = useState<string>('');
  const [baseFen, setBaseFen] = useState<string>(STARTING_FEN);
  const [moves, setMoves] = useState<Move[]>([]);
  const [selectedPly, setSelectedPly] = useState<number>(0);
  const [reviewData, setReviewData] = useState<GameReviewData | null>(null);
  const [reviewSource, setReviewSource] = useState<'none' | 'saved' | 'fresh'>('none');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);

  const [profile, setProfile] = useState<ReviewProfileId>(settings.reviewProfile ?? 'balanced');
  const [progressive, setProgressive] = useState<boolean>(settings.reviewProgressive ?? true);
  const [moveFilter, setMoveFilter] = useState<ReviewMoveFilter>('all');
  const [showBestArrow, setShowBestArrow] = useState<boolean>(true);

  const [isRunning, setIsRunning] = useState(false);
  const [resumeAvailable, setResumeAvailable] = useState(false);
  const [progress, setProgress] = useState<{
    current: number;
    total: number;
    depth: number;
    etaMs?: number;
    fromCache?: boolean;
    stage?: ReviewAnalysisStage;
  }>({
    current: 0,
    total: 0,
    depth: 0,
  });
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [showBeforePos, setShowBeforePos] = useState<boolean>(false);
  /** Interactive PV line playback step (null = inactive, 0 = fenBefore, 1..N = PV plies applied). */
  const [pvStep, setPvStep] = useState<number | null>(null);

  // Monotonic run token prevents old cancelled review loops from overlapping a restarted review
  const reviewRunIdRef = useRef(0);
  const isRunningRef = useRef(false);
  const lastProcessedHandoffRef = useRef<number>(0);
  const savedReviewBackupRef = useRef<GameReviewData | null>(null);
  const lastPartialReviewRef = useRef<GameReviewData | null>(null);

  useEffect(() => {
    isRunningRef.current = isRunning;
  }, [isRunning]);

  const resetPvPlayback = useCallback(() => {
    setPvStep(null);
  }, []);

  const handleSelectPly = useCallback((ply: number) => {
    setSelectedPly(ply);
    setPvStep(null);
  }, []);

  // Preserved Stop button implementation — untouched
  const cancelActiveReview = useCallback(
    (showStoppedMsg: boolean) => {
      reviewRunIdRef.current += 1;
      isRunningRef.current = false;
      setIsRunning(false);
      if (showStoppedMsg) {
        setResumeAvailable(true);
        setStatusMessage(t.review.reviewStopped);
      }
      recordSharedDiagnosticEvent({
        kind: 'search-stop',
        owner: 'review',
        reason: showStoppedMsg ? 'review-stop-btn-clicked' : 'review-cancelled-internally',
      });
      stop().catch(() => {});
    },
    [stop, t.review.reviewStopped]
  );

  const findSavedAnalysis = useCallback(
    (rawPgn: string, gameId?: string): SavedAnalysisRecord | null => {
      if (gameId) {
        const byId = analyses.find((a) => a.id === gameId || a.gameId === gameId);
        if (byId) return byId;
      }
      const pgnHash = computePgnHash(rawPgn);
      const matches = analyses.filter((a) => a.pgnHash === pgnHash);
      if (matches.length === 0) return null;
      const rank: Record<SavedAnalysisRecord['status'], number> = {
        completed: 3,
        preliminary: 2,
        incomplete: 1,
      };
      return [...matches].sort(
        (a, b) =>
          rank[b.status] - rank[a.status] ||
          b.depthReached - a.depthReached ||
          b.updatedAt - a.updatedAt
      )[0];
    },
    [analyses]
  );

  const loadFromPgn = useCallback(
    (rawPgn: string, gameId?: string, existingReview?: GameReviewData) => {
      const parsed = importPgn(rawPgn);
      if (!parsed.valid) {
        const msg = localizeValidationError(parsed.error, settings.language) || t.analysis.invalidPgn;
        recordSharedPgnError(parsed.error || t.analysis.invalidPgn);
        setLoadError(msg);
        return false;
      }
      if (isRunningRef.current) {
        cancelActiveReview(false);
      }
      const savedAnalysisRec = !existingReview ? findSavedAnalysis(rawPgn, gameId) : null;
      const resolvedReview = existingReview ?? savedAnalysisRec?.review ?? null;

      setLoadError(null);
      setReviewError(null);
      setPgnText(rawPgn);
      setPgnHeaders(parsed.headers);
      setBaseFen(parsed.initialFen);
      setMoves(parsed.moves);
      setSelectedPly(resolvedReview ? 1 : parsed.moves.length);
      setSelectedGameId(gameId || savedAnalysisRec?.gameId || '');
      setReviewData(resolvedReview);
      setReviewSource(resolvedReview ? 'saved' : 'none');
      savedReviewBackupRef.current = resolvedReview;
      lastPartialReviewRef.current = null;
      if (savedAnalysisRec?.profile) {
        setProfile(savedAnalysisRec.profile);
      }
      setShowBeforePos(false);
      setPvStep(null);
      setMoveFilter('all');
      setResumeAvailable(savedAnalysisRec?.status === 'incomplete');
      setStatusMessage(null);
      onReviewSessionChange?.(
        gameId || null,
        savedAnalysisRec?.status === 'incomplete' ? savedAnalysisRec.id : null
      );
      return true;
    },
    [cancelActiveReview, findSavedAnalysis, onReviewSessionChange, settings.language, t.analysis.invalidPgn]
  );

  // Accept handoff from Play / Statistics / Analysis strictly ONCE per handoffNonce
  // (never re-cancels a running review when isRunning or games state updates!)
  useEffect(() => {
    if (!handoffNonce || handoffNonce === lastProcessedHandoffRef.current) return;
    lastProcessedHandoffRef.current = handoffNonce;
    if (initialGameId) {
      const found = games.find((g) => g.id === initialGameId);
      if (found) {
        loadFromPgn(found.pgn, found.id, found.review);
        return;
      }
    }
    if (initialPgn) {
      loadFromPgn(initialPgn, initialGameId);
    }
  }, [handoffNonce, initialPgn, initialGameId, games, loadFromPgn]);

  // Default to most recent saved game if nothing loaded yet
  useEffect(() => {
    if (moves.length === 0 && !pgnText && games.length > 0 && !handoffNonce) {
      const latest = games[0];
      loadFromPgn(latest.pgn, latest.id, latest.review);
    }
  }, [games, moves.length, pgnText, handoffNonce, loadFromPgn]);

  // Ensure any running ply-by-ply review loop stops cleanly when leaving Game Review
  useEffect(() => {
    return () => {
      reviewRunIdRef.current += 1;
    };
  }, []);

  const selectedSavedGame = useMemo(
    () => (selectedGameId ? games.find((g) => g.id === selectedGameId) ?? null : null),
    [games, selectedGameId]
  );

  // Authoritative player identification from PGN headers or SavedGame record (never assume user is White!)
  const whiteName =
    pgnHeaders.White && pgnHeaders.White !== '?'
      ? pgnHeaders.White
      : selectedSavedGame?.whiteName || t.common.white;
  const blackName =
    pgnHeaders.Black && pgnHeaders.Black !== '?'
      ? pgnHeaders.Black
      : selectedSavedGame?.blackName || t.common.black;
  const userActualColor: Color | null =
    selectedSavedGame?.playerColor === 'w' || selectedSavedGame?.playerColor === 'b'
      ? selectedSavedGame.playerColor
      : null;
  const pgnResult =
    pgnHeaders.Result && pgnHeaders.Result !== '*'
      ? pgnHeaders.Result
      : selectedSavedGame?.result || '*';

  const chessAtPly = useMemo(() => {
    if (selectedPly <= 0 || moves.length === 0) {
      try {
        return new Chess(baseFen);
      } catch {
        return new Chess();
      }
    }
    const target = moves[Math.min(selectedPly, moves.length) - 1];
    if (target?.after) {
      try {
        return new Chess(target.after);
      } catch {
        // Fallback to replay below
      }
    }
    const c = new Chess(baseFen);
    const limit = Math.max(0, Math.min(selectedPly, moves.length));
    for (let i = 0; i < limit; i++) c.move(moves[i].san);
    return c;
  }, [baseFen, moves, selectedPly]);

  const activeReviewMove: ReviewMove | null = useMemo(() => {
    if (!reviewData || selectedPly <= 0) return null;
    return reviewData.moves.find((m) => m.ply === selectedPly) ?? null;
  }, [reviewData, selectedPly]);

  // Precompute valid PV line frames starting from activeReviewMove.fenBefore
  const pvFrames = useMemo(() => {
    if (!activeReviewMove || !activeReviewMove.topLineSan?.length) return [];
    const frames: Array<{ fen: string; san: string | null; from: Square | null; to: Square | null }> = [
      { fen: activeReviewMove.fenBefore, san: null, from: null, to: null },
    ];
    try {
      const c = new Chess(activeReviewMove.fenBefore);
      for (const san of activeReviewMove.topLineSan) {
        const mv = c.move(san);
        if (!mv) break;
        frames.push({
          fen: c.fen(),
          san: mv.san,
          from: mv.from as Square,
          to: mv.to as Square,
        });
      }
    } catch {
      return [];
    }
    return frames.length > 1 ? frames : [];
  }, [activeReviewMove]);

  const isPlayingBestLine = pvStep !== null && pvFrames.length > 1;
  const activePvFrame = isPlayingBestLine
    ? pvFrames[Math.max(0, Math.min(pvStep ?? 0, pvFrames.length - 1))]
    : null;

  const handleStopReview = useCallback(() => {
    cancelActiveReview(true);
  }, [cancelActiveReview]);

  const handleRunReview = async () => {
    if (moves.length === 0) {
      setLoadError(t.review.needMoves);
      return;
    }

    const myRunId = ++reviewRunIdRef.current;
    const isActive = () => reviewRunIdRef.current === myRunId;
    const profileCfg = REVIEW_PROFILES[profile];
    const priorCompletedReview =
      reviewData && reviewData.analysisStage !== 'preliminary'
        ? reviewData
        : savedReviewBackupRef.current;
    savedReviewBackupRef.current = priorCompletedReview ?? null;
    lastPartialReviewRef.current = null;
    const pgnHash = computePgnHash(pgnText);
    const analysisId = selectedGameId || `analysis-${pgnHash}`;

    isRunningRef.current = true;
    setIsRunning(true);
    setResumeAvailable(false);
    setLoadError(null);
    setReviewError(null);
    setStatusMessage(null);
    setProgress({
      current: 0,
      total: moves.length,
      depth: 0,
      stage: progressive && profileCfg.prelimDepth < profileCfg.depth ? 'preliminary' : 'completed',
    });

    try {
      const result = await runGameReviewAnalysis({
        baseFen,
        moves,
        pgn: pgnText,
        gameId: selectedGameId || undefined,
        depth: profileCfg.depth,
        moveTimeMs: profileCfg.moveTimeMs,
        profile,
        progressive,
        multiPV: profileCfg.multiPV,
        hashMB: settings.hashMB,
        thresholds: settings.thresholds,
        analyzeFn: analyze,
        isActive,
        useCache: true,
        onProgress: (current, total, currentDepth, etaMs, fromCache, stage) => {
          if (isActive()) {
            setProgress({ current, total, depth: currentDepth, etaMs, fromCache, stage });
          }
        },
        onPartialReview: (partialData) => {
          if (isActive()) {
            lastPartialReviewRef.current = partialData;
            setReviewData(partialData);
            setReviewSource('fresh');
          }
        },
      });

      if (!isActive() || result.status === 'cancelled' || !result.data) {
        // If user stopped before completion: preserve prior completed review if one existed;
        // otherwise save the incomplete progress so user can resume/inspect later.
        const partial = lastPartialReviewRef.current as GameReviewData | null;
        if (!savedReviewBackupRef.current && partial && partial.moves.length > 0 && onSaveAnalysis) {
          const incompleteRecord: SavedAnalysisRecord = {
            id: analysisId,
            gameId: selectedGameId || undefined,
            pgn: pgnText,
            pgnHash,
            title: `${whiteName} vs ${blackName}`,
            whiteName,
            blackName,
            engineVersion: snapshot.engineName || 'Stockfish 19 WASM',
            profile,
            depthTarget: profileCfg.depth,
            depthReached: partial.depthReachedMax ?? partial.depth,
            status: 'incomplete',
            review: partial,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          void onSaveAnalysis(incompleteRecord);
          onReviewSessionChange?.(selectedGameId || null, analysisId);
        } else if (savedReviewBackupRef.current && isActive()) {
          setReviewData(savedReviewBackupRef.current);
          setReviewSource('saved');
        }
        return;
      }

      const fullReview = result.data;
      setReviewData(fullReview);
      setReviewSource('fresh');
      savedReviewBackupRef.current = fullReview;
      setSelectedPly((prev) => (prev > 0 && prev <= moves.length ? prev : 1));
      setShowBeforePos(false);
      setPvStep(null);
      setResumeAvailable(false);
      setStatusMessage(t.review.reviewComplete);

      const finalStatus: SavedAnalysisRecord['status'] =
        fullReview.analysisStage === 'preliminary' ? 'preliminary' : 'completed';

      if (onSaveAnalysis) {
        const analysisRecord: SavedAnalysisRecord = {
          id: analysisId,
          gameId: selectedGameId || undefined,
          pgn: pgnText,
          pgnHash,
          title: `${whiteName} vs ${blackName}`,
          whiteName,
          blackName,
          engineVersion: snapshot.engineName || 'Stockfish 19 WASM',
          profile,
          depthTarget: profileCfg.depth,
          depthReached: fullReview.depthReachedMax ?? fullReview.depth,
          status: finalStatus,
          review: fullReview,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        await onSaveAnalysis(analysisRecord);
        onReviewSessionChange?.(selectedGameId || null, finalStatus === 'completed' ? null : analysisId);
      }

      if (selectedGameId) {
        const existing = games.find((g) => g.id === selectedGameId);
        if (existing) {
          await onSaveGame(
            {
              ...existing,
              updatedAt: Date.now(),
              analysisStatus: finalStatus,
              whiteAccuracy: fullReview.whiteAccuracy,
              blackAccuracy: fullReview.blackAccuracy,
              review: fullReview,
            },
            { matchByFingerprint: false }
          );
        }
      }
    } catch (err) {
      if (isActive()) {
        // Restore prior completed analysis on error so nothing valuable is lost
        if (savedReviewBackupRef.current) {
          setReviewData(savedReviewBackupRef.current);
          setReviewSource('saved');
        }
        const raw = err instanceof Error ? err.message : t.review.engineFailed;
        setReviewError(localizeValidationError(raw, settings.language));
      }
    } finally {
      if (isActive()) {
        isRunningRef.current = false;
        setIsRunning(false);
      }
    }
  };

  const arrows: BoardArrow[] = useMemo(
    () =>
      buildReviewArrows({
        activeReviewMove,
        isPlayingBestLine,
        showBeforePos,
        showBestArrow,
      }),
    [activeReviewMove, isPlayingBestLine, showBeforePos, showBestArrow]
  );

  const boardFen = activePvFrame
    ? activePvFrame.fen
    : activeReviewMove
    ? showBeforePos
      ? activeReviewMove.fenBefore
      : activeReviewMove.fenAfter
    : chessAtPly.fen();

  const displayStatus = useMemo(() => {
    if (activePvFrame || showBeforePos) {
      try {
        return getGameStatus(new Chess(boardFen));
      } catch {
        return null;
      }
    }
    try {
      return computeRepetitionDiagnostics(baseFen, moves, selectedPly).status;
    } catch {
      return null;
    }
  }, [activePvFrame, showBeforePos, boardFen, baseFen, moves, selectedPly]);

  const statusBannerText = useMemo(() => {
    if (!displayStatus) return null;
    if (displayStatus.isOver) {
      const labelMap: Record<string, string> = {
        checkmate:
          displayStatus.winner === 'w'
            ? t.play.bannerCheckmateWhite
            : t.play.bannerCheckmateBlack,
        stalemate: `${t.play.bannerDrawPrefix} — ${t.play.reasonStalemate}`,
        drawInsufficient: `${t.play.bannerDrawPrefix} — ${t.play.reasonInsufficient}`,
        drawByFivefoldRepetition: `${t.play.bannerDrawPrefix} — ${t.play.reasonFivefold}`,
        drawBy75Move: `${t.play.bannerDrawPrefix} — ${t.play.reasonSeventyFiveMove}`,
      };
      return `${labelMap[displayStatus.reasonKey] ?? t.play.gameOver} (${displayStatus.result})`;
    }
    if (displayStatus.canClaimThreefold) {
      return `${t.play.bannerDrawPrefix} — ${t.play.reasonThreefold} (1/2-1/2)`;
    }
    if (displayStatus.canClaimFiftyMove) {
      return `${t.play.bannerDrawPrefix} — ${t.play.reasonFiftyMove} (1/2-1/2)`;
    }
    return null;
  }, [displayStatus, t]);

  const lastMoveHighlight =
    activePvFrame && activePvFrame.from && activePvFrame.to
      ? { from: activePvFrame.from, to: activePvFrame.to }
      : activeReviewMove && showBeforePos
      ? {
          from: activeReviewMove.uci.slice(0, 2) as Square,
          to: activeReviewMove.uci.slice(2, 4) as Square,
        }
      : activeReviewMove
      ? {
          from: activeReviewMove.uci.slice(0, 2) as Square,
          to: activeReviewMove.uci.slice(2, 4) as Square,
        }
      : selectedPly > 0 && moves[selectedPly - 1]
      ? {
          from: moves[selectedPly - 1].from as Square,
          to: moves[selectedPly - 1].to as Square,
        }
      : null;

  const reviewMoveEntries = useMemo(
    () =>
      moves.map((m, idx) => ({
        ply: idx + 1,
        moveNumber: Math.floor(idx / 2) + 1,
        color: m.color,
        san: m.san,
        review: reviewData?.moves[idx],
      })),
    [moves, reviewData]
  );

  const etaLabel = formatEta(progress.etaMs, t.review.etaRemaining);
  const evalIfBestLabel = activeReviewMove
    ? formatEvalLabel(activeReviewMove.evalBeforeWhiteCp, activeReviewMove.evalBeforeMate)
    : null;
  const evalAfterMoveLabel = activeReviewMove
    ? formatEvalLabel(activeReviewMove.evalAfterWhiteCp, activeReviewMove.evalAfterMate)
    : null;
  const evalDiffLabel = activeReviewMove ? formatMoverEvalDiff(activeReviewMove.evalDiffMoverCp) : null;

  const isAr = settings.language === 'ar';
  const highlights = reviewData?.highlights;
  const activeProfileCfg = REVIEW_PROFILES[profile];

  const depthSummaryText = reviewData
    ? reviewData.depthReachedMin && reviewData.depthReachedMax
      ? reviewData.depthReachedMin === reviewData.depthReachedMax
        ? `${reviewData.depthReachedMax}`
        : `${reviewData.depthReachedMin}–${reviewData.depthReachedMax} (${reviewData.depthReachedAvg ?? reviewData.depthReachedMax})`
      : `${reviewData.depth}`
    : `${activeProfileCfg.depth}`;

  const renderPlayerPanel = (color: Color) => {
    const isWhite = color === 'w';
    const name = isWhite ? whiteName : blackName;
    const isUser = userActualColor === color;
    const accuracy = reviewData
      ? isWhite
        ? reviewData.whiteAccuracy
        : reviewData.blackAccuracy
      : null;
    const counts = reviewData?.summary[color];

    return (
      <div
        data-testid={`review-player-panel-${color}`}
        className="rounded-xl border border-slate-200 dark:border-[#26303B] bg-white dark:bg-[#171E26] p-3 space-y-2"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span
                className={`w-3 h-3 rounded-full shrink-0 border ${
                  isWhite
                    ? 'bg-white border-slate-400'
                    : 'bg-slate-900 border-slate-500 dark:bg-slate-950 dark:border-slate-300'
                }`}
                aria-hidden="true"
              />
              <span className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                {isWhite ? t.common.white : t.common.black}
              </span>
              {isUser && (
                <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                  {t.review.youBadge}
                </span>
              )}
            </div>
            <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate mt-0.5">
              {name}
            </p>
          </div>
          {accuracy !== null && (
            <span
              dir="ltr"
              className="font-mono tabular-nums text-lg font-bold text-slate-900 dark:text-white shrink-0"
            >
              {accuracy.toFixed(1)}%
            </span>
          )}
        </div>

        {counts && (
          <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[10px] pt-1.5 border-t border-slate-100 dark:border-[#202A34]">
            {CLASS_ORDER.map((cls) => (
              <div key={cls} className="flex items-center justify-between gap-1">
                <span className={`truncate ${CLASS_TEXT_COLOR[cls]}`}>
                  {t.review.classifications[cls]}
                </span>
                <span
                  dir="ltr"
                  className="font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-300"
                >
                  {counts[cls] ?? 0}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Header + Profile selector + Run/Stop */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-900 dark:text-slate-100">
            {t.review.title}
          </h1>
          <div className="flex flex-wrap items-center gap-2 mt-1">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t.review.subtitle}
            </p>
            {reviewData && reviewSource !== 'none' && (
              <span
                data-testid="review-source-badge"
                className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${
                  reviewSource === 'saved'
                    ? 'bg-sky-500/10 border-sky-500/25 text-sky-700 dark:text-sky-300'
                    : 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {reviewSource === 'saved' ? t.library.loadedFromSaved : t.library.newlyAnalyzed}
                {reviewData.depthReachedMax ? ` · d${reviewData.depthReachedMax}` : ''}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Analysis Profile Picker: Fast / Balanced / Deep */}
          <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-[#26303B] bg-white dark:bg-[#171E26] p-0.5 text-[11px]">
            {PROFILE_ORDER.map((pId) => {
              const cfg = REVIEW_PROFILES[pId];
              const active = profile === pId;
              return (
                <button
                  key={pId}
                  type="button"
                  disabled={isRunning}
                  data-testid={`review-profile-${pId}`}
                  onClick={() => setProfile(pId)}
                  className={`px-2.5 py-1.5 rounded-md font-semibold transition-colors disabled:opacity-50 ${
                    active
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1F2933]'
                  }`}
                >
                  {t.review.profiles[pId]}{' '}
                  <span dir="ltr" className="font-mono text-[10px] opacity-80">
                    d{cfg.depth}
                  </span>
                </button>
              );
            })}
          </div>

          <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] border border-slate-200 dark:border-[#26303B] bg-white dark:bg-[#171E26] text-slate-700 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={progressive}
              disabled={isRunning || profile === 'fast'}
              onChange={(e) => setProgressive(e.target.checked)}
              className="rounded accent-emerald-600"
            />
            {t.review.progressiveLabel}
          </label>

          {isRunning ? (
            <button
              type="button"
              onClick={handleStopReview}
              data-testid="review-stop-btn"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-red-600 hover:bg-red-700 text-white transition-colors"
            >
              <StopIcon className="w-3.5 h-3.5 fill-current" />
              {t.review.stopReview}
            </button>
          ) : (
            <button
              type="button"
              onClick={handleRunReview}
              disabled={moves.length === 0 || snapshot.state === 'Initializing'}
              data-testid="review-start-btn"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white transition-colors"
            >
              {resumeAvailable ? (
                <RotateCcw className="w-3.5 h-3.5" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current" />
              )}
              {resumeAvailable ? t.review.resumeReview : t.review.startReview}
            </button>
          )}
          {moves.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (isRunning) cancelActiveReview(false);
                onNavigateAnalysis(boardFen, pgnText);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border border-slate-200 dark:border-[#26303B] bg-white dark:bg-[#171E26] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1F2933]"
            >
              <Microscope className="w-3.5 h-3.5" />
              {t.review.openInAnalysis}
            </button>
          )}
        </div>
      </div>

      {/* Engine error recovery */}
      {(snapshot.state === 'Error' || reviewError) && (
        <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 flex items-center justify-between gap-4 text-xs text-red-700 dark:text-red-300">
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              {reviewError ||
                localizeValidationError(snapshot.error ?? undefined, settings.language) ||
                t.engine.state.Error}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setReviewError(null);
              void restart();
            }}
            className="px-3 py-1 rounded-md bg-red-600 text-white font-semibold shrink-0"
          >
            {t.engine.retryEngine}
          </button>
        </div>
      )}

      {/* Progress bar while reviewing */}
      {isRunning && (
        <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-slate-700 dark:text-slate-200">
              {progress.stage === 'preliminary'
                ? `${t.review.analyzingPassPrelim} · `
                : `${t.review.analyzingPassFinal} · `}
              {t.review.analyzingPly} {progress.current} {t.review.of} {progress.total}
              {progress.depth > 0 ? ` · ${t.review.depthLabel} ${progress.depth}` : ''}
              {progress.fromCache ? ` · ${t.review.cachedBadge}` : ''}
              {etaLabel ? ` · ${etaLabel}` : ''}
            </span>
            <span dir="ltr" className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
              {progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0}%
            </span>
          </div>
          <div className="w-full h-1.5 bg-slate-200 dark:bg-[#26303B] rounded-full overflow-hidden">
            <div
              className={`h-full transition-transform duration-150 origin-left ${
                progress.stage === 'preliminary' ? 'bg-sky-500' : 'bg-emerald-500'
              }`}
              style={{
                width: '100%',
                transform: `scaleX(${progress.total > 0 ? progress.current / progress.total : 0})`,
              }}
            />
          </div>
        </div>
      )}

      {/* Two separate Player Identification Panels (WHITE & BLACK) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {renderPlayerPanel('w')}
        {renderPlayerPanel('b')}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_430px] gap-6 items-start">
        {/* Left: Board + Interactive Controls + Arrow Legend + Status + Graph */}
        <div className="w-full max-w-[600px] mx-auto space-y-3">
          <Chessboard
            fen={boardFen}
            theme={settings.boardTheme}
            showCoordinates={settings.showCoordinates}
            showLegalMoves={false}
            interactive={false}
            lastMove={lastMoveHighlight}
            checkSquare={displayStatus?.checkSquare ?? null}
            arrows={arrows}
          />

          {/* Compact board arrow legend & best-arrow toggle */}
          {activeReviewMove && !isPlayingBestLine && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-slate-500 dark:text-slate-400">
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1">
                  <span className="w-4 h-0.5 border-t-2 border-dashed border-amber-500" />
                  {t.review.legendPlayed}
                </span>
                {showBestArrow && (
                  <span className="inline-flex items-center gap-1">
                    <span className="w-4 h-0.5 bg-emerald-500 rounded-full" />
                    {t.review.legendBest}
                  </span>
                )}
                {!showBeforePos && isErrorClassification(activeReviewMove.classification) && activeReviewMove.bestReplySan && (
                  <span className="inline-flex items-center gap-1">
                    <span className="w-4 h-0.5 bg-red-500 rounded-full" />
                    {t.review.legendReply}
                  </span>
                )}
              </div>
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showBestArrow}
                  onChange={(e) => setShowBestArrow(e.target.checked)}
                  className="rounded accent-emerald-600"
                />
                {t.review.showBestArrowLabel}
              </label>
            </div>
          )}

          {statusBannerText && (
            <div
              className={`px-3 py-2 rounded-lg text-xs font-medium border ${
                displayStatus?.isOver
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-200'
                  : 'bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-200'
              }`}
            >
              {statusBannerText}
            </div>
          )}

          {/* Compare Played vs Best Move + Play Best Continuation */}
          {activeReviewMove && (
            <div className="flex flex-wrap items-center justify-center gap-2">
              {activeReviewMove.bestMoveSan && activeReviewMove.bestMoveUci !== activeReviewMove.uci && (
                <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B]">
                  <button
                    type="button"
                    onClick={() => {
                      resetPvPlayback();
                      setShowBeforePos(false);
                    }}
                    className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                      !showBeforePos && !isPlayingBestLine
                        ? 'bg-white dark:bg-[#222C36] text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {t.review.played}:{' '}
                    <span dir="ltr" className="font-mono">
                      {activeReviewMove.san}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      resetPvPlayback();
                      setShowBeforePos(true);
                    }}
                    className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                      showBeforePos && !isPlayingBestLine
                        ? 'bg-white dark:bg-[#222C36] text-emerald-700 dark:text-emerald-400 shadow-sm'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {t.review.recommended}:{' '}
                    <span dir="ltr" className="font-mono">
                      {activeReviewMove.bestMoveSan}
                    </span>
                  </button>
                </div>
              )}

              {pvFrames.length > 1 && (
                !isPlayingBestLine ? (
                  <button
                    type="button"
                    data-testid="play-best-line-btn"
                    onClick={() => setPvStep(1)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 transition-colors"
                  >
                    <Play className="w-3 h-3 fill-current" />
                    {t.review.playBestLine}
                  </button>
                ) : (
                  <div className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs">
                    <button
                      type="button"
                      onClick={() => setPvStep((s) => Math.max(0, (s ?? 1) - 1))}
                      disabled={(pvStep ?? 0) <= 0}
                      className="p-1 rounded hover:bg-emerald-500/20 disabled:opacity-35 text-emerald-800 dark:text-emerald-200"
                      aria-label={t.analysis.stepPrev}
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <span dir="ltr" className="font-mono tabular-nums text-[11px] font-semibold text-emerald-800 dark:text-emerald-200 px-1">
                      {pvStep}/{pvFrames.length - 1}
                      {activePvFrame?.san ? ` · ${activePvFrame.san}` : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setPvStep((s) => Math.min(pvFrames.length - 1, (s ?? 0) + 1))
                      }
                      disabled={(pvStep ?? 0) >= pvFrames.length - 1}
                      className="p-1 rounded hover:bg-emerald-500/20 disabled:opacity-35 text-emerald-800 dark:text-emerald-200"
                      aria-label={t.analysis.stepNext}
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={resetPvPlayback}
                      className="ms-1 px-2 py-0.5 rounded bg-emerald-600 text-white text-[11px] font-semibold"
                    >
                      {t.review.stopBestLine}
                    </button>
                  </div>
                )
              )}
            </div>
          )}

          {/* Selected Move Explanation Card directly below board for mobile convenience */}
          {activeReviewMove && (
            <section
              data-testid="review-move-card"
              className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-4 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`w-2.5 h-2.5 rounded-full shrink-0 border ${
                      activeReviewMove.color === 'w'
                        ? 'bg-white border-slate-400'
                        : 'bg-slate-900 border-slate-500 dark:bg-slate-950 dark:border-slate-300'
                    }`}
                    aria-hidden="true"
                  />
                  <span dir="ltr" className="font-mono text-sm font-bold text-slate-900 dark:text-white shrink-0">
                    {activeReviewMove.moveNumber}
                    {activeReviewMove.color === 'b' ? '...' : '.'} {activeReviewMove.san}
                  </span>
                  <span className={`text-xs font-semibold truncate ${CLASS_TEXT_COLOR[activeReviewMove.classification]}`}>
                    {t.review.classifications[activeReviewMove.classification]}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  {activeReviewMove.confidence && (
                    <span
                      className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${
                        CONFIDENCE_STYLE[activeReviewMove.confidence]
                      }`}
                    >
                      {t.review.confidenceLabel}: {t.review.confidence[activeReviewMove.confidence]}
                    </span>
                  )}
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                    {activeReviewMove.color === 'w' ? whiteName : blackName}
                  </span>
                </div>
              </div>

              <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                {isAr ? activeReviewMove.explanationAr : activeReviewMove.explanation}
              </p>

              {/* Full Mistake Breakdown for Inaccuracy / Mistake / Blunder / Missed Win */}
              {isErrorClassification(activeReviewMove.classification) && (
                <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-[#202A34] text-[11px] leading-relaxed">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div className="p-2 rounded-lg bg-red-500/5 border border-red-500/15">
                      <span className="block font-bold text-red-700 dark:text-red-400 mb-0.5">
                        {t.review.whatYouPlayed}
                      </span>
                      <span dir="ltr" className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                        {activeReviewMove.san}
                      </span>{' '}
                      <span className="text-slate-500 dark:text-slate-400">
                        ({evalAfterMoveLabel})
                      </span>
                    </div>
                    {activeReviewMove.bestMoveSan && (
                      <div className="p-2 rounded-lg bg-emerald-500/5 border border-emerald-500/15">
                        <span className="block font-bold text-emerald-700 dark:text-emerald-400 mb-0.5">
                          {t.review.whatWasBetter}
                        </span>
                        <span dir="ltr" className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {activeReviewMove.bestMoveSan}
                        </span>{' '}
                        <span className="text-slate-500 dark:text-slate-400">
                          ({evalIfBestLabel})
                        </span>
                      </div>
                    )}
                  </div>

                  {(isAr ? activeReviewMove.whatWentWrongAr : activeReviewMove.whatWentWrong) && (
                    <p className="text-slate-700 dark:text-slate-300">
                      <strong className="text-orange-600 dark:text-orange-400 me-1">
                        {t.review.whatWentWrong}:
                      </strong>
                      {isAr ? activeReviewMove.whatWentWrongAr : activeReviewMove.whatWentWrong}
                    </p>
                  )}
                  {(isAr ? activeReviewMove.whyBetterAr : activeReviewMove.whyBetter) && (
                    <p className="text-slate-700 dark:text-slate-300">
                      <strong className="text-emerald-600 dark:text-emerald-400 me-1">
                        {t.review.whyBetter}:
                      </strong>
                      {isAr ? activeReviewMove.whyBetterAr : activeReviewMove.whyBetter}
                    </p>
                  )}
                  {activeReviewMove.bestReplyLineSan && activeReviewMove.bestReplyLineSan.length > 0 && (
                    <p className="text-slate-700 dark:text-slate-300">
                      <strong className="text-red-600 dark:text-red-400 me-1">
                        {t.review.opponentReply}:
                      </strong>
                      <span dir="ltr" className="font-mono text-slate-800 dark:text-slate-100">
                        {activeReviewMove.bestReplyLineSan.slice(0, 6).join(' ')}
                      </span>{' '}
                      ({evalAfterMoveLabel})
                    </p>
                  )}
                  {activeReviewMove.bestMoveSan &&
                    activeReviewMove.bestMoveSan !== activeReviewMove.san &&
                    activeReviewMove.topLineSan &&
                    activeReviewMove.topLineSan.length > 0 && (
                      <p className="text-slate-700 dark:text-slate-300">
                        <strong className="text-sky-600 dark:text-sky-400 me-1">
                          {t.review.whatCouldHappen}:
                        </strong>
                        <span dir="ltr" className="font-mono text-slate-800 dark:text-slate-100">
                          {activeReviewMove.topLineSan.slice(0, 6).join(' ')}
                        </span>{' '}
                        ({evalIfBestLabel})
                      </p>
                    )}
                  {(isAr ? activeReviewMove.opportunityMissedAr : activeReviewMove.opportunityMissed) && (
                    <p className="text-slate-700 dark:text-slate-300">
                      <strong className="text-rose-600 dark:text-rose-400 me-1">
                        {t.review.opportunityMissed}:
                      </strong>
                      {isAr ? activeReviewMove.opportunityMissedAr : activeReviewMove.opportunityMissed}
                    </p>
                  )}
                </div>
              )}

              {/* Evaluation Comparison Metrics */}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-100 dark:border-[#202A34]">
                <span>
                  {t.review.evalBefore}:{' '}
                  <strong dir="ltr" className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                    {evalIfBestLabel}
                  </strong>
                </span>
                <span>
                  {t.review.actualMoveEval}:{' '}
                  <strong dir="ltr" className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                    {evalAfterMoveLabel}
                  </strong>
                </span>
                {evalDiffLabel && (
                  <span>
                    {t.review.evalDiff}:{' '}
                    <strong dir="ltr" className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                      {evalDiffLabel}
                    </strong>
                  </span>
                )}
                <span>
                  {t.review.loss}:{' '}
                  <strong dir="ltr" className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                    {activeReviewMove.cpLoss}
                  </strong>
                </span>
                {typeof activeReviewMove.depth === 'number' && activeReviewMove.depth > 0 && (
                  <span>
                    {t.review.depthLabel}:{' '}
                    <strong dir="ltr" className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                      {activeReviewMove.depth}
                    </strong>
                  </span>
                )}
                {activeReviewMove.bestMoveSan && (
                  <span>
                    {t.review.recommended}:{' '}
                    <strong dir="ltr" className="font-mono text-emerald-600 dark:text-emerald-400">
                      {activeReviewMove.bestMoveSan}
                    </strong>
                  </span>
                )}
              </div>

              {activeReviewMove.topLineSan && activeReviewMove.topLineSan.length > 0 && (
                <div className="pt-2 border-t border-slate-100 dark:border-[#202A34] text-[11px] flex flex-wrap items-center gap-1.5">
                  <span className="text-slate-500 dark:text-slate-400 me-1">
                    {t.review.bestLine}:
                  </span>
                  {activeReviewMove.topLineSan.map((san, idx) => (
                    <button
                      key={`${san}-${idx}`}
                      type="button"
                      dir="ltr"
                      onClick={() => {
                        if (idx + 1 < pvFrames.length) {
                          setPvStep(idx + 1);
                        }
                      }}
                      className={`px-1.5 py-0.5 rounded font-mono transition-colors ${
                        isPlayingBestLine && pvStep === idx + 1
                          ? 'bg-emerald-600 text-white font-semibold'
                          : 'bg-slate-100 dark:bg-[#222C36] text-slate-800 dark:text-slate-200 hover:bg-emerald-500/20'
                      }`}
                    >
                      {san}
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}

          {reviewData && (
            <EvalGraph
              moves={reviewData.moves}
              selectedPly={selectedPly}
              onSelectPly={handleSelectPly}
              title={t.review.evalGraph}
            />
          )}

          {statusMessage && (
            <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
              {statusMessage}
            </p>
          )}
        </div>

        {/* Right: Source picker, Game Summary, Redesigned Move List */}
        <div className="space-y-4">
          {/* Source selector */}
          <section className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-4 space-y-3">
            <div>
              <label
                htmlFor="review-game-select"
                className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
              >
                {t.review.selectGame}
              </label>
              <select
                id="review-game-select"
                value={selectedGameId}
                onChange={(e) => {
                  const found = games.find((g) => g.id === e.target.value);
                  if (found) loadFromPgn(found.pgn, found.id, found.review);
                }}
                className="w-full px-3 py-2 rounded-lg text-xs bg-slate-50 dark:bg-[#0F1419] border border-slate-200 dark:border-[#2B3642] text-slate-900 dark:text-slate-100"
              >
                <option value="">{games.length === 0 ? t.review.noGamesSaved : '—'}</option>
                {games.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.whiteName} {t.common.vs} {g.blackName} ({g.result}) · {g.movesCount}{' '}
                    {t.common.plies}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="review-pgn-input"
                className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
              >
                {t.review.pastePgn}
              </label>
              <div className="flex gap-2">
                <textarea
                  id="review-pgn-input"
                  dir="ltr"
                  rows={2}
                  value={pgnText}
                  onChange={(e) => setPgnText(e.target.value)}
                  placeholder={t.analysis.pgnPlaceholder}
                  className="flex-1 px-2.5 py-1.5 rounded-lg font-mono text-[11px] bg-slate-50 dark:bg-[#0F1419] border border-slate-200 dark:border-[#2B3642] text-slate-900 dark:text-slate-100"
                />
                <button
                  type="button"
                  onClick={() => loadFromPgn(pgnText)}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-[#222C36] hover:bg-slate-200 dark:hover:bg-[#2B3744] text-slate-800 dark:text-slate-100 shrink-0 self-end"
                >
                  {t.common.load}
                </button>
              </div>
              {loadError && (
                <p className="text-xs text-red-600 dark:text-red-400 mt-1">{loadError}</p>
              )}
            </div>
          </section>

          {/* Professional Game Summary Card */}
          {reviewData && (
            <section className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                  <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
                  <span>{t.review.overallSummary}</span>
                </div>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                    reviewData.analysisStage === 'preliminary'
                      ? 'bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/25'
                      : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                  }`}
                >
                  {reviewData.analysisStage === 'preliminary'
                    ? t.review.stagePreliminary
                    : t.review.stageCompleted}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                <div className="p-2 rounded-lg bg-slate-50 dark:bg-[#10161D]">
                  <span className="block text-slate-400 text-[10px]">{t.review.gameResult}</span>
                  <span dir="ltr" className="font-mono font-bold text-slate-900 dark:text-slate-100">
                    {pgnResult}
                  </span>
                </div>
                <div className="p-2 rounded-lg bg-slate-50 dark:bg-[#10161D]">
                  <span className="block text-slate-400 text-[10px]">{t.review.analyzedMoves}</span>
                  <span dir="ltr" className="font-mono font-bold text-slate-900 dark:text-slate-100">
                    {reviewData.analyzedMovesCount ?? reviewData.moves.length}/{moves.length}
                  </span>
                </div>
                <div className="p-2 rounded-lg bg-slate-50 dark:bg-[#10161D]">
                  <span className="block text-slate-400 text-[10px]">{t.review.depthReached}</span>
                  <span dir="ltr" className="font-mono font-bold text-slate-900 dark:text-slate-100">
                    {depthSummaryText}
                  </span>
                </div>
                <div className="p-2 rounded-lg bg-slate-50 dark:bg-[#10161D]">
                  <span className="block text-slate-400 text-[10px]">{t.review.cacheHits}</span>
                  <span dir="ltr" className="font-mono font-bold text-slate-900 dark:text-slate-100">
                    {reviewData.cacheHits ?? 0}
                  </span>
                </div>
              </div>

              {(highlights?.overallSummaryEn || highlights?.overallSummaryAr) && (
                <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                  {isAr ? highlights.overallSummaryAr : highlights.overallSummaryEn}
                </p>
              )}

              {highlights?.openingEco && (
                <div className="flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-400">
                  <BookOpen className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {t.review.recognizedOpening}:{' '}
                    <strong dir="ltr" className="font-mono me-1">
                      {highlights.openingEco}
                    </strong>
                    {isAr ? highlights.openingNameAr : highlights.openingName}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-1.5 pt-1 text-[11px]">
                {highlights?.bestMoveOfGame && (
                  <button
                    type="button"
                    onClick={() => handleSelectPly(highlights.bestMoveOfGame!.ply)}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/15 text-start transition-colors"
                  >
                    <span className="text-emerald-700 dark:text-emerald-300 font-medium">
                      {t.review.bestMoveOfGame}
                    </span>
                    <span dir="ltr" className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {highlights.bestMoveOfGame.moveNumber}
                      {highlights.bestMoveOfGame.color === 'b' ? '...' : '.'}{' '}
                      {highlights.bestMoveOfGame.san} ({highlights.bestMoveOfGame.evalLabel})
                    </span>
                  </button>
                )}
                {highlights?.biggestMistake && (
                  <button
                    type="button"
                    onClick={() => handleSelectPly(highlights.biggestMistake!.ply)}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/15 text-start transition-colors"
                  >
                    <span className="text-red-700 dark:text-red-300 font-medium">
                      {t.review.biggestMistake}
                    </span>
                    <span dir="ltr" className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {highlights.biggestMistake.moveNumber}
                      {highlights.biggestMistake.color === 'b' ? '...' : '.'}{' '}
                      {highlights.biggestMistake.san}
                      {highlights.biggestMistake.bestMoveSan
                        ? ` → ${highlights.biggestMistake.bestMoveSan}`
                        : ''}
                    </span>
                  </button>
                )}
                {highlights?.biggestMissedOpportunity && (
                  <button
                    type="button"
                    onClick={() => handleSelectPly(highlights.biggestMissedOpportunity!.ply)}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/15 text-start transition-colors"
                  >
                    <span className="text-rose-700 dark:text-rose-300 font-medium">
                      {t.review.biggestMissedOpportunity}
                    </span>
                    <span dir="ltr" className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {highlights.biggestMissedOpportunity.moveNumber}
                      {highlights.biggestMissedOpportunity.color === 'b' ? '...' : '.'}{' '}
                      {highlights.biggestMissedOpportunity.san}
                      {highlights.biggestMissedOpportunity.bestMoveSan
                        ? ` → ${highlights.biggestMissedOpportunity.bestMoveSan}`
                        : ''}
                    </span>
                  </button>
                )}
                {highlights?.bestTacticalOpportunity && (
                  <button
                    type="button"
                    onClick={() => handleSelectPly(highlights.bestTacticalOpportunity!.ply)}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-sky-500/10 hover:bg-sky-500/15 text-start transition-colors"
                  >
                    <span className="text-sky-700 dark:text-sky-300 font-medium">
                      {t.review.bestTacticalOpportunity}
                    </span>
                    <span dir="ltr" className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {highlights.bestTacticalOpportunity.moveNumber}
                      {highlights.bestTacticalOpportunity.color === 'b' ? '...' : '.'}{' '}
                      {highlights.bestTacticalOpportunity.bestMoveSan}
                    </span>
                  </button>
                )}
              </div>

              <p className="text-[10px] leading-relaxed text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-100 dark:border-[#202A34]">
                {t.review.methodologyNote}
              </p>
            </section>
          )}

          {/* Redesigned Move List with White/Black separation, filters & safe scroll */}
          <ReviewMoveList
            entries={reviewMoveEntries}
            currentPly={selectedPly}
            filter={moveFilter}
            onFilterChange={setMoveFilter}
            onSelectPly={handleSelectPly}
            whiteName={whiteName}
            blackName={blackName}
            labels={{
              moveWord: t.review.moveWord,
              white: t.common.white,
              black: t.common.black,
              emptyText: t.review.noGamesSaved,
              noFilterMatches: t.review.noFilterMatches,
              startPos: t.review.startPos,
              filters: t.review.filters,
              classifications: t.review.classifications,
              first: t.analysis.stepStart,
              prev: t.analysis.stepPrev,
              next: t.analysis.stepNext,
              last: t.analysis.stepEnd,
              prelimTag: t.review.prelimTag,
            }}
          />
        </div>
      </div>
    </div>
  );
};
