import { Square } from '../types/chess';

export const DRAG_THRESHOLD_PX = 4;

export interface ActivePointerGesture {
  square: Square;
  pointerId: number;
  startX: number;
  startY: number;
  moved: boolean;
}

export type TapDecision =
  | { kind: 'ignore' }
  | { kind: 'select'; square: Square }
  | { kind: 'deselect' }
  | { kind: 'move'; from: Square; to: Square };

/**
 * Computes whether a pointer gesture has moved past the drag threshold.
 * Prevents short clicks/taps from entering drag mode or calling setPointerCapture,
 * which previously caused pointerDown + click to double-toggle selection and break
 * click-to-capture.
 */
export function hasExceededDragThreshold(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  thresholdPx: number = DRAG_THRESHOLD_PX
): boolean {
  return Math.hypot(currentX - startX, currentY - startY) > thresholdPx;
}

/**
 * Deterministic single-pass tap/click state transition for Chessboard selection and moves.
 */
export function resolveSquareTap(params: {
  selectedSquare: Square | null;
  tappedSquare: Square;
  interactive: boolean;
  canPickSquare: (sq: Square) => boolean;
  isLegalTarget: (from: Square, to: Square) => boolean;
}): TapDecision {
  const { selectedSquare, tappedSquare, interactive, canPickSquare, isLegalTarget } = params;
  if (!interactive) return { kind: 'ignore' };

  if (selectedSquare) {
    if (selectedSquare === tappedSquare) {
      return { kind: 'deselect' };
    }
    if (isLegalTarget(selectedSquare, tappedSquare)) {
      return { kind: 'move', from: selectedSquare, to: tappedSquare };
    }
    if (canPickSquare(tappedSquare)) {
      return { kind: 'select', square: tappedSquare };
    }
    return { kind: 'deselect' };
  }

  if (canPickSquare(tappedSquare)) {
    return { kind: 'select', square: tappedSquare };
  }

  return { kind: 'ignore' };
}

/**
 * Checks whether a trailing synthetic `click` event immediately following a completed
 * pointer drag/tap should be suppressed so it cannot double-toggle selection.
 */
export function shouldSuppressSyntheticClick(
  suppressUntilMs: number,
  nowMs: number
): boolean {
  return suppressUntilMs > 0 && nowMs <= suppressUntilMs;
}
