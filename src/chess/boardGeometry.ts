import { Color, Square } from '../types/chess';

export const BOARD_FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
export const BOARD_RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'] as const;

export interface BoardCellMeta {
  square: Square;
  file: (typeof BOARD_FILES)[number];
  rank: (typeof BOARD_RANKS)[number];
  fileIndex: number; // 0 = a .. 7 = h
  rankIndex: number; // 0 = rank 1 .. 7 = rank 8
  isLight: boolean;
  showFileLabel: boolean;
  showRankLabel: boolean;
}

/**
 * Standard chessboard square color rule (single source of truth).
 * - a1 (fileIndex 0, rankIndex 0) -> sum 0 (even) -> Dark (false)
 * - h1 (fileIndex 7, rankIndex 0) -> sum 7 (odd)  -> Light (true)
 * - a8 (fileIndex 0, rankIndex 7) -> sum 7 (odd)  -> Light (true)
 * - h8 (fileIndex 7, rankIndex 7) -> sum 14 (even) -> Dark (false)
 */
export function isLightSquare(square: Square): boolean {
  const fileIndex = square.charCodeAt(0) - 97;
  const rankIndex = parseInt(square[1], 10) - 1;
  if (fileIndex < 0 || fileIndex > 7 || rankIndex < 0 || rankIndex > 7) {
    throw new Error(`Invalid chessboard square: ${square}`);
  }
  return (fileIndex + rankIndex) % 2 === 1;
}

/**
 * Returns the 64 board squares in visual top-left to bottom-right grid order.
 * - White orientation: top row is rank 8 (a8..h8), bottom row is rank 1 (a1..h1).
 *   White pieces sit on ranks 1-2 (bottom), Black pieces on ranks 7-8 (top).
 * - Black orientation: top row is rank 1 (h1..a1), bottom row is rank 8 (h8..a8).
 *   Square colors remain strictly invariant regardless of orientation.
 */
export function getOrderedBoardCells(orientation: Color = 'w'): BoardCellMeta[] {
  const rows = orientation === 'w' ? BOARD_RANKS : [...BOARD_RANKS].reverse();
  const cols = orientation === 'w' ? BOARD_FILES : [...BOARD_FILES].reverse();
  const cells: BoardCellMeta[] = [];

  for (let rIdx = 0; rIdx < 8; rIdx++) {
    for (let cIdx = 0; cIdx < 8; cIdx++) {
      const file = cols[cIdx];
      const rank = rows[rIdx];
      const square = `${file}${rank}` as Square;
      const fileIndex = file.charCodeAt(0) - 97;
      const rankIndex = parseInt(rank, 10) - 1;

      cells.push({
        square,
        file,
        rank,
        fileIndex,
        rankIndex,
        isLight: isLightSquare(square),
        showFileLabel: rIdx === 7,
        showRankLabel: cIdx === 0,
      });
    }
  }

  return cells;
}

/**
 * Maps a square to 0-indexed visual grid coordinates (col, row) for SVG arrows.
 */
export function squareToGridCoords(
  square: Square,
  orientation: Color = 'w'
): { col: number; row: number } {
  const f = square.charCodeAt(0) - 97;
  const r = parseInt(square[1], 10);
  if (orientation === 'w') {
    return { col: f, row: 8 - r };
  }
  return { col: 7 - f, row: r - 1 };
}
