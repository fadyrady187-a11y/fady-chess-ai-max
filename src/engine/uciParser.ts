import { Color, EngineScore } from '../types/chess';
import { normalizeScore } from '../analysis/classifier';

export type ParsedUciMessage =
  | { kind: 'id'; field: 'name' | 'author'; value: string }
  | { kind: 'uciok' }
  | { kind: 'readyok' }
  | {
      kind: 'info';
      depth?: number;
      seldepth?: number;
      multipv: number;
      score?: EngineScore;
      nodes?: number;
      nps?: number;
      timeMs?: number;
      pv?: string[];
      isBound?: boolean;
    }
  | { kind: 'bestmove'; move: string | null; ponder: string | null }
  | { kind: 'unknown'; raw: string };

/**
 * Pure parser for Stockfish / UCI protocol output lines.
 * Correctly distinguishes intermediate `info` updates from final `bestmove`.
 */
export function parseUciLine(rawLine: string, sideToMove: Color = 'w'): ParsedUciMessage {
  const line = rawLine.trim();
  if (!line) return { kind: 'unknown', raw: line };

  if (line === 'uciok') {
    return { kind: 'uciok' };
  }
  if (line === 'readyok') {
    return { kind: 'readyok' };
  }
  if (line.startsWith('id name ')) {
    return { kind: 'id', field: 'name', value: line.slice(8).trim() };
  }
  if (line.startsWith('id author ')) {
    return { kind: 'id', field: 'author', value: line.slice(10).trim() };
  }

  if (line.startsWith('bestmove ')) {
    const tokens = line.split(/\s+/);
    const rawMove = tokens[1];
    const move = !rawMove || rawMove === '(none)' || rawMove === '0000' ? null : rawMove;
    const ponderIdx = tokens.indexOf('ponder');
    const rawPonder = ponderIdx !== -1 ? tokens[ponderIdx + 1] : undefined;
    const ponder = !rawPonder || rawPonder === '(none)' || rawPonder === '0000' ? null : rawPonder;
    return { kind: 'bestmove', move, ponder };
  }

  if (line.startsWith('info ')) {
    const tokens = line.split(/\s+/);
    let depth: number | undefined;
    let seldepth: number | undefined;
    let multipv = 1;
    let score: EngineScore | undefined;
    let nodes: number | undefined;
    let nps: number | undefined;
    let timeMs: number | undefined;
    let pv: string[] | undefined;
    let isBound = false;

    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok === 'depth' && i + 1 < tokens.length) {
        const val = parseInt(tokens[++i], 10);
        if (!Number.isNaN(val)) depth = val;
      } else if (tok === 'seldepth' && i + 1 < tokens.length) {
        const val = parseInt(tokens[++i], 10);
        if (!Number.isNaN(val)) seldepth = val;
      } else if (tok === 'multipv' && i + 1 < tokens.length) {
        const val = parseInt(tokens[++i], 10);
        if (!Number.isNaN(val) && val >= 1) multipv = val;
      } else if (tok === 'nodes' && i + 1 < tokens.length) {
        const val = parseInt(tokens[++i], 10);
        if (!Number.isNaN(val)) nodes = val;
      } else if (tok === 'nps' && i + 1 < tokens.length) {
        const val = parseInt(tokens[++i], 10);
        if (!Number.isNaN(val)) nps = val;
      } else if (tok === 'time' && i + 1 < tokens.length) {
        const val = parseInt(tokens[++i], 10);
        if (!Number.isNaN(val)) timeMs = val;
      } else if (tok === 'score' && i + 2 < tokens.length) {
        const scoreType = tokens[++i];
        const scoreVal = parseInt(tokens[++i], 10);
        if ((scoreType === 'cp' || scoreType === 'mate') && !Number.isNaN(scoreVal)) {
          score = normalizeScore(scoreType, scoreVal, sideToMove);
        }
        // Check for upperbound / lowerbound flag right after score
        if (tokens[i + 1] === 'upperbound' || tokens[i + 1] === 'lowerbound') {
          isBound = true;
          i++;
        }
      } else if (tok === 'pv') {
        pv = tokens.slice(i + 1).filter((t) => /^[a-h][1-8][a-h][1-8][qrbn]?$/i.test(t));
        break;
      }
    }

    return {
      kind: 'info',
      depth,
      seldepth,
      multipv,
      score,
      nodes,
      nps,
      timeMs,
      pv,
      isBound,
    };
  }

  return { kind: 'unknown', raw: line };
}
