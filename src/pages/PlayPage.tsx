import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess, Move } from 'chess.js';
import { Clock, Flag, FlipVertical, Handshake, Microscope, RotateCcw, Undo2 } from 'lucide-react';
import { chessAudio } from '../chess/audio';
import {
  computeRepetitionDiagnostics,
  getCapturedMaterial,
  STARTING_FEN,
  uciToMoveObj,
} from '../chess/rules';
import {
  GameController,
  GameTermination,
  TerminationReasonKey,
  TIME_CONTROLS,
} from '../chess/termination';
import { Chessboard } from '../components/Chessboard';
import { ChessPiece } from '../components/ChessPieces';
import { EvalBar } from '../components/EvalBar';
import { GameOverModal } from '../components/GameOverModal';
import { MoveList } from '../components/MoveList';
import { RepetitionDiagnosticsBox } from '../components/RepetitionDiagnosticsBox';
import { recordSharedDiagnosticEvent } from '../engine/engineService';
import { useEngine } from '../hooks/useEngine';
import { Translations } from '../localization/translations';
import { identifyOpening } from '../openings/openingBook';
import { PLAY_DIFFICULTIES } from '../settings/defaults';
import {
  AppSettings,
  Color,
  GameResult,
  PieceType,
  SavedGame,
  Square,
} from '../types/chess';

function formatClockMs(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 10_000) {
    const tenths = Math.floor(safe / 100);
    return `0:0${(tenths / 10).toFixed(1)}`;
  }
  const totalSec = Math.ceil(safe / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

interface PlayPageProps {
  settings: AppSettings;
  t: Translations;
  resumeGame?: SavedGame | null;
  resumeNonce?: number;
  onSaveGame: (game: SavedGame, options?: { matchByFingerprint?: boolean; skipStatsRefresh?: boolean }) => Promise<boolean>;
  onUnfinishedGameChange?: (gameId: string | null) => void;
  onNavigateReview: (pgn: string, gameId?: string) => void;
  onNavigateAnalysis: (fen: string, pgn?: string) => void;
}

export const PlayPage: React.FC<PlayPageProps> = ({
  settings,
  t,
  resumeGame,
  resumeNonce,
  onSaveGame,
  onUnfinishedGameChange,
  onNavigateReview,
  onNavigateAnalysis,
}) => {
  const { snapshot, analyze, stop, restart, newGame: engineNewGame } = useEngine(true, 'play');

  const [playerColor, setPlayerColor] = useState<Color>('w');
  const [orientation, setOrientation] = useState<Color>('w');
  const [difficultyId, setDifficultyId] = useState<string>('club');
  const [thinkTimeSec, setThinkTimeSec] = useState<number>(1);
  const [showEvalBar, setShowEvalBar] = useState<boolean>(true);

  const [moves, setMoves] = useState<Move[]>([]);
  const [viewPly, setViewPly] = useState<number>(0);
  const [fen, setFen] = useState<string>(STARTING_FEN);
  const [termination, setTermination] = useState<GameTermination | null>(null);
  const [gameModalOpen, setGameModalOpen] = useState<boolean>(false);
  const [savedGameId, setSavedGameId] = useState<string | null>(null);
  const [lastEval, setLastEval] = useState<{ whiteCp: number; whiteMate?: number }>({
    whiteCp: 0,
  });
  const [engineMovePending, setEngineMovePending] = useState<boolean>(false);
  const [engineStoppedManually, setEngineStoppedManually] = useState<boolean>(false);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [drawNotice, setDrawNotice] = useState<string | null>(null);

  // Optional chess clocks (default Untimed preserves normal behavior)
  const [timeControlId, setTimeControlId] = useState<string>('untimed');
  const [whiteClockMs, setWhiteClockMs] = useState<number>(0);
  const [blackClockMs, setBlackClockMs] = useState<number>(0);

  // Single authoritative game state controller backed by chess.js (auto-claims threefold & 50-move draws)
  const controllerRef = useRef<GameController>(new GameController(STARTING_FEN, { autoClaimDraws: true }));
  const engineMoveInFlightRef = useRef<boolean>(false);
  const engineStoppedManuallyRef = useRef<boolean>(false);
  const stoppedUpToSearchIdRef = useRef<number>(0);
  const inFlightTokenRef = useRef<number>(0);
  const lastRequestedFenRef = useRef<string>('');
  const appliedSearchIdsRef = useRef<Set<number>>(new Set());
  const whiteClockRef = useRef<number>(0);
  const blackClockRef = useRef<number>(0);
  const savedSessionRef = useRef<number>(0);
  const lastTickRef = useRef<number>(0);
  const activeGameIdRef = useRef<string | null>(null);
  const startedAtRef = useRef<number>(Date.now());
  const lastResumeNonceRef = useRef<number>(0);

  useEffect(() => {
    whiteClockRef.current = whiteClockMs;
  }, [whiteClockMs]);
  useEffect(() => {
    blackClockRef.current = blackClockMs;
  }, [blackClockMs]);

  const difficulty = useMemo(
    () => PLAY_DIFFICULTIES.find((d) => d.id === difficultyId) ?? PLAY_DIFFICULTIES[2],
    [difficultyId]
  );

  const timeControl = useMemo(
    () => TIME_CONTROLS.find((tc) => tc.id === timeControlId) ?? TIME_CONTROLS[0],
    [timeControlId]
  );
  const isTimed = timeControl.baseSeconds > 0;

  const liveChess = useMemo(() => {
    try {
      return new Chess(fen);
    } catch {
      return new Chess();
    }
  }, [fen]);

  // O(1) fast path when viewing the live game position (no full-history replay on every ply!)
  const chessAtView = useMemo(() => {
    if (viewPly >= moves.length) {
      return liveChess;
    }
    const targetMove = moves[viewPly - 1];
    if (viewPly === 0) return new Chess();
    if (targetMove?.after) {
      try {
        return new Chess(targetMove.after);
      } catch {
        // Fallback to replay below
      }
    }
    const c = new Chess();
    const limit = Math.max(0, Math.min(viewPly, moves.length));
    for (let i = 0; i < limit; i++) c.move(moves[i].san);
    return c;
  }, [moves, viewPly, liveChess]);

  // Authoritative status & repetition diagnostics from GameController (full history tracked)
  const liveStatus = useMemo(() => {
    void fen;
    void termination;
    return controllerRef.current.getStatus();
  }, [fen, termination]);

  const liveRepDiagnostics = useMemo(() => {
    void fen;
    void termination;
    return controllerRef.current.getRepetitionDiagnostics();
  }, [fen, termination]);

  const viewRepInfo = useMemo(() => {
    if (viewPly >= moves.length) {
      return { status: liveStatus, diagnostics: liveRepDiagnostics };
    }
    const res = computeRepetitionDiagnostics(STARTING_FEN, moves, viewPly);
    return { status: res.status, diagnostics: res.diagnostics };
  }, [viewPly, moves, liveStatus, liveRepDiagnostics]);

  const viewStatus = viewRepInfo.status;
  const material = useMemo(() => getCapturedMaterial(chessAtView), [chessAtView]);

  const isOver = termination !== null || liveStatus.isOver;
  const effectiveResult: GameResult = termination ? termination.result : liveStatus.result;

  const formatReasonText = useCallback(
    (reasonKey: TerminationReasonKey, loser: Color | null): string => {
      switch (reasonKey) {
        case 'checkmate':
          return t.play.checkmate;
        case 'stalemate':
          return t.play.stalemate;
        case 'drawByRepetition':
          return t.play.drawByRepetition;
        case 'drawByFivefoldRepetition':
          return t.play.drawByFivefoldRepetition;
        case 'drawBy50Move':
          return t.play.drawBy50Move;
        case 'drawBy75Move':
          return t.play.drawBy75Move;
        case 'drawInsufficient':
          return t.play.drawInsufficient;
        case 'drawByAgreement':
          return t.play.drawByAgreement;
        case 'resignation':
          return loser === 'w'
            ? t.play.resignedWhite
            : loser === 'b'
            ? t.play.resignedBlack
            : t.play.resigned;
        case 'timeout':
          return loser === 'w' ? t.play.timeoutWhite : t.play.timeoutBlack;
        case 'timeoutInsufficientMaterial':
          return t.play.timeoutInsufficientMaterial;
        default:
          return '';
      }
    },
    [t]
  );

  const effectiveReasonText = useMemo(
    () => formatReasonText(liveStatus.reasonKey, termination?.loser ?? null),
    [formatReasonText, liveStatus.reasonKey, termination]
  );

  const exactOutcomeBanner = useMemo((): string => {
    if (!isOver) return '';
    const r = liveStatus.reasonKey;
    if (r === 'checkmate') {
      return effectiveResult === '1-0'
        ? t.play.bannerCheckmateWhite
        : t.play.bannerCheckmateBlack;
    }
    if (effectiveResult === '1/2-1/2') {
      const drawReasonMap: Record<string, string> = {
        stalemate: t.play.reasonStalemate,
        drawByRepetition: t.play.reasonThreefold,
        drawByFivefoldRepetition: t.play.reasonFivefold,
        drawInsufficient: t.play.reasonInsufficient,
        drawBy50Move: t.play.reasonFiftyMove,
        drawBy75Move: t.play.reasonSeventyFiveMove,
        drawByAgreement: t.play.reasonAgreement,
        timeoutInsufficientMaterial: t.play.timeoutInsufficientMaterial,
      };
      const reason = drawReasonMap[r] ?? effectiveReasonText;
      return `${t.play.bannerDrawPrefix} — ${reason}`;
    }
    const winnerLabel = effectiveResult === '1-0' ? t.play.whiteWins : t.play.blackWins;
    return effectiveReasonText ? `${winnerLabel} — ${effectiveReasonText}` : winnerLabel;
  }, [isOver, liveStatus.reasonKey, effectiveResult, effectiveReasonText, t]);

  const openingSliceKey = useMemo(
    () => moves.slice(0, 12).map((m) => m.san).join(' '),
    [moves]
  );
  const currentOpening = useMemo(
    () => (openingSliceKey ? identifyOpening(openingSliceKey.split(' ')) : null),
    [openingSliceKey]
  );

  const playSoundForMove = useCallback(
    (mv: Move, c: Chess) => {
      if (c.isCheckmate() || c.isDraw()) {
        chessAudio.gameOver(settings.soundEnabled);
      } else if (c.inCheck()) {
        chessAudio.check(settings.soundEnabled);
      } else if (mv.flags.includes('k') || mv.flags.includes('q')) {
        chessAudio.castle(settings.soundEnabled);
      } else if (mv.captured) {
        chessAudio.capture(settings.soundEnabled);
      } else {
        chessAudio.move(settings.soundEnabled);
      }
    },
    [settings.soundEnabled]
  );

  // Sync live eval from engine lines without triggering redundant renders when unchanged
  useEffect(() => {
    if (snapshot.lines.length > 0 && snapshot.lines[0].score) {
      const nextCp = snapshot.lines[0].score.whiteCp;
      const nextMate = snapshot.lines[0].score.whiteMate;
      setLastEval((prev) =>
        prev.whiteCp === nextCp && prev.whiteMate === nextMate
          ? prev
          : { whiteCp: nextCp, whiteMate: nextMate }
      );
    }
  }, [snapshot.lines]);

  const buildAuthoritativePgn = useCallback(
    (resultOverride?: GameResult, terminationHeader?: string) => {
      const opening = identifyOpening(controllerRef.current.getMoves().map((m) => m.san));
      const headers: Record<string, string> = {
        Event: 'FADY CHESS AI MAX — Human vs Stockfish',
        Date: new Date().toISOString().slice(0, 10).replace(/-/g, '.'),
        White: playerColor === 'w' ? 'Player' : `Stockfish 19 (${difficulty.label})`,
        Black: playerColor === 'b' ? 'Player' : `Stockfish 19 (${difficulty.label})`,
        ...(opening ? { ECO: opening.eco, Opening: opening.name } : {}),
        ...(resultOverride ? { Result: resultOverride } : {}),
        ...(terminationHeader ? { Termination: terminationHeader } : {}),
      };
      return controllerRef.current.getPgn(headers);
    },
    [playerColor, difficulty.label]
  );

  const ensureActiveGameId = useCallback(() => {
    if (!activeGameIdRef.current) {
      activeGameIdRef.current = `game-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      startedAtRef.current = Date.now();
    }
    return activeGameIdRef.current;
  }, []);

  // Autosave unfinished game after every legal move (updates same ID, zero duplicates)
  const autosaveInProgress = useCallback(() => {
    const controller = controllerRef.current;
    if (controller.isGameOver()) return;
    const currentMoves = controller.getMoves();
    if (currentMoves.length === 0) return;

    const id = ensureActiveGameId();
    const now = Date.now();
    const opening = identifyOpening(currentMoves.map((m) => m.san));
    const pgn = buildAuthoritativePgn('*');
    const record: SavedGame = {
      id,
      createdAt: startedAtRef.current,
      updatedAt: now,
      startedAt: startedAtRef.current,
      durationMs: Math.max(0, now - startedAtRef.current),
      status: 'in-progress',
      analysisStatus: 'none',
      source: 'vs-computer',
      playerColor,
      opponentLevel: difficulty.label,
      whiteName: playerColor === 'w' ? t.common.you : `${t.common.engine} (${difficulty.label})`,
      blackName: playerColor === 'b' ? t.common.you : `${t.common.engine} (${difficulty.label})`,
      result: '*',
      resultReason: '',
      pgn,
      movesSan: currentMoves.map((m) => m.san),
      initialFen: STARTING_FEN,
      finalFen: controller.getFen(),
      movesCount: currentMoves.length,
      openingEco: opening?.eco,
      openingName: opening?.name,
      timeControlId,
      whiteClockMs: isTimed ? whiteClockRef.current : undefined,
      blackClockMs: isTimed ? blackClockRef.current : undefined,
    };
    setSavedGameId(id);
    onUnfinishedGameChange?.(id);
    void onSaveGame(record, { matchByFingerprint: false, skipStatsRefresh: true });
  }, [
    ensureActiveGameId,
    buildAuthoritativePgn,
    playerColor,
    difficulty.label,
    t.common.you,
    t.common.engine,
    timeControlId,
    isTimed,
    onUnfinishedGameChange,
    onSaveGame,
  ]);

  // Persist completed games strictly once per session, reusing the autosaved ID
  const persistGameIfNeeded = useCallback(
    async (term: GameTermination, sessionId: number) => {
      const finalMoves = controllerRef.current.getMoves();
      if (finalMoves.length === 0 || savedSessionRef.current === sessionId) return;
      savedSessionRef.current = sessionId;
      const id = ensureActiveGameId();
      const now = Date.now();
      const opening = identifyOpening(finalMoves.map((m) => m.san));
      const pgn = buildAuthoritativePgn(term.result, term.pgnTermination);
      const record: SavedGame = {
        id,
        createdAt: startedAtRef.current,
        updatedAt: now,
        startedAt: startedAtRef.current,
        durationMs: Math.max(0, now - startedAtRef.current),
        status: 'completed',
        analysisStatus: 'none',
        source: 'vs-computer',
        playerColor,
        opponentLevel: difficulty.label,
        whiteName: playerColor === 'w' ? t.common.you : `${t.common.engine} (${difficulty.label})`,
        blackName: playerColor === 'b' ? t.common.you : `${t.common.engine} (${difficulty.label})`,
        result: term.result,
        resultReason: term.pgnTermination,
        pgn,
        movesSan: finalMoves.map((m) => m.san),
        initialFen: STARTING_FEN,
        finalFen: term.finalFen,
        movesCount: finalMoves.length,
        openingEco: opening?.eco,
        openingName: opening?.name,
        timeControlId,
        whiteClockMs: isTimed ? whiteClockRef.current : undefined,
        blackClockMs: isTimed ? blackClockRef.current : undefined,
      };
      onUnfinishedGameChange?.(null);
      const ok = await onSaveGame(record, { matchByFingerprint: false });
      if (ok && controllerRef.current.getSessionId() === sessionId) {
        setSavedGameId(id);
      }
    },
    [
      ensureActiveGameId,
      buildAuthoritativePgn,
      playerColor,
      difficulty.label,
      onSaveGame,
      onUnfinishedGameChange,
      timeControlId,
      isTimed,
      t.common.engine,
      t.common.you,
    ]
  );

  // Resume an unfinished saved game from the exact board position, history, color, and clocks
  useEffect(() => {
    if (!resumeNonce || !resumeGame || resumeNonce === lastResumeNonceRef.current) return;
    if (resumeGame.result !== '*' && resumeGame.status === 'completed') return;
    lastResumeNonceRef.current = resumeNonce;

    const movesSan =
      Array.isArray(resumeGame.movesSan) && resumeGame.movesSan.length > 0
        ? resumeGame.movesSan
        : (() => {
            try {
              const tmp = new Chess(resumeGame.initialFen || STARTING_FEN);
              tmp.loadPgn(resumeGame.pgn);
              return tmp.history();
            } catch {
              return [];
            }
          })();

    inFlightTokenRef.current += 1;
    engineMoveInFlightRef.current = false;
    engineStoppedManuallyRef.current = false;
    lastRequestedFenRef.current = '';
    appliedSearchIdsRef.current.clear();
    setEngineMovePending(false);
    setEngineStoppedManually(false);
    setEngineError(null);
    setDrawNotice(null);

    void stop().then(() => {
      const ok = controllerRef.current.restoreFromMoves(
        resumeGame.initialFen || STARTING_FEN,
        movesSan
      );
      if (!ok) return;

      const restoredColor: Color = resumeGame.playerColor === 'b' ? 'b' : 'w';
      const restoredTc =
        TIME_CONTROLS.find((tc) => tc.id === resumeGame.timeControlId) ?? TIME_CONTROLS[0];
      const matchedDiff = PLAY_DIFFICULTIES.find(
        (d) => d.label === resumeGame.opponentLevel || d.id === resumeGame.opponentLevel
      );

      activeGameIdRef.current = resumeGame.id;
      startedAtRef.current = resumeGame.startedAt ?? resumeGame.createdAt ?? Date.now();
      savedSessionRef.current = 0;
      setSavedGameId(resumeGame.id);
      setPlayerColor(restoredColor);
      setOrientation(restoredColor);
      if (matchedDiff) setDifficultyId(matchedDiff.id);
      setTimeControlId(restoredTc.id);
      setWhiteClockMs(
        typeof resumeGame.whiteClockMs === 'number'
          ? resumeGame.whiteClockMs
          : restoredTc.baseSeconds * 1000
      );
      setBlackClockMs(
        typeof resumeGame.blackClockMs === 'number'
          ? resumeGame.blackClockMs
          : restoredTc.baseSeconds * 1000
      );
      const restoredMoves = controllerRef.current.getMoves();
      setMoves(restoredMoves);
      setViewPly(restoredMoves.length);
      setFen(controllerRef.current.getFen());
      setTermination(null);
      setGameModalOpen(false);
      onUnfinishedGameChange?.(resumeGame.id);
    });
  }, [resumeNonce, resumeGame, stop, onUnfinishedGameChange]);

  // Subscribe once to authoritative game-ended events (guarantees zero duplicate notifications)
  useEffect(() => {
    const controller = controllerRef.current;
    return controller.subscribeGameEnded((term, sessionId) => {
      inFlightTokenRef.current += 1;
      engineMoveInFlightRef.current = false;
      lastRequestedFenRef.current = '';
      recordSharedDiagnosticEvent({
        kind: 'game-over',
        fen: term.finalFen,
        sideToMove: controller.getTurn(),
        reason: `${term.reasonKey} (${term.result}): ${term.pgnTermination}`,
      });
      setEngineMovePending(false);
      setDrawNotice(null);
      setTermination(term);
      setGameModalOpen(true);
      void stop();
      chessAudio.gameOver(settings.soundEnabled);
      void persistGameIfNeeded(term, sessionId);
    });
  }, [stop, persistGameIfNeeded, settings.soundEnabled]);

  // Real countdown clocks (only active when a timed preset is selected and game is underway)
  useEffect(() => {
    if (!isTimed || isOver || moves.length === 0) {
      lastTickRef.current = 0;
      return;
    }
    lastTickRef.current = Date.now();
    const intervalId = window.setInterval(() => {
      const now = Date.now();
      const elapsed = Math.max(0, now - lastTickRef.current);
      lastTickRef.current = now;
      if (controllerRef.current.isGameOver()) return;

      const activeTurn = controllerRef.current.getTurn();
      if (activeTurn === 'w') {
        setWhiteClockMs((prev) => {
          const next = Math.max(0, prev - elapsed);
          if (next === 0 && !controllerRef.current.isGameOver()) {
            controllerRef.current.flagTimeout('w');
          }
          return next;
        });
      } else {
        setBlackClockMs((prev) => {
          const next = Math.max(0, prev - elapsed);
          if (next === 0 && !controllerRef.current.isGameOver()) {
            controllerRef.current.flagTimeout('b');
          }
          return next;
        });
      }
    }, 200);
    return () => window.clearInterval(intervalId);
  }, [isTimed, isOver, moves.length, fen]);

  // Trigger Stockfish move strictly once per engine turn (authoritative session + FEN + searchId checks).
  // Clocks are read from refs and snapshot.state is distilled to a boolean so clock ticks and
  // Searching/Stopping/Stopped transitions can NEVER re-trigger duplicate searches.
  const engineReady = snapshot.state !== 'Initializing' && snapshot.state !== 'Error';
  useEffect(() => {
    if (isOver) return;
    if (!engineReady) return;
    if (engineStoppedManually || engineStoppedManuallyRef.current) {
      if (import.meta.env.DEV && liveChess.turn() !== playerColor) {
        console.info('[PlayStopTrace] auto-restart-blocked', {
          fen,
          state: snapshot.state,
          engineStoppedManually,
          refStopped: engineStoppedManuallyRef.current,
        });
      }
      return;
    }
    if (liveChess.turn() === playerColor) {
      lastRequestedFenRef.current = '';
      return;
    }
    if (engineMoveInFlightRef.current) return;
    if (engineError) return;

    const controller = controllerRef.current;
    if (controller.isGameOver()) return;
    if (controller.getTurn() === playerColor) return;
    const mySession = controller.getSessionId();
    if (!controller.isSessionActive(mySession)) return;
    if (controller.getFen() !== fen) return;
    if (lastRequestedFenRef.current === fen) return;

    const myToken = ++inFlightTokenRef.current;
    lastRequestedFenRef.current = fen;
    let startedSearch = false;
    engineMoveInFlightRef.current = true;
    setEngineMovePending(true);

    const timeout = setTimeout(async () => {
      startedSearch = true;
      try {
        if (
          engineStoppedManuallyRef.current ||
          !controller.isSessionActive(mySession) ||
          controller.isGameOver() ||
          controller.getTurn() === playerColor ||
          inFlightTokenRef.current !== myToken
        ) {
          return;
        }
        const remainingClockMs =
          playerColor === 'w' ? blackClockRef.current : whiteClockRef.current;
        const capByClock = isTimed ? Math.max(200, remainingClockMs - 300) : 10000;
        const resultSnap = await analyze(fen, {
          depth: difficulty.depth,
          moveTimeMs: Math.max(200, Math.min(capByClock, thinkTimeSec * 1000)),
          multiPV: 1,
          hashMB: settings.hashMB,
          skillLevel: difficulty.skillLevel,
        });

        const rejectMove = (reason: string, move?: string | null) => {
          recordSharedDiagnosticEvent({
            kind: 'bestmove-rejected',
            owner: 'play',
            searchId: resultSnap?.searchId,
            fen: controller.getFen(),
            sideToMove: controller.getTurn(),
            move: move ?? resultSnap?.bestMove ?? null,
            reason,
          });
        };

        // Strict guard: prevent stopped, stale, duplicate, mismatched-FEN, or post-game-over moves
        if (!resultSnap) {
          return;
        }
        if (engineStoppedManuallyRef.current) {
          rejectMove('stopped-manually');
          return;
        }
        if (resultSnap.wasStopped) {
          rejectMove('stopped-search');
          return;
        }
        if (resultSnap.searchId <= stoppedUpToSearchIdRef.current) {
          rejectMove(`stopped-search-id (<=${stoppedUpToSearchIdRef.current})`);
          return;
        }
        if (inFlightTokenRef.current !== myToken) {
          rejectMove('superseded-token');
          return;
        }
        if (!controller.isSessionActive(mySession) || controller.isGameOver()) {
          rejectMove('game-over');
          return;
        }
        if (resultSnap.fen !== controller.getFen() || controller.getFen() !== fen) {
          rejectMove('fen-mismatch');
          return;
        }
        if (controller.getTurn() === playerColor) {
          rejectMove('not-engine-turn');
          return;
        }
        if (!resultSnap.isFinal) {
          rejectMove('non-final-snapshot');
          return;
        }
        if (appliedSearchIdsRef.current.has(resultSnap.searchId)) {
          rejectMove('duplicate-search-id');
          return;
        }
        if (!resultSnap.bestMove) {
          rejectMove('empty-bestmove');
          setEngineError(t.engine.state.Error);
          return;
        }

        const moveObj = uciToMoveObj(resultSnap.bestMove);
        if (!moveObj) {
          rejectMove('invalid-uci');
          setEngineError(`${t.play.invalidEngineMove}: ${resultSnap.bestMove}`);
          return;
        }
        const mover = controller.getTurn();
        const result = controller.move(moveObj.from, moveObj.to, moveObj.promotion);
        if (!result) {
          rejectMove('illegal-move');
          setEngineError(`${t.play.illegalEngineMove}: ${resultSnap.bestMove}`);
          return;
        }

        // Record applied search ID to guarantee strictly one move per search
        if (appliedSearchIdsRef.current.size > 128) {
          const oldest = appliedSearchIdsRef.current.values().next().value;
          if (oldest !== undefined) appliedSearchIdsRef.current.delete(oldest);
        }
        appliedSearchIdsRef.current.add(resultSnap.searchId);

        if (isTimed && timeControl.incrementSeconds > 0 && !controller.isGameOver()) {
          const incMs = timeControl.incrementSeconds * 1000;
          if (mover === 'w') setWhiteClockMs((ms) => ms + incMs);
          else setBlackClockMs((ms) => ms + incMs);
        }

        setEngineError(null);
        setDrawNotice(null);
        const updatedMoves = controller.getMoves();
        setMoves(updatedMoves);
        setViewPly(updatedMoves.length);
        setFen(result.fen);
        playSoundForMove(result.move, controller.getChess());
        autosaveInProgress();
      } catch (err) {
        if (controller.isSessionActive(mySession) && inFlightTokenRef.current === myToken) {
          setEngineError(
            err instanceof Error ? err.message : t.engine.state.Error
          );
        }
      } finally {
        if (inFlightTokenRef.current === myToken) {
          engineMoveInFlightRef.current = false;
          setEngineMovePending(false);
        }
      }
    }, 180);

    return () => {
      clearTimeout(timeout);
      if (!startedSearch && inFlightTokenRef.current === myToken) {
        lastRequestedFenRef.current = '';
        engineMoveInFlightRef.current = false;
        setEngineMovePending(false);
      }
    };
  }, [
    fen,
    liveChess,
    playerColor,
    isOver,
    engineError,
    engineStoppedManually,
    engineReady,
    difficulty.depth,
    difficulty.skillLevel,
    thinkTimeSec,
    settings.hashMB,
    analyze,
    playSoundForMove,
    t.engine.state.Error,
    t.play.invalidEngineMove,
    t.play.illegalEngineMove,
    isTimed,
    timeControl.incrementSeconds,
    autosaveInProgress,
  ]);

  const handlePlayerMove = (from: Square, to: Square, promotion?: PieceType): boolean => {
    const controller = controllerRef.current;
    if (isOver || controller.isGameOver()) return false;
    if (viewPly !== moves.length) {
      setViewPly(moves.length);
      return false;
    }
    if (controller.getTurn() !== playerColor) return false;
    if (engineMoveInFlightRef.current || engineMovePending) return false;

    const result = controller.move(from, to, promotion);
    if (!result) return false;

    if (isTimed && timeControl.incrementSeconds > 0 && !controller.isGameOver()) {
      const incMs = timeControl.incrementSeconds * 1000;
      if (playerColor === 'w') setWhiteClockMs((ms) => ms + incMs);
      else setBlackClockMs((ms) => ms + incMs);
    }

    setEngineError(null);
    setDrawNotice(null);
    const updated = controller.getMoves();
    setMoves(updated);
    setViewPly(updated.length);
    setFen(result.fen);
    playSoundForMove(result.move, controller.getChess());
    autosaveInProgress();
    return true;
  };

  const startNewGame = async (colorOverride?: Color, tcOverrideId?: string) => {
    const chosenColor = colorOverride ?? playerColor;
    const chosenTcId = tcOverrideId ?? timeControlId;
    const chosenTc = TIME_CONTROLS.find((tc) => tc.id === chosenTcId) ?? TIME_CONTROLS[0];

    inFlightTokenRef.current += 1;
    engineMoveInFlightRef.current = false;
    engineStoppedManuallyRef.current = false;
    lastRequestedFenRef.current = '';
    appliedSearchIdsRef.current.clear();
    setEngineMovePending(false);
    setEngineStoppedManually(false);
    setEngineError(null);
    setDrawNotice(null);
    await stop();
    engineNewGame();
    controllerRef.current.reset(STARTING_FEN);
    setPlayerColor(chosenColor);
    setOrientation(chosenColor);
    setTimeControlId(chosenTcId);
    setWhiteClockMs(chosenTc.baseSeconds * 1000);
    setBlackClockMs(chosenTc.baseSeconds * 1000);
    setMoves([]);
    setViewPly(0);
    setFen(STARTING_FEN);
    setTermination(null);
    activeGameIdRef.current = null;
    startedAtRef.current = Date.now();
    savedSessionRef.current = 0;
    setSavedGameId(null);
    onUnfinishedGameChange?.(null);
    setGameModalOpen(false);
    setLastEval({ whiteCp: 0 });
  };

  const handleStopEngineTurn = () => {
    const prevToken = inFlightTokenRef.current;
    stoppedUpToSearchIdRef.current = Math.max(
      stoppedUpToSearchIdRef.current,
      snapshot.searchId
    );
    engineStoppedManuallyRef.current = true;
    inFlightTokenRef.current += 1;
    engineMoveInFlightRef.current = false;
    lastRequestedFenRef.current = '';
    setEngineMovePending(false);
    setEngineStoppedManually(true);
    recordSharedDiagnosticEvent({
      kind: 'search-stop',
      owner: 'play',
      searchId: snapshot.searchId,
      fen: controllerRef.current.getFen(),
      sideToMove: controllerRef.current.getTurn(),
      reason: `play-stop-btn-clicked (token ${prevToken}->${inFlightTokenRef.current}, state=${snapshot.state})`,
    });
    stop().catch(() => {});
  };

  const handleResumeEngineTurn = () => {
    if (controllerRef.current.isGameOver()) return;
    if (controllerRef.current.getTurn() === playerColor) return;
    if (import.meta.env.DEV) {
      console.info('[PlayStopTrace] resume-btn-clicked', {
        fen: controllerRef.current.getFen(),
        state: snapshot.state,
        stoppedUpToSearchId: stoppedUpToSearchIdRef.current,
      });
    }
    engineStoppedManuallyRef.current = false;
    lastRequestedFenRef.current = '';
    setEngineError(null);
    setEngineStoppedManually(false);
  };

  const handleUndo = async () => {
    const controller = controllerRef.current;
    if (isOver || controller.isGameOver() || moves.length === 0) return;
    inFlightTokenRef.current += 1;
    engineMoveInFlightRef.current = false;
    engineStoppedManuallyRef.current = false;
    lastRequestedFenRef.current = '';
    setEngineMovePending(false);
    setEngineStoppedManually(false);
    setEngineError(null);
    setDrawNotice(null);
    await stop();

    const pliesToUndo =
      controller.getTurn() === playerColor && controller.getMoves().length >= 2 ? 2 : 1;
    controller.undo(pliesToUndo);

    const updated = controller.getMoves();
    setMoves(updated);
    setViewPly(updated.length);
    setFen(controller.getFen());
    autosaveInProgress();
  };

  const handleResign = async () => {
    const controller = controllerRef.current;
    if (isOver || controller.isGameOver() || moves.length === 0) return;
    inFlightTokenRef.current += 1;
    engineMoveInFlightRef.current = false;
    setEngineMovePending(false);
    setEngineStoppedManually(false);
    await stop();
    controller.resign(playerColor);
  };

  const handleClaimDraw = async () => {
    const controller = controllerRef.current;
    if (isOver || controller.isGameOver()) return;
    const status = controller.getStatus();
    if (status.canClaimThreefold) {
      inFlightTokenRef.current += 1;
      engineMoveInFlightRef.current = false;
      setEngineMovePending(false);
      setEngineStoppedManually(false);
      await stop();
      controller.claimThreefoldDraw();
    } else if (status.canClaimFiftyMove) {
      inFlightTokenRef.current += 1;
      engineMoveInFlightRef.current = false;
      setEngineMovePending(false);
      setEngineStoppedManually(false);
      await stop();
      controller.claimFiftyMoveDraw();
    }
  };

  const handleOfferDraw = async () => {
    const controller = controllerRef.current;
    if (isOver || controller.isGameOver() || moves.length === 0) return;
    // Stockfish accepts mutual draw agreement when position is roughly equal (within 0.75 pawns)
    const cp = Math.abs(lastEval.whiteCp);
    const hasMate = typeof lastEval.whiteMate === 'number';
    if (!hasMate && cp <= 75) {
      inFlightTokenRef.current += 1;
      engineMoveInFlightRef.current = false;
      setEngineMovePending(false);
      setEngineStoppedManually(false);
      await stop();
      controller.agreeDraw();
    } else {
      setDrawNotice(t.play.drawDeclined);
    }
  };

  const handleRetryEngine = async () => {
    inFlightTokenRef.current += 1;
    engineMoveInFlightRef.current = false;
    engineStoppedManuallyRef.current = false;
    lastRequestedFenRef.current = '';
    setEngineMovePending(false);
    setEngineStoppedManually(false);
    setEngineError(null);
    await restart();
  };

  const currentLastMove =
    viewPly > 0 && moves[viewPly - 1]
      ? {
          from: moves[viewPly - 1].from as Square,
          to: moves[viewPly - 1].to as Square,
        }
      : null;

  const isPlayerTurn = !isOver && liveChess.turn() === playerColor;
  const isEngineTurn = !isOver && liveChess.turn() !== playerColor;
  const isEngineThinking =
    !isOver &&
    !engineStoppedManually &&
    (snapshot.state === 'Searching' || snapshot.state === 'Stopping' || engineMovePending);

  const renderCapturedStrip = (colorOfCapturer: Color) => {
    const list =
      colorOfCapturer === 'w' ? material.whiteCaptured : material.blackCaptured;
    const adv =
      colorOfCapturer === 'w'
        ? Math.max(0, material.whiteAdvantage)
        : Math.max(0, -material.whiteAdvantage);
    return (
      <div className="flex items-center flex-nowrap gap-0.5 h-5 shrink-0 overflow-hidden">
        {list.slice(0, 14).map((pt, idx) => (
          <div key={`${pt}-${idx}`} className="w-4 h-4 -mr-1 last:mr-0 shrink-0">
            <ChessPiece color={colorOfCapturer === 'w' ? 'b' : 'w'} type={pt} />
          </div>
        ))}
        {adv > 0 && (
          <span dir="ltr" className="ml-2 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
            +{adv}
          </span>
        )}
      </div>
    );
  };

  const topColor: Color = orientation === 'w' ? 'b' : 'w';
  const bottomColor: Color = orientation;

  const playerLabel = (c: Color) =>
    c === playerColor
      ? `${t.common.you} · ${c === 'w' ? t.common.white : t.common.black}`
      : `${t.common.engine} · ${settings.language === 'ar' ? difficulty.labelAr : difficulty.label}`;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] gap-6 items-start">
      {/* Left: Chessboard column */}
      <div className="w-full max-w-[660px] mx-auto space-y-2.5">
        {/* Top opponent bar */}
        <div className="flex items-center justify-between gap-3 px-1">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {playerLabel(topColor)}
            </span>
            {topColor !== playerColor && isEngineThinking && (
              <span className="inline-flex items-center gap-2 shrink-0">
                <span className="text-xs text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                  {t.play.engineThinking}...
                </span>
                <button
                  type="button"
                  onClick={handleStopEngineTurn}
                  data-testid="play-stop-btn"
                  className="px-2 py-0.5 rounded text-[11px] font-semibold bg-red-600/15 hover:bg-red-600/25 text-red-700 dark:text-red-300 transition-colors whitespace-nowrap"
                >
                  {t.play.stopThinking}
                </button>
              </span>
            )}
            {topColor !== playerColor && !isOver && engineStoppedManually && liveChess.turn() !== playerColor && (
              <span className="inline-flex items-center gap-2 shrink-0">
                <span className="text-xs text-amber-600 dark:text-amber-400 whitespace-nowrap">
                  {t.play.enginePaused}
                </span>
                <button
                  type="button"
                  onClick={handleResumeEngineTurn}
                  className="px-2 py-0.5 rounded text-[11px] font-semibold bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-700 dark:text-emerald-300 transition-colors whitespace-nowrap"
                >
                  {t.play.resumeThinking}
                </button>
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {renderCapturedStrip(topColor)}
            {isTimed && (
              <span
                dir="ltr"
                className={`px-2 py-0.5 rounded font-mono text-xs tabular-nums border ${
                  !isOver && liveChess.turn() === topColor
                    ? 'bg-emerald-600/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300 font-semibold'
                    : 'bg-slate-100 dark:bg-[#171E26] border-slate-200 dark:border-[#26303B] text-slate-600 dark:text-slate-400'
                }`}
              >
                {formatClockMs(topColor === 'w' ? whiteClockMs : blackClockMs)}
              </span>
            )}
          </div>
        </div>

        {/* Mobile horizontal eval bar */}
        {showEvalBar && (
          <div className="sm:hidden">
            <EvalBar
              whiteCp={lastEval.whiteCp}
              whiteMate={lastEval.whiteMate}
              orientation={orientation}
              horizontal
              label={t.engine.evalPerspective}
            />
          </div>
        )}

        {/* Board + vertical eval bar */}
        <div className="flex items-stretch gap-2.5">
          {showEvalBar && (
            <div className="hidden sm:flex">
              <EvalBar
                whiteCp={lastEval.whiteCp}
                whiteMate={lastEval.whiteMate}
                orientation={orientation}
                label={t.engine.evalPerspective}
              />
            </div>
          )}
          <div className="flex-1 min-w-0">
            <Chessboard
              fen={chessAtView.fen()}
              orientation={orientation}
              theme={settings.boardTheme}
              showCoordinates={settings.showCoordinates}
              showLegalMoves={settings.showLegalMoves}
              interactive={!isOver && viewPly === moves.length && !isEngineThinking && !engineStoppedManually}
              allowedColor={playerColor}
              lastMove={currentLastMove}
              checkSquare={viewStatus.checkSquare}
              onMove={handlePlayerMove}
              promotionTitle={t.play.promoteTitle}
            />
          </div>
        </div>

        {/* Bottom player bar */}
        <div className="flex items-center justify-between gap-3 px-1">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {playerLabel(bottomColor)}
            </span>
            {bottomColor === playerColor && isPlayerTurn && (
              <span className="text-xs text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                {t.play.yourTurn}
                {liveStatus.inCheck ? ` · ${t.play.check}` : ''}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {renderCapturedStrip(bottomColor)}
            {isTimed && (
              <span
                dir="ltr"
                className={`px-2 py-0.5 rounded font-mono text-xs tabular-nums border ${
                  !isOver && liveChess.turn() === bottomColor
                    ? 'bg-emerald-600/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300 font-semibold'
                    : 'bg-slate-100 dark:bg-[#171E26] border-slate-200 dark:border-[#26303B] text-slate-600 dark:text-slate-400'
                }`}
              >
                {formatClockMs(bottomColor === 'w' ? whiteClockMs : blackClockMs)}
              </span>
            )}
          </div>
        </div>

        {/* Claimable draw banner (FIDE threefold repetition / 50-move rule) */}
        {!isOver && (liveStatus.canClaimThreefold || liveStatus.canClaimFiftyMove) && (
          <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-200">
            <span>
              {liveStatus.canClaimThreefold
                ? t.play.claimableThreefold
                : t.play.claimableFiftyMove}
            </span>
            <button
              type="button"
              onClick={handleClaimDraw}
              className="px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-700 text-white font-semibold whitespace-nowrap shrink-0"
            >
              {t.play.claimDraw}
            </button>
          </div>
        )}

        {/* Draw declined notice */}
        {!isOver && drawNotice && (
          <p className="text-xs text-slate-600 dark:text-slate-400 px-1">{drawNotice}</p>
        )}

        {/* Persistent game-over summary strip when modal is closed */}
        {isOver && !gameModalOpen && (
          <div
            data-testid="game-over-banner"
            className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg border text-xs ${
              effectiveResult === '1/2-1/2'
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200'
                : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-900 dark:text-emerald-200'
            }`}
          >
            <span>
              <strong className="font-semibold">{exactOutcomeBanner}</strong>
              {' '}
              <span dir="ltr" className="font-mono">({effectiveResult})</span>
            </span>
            <button
              type="button"
              onClick={() => setGameModalOpen(true)}
              className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white font-semibold whitespace-nowrap shrink-0"
            >
              {t.play.gameOver}
            </button>
          </div>
        )}

        {/* Always-visible engine Stop / Resume Engine strip (even if board is flipped) */}
        {isEngineTurn && (isEngineThinking || engineStoppedManually) && (
          <div
            data-testid="play-engine-control-bar"
            className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg border text-xs ${
              engineStoppedManually
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-200'
                : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-200'
            }`}
          >
            <span className="font-semibold">
              {engineStoppedManually ? t.play.enginePaused : `${t.play.engineThinking}...`}
            </span>
            {engineStoppedManually ? (
              <button
                type="button"
                onClick={handleResumeEngineTurn}
                data-testid="play-resume-btn"
                className="px-3 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white font-semibold whitespace-nowrap shrink-0"
              >
                {t.play.resumeThinking}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStopEngineTurn}
                data-testid="play-stop-btn-bar"
                className="px-3 py-1 rounded-md bg-red-600 hover:bg-red-700 text-white font-semibold whitespace-nowrap shrink-0"
              >
                {t.play.stopThinking}
              </button>
            )}
          </div>
        )}

        {/* Current opening info (unboxed quiet text) */}
        {currentOpening && (
          <p className="text-xs text-slate-500 dark:text-slate-400 px-1 truncate">
            <span className="font-mono text-slate-700 dark:text-slate-300">{currentOpening.eco}</span>
            {' · '}
            {settings.language === 'ar' ? currentOpening.nameAr : currentOpening.name}
          </p>
        )}

        {/* Temporary Repetition Diagnostics readout */}
        <RepetitionDiagnosticsBox
          diagnostics={viewRepInfo.diagnostics}
          title={t.play.repetitionDiagnostics}
        />
      </div>

      {/* Right: Controls & move list */}
      <div className="space-y-4">
        {/* Game Setup Card */}
        <section className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-4 space-y-4">
          <div>
            <h1 className="font-display text-lg font-bold text-slate-900 dark:text-slate-100">
              {t.play.title}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {t.play.subtitle}
            </p>
          </div>

          {(snapshot.state === 'Error' || engineError) && (
            <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-700 dark:text-red-300 space-y-2">
              <p>{engineError || snapshot.error || t.engine.state.Error}</p>
              <button
                type="button"
                onClick={handleRetryEngine}
                className="px-3 py-1 rounded bg-red-600 hover:bg-red-700 text-white font-medium"
              >
                {t.engine.retryEngine}
              </button>
            </div>
          )}

          {/* Color picker */}
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
              {t.play.yourSide}
            </label>
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-[#0F1419] rounded-lg">
              {(['w', 'b'] as Color[]).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => startNewGame(c)}
                  className={`py-1.5 px-3 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                    playerColor === c
                      ? 'bg-white dark:bg-[#222C36] text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {c === 'w' ? t.common.white : t.common.black}
                </button>
              ))}
            </div>
          </div>

          {/* Difficulty selector */}
          <div>
            <div className="flex items-center justify-between text-xs mb-1.5">
              <label htmlFor="play-difficulty" className="font-medium text-slate-600 dark:text-slate-400">
                {t.play.difficulty}
              </label>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                {t.settings.skillLabel} {difficulty.skillLevel} · {t.engine.depth} {difficulty.depth}
              </span>
            </div>
            <select
              id="play-difficulty"
              value={difficultyId}
              onChange={(e) => setDifficultyId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg text-xs font-medium bg-slate-50 dark:bg-[#0F1419] border border-slate-200 dark:border-[#2B3642] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              {PLAY_DIFFICULTIES.map((d) => (
                <option key={d.id} value={d.id}>
                  {settings.language === 'ar' ? d.labelAr : d.label} ({t.settings.skillLabel} {d.skillLevel} · {t.engine.depth} {d.depth})
                </option>
              ))}
            </select>
          </div>

          {/* Time Control */}
          <div>
            <div className="flex items-center justify-between text-xs mb-1.5">
              <label htmlFor="play-time-control" className="inline-flex items-center gap-1 font-medium text-slate-600 dark:text-slate-400">
                <Clock className="w-3.5 h-3.5" />
                {t.play.timeControl}
              </label>
            </div>
            <select
              id="play-time-control"
              value={timeControlId}
              onChange={(e) => startNewGame(playerColor, e.target.value)}
              className="w-full px-3 py-2 rounded-lg text-xs font-medium bg-slate-50 dark:bg-[#0F1419] border border-slate-200 dark:border-[#2B3642] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              {TIME_CONTROLS.map((tc) => (
                <option key={tc.id} value={tc.id}>
                  {tc.id === 'untimed' ? t.play.untimed : tc.label}
                </option>
              ))}
            </select>
          </div>

          {/* Thinking time */}
          <div>
            <div className="flex items-center justify-between text-xs mb-1">
              <label htmlFor="play-think-time" className="font-medium text-slate-600 dark:text-slate-400">
                {t.play.thinkTime}
              </label>
              <span dir="ltr" className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                {thinkTimeSec}
                {t.play.seconds}
              </span>
            </div>
            <input
              id="play-think-time"
              type="range"
              min={0.5}
              max={5}
              step={0.5}
              value={thinkTimeSec}
              onChange={(e) => setThinkTimeSec(Number(e.target.value))}
              className="w-full accent-emerald-600"
            />
          </div>

          {/* Live Eval toggle */}
          <label className="flex items-center justify-between text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
            <span>{t.play.showEval}</span>
            <input
              type="checkbox"
              checked={showEvalBar}
              onChange={(e) => setShowEvalBar(e.target.checked)}
              className="accent-emerald-600 w-4 h-4 rounded"
            />
          </label>

          {/* Action buttons */}
          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              onClick={() => startNewGame()}
              className="col-span-2 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white transition-colors whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {moves.length > 0 ? t.play.restart : t.play.newGame}
            </button>
            <button
              type="button"
              onClick={() => setOrientation((o) => (o === 'w' ? 'b' : 'w'))}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-[#222C36] hover:bg-slate-200 dark:hover:bg-[#2B3744] text-slate-800 dark:text-slate-100 transition-colors whitespace-nowrap"
            >
              <FlipVertical className="w-3.5 h-3.5" />
              {t.common.flip}
            </button>
            <button
              type="button"
              onClick={handleUndo}
              disabled={moves.length === 0 || isOver}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-[#222C36] hover:bg-slate-200 dark:hover:bg-[#2B3744] disabled:opacity-40 text-slate-800 dark:text-slate-100 transition-colors whitespace-nowrap"
            >
              <Undo2 className="w-3.5 h-3.5" />
              {t.common.undo}
            </button>
            <button
              type="button"
              onClick={handleOfferDraw}
              disabled={moves.length === 0 || isOver}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-amber-500/12 hover:bg-amber-500/20 disabled:opacity-40 text-amber-700 dark:text-amber-300 transition-colors whitespace-nowrap"
            >
              <Handshake className="w-3.5 h-3.5" />
              {t.play.offerDraw}
            </button>
            <button
              type="button"
              onClick={handleResign}
              disabled={moves.length === 0 || isOver}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-red-600/12 hover:bg-red-600/20 disabled:opacity-40 text-red-700 dark:text-red-400 transition-colors whitespace-nowrap"
            >
              <Flag className="w-3.5 h-3.5" />
              {t.play.resign}
            </button>
          </div>
        </section>

        {/* Move List */}
        <MoveList
          moves={moves.map((m, idx) => ({ ply: idx + 1, san: m.san }))}
          currentPly={viewPly}
          onSelectPly={setViewPly}
          emptyText={t.play.startPrompt}
          navLabels={{
            first: t.analysis.stepStart,
            prev: t.analysis.stepPrev,
            next: t.analysis.stepNext,
            last: t.analysis.stepEnd,
          }}
        />

        {/* Quick analyze shortcut */}
        {moves.length > 0 && (
          <button
            type="button"
            onClick={() => onNavigateAnalysis(chessAtView.fen(), buildAuthoritativePgn())}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold border border-slate-200 dark:border-[#26303B] bg-white dark:bg-[#171E26] hover:bg-slate-50 dark:hover:bg-[#1F2933] text-slate-700 dark:text-slate-200 transition-colors"
          >
            <Microscope className="w-3.5 h-3.5" />
            {t.play.analyzeGame}
          </button>
        )}
      </div>

      {/* Authoritative Game Over Modal */}
      <GameOverModal
        open={gameModalOpen && isOver}
        onClose={() => setGameModalOpen(false)}
        t={t}
        result={effectiveResult === '*' ? '1/2-1/2' : effectiveResult}
        headlineOverride={exactOutcomeBanner}
        reasonText={effectiveReasonText}
        finalFen={termination?.finalFen ?? fen}
        orientation={orientation}
        boardTheme={settings.boardTheme}
        checkSquare={liveStatus.checkSquare}
        moves={moves}
        pgn={buildAuthoritativePgn(
          effectiveResult === '*' ? undefined : effectiveResult,
          termination?.pgnTermination
        )}
        savedGameId={savedGameId}
        onNewGame={() => startNewGame()}
        onReviewGame={() => {
          setGameModalOpen(false);
          onNavigateReview(
            buildAuthoritativePgn(
              effectiveResult === '*' ? undefined : effectiveResult,
              termination?.pgnTermination
            ),
            savedGameId ?? undefined
          );
        }}
        onAnalyzeGame={() => {
          setGameModalOpen(false);
          onNavigateAnalysis(
            termination?.finalFen ?? fen,
            buildAuthoritativePgn(
              effectiveResult === '*' ? undefined : effectiveResult,
              termination?.pgnTermination
            )
          );
        }}
      />
    </div>
  );
};
