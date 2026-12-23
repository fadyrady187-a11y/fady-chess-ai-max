import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { BOARD_THEMES } from '../settings/defaults';
import {
  BOARD_FILES,
  getOrderedBoardCells,
  squareToGridCoords,
} from '../chess/boardGeometry';
import {
  ActivePointerGesture,
  hasExceededDragThreshold,
  resolveSquareTap,
  shouldSuppressSyntheticClick,
} from '../chess/boardInteraction';
import { needsPromotion } from '../chess/rules';
import { BoardArrow, BoardThemeId, Color, PieceType, Square } from '../types/chess';
import { ChessPiece } from './ChessPieces';

interface ChessboardProps {
  fen: string;
  orientation?: Color;
  theme?: BoardThemeId;
  showCoordinates?: boolean;
  showLegalMoves?: boolean;
  interactive?: boolean;
  allowedColor?: Color | 'both';
  lastMove?: { from: Square; to: Square } | null;
  checkSquare?: Square | null;
  arrows?: BoardArrow[];
  onMove?: (from: Square, to: Square, promotion?: PieceType) => boolean | void;
  promotionTitle?: string;
}

export const Chessboard: React.FC<ChessboardProps> = ({
  fen,
  orientation = 'w',
  theme = 'walnut',
  showCoordinates = true,
  showLegalMoves = true,
  interactive = true,
  allowedColor = 'both',
  lastMove = null,
  checkSquare = null,
  arrows = [],
  onMove,
  promotionTitle = 'Promote pawn to',
}) => {
  const boardRef = useRef<HTMLDivElement | null>(null);
  const pointerGestureRef = useRef<ActivePointerGesture | null>(null);
  const capturedButtonRef = useRef<HTMLElement | null>(null);
  const suppressClickUntilRef = useRef<number>(0);
  const palette = BOARD_THEMES[theme];

  const [selectedSquare, setSelectedSquare] = useState<Square | null>(null);
  const [dragging, setDragging] = useState<{
    from: Square;
    piece: { color: Color; type: PieceType };
    x: number;
    y: number;
    size: number;
  } | null>(null);
  const [pendingPromotion, setPendingPromotion] = useState<{
    from: Square;
    to: Square;
    color: Color;
  } | null>(null);

  // Clear stale selection, drag, gesture, or pending promotion whenever authoritative FEN updates
  useEffect(() => {
    setSelectedSquare(null);
    setDragging(null);
    setPendingPromotion(null);
    pointerGestureRef.current = null;
    capturedButtonRef.current = null;
  }, [fen]);

  const chess = useMemo(() => {
    try {
      return new Chess(fen);
    } catch {
      return new Chess();
    }
  }, [fen]);

  const legalTargets = useMemo(() => {
    if (!selectedSquare || !interactive) return new Map<Square, boolean>();
    const map = new Map<Square, boolean>();
    const moves = chess.moves({ square: selectedSquare, verbose: true });
    for (const m of moves) {
      // chess.js populates m.captured for normal captures, en passant, and promotion captures
      map.set(m.to as Square, Boolean(m.captured));
    }
    return map;
  }, [chess, selectedSquare, interactive]);

  const canPickSquare = (sq: Square): boolean => {
    if (!interactive || !onMove) return false;
    const piece = chess.get(sq);
    if (!piece) return false;
    if (piece.color !== chess.turn()) return false;
    if (allowedColor !== 'both' && piece.color !== allowedColor) return false;
    return true;
  };

  const isLegalMoveBetween = (from: Square, to: Square): boolean => {
    if (from === to) return false;
    const moves = chess.moves({ square: from, verbose: true });
    return moves.some((m) => m.to === to);
  };

  const tryMove = (from: Square, to: Square) => {
    if (!onMove || from === to) {
      setSelectedSquare(null);
      return;
    }
    if (needsPromotion(chess, from, to)) {
      const piece = chess.get(from);
      if (piece) {
        setPendingPromotion({ from, to, color: piece.color });
      }
      setSelectedSquare(null);
      return;
    }
    if (isLegalMoveBetween(from, to)) {
      onMove(from, to);
      setSelectedSquare(null);
    } else if (canPickSquare(to)) {
      setSelectedSquare(to);
    } else {
      setSelectedSquare(null);
    }
  };

  const handleTapSquare = (sq: Square) => {
    const decision = resolveSquareTap({
      selectedSquare,
      tappedSquare: sq,
      interactive: interactive && Boolean(onMove),
      canPickSquare,
      isLegalTarget: isLegalMoveBetween,
    });
    switch (decision.kind) {
      case 'select':
        setSelectedSquare(decision.square);
        return;
      case 'deselect':
        setSelectedSquare(null);
        return;
      case 'move':
        tryMove(decision.from, decision.to);
        return;
      case 'ignore':
      default:
        return;
    }
  };

  const releaseCapturedPointer = (pointerId: number) => {
    const btn = capturedButtonRef.current;
    capturedButtonRef.current = null;
    if (btn && btn.hasPointerCapture?.(pointerId)) {
      try {
        btn.releasePointerCapture(pointerId);
      } catch {
        // Ignore if already released
      }
    }
  };

  const getSquareFromPoint = (clientX: number, clientY: number): Square | null => {
    const rect = boardRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) return null;
    const col = Math.floor((x / rect.width) * 8);
    const row = Math.floor((y / rect.height) * 8);
    const fileIdx = orientation === 'w' ? col : 7 - col;
    const rankNum = orientation === 'w' ? 8 - row : row + 1;
    if (fileIdx < 0 || fileIdx > 7 || rankNum < 1 || rankNum > 8) return null;
    return `${BOARD_FILES[fileIdx]}${rankNum}` as Square;
  };

  const handleSquareClick = (sq: Square) => {
    // Suppress only the trailing synthetic click emitted right after a completed drag/tap pointerup
    if (shouldSuppressSyntheticClick(suppressClickUntilRef.current, Date.now())) {
      suppressClickUntilRef.current = 0;
      return;
    }
    if (dragging) return;
    handleTapSquare(sq);
  };

  const handlePointerDown = (e: React.PointerEvent, sq: Square) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (!interactive || !onMove) return;

    // Do NOT mutate React `selectedSquare` or call `setPointerCapture` here:
    // doing so previously caused a normal click to select on pointerdown and
    // immediately deselect on the synthetic click event, breaking click-to-capture.
    pointerGestureRef.current = {
      square: sq,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const gesture = pointerGestureRef.current;
    if (!gesture || gesture.pointerId !== e.pointerId) return;

    const rect = boardRef.current?.getBoundingClientRect();
    if (!rect) return;

    if (!gesture.moved) {
      if (!hasExceededDragThreshold(gesture.startX, gesture.startY, e.clientX, e.clientY)) {
        return;
      }
      // Only initiate drag & pointer capture if the source square holds a movable piece
      if (!canPickSquare(gesture.square)) {
        return;
      }
      const piece = chess.get(gesture.square);
      if (!piece) return;

      gesture.moved = true;
      setSelectedSquare(gesture.square);

      const sourceBtn = boardRef.current?.querySelector(
        `[data-square="${gesture.square}"]`
      ) as HTMLElement | null;
      if (sourceBtn?.setPointerCapture) {
        try {
          sourceBtn.setPointerCapture(e.pointerId);
          capturedButtonRef.current = sourceBtn;
        } catch {
          // Safe fallback if pointer capture is unsupported
        }
      }

      setDragging({
        from: gesture.square,
        piece: { color: piece.color, type: piece.type },
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        size: rect.width / 8,
      });
      return;
    }

    setDragging((prev) =>
      prev
        ? {
            ...prev,
            x: e.clientX - rect.left,
            y: e.clientY - rect.top,
          }
        : null
    );
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    const gesture = pointerGestureRef.current;
    if (!gesture || gesture.pointerId !== e.pointerId) return;
    pointerGestureRef.current = null;
    releaseCapturedPointer(e.pointerId);

    const targetSq = getSquareFromPoint(e.clientX, e.clientY);

    if (gesture.moved) {
      setDragging(null);
      suppressClickUntilRef.current = Date.now() + 250;
      if (targetSq && targetSq !== gesture.square) {
        tryMove(gesture.square, targetSq);
      }
      return;
    }

    // Clean click/tap: handle deterministically once right here and suppress trailing click
    suppressClickUntilRef.current = Date.now() + 250;
    handleTapSquare(gesture.square);
  };

  const handlePointerCancel = (e: React.PointerEvent) => {
    const gesture = pointerGestureRef.current;
    if (gesture && gesture.pointerId === e.pointerId) {
      pointerGestureRef.current = null;
      releaseCapturedPointer(e.pointerId);
    }
    setDragging(null);
  };

  const boardCells = useMemo(
    () => getOrderedBoardCells(orientation),
    [orientation]
  );

  return (
    <div dir="ltr" className="relative select-none w-full max-w-[600px] mx-auto">
      <div
        ref={boardRef}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        className="relative grid grid-cols-8 grid-rows-8 aspect-square w-full overflow-hidden rounded-lg border border-slate-300 dark:border-[#2B3642] shadow-sm touch-none"
        role="grid"
        aria-label="Chessboard"
      >
        {boardCells.map(({ square: sq, isLight, showFileLabel: showFile, showRankLabel: showRank, file, rank }) => {
          const piece = chess.get(sq);
          const isLastMove = lastMove && (lastMove.from === sq || lastMove.to === sq);
          const isSelected = selectedSquare === sq;
          const isCheck = checkSquare === sq;
          const isTarget = showLegalMoves && legalTargets.has(sq);
          const isCaptureTarget = isTarget && legalTargets.get(sq);
          const isDraggedFrom = dragging?.from === sq;

          return (
            <button
              key={sq}
              type="button"
              role="gridcell"
              data-square={sq}
              data-color={isLight ? 'light' : 'dark'}
              aria-label={`${sq}${piece ? ` ${piece.color === 'w' ? 'White' : 'Black'} ${piece.type}` : ''}`}
              onClick={() => handleSquareClick(sq)}
              onPointerDown={(e) => handlePointerDown(e, sq)}
              className="relative flex items-center justify-center w-full h-full min-w-0 min-h-0 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-emerald-500 p-0 border-0"
              style={{
                backgroundColor: isLight ? palette.light : palette.dark,
              }}
            >
              {/* Last move highlight */}
              {isLastMove && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0"
                  style={{ backgroundColor: palette.highlight }}
                />
              )}

              {/* Selected square highlight */}
              {isSelected && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 bg-emerald-500/35 ring-2 ring-inset ring-emerald-500/80"
                />
              )}

              {/* Check highlight */}
              {isCheck && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0"
                  style={{
                    background:
                      'radial-gradient(circle, rgba(239,68,68,0.88) 0%, rgba(220,38,38,0.48) 55%, rgba(220,38,38,0) 100%)',
                  }}
                />
              )}

              {/* Piece */}
              {piece && (
                <span
                  className={`relative z-10 w-[86%] h-[86%] flex items-center justify-center pointer-events-none transition-opacity duration-100 ${
                    isDraggedFrom ? 'opacity-25' : 'opacity-100'
                  }`}
                >
                  <ChessPiece color={piece.color} type={piece.type} />
                </span>
              )}

              {/* Legal move hints */}
              {isTarget && !isCaptureTarget && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute z-20 w-[28%] h-[28%] rounded-full bg-black/22"
                />
              )}
              {isCaptureTarget && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute z-20 w-[86%] h-[86%] rounded-full border-[5px] border-black/24"
                />
              )}

              {/* Coordinates */}
              {showCoordinates && showRank && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-[3px] left-[4px] text-[10px] sm:text-[11px] font-mono font-semibold leading-none"
                  style={{ color: isLight ? palette.coordLight : palette.coordDark }}
                >
                  {rank}
                </span>
              )}
              {showCoordinates && showFile && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute bottom-[2px] right-[4px] text-[10px] sm:text-[11px] font-mono font-semibold leading-none"
                  style={{ color: isLight ? palette.coordLight : palette.coordDark }}
                >
                  {file}
                </span>
              )}
            </button>
          );
        })}

        {/* SVG overlay for engine best-move / candidate arrows */}
        {arrows.length > 0 && (
          <svg
            viewBox="0 0 800 800"
            className="pointer-events-none absolute inset-0 z-20 w-full h-full"
            aria-hidden="true"
          >
            <defs>
              {arrows.map((arrow, idx) => (
                <marker
                  key={`m-${idx}`}
                  id={`arrow-head-${idx}`}
                  markerWidth="4"
                  markerHeight="4"
                  refX="2.2"
                  refY="2"
                  orient="auto"
                >
                  <polygon points="0,0.4 3.6,2 0,3.6" fill={arrow.color} />
                </marker>
              ))}
            </defs>
            {arrows.map((arrow, idx) => {
              const s = squareToGridCoords(arrow.from, orientation);
              const t = squareToGridCoords(arrow.to, orientation);
              const x1 = s.col * 100 + 50;
              const y1 = s.row * 100 + 50;
              const x2 = t.col * 100 + 50;
              const y2 = t.row * 100 + 50;
              const dx = x2 - x1;
              const dy = y2 - y1;
              const len = Math.hypot(dx, dy) || 1;
              const ux = dx / len;
              const uy = dy / len;
              const sx = x1 + ux * 16;
              const sy = y1 + uy * 16;
              const ex = x2 - ux * 24;
              const ey = y2 - uy * 24;
              return (
                <line
                  key={`a-${idx}`}
                  x1={sx}
                  y1={sy}
                  x2={ex}
                  y2={ey}
                  stroke={arrow.color}
                  strokeWidth={arrow.strokeWidth ?? (idx === 0 ? 15 : 10)}
                  strokeLinecap="round"
                  strokeDasharray={arrow.style === 'dashed' ? '26 18' : undefined}
                  opacity={arrow.opacity ?? (idx === 0 ? 0.85 : 0.48)}
                  markerEnd={`url(#arrow-head-${idx})`}
                />
              );
            })}
          </svg>
        )}

        {/* Dragging piece ghost */}
        {dragging && (
          <div
            className="pointer-events-none absolute z-30"
            style={{
              width: dragging.size * 1.05,
              height: dragging.size * 1.05,
              left: 0,
              top: 0,
              transform: `translate3d(${dragging.x - dragging.size * 0.525}px, ${dragging.y - dragging.size * 0.65}px, 0)`,
            }}
          >
            <ChessPiece color={dragging.piece.color} type={dragging.piece.type} />
          </div>
        )}
      </div>

      {/* Promotion picker overlay */}
      {pendingPromotion && onMove && (
        <div
          className="absolute inset-0 z-40 flex items-center justify-center bg-black/55 backdrop-blur-[2px] rounded-lg"
          role="dialog"
          aria-modal="true"
          aria-label={promotionTitle}
        >
          <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#2B3642] rounded-xl p-4 shadow-xl">
            <p className="text-sm font-medium text-center text-slate-900 dark:text-slate-100 mb-3">
              {promotionTitle}
            </p>
            <div className="flex items-center gap-2">
              {(['q', 'r', 'b', 'n'] as PieceType[]).map((pt) => (
                <button
                  key={pt}
                  type="button"
                  onClick={() => {
                    onMove(pendingPromotion.from, pendingPromotion.to, pt);
                    setPendingPromotion(null);
                  }}
                  className="w-14 h-14 p-2 rounded-lg bg-slate-100 dark:bg-[#222C36] hover:bg-emerald-500/20 border border-slate-200 dark:border-[#2E3A47] transition-colors flex items-center justify-center"
                  aria-label={`Promote to ${pt}`}
                >
                  <ChessPiece color={pendingPromotion.color} type={pt} />
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setPendingPromotion(null)}
              className="mt-3 w-full py-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
