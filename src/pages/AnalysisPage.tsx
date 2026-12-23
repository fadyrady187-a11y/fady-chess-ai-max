import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess, Move } from 'chess.js';
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ClipboardCopy,
  Download,
  FileUp,
  FlipVertical,
  RotateCcw,
  Save,
  Sparkles,
} from 'lucide-react';
import { chessAudio } from '../chess/audio';
import {
  buildPgn,
  computeRepetitionDiagnostics,
  executeMove,
  importPgn,
  STARTING_FEN,
  uciToMoveObj,
  validateFen,
} from '../chess/rules';
import { Chessboard } from '../components/Chessboard';
import { EnginePanel } from '../components/EnginePanel';
import { EvalBar } from '../components/EvalBar';
import { Modal } from '../components/Modal';
import { MoveList } from '../components/MoveList';
import { RepetitionDiagnosticsBox } from '../components/RepetitionDiagnosticsBox';
import { recordSharedDiagnosticEvent, recordSharedPgnError } from '../engine/engineService';
import { useEngine } from '../hooks/useEngine';
import { localizeValidationError } from '../localization/errorLocalizer';
import { Translations } from '../localization/translations';
import { identifyOpening } from '../openings/openingBook';
import { getMaxMultiPV } from '../settings/defaults';
import {
  AppSettings,
  BoardArrow,
  Color,
  EngineLine,
  PieceType,
  SavedGame,
  Square,
} from '../types/chess';

interface AnalysisPageProps {
  settings: AppSettings;
  t: Translations;
  initialFen?: string;
  initialPgn?: string;
  handoffNonce?: number;
  onSaveGame: (game: SavedGame) => Promise<boolean>;
  onNavigateReview: (pgn: string) => void;
}

export const AnalysisPage: React.FC<AnalysisPageProps> = ({
  settings,
  t,
  initialFen,
  initialPgn,
  handoffNonce,
  onSaveGame,
  onNavigateReview,
}) => {
  const { snapshot, analyze, stop, clear, restart } = useEngine(true, 'analysis');

  const [baseFen, setBaseFen] = useState<string>(STARTING_FEN);
  const [moves, setMoves] = useState<Move[]>([]);
  const [currentPly, setCurrentPly] = useState<number>(0);
  const [orientation, setOrientation] = useState<Color>('w');
  const [autoAnalyze, setAutoAnalyze] = useState<boolean>(settings.autoAnalyze);
  const [showArrow, setShowArrow] = useState<boolean>(settings.showBestMoveArrow);
  const [localMultiPV, setLocalMultiPV] = useState<number>(() =>
    Math.max(1, Math.min(getMaxMultiPV(), settings.multiPV))
  );
  const [userStoppedFen, setUserStoppedFen] = useState<string | null>(null);
  const [tabHidden, setTabHidden] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.hidden : false
  );
  const maxMultiPV = getMaxMultiPV();

  const [pgnHeaders, setPgnHeaders] = useState<Record<string, string>>({});
  const [commentsByFen, setCommentsByFen] = useState<Record<string, string>>({});
  const [variationCount, setVariationCount] = useState<number>(0);

  // Refs that prevent STOP debounce races and duplicate auto-analyze restarts
  const autoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stoppedManuallyRef = useRef<string | null>(null);
  const lastStartedKeyRef = useRef<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const cancelAutoTimer = useCallback(() => {
    if (autoTimerRef.current) {
      clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
  }, []);

  // Sync local Multi-PV when user updates Settings
  useEffect(() => {
    setLocalMultiPV(Math.max(1, Math.min(maxMultiPV, settings.multiPV)));
  }, [settings.multiPV, maxMultiPV]);

  // Pause Stockfish immediately when browser tab goes to background on mobile/desktop
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleVisibility = () => {
      const hidden = document.hidden;
      setTabHidden(hidden);
      if (hidden) {
        cancelAutoTimer();
        stop().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      cancelAutoTimer();
    };
  }, [stop, cancelAutoTimer]);

  const [fenModalOpen, setFenModalOpen] = useState(false);
  const [fenInput, setFenInput] = useState(STARTING_FEN);
  const [fenError, setFenError] = useState<string | null>(null);

  const [pgnModalOpen, setPgnModalOpen] = useState(false);
  const [pgnInput, setPgnInput] = useState('');
  const [pgnError, setPgnError] = useState<string | null>(null);

  const [notice, setNotice] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice((curr) => (curr === msg ? null : curr)), 2600);
  }, []);

  // Load handoff from Play / Openings / Statistics
  useEffect(() => {
    if (!handoffNonce) return;
    cancelAutoTimer();
    stoppedManuallyRef.current = null;
    lastStartedKeyRef.current = '';
    setUserStoppedFen(null);
    if (initialPgn) {
      const parsed = importPgn(initialPgn);
      if (parsed.valid) {
        setBaseFen(parsed.initialFen);
        setMoves(parsed.moves);
        setCurrentPly(parsed.moves.length);
        setPgnHeaders(parsed.headers);
        setCommentsByFen(parsed.commentsByFen);
        setVariationCount(parsed.variationCount);
        return;
      }
      if (parsed.error) recordSharedPgnError(parsed.error);
    }
    if (initialFen) {
      const check = validateFen(initialFen);
      if (check.valid && check.normalizedFen) {
        setBaseFen(check.normalizedFen);
        setMoves([]);
        setCurrentPly(0);
        setPgnHeaders({});
        setCommentsByFen({});
        setVariationCount(0);
      }
    }
  }, [handoffNonce, initialFen, initialPgn, cancelAutoTimer]);

  // History-aware position & repetition tracking (NEVER strips move history via single-FEN load!)
  const positionInfo = useMemo(() => {
    try {
      return computeRepetitionDiagnostics(baseFen, moves, currentPly);
    } catch {
      return computeRepetitionDiagnostics(STARTING_FEN, [], 0);
    }
  }, [baseFen, moves, currentPly]);

  const chessAtPly = positionInfo.chess;
  const currentFen = positionInfo.diagnostics.fen;
  const status = positionInfo.status;
  const repetitionDiagnostics = positionInfo.diagnostics;
  const openingSliceKey = useMemo(
    () =>
      baseFen === STARTING_FEN
        ? moves
            .slice(0, Math.min(currentPly, 12))
            .map((m) => m.san)
            .join(' ')
        : '',
    [baseFen, moves, currentPly]
  );
  const opening = useMemo(
    () => (openingSliceKey ? identifyOpening(openingSliceKey.split(' ')) : null),
    [openingSliceKey]
  );

  const startEngineAnalysis = useCallback(
    (targetFen: string, pvOverride?: number) => {
      const pv = pvOverride ?? localMultiPV;
      const reqKey = `${targetFen}|${pv}|${settings.engineDepth}|${settings.engineTimeSec}|${settings.hashMB}`;
      cancelAutoTimer();
      stoppedManuallyRef.current = null;
      lastStartedKeyRef.current = reqKey;
      setUserStoppedFen(null);
      analyze(targetFen, {
        depth: settings.engineDepth,
        moveTimeMs: settings.engineTimeSec * 1000,
        multiPV: pv,
        hashMB: settings.hashMB,
        skillLevel: 20,
      }).catch(() => {});
    },
    [analyze, cancelAutoTimer, settings.engineDepth, settings.engineTimeSec, localMultiPV, settings.hashMB]
  );

  // Trigger continuous Stockfish analysis when position or Multi-PV changes.
  // Debounced to 220ms and guarded by stoppedManuallyRef + lastStartedKeyRef so STOP
  // can never be overwritten and manual Start never double-fires a second search.
  const engineReadyForAuto = snapshot.state !== 'Initializing' && snapshot.state !== 'Error';
  useEffect(() => {
    cancelAutoTimer();
    if (!autoAnalyze || tabHidden) return;
    if (!engineReadyForAuto) return;
    if (stoppedManuallyRef.current === currentFen || userStoppedFen === currentFen) return;
    if (status.isOver) {
      lastStartedKeyRef.current = '';
      stop().catch(() => {});
      return;
    }

    const desiredKey = `${currentFen}|${localMultiPV}|${settings.engineDepth}|${settings.engineTimeSec}|${settings.hashMB}`;
    if (lastStartedKeyRef.current === desiredKey) return;

    autoTimerRef.current = setTimeout(() => {
      autoTimerRef.current = null;
      if (stoppedManuallyRef.current === currentFen) return;
      startEngineAnalysis(currentFen);
    }, 220);

    return cancelAutoTimer;
  }, [
    currentFen,
    localMultiPV,
    settings.engineDepth,
    settings.engineTimeSec,
    settings.hashMB,
    autoAnalyze,
    tabHidden,
    status.isOver,
    engineReadyForAuto,
    userStoppedFen,
    startEngineAnalysis,
    cancelAutoTimer,
    stop,
  ]);

  // Keyboard Left/Right/Home/End navigation for fast PGN stepping
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (pgnModalOpen || fenModalOpen || moves.length === 0) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stoppedManuallyRef.current = null;
        setUserStoppedFen(null);
        setCurrentPly((p) => Math.max(0, p - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stoppedManuallyRef.current = null;
        setUserStoppedFen(null);
        setCurrentPly((p) => Math.min(moves.length, p + 1));
      } else if (e.key === 'Home') {
        e.preventDefault();
        stoppedManuallyRef.current = null;
        setUserStoppedFen(null);
        setCurrentPly(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        stoppedManuallyRef.current = null;
        setUserStoppedFen(null);
        setCurrentPly(moves.length);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pgnModalOpen, fenModalOpen, moves.length]);

  const handleStop = useCallback(() => {
    // Immediately cancel any queued auto-analyze debounce before issuing UCI stop
    cancelAutoTimer();
    stoppedManuallyRef.current = currentFen;
    lastStartedKeyRef.current = '';
    setUserStoppedFen(currentFen);
    recordSharedDiagnosticEvent({
      kind: 'search-stop',
      owner: 'analysis',
      fen: currentFen,
      sideToMove: chessAtPly.turn(),
      reason: 'analysis-stop-btn-clicked',
    });
    stop().catch(() => {});
  }, [currentFen, chessAtPly, cancelAutoTimer, stop]);

  const handleClear = useCallback(() => {
    cancelAutoTimer();
    stoppedManuallyRef.current = currentFen;
    lastStartedKeyRef.current = '';
    setUserStoppedFen(currentFen);
    recordSharedDiagnosticEvent({
      kind: 'search-stop',
      owner: 'analysis',
      fen: currentFen,
      sideToMove: chessAtPly.turn(),
      reason: 'analysis-clear-btn-clicked',
    });
    clear().catch(() => {});
  }, [currentFen, chessAtPly, cancelAutoTimer, clear]);

  const navigateToPly = useCallback((ply: number) => {
    const clamped = Math.max(0, Math.min(moves.length, ply));
    cancelAutoTimer();
    stoppedManuallyRef.current = null;
    setUserStoppedFen(null);
    setCurrentPly(clamped);
  }, [moves.length, cancelAutoTimer]);

  const handleMove = (from: Square, to: Square, promotion?: PieceType): boolean => {
    const nextChess = new Chess(baseFen);
    const prefix = moves.slice(0, currentPly);
    for (const m of prefix) nextChess.move(m.san);
    const res = executeMove(nextChess, from, to, promotion);
    if (!res) return false;
    cancelAutoTimer();
    stoppedManuallyRef.current = null;
    setUserStoppedFen(null);
    const updated = nextChess.history({ verbose: true });
    setMoves(updated);
    setCurrentPly(updated.length);
    if (res.status.inCheck) chessAudio.check(settings.soundEnabled);
    else if (res.isCapture) chessAudio.capture(settings.soundEnabled);
    else chessAudio.move(settings.soundEnabled);
    return true;
  };

  const handleSelectPvLine = (line: EngineLine) => {
    if (!line.bestMoveUci) return;
    const mv = uciToMoveObj(line.bestMoveUci);
    if (mv) handleMove(mv.from, mv.to, mv.promotion);
  };

  const handleLoadFen = () => {
    const res = validateFen(fenInput);
    if (!res.valid || !res.normalizedFen) {
      setFenError(localizeValidationError(res.error, settings.language) || t.analysis.invalidFen);
      return;
    }
    cancelAutoTimer();
    clear().catch(() => {});
    stoppedManuallyRef.current = null;
    lastStartedKeyRef.current = '';
    setFenError(null);
    setBaseFen(res.normalizedFen);
    setMoves([]);
    setCurrentPly(0);
    setPgnHeaders({});
    setCommentsByFen({});
    setVariationCount(0);
    setUserStoppedFen(null);
    setFenModalOpen(false);
    showToast(t.analysis.fenLoaded);
  };

  const handleLoadPgn = () => {
    const res = importPgn(pgnInput);
    if (!res.valid) {
      const msg = localizeValidationError(res.error, settings.language) || t.analysis.invalidPgn;
      recordSharedPgnError(res.error || t.analysis.invalidPgn);
      setPgnError(msg);
      return;
    }
    cancelAutoTimer();
    clear().catch(() => {});
    stoppedManuallyRef.current = null;
    lastStartedKeyRef.current = '';
    setPgnError(null);
    setBaseFen(res.initialFen);
    setMoves(res.moves);
    setCurrentPly(res.moves.length);
    setPgnHeaders(res.headers);
    setCommentsByFen(res.commentsByFen);
    setVariationCount(res.variationCount);
    setUserStoppedFen(null);
    setPgnModalOpen(false);
    showToast(t.analysis.pgnLoaded);
  };

  const handlePgnFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      setPgnInput(text);
      setPgnError(null);
    } catch {
      recordSharedPgnError(t.analysis.fileReadError);
      setPgnError(t.analysis.fileReadError);
    }
  };

  const exportPgnText = useMemo(() => {
    return buildPgn(
      moves,
      {
        Event: pgnHeaders.Event || 'FADY CHESS AI MAX — Analysis',
        Date: pgnHeaders.Date || new Date().toISOString().slice(0, 10).replace(/-/g, '.'),
        ...(pgnHeaders.White ? { White: pgnHeaders.White } : {}),
        ...(pgnHeaders.Black ? { Black: pgnHeaders.Black } : {}),
        Result: pgnHeaders.Result && pgnHeaders.Result !== '*' ? pgnHeaders.Result : status.result,
        ...(opening ? { ECO: opening.eco, Opening: opening.name } : {}),
      },
      baseFen
    );
  }, [moves, baseFen, status.result, opening, pgnHeaders]);

  const handleCopy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(label);
    } catch {
      showToast(t.common.error);
    }
  };

  const handleDownloadPgn = () => {
    const blob = new Blob([exportPgnText], { type: 'application/x-chess-pgn;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fady-chess-analysis-${Date.now()}.pgn`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleSaveAnalysis = async () => {
    const record: SavedGame = {
      id: `analysis-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedAt: Date.now(),
      status: status.result === '*' ? 'in-progress' : 'completed',
      analysisStatus: 'none',
      source: 'analysis',
      playerColor: 'both',
      whiteName: pgnHeaders.White && pgnHeaders.White !== '?' ? pgnHeaders.White : t.common.white,
      blackName: pgnHeaders.Black && pgnHeaders.Black !== '?' ? pgnHeaders.Black : t.common.black,
      result: status.result,
      resultReason: status.reasonKey,
      pgn: exportPgnText,
      movesSan: moves.map((m) => m.san),
      initialFen: baseFen,
      finalFen: currentFen,
      movesCount: moves.length,
      openingEco: opening?.eco,
      openingName: opening?.name,
    };
    const ok = await onSaveGame(record);
    showToast(ok ? t.analysis.positionSaved : t.errors.storageError);
  };

  // Strict position check: NEVER display stale arrows or eval bar from a previous FEN
  const snapshotMatchesPosition = snapshot.fen === currentFen;
  const freshLines = useMemo(
    () => (snapshotMatchesPosition ? snapshot.lines : []),
    [snapshotMatchesPosition, snapshot.lines]
  );

  const arrows: BoardArrow[] = useMemo(() => {
    if (!showArrow || freshLines.length === 0) return [];
    const out: BoardArrow[] = [];
    freshLines.slice(0, 2).forEach((line, idx) => {
      const mv = uciToMoveObj(line.bestMoveUci);
      if (mv) {
        out.push({
          from: mv.from,
          to: mv.to,
          color: idx === 0 ? '#10B981' : '#38BDF8',
          opacity: idx === 0 ? 0.85 : 0.45,
        });
      }
    });
    return out;
  }, [showArrow, freshLines]);

  const evalWhiteCp = freshLines[0]?.score.whiteCp ?? 0;
  const evalWhiteMate = freshLines[0]?.score.whiteMate;
  const currentComment = commentsByFen[currentFen] || null;
  const hasPgnHeaders = Boolean(
    pgnHeaders.White && pgnHeaders.White !== '?' ||
    pgnHeaders.Black && pgnHeaders.Black !== '?' ||
    pgnHeaders.Event && pgnHeaders.Event !== '?'
  );
  const lastMove =
    currentPly > 0 && moves[currentPly - 1]
      ? { from: moves[currentPly - 1].from as Square, to: moves[currentPly - 1].to as Square }
      : null;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_390px] gap-6 items-start">
      {/* Left: Eval bar + Interactive board + FEN bar */}
      <div className="w-full max-w-[660px] mx-auto space-y-3">
        {/* Mobile eval bar */}
        <div className="sm:hidden">
          <EvalBar whiteCp={evalWhiteCp} whiteMate={evalWhiteMate} orientation={orientation} horizontal />
        </div>

        <div className="flex items-stretch gap-2.5">
          <div className="hidden sm:flex">
            <EvalBar whiteCp={evalWhiteCp} whiteMate={evalWhiteMate} orientation={orientation} />
          </div>
          <div className="flex-1 min-w-0">
            <Chessboard
              fen={currentFen}
              orientation={orientation}
              theme={settings.boardTheme}
              showCoordinates={settings.showCoordinates}
              showLegalMoves={settings.showLegalMoves}
              interactive
              allowedColor="both"
              lastMove={lastMove}
              checkSquare={status.checkSquare}
              arrows={arrows}
              onMove={handleMove}
              promotionTitle={t.play.promoteTitle}
            />
          </div>
        </div>

        {/* Step Navigation Bar for PGN & move exploration */}
        {moves.length > 0 && (
          <div className="flex items-center justify-between gap-2 bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-lg px-2 py-1.5">
            <div className="flex items-center gap-1" dir="ltr">
              <button
                type="button"
                onClick={() => navigateToPly(0)}
                disabled={currentPly === 0}
                className="p-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-[#222C36] disabled:opacity-35 text-slate-700 dark:text-slate-200"
                title={t.analysis.stepStart}
                aria-label={t.analysis.stepStart}
              >
                <ChevronsLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => navigateToPly(currentPly - 1)}
                disabled={currentPly === 0}
                className="p-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-[#222C36] disabled:opacity-35 text-slate-700 dark:text-slate-200"
                title={t.analysis.stepPrev}
                aria-label={t.analysis.stepPrev}
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="px-2 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300">
                {currentPly} / {moves.length}
              </span>
              <button
                type="button"
                onClick={() => navigateToPly(currentPly + 1)}
                disabled={currentPly >= moves.length}
                className="p-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-[#222C36] disabled:opacity-35 text-slate-700 dark:text-slate-200"
                title={t.analysis.stepNext}
                aria-label={t.analysis.stepNext}
              >
                <ChevronRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => navigateToPly(moves.length)}
                disabled={currentPly >= moves.length}
                className="p-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-[#222C36] disabled:opacity-35 text-slate-700 dark:text-slate-200"
                title={t.analysis.stepEnd}
                aria-label={t.analysis.stepEnd}
              >
                <ChevronsRight className="w-4 h-4" />
              </button>
            </div>
            {variationCount > 0 && (
              <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                {variationCount} {t.analysis.variationsNoted}
              </span>
            )}
          </div>
        )}

        {/* Game-over or claimable-draw status banner */}
        {(status.isOver || status.canClaimThreefold || status.canClaimFiftyMove) && (
          <div
            className={`px-3 py-2 rounded-lg text-xs font-medium border ${
              status.isOver
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-200'
                : 'bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-200'
            }`}
          >
            {status.isOver ? (
              <span>
                <strong>
                  {status.reasonKey === 'checkmate'
                    ? status.winner === 'w'
                      ? t.play.bannerCheckmateWhite
                      : t.play.bannerCheckmateBlack
                    : status.reasonKey === 'stalemate'
                    ? `${t.play.bannerDrawPrefix} — ${t.play.reasonStalemate}`
                    : status.reasonKey === 'drawInsufficient'
                    ? `${t.play.bannerDrawPrefix} — ${t.play.reasonInsufficient}`
                    : status.reasonKey === 'drawByFivefoldRepetition'
                    ? `${t.play.bannerDrawPrefix} — ${t.play.reasonFivefold}`
                    : status.reasonKey === 'drawBy75Move'
                    ? `${t.play.bannerDrawPrefix} — ${t.play.reasonSeventyFiveMove}`
                    : t.play.gameOver}
                </strong>{' '}
                <span dir="ltr" className="font-mono">({status.result})</span>
              </span>
            ) : status.canClaimThreefold ? (
              <span>
                <strong>{t.play.bannerDrawPrefix} — {t.play.reasonThreefold}</strong>{' '}
                <span dir="ltr" className="font-mono">(1/2-1/2)</span>
              </span>
            ) : (
              <span>
                <strong>{t.play.bannerDrawPrefix} — {t.play.reasonFiftyMove}</strong>{' '}
                <span dir="ltr" className="font-mono">(1/2-1/2)</span>
              </span>
            )}
          </div>
        )}

        {/* Current PGN comment for active position */}
        {currentComment && (
          <div className="bg-amber-500/8 border border-amber-500/25 rounded-lg px-3 py-2 text-xs text-slate-700 dark:text-slate-200">
            <span className="font-semibold text-amber-700 dark:text-amber-300 me-1.5">
              {t.analysis.commentLabel}:
            </span>
            <span dir="ltr">{currentComment}</span>
          </div>
        )}

        {/* Current FEN + opening + quick toast */}
        <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-lg px-3 py-2 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[10px] text-slate-500 dark:text-slate-400">
              {t.analysis.currentFen}
              {opening && ` · ${opening.eco} ${settings.language === 'ar' ? opening.nameAr : opening.name}`}
            </p>
            <p dir="ltr" className="font-mono text-[11px] text-slate-800 dark:text-slate-200 truncate">
              {currentFen}
            </p>
          </div>
          <button
            type="button"
            onClick={() => handleCopy(currentFen, t.common.copied)}
            className="shrink-0 p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#222C36] transition-colors"
            title={t.analysis.copyFen}
          >
            <ClipboardCopy className="w-4 h-4" />
          </button>
        </div>

        {/* Temporary Repetition Diagnostics readout */}
        <RepetitionDiagnosticsBox
          diagnostics={repetitionDiagnostics}
          title={t.play.repetitionDiagnostics}
        />

        {notice && (
          <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400 px-1">
            {notice}
          </p>
        )}
      </div>

      {/* Right: Stockfish Panel, Toolbar, Move List */}
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="font-display text-lg font-bold text-slate-900 dark:text-slate-100">
              {t.analysis.title}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {t.analysis.subtitle}
            </p>
          </div>
        </div>

        {/* Continuous Stockfish Multi-PV panel */}
        <EnginePanel
          snapshot={snapshot}
          t={t}
          onStart={() => startEngineAnalysis(currentFen)}
          onStop={handleStop}
          onClear={handleClear}
          onRestart={restart}
          onSelectLine={handleSelectPvLine}
        />

        {/* Quick toggles + live Multi-PV selector */}
        <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={autoAnalyze}
              onChange={(e) => {
                const next = e.target.checked;
                setAutoAnalyze(next);
                if (next) {
                  stoppedManuallyRef.current = null;
                  lastStartedKeyRef.current = '';
                  setUserStoppedFen(null);
                } else {
                  cancelAutoTimer();
                  stoppedManuallyRef.current = currentFen;
                  lastStartedKeyRef.current = '';
                  setUserStoppedFen(currentFen);
                  stop().catch(() => {});
                }
              }}
              className="accent-emerald-600 w-3.5 h-3.5"
            />
            {t.analysis.autoAnalyze}
          </label>
          <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={showArrow}
              onChange={(e) => setShowArrow(e.target.checked)}
              className="accent-emerald-600 w-3.5 h-3.5"
            />
            {t.analysis.showArrow}
          </label>
          <label className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
            <span>{t.engine.lines}</span>
            <select
              value={localMultiPV}
              onChange={(e) => {
                const pv = Number(e.target.value);
                setLocalMultiPV(pv);
                if (
                  !autoAnalyze &&
                  snapshot.state === 'Searching' &&
                  stoppedManuallyRef.current !== currentFen &&
                  userStoppedFen !== currentFen &&
                  !status.isOver &&
                  !tabHidden
                ) {
                  startEngineAnalysis(currentFen, pv);
                }
              }}
              className="px-2 py-0.5 rounded bg-slate-50 dark:bg-[#0F1419] border border-slate-200 dark:border-[#2B3642] text-xs font-mono text-slate-900 dark:text-slate-100"
              aria-label={t.settings.multiPV}
            >
              {Array.from({ length: maxMultiPV }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* Imported PGN Header Summary */}
        {hasPgnHeaders && (
          <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-lg px-3 py-2 text-xs space-y-0.5">
            {pgnHeaders.Event && pgnHeaders.Event !== '?' && (
              <p className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                {pgnHeaders.Event}
              </p>
            )}
            <p className="text-slate-600 dark:text-slate-300 truncate">
              {pgnHeaders.White || '?'} {t.common.vs} {pgnHeaders.Black || '?'}
              {pgnHeaders.Result ? ` · ${pgnHeaders.Result}` : ''}
              {pgnHeaders.Date && pgnHeaders.Date !== '????.??.??' ? ` · ${pgnHeaders.Date}` : ''}
            </p>
          </div>
        )}

        {/* Move List */}
        <MoveList
          moves={moves.map((m, idx) => ({ ply: idx + 1, san: m.san }))}
          currentPly={currentPly}
          onSelectPly={navigateToPly}
          emptyText={t.analysis.emptyMoves}
          navLabels={{
            first: t.analysis.stepStart,
            prev: t.analysis.stepPrev,
            next: t.analysis.stepNext,
            last: t.analysis.stepEnd,
          }}
        />

        {/* Action Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => {
              setFenInput(currentFen);
              setFenError(null);
              setFenModalOpen(true);
            }}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] hover:bg-slate-50 dark:hover:bg-[#1F2933] text-slate-800 dark:text-slate-200 transition-colors"
          >
            <FileUp className="w-3.5 h-3.5" />
            {t.analysis.importFen}
          </button>
          <button
            type="button"
            onClick={() => {
              setPgnInput('');
              setPgnError(null);
              setPgnModalOpen(true);
            }}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] hover:bg-slate-50 dark:hover:bg-[#1F2933] text-slate-800 dark:text-slate-200 transition-colors"
          >
            <FileUp className="w-3.5 h-3.5" />
            {t.analysis.importPgn}
          </button>
          <button
            type="button"
            onClick={handleDownloadPgn}
            disabled={moves.length === 0 && baseFen === STARTING_FEN}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] hover:bg-slate-50 dark:hover:bg-[#1F2933] disabled:opacity-40 text-slate-800 dark:text-slate-200 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            {t.analysis.exportPgn}
          </button>
          <button
            type="button"
            onClick={() => handleCopy(exportPgnText, t.common.copied)}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] hover:bg-slate-50 dark:hover:bg-[#1F2933] text-slate-800 dark:text-slate-200 transition-colors"
          >
            <ClipboardCopy className="w-3.5 h-3.5" />
            {t.analysis.copyPgn}
          </button>
          <button
            type="button"
            onClick={handleSaveAnalysis}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white transition-colors"
          >
            <Save className="w-3.5 h-3.5" />
            {t.analysis.saveGame}
          </button>
          <button
            type="button"
            onClick={() => setOrientation((o) => (o === 'w' ? 'b' : 'w'))}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] hover:bg-slate-50 dark:hover:bg-[#1F2933] text-slate-800 dark:text-slate-200 transition-colors"
          >
            <FlipVertical className="w-3.5 h-3.5" />
            {t.common.flip}
          </button>
          <button
            type="button"
            onClick={() => {
              cancelAutoTimer();
              clear().catch(() => {});
              stoppedManuallyRef.current = null;
              lastStartedKeyRef.current = '';
              setBaseFen(STARTING_FEN);
              setMoves([]);
              setCurrentPly(0);
              setPgnHeaders({});
              setCommentsByFen({});
              setVariationCount(0);
              setUserStoppedFen(null);
            }}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] hover:bg-slate-50 dark:hover:bg-[#1F2933] text-slate-800 dark:text-slate-200 transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {t.analysis.resetBoard}
          </button>
          <button
            type="button"
            onClick={() => {
              cancelAutoTimer();
              stop().catch(() => {});
              onNavigateReview(exportPgnText);
            }}
            disabled={moves.length === 0}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] hover:bg-slate-50 dark:hover:bg-[#1F2933] disabled:opacity-40 text-slate-800 dark:text-slate-200 transition-colors"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {t.analysis.analyzeFullGame}
          </button>
        </div>
      </div>

      {/* Load FEN Modal */}
      <Modal
        open={fenModalOpen}
        title={t.analysis.importFen}
        onClose={() => setFenModalOpen(false)}
        closeLabel={t.common.close}
      >
        <div className="space-y-3">
          <label htmlFor="fen-input" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            {t.analysis.fenLabel}
          </label>
          <input
            id="fen-input"
            dir="ltr"
            type="text"
            value={fenInput}
            onChange={(e) => {
              setFenInput(e.target.value);
              setFenError(null);
            }}
            placeholder={t.analysis.fenPlaceholder}
            className="w-full px-3 py-2.5 rounded-lg font-mono text-xs bg-slate-50 dark:bg-[#0F1419] border border-slate-200 dark:border-[#2B3642] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
          />
          {fenError && (
            <p className="text-xs text-red-600 dark:text-red-400">{fenError}</p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setFenModalOpen(false)}
              className="px-4 py-2 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#222C36]"
            >
              {t.common.cancel}
            </button>
            <button
              type="button"
              onClick={handleLoadFen}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              {t.common.load}
            </button>
          </div>
        </div>
      </Modal>

      {/* Import PGN Modal */}
      <Modal
        open={pgnModalOpen}
        title={t.analysis.importPgn}
        onClose={() => setPgnModalOpen(false)}
        closeLabel={t.common.close}
      >
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="pgn-input" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              {t.analysis.pgnLabel}
            </label>
            <div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pgn,text/plain"
                onChange={handlePgnFileChange}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold border border-slate-200 dark:border-[#2B3642] bg-slate-50 dark:bg-[#0F1419] hover:bg-slate-100 dark:hover:bg-[#1F2933] text-slate-700 dark:text-slate-200"
              >
                <FileUp className="w-3.5 h-3.5" />
                {t.analysis.uploadPgnFile}
              </button>
            </div>
          </div>
          <textarea
            id="pgn-input"
            dir="ltr"
            rows={7}
            value={pgnInput}
            onChange={(e) => {
              setPgnInput(e.target.value);
              setPgnError(null);
            }}
            placeholder={t.analysis.pgnPlaceholder}
            className="w-full px-3 py-2.5 rounded-lg font-mono text-xs bg-slate-50 dark:bg-[#0F1419] border border-slate-200 dark:border-[#2B3642] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
          />
          {pgnError && (
            <p className="text-xs text-red-600 dark:text-red-400">{pgnError}</p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setPgnModalOpen(false)}
              className="px-4 py-2 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#222C36]"
            >
              {t.common.cancel}
            </button>
            <button
              type="button"
              onClick={handleLoadPgn}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              {t.common.load}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
