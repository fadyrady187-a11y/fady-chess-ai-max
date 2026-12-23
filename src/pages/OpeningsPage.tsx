import React, { useMemo, useState } from 'react';
import { Chess, Move } from 'chess.js';
import { FileUp, Microscope, RotateCcw, Search } from 'lucide-react';
import { buildPgn, importPgn, STARTING_FEN } from '../chess/rules';
import { Chessboard } from '../components/Chessboard';
import { Modal } from '../components/Modal';
import { MoveList } from '../components/MoveList';
import { localizeValidationError } from '../localization/errorLocalizer';
import { Translations } from '../localization/translations';
import { identifyOpening, OPENING_BOOK } from '../openings/openingBook';
import { AppSettings, OpeningEntry, OpeningFamily, PieceType, Square } from '../types/chess';

interface OpeningsPageProps {
  settings: AppSettings;
  t: Translations;
  onNavigateAnalysis: (fen: string, pgn?: string) => void;
}

const FAMILIES: Array<OpeningFamily | 'all'> = [
  'all',
  'Open Games',
  'Semi-Open Games',
  'Closed Games',
  'Indian Defenses',
  'Flank Openings',
];

export const OpeningsPage: React.FC<OpeningsPageProps> = ({
  settings,
  t,
  onNavigateAnalysis,
}) => {
  const [search, setSearch] = useState('');
  const [family, setFamily] = useState<OpeningFamily | 'all'>('all');
  const [moves, setMoves] = useState<Move[]>([]);
  const [currentPly, setCurrentPly] = useState(0);
  const [selectedOpening, setSelectedOpening] = useState<OpeningEntry | null>(OPENING_BOOK[0]);

  const [pgnOpen, setPgnOpen] = useState(false);
  const [pgnInput, setPgnInput] = useState('');
  const [pgnError, setPgnError] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return OPENING_BOOK.filter((op) => {
      if (family !== 'all' && op.family !== family) return false;
      if (!q) return true;
      return (
        op.eco.toLowerCase().includes(q) ||
        op.name.toLowerCase().includes(q) ||
        op.nameAr.includes(q)
      );
    });
  }, [search, family]);

  const chessAtPly = useMemo(() => {
    const c = new Chess(STARTING_FEN);
    for (let i = 0; i < Math.min(currentPly, moves.length); i++) {
      c.move(moves[i].san);
    }
    return c;
  }, [moves, currentPly]);

  const matched = useMemo(
    () => identifyOpening(moves.slice(0, currentPly).map((m) => m.san)),
    [moves, currentPly]
  );

  const loadOpening = (op: OpeningEntry) => {
    const c = new Chess(STARTING_FEN);
    for (const san of op.moves) {
      c.move(san);
    }
    const hist = c.history({ verbose: true });
    setSelectedOpening(op);
    setMoves(hist);
    setCurrentPly(hist.length);
  };

  const handleBoardMove = (from: Square, to: Square, promotion?: PieceType) => {
    const c = new Chess(STARTING_FEN);
    for (const m of moves.slice(0, currentPly)) c.move(m.san);
    try {
      const mv = c.move({ from, to, promotion });
      if (!mv) return false;
      const hist = c.history({ verbose: true });
      setMoves(hist);
      setCurrentPly(hist.length);
      return true;
    } catch {
      return false;
    }
  };

  const handleImportOpeningPgn = () => {
    const parsed = importPgn(pgnInput);
    if (!parsed.valid) {
      setPgnError(localizeValidationError(parsed.error, settings.language) || t.analysis.invalidPgn);
      return;
    }
    setPgnError(null);
    setMoves(parsed.moves);
    setCurrentPly(parsed.moves.length);
    setSelectedOpening(identifyOpening(parsed.moves.map((m) => m.san)));
    setPgnOpen(false);
  };

  const lastMove =
    currentPly > 0 && moves[currentPly - 1]
      ? { from: moves[currentPly - 1].from as Square, to: moves[currentPly - 1].to as Square }
      : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-2xl">
          <h1 className="font-display text-xl font-bold text-slate-900 dark:text-slate-100">
            {t.openings.title}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
            {t.openings.disclaimer}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setPgnInput('');
              setPgnError(null);
              setPgnOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border border-slate-200 dark:border-[#26303B] bg-white dark:bg-[#171E26] hover:bg-slate-50 dark:hover:bg-[#1F2933] text-slate-800 dark:text-slate-100"
          >
            <FileUp className="w-3.5 h-3.5" />
            {t.openings.importPgn}
          </button>
          <button
            type="button"
            onClick={() =>
              onNavigateAnalysis(
                chessAtPly.fen(),
                buildPgn(moves.slice(0, currentPly))
              )
            }
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            <Microscope className="w-3.5 h-3.5" />
            {t.openings.openInAnalysis}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,520px)_1fr] gap-6 items-start">
        {/* Left: Interactive Board + Recognized Opening */}
        <div className="space-y-3 w-full max-w-[520px] mx-auto">
          <Chessboard
            fen={chessAtPly.fen()}
            theme={settings.boardTheme}
            showCoordinates={settings.showCoordinates}
            showLegalMoves={settings.showLegalMoves}
            interactive
            allowedColor="both"
            lastMove={lastMove}
            onMove={handleBoardMove}
          />

          <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-3.5 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {matched ? t.openings.matchedOpening : t.openings.customPosition}
              </p>
              <p className="text-sm font-semibold text-slate-900 dark:text-white mt-0.5">
                {matched ? (
                  <>
                    <span dir="ltr" className="font-mono text-emerald-600 dark:text-emerald-400 me-2">
                      {matched.eco}
                    </span>
                    {settings.language === 'ar' ? matched.nameAr : matched.name}
                  </>
                ) : selectedOpening && currentPly === 0 ? (
                  t.analysis.resetBoard
                ) : (
                  '—'
                )}
              </p>
              {matched && (
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                  {settings.language === 'ar' ? matched.descriptionAr : matched.description}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setMoves([]);
                setCurrentPly(0);
              }}
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-[#222C36] shrink-0"
              title={t.analysis.resetBoard}
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>

          <MoveList
            moves={moves.map((m, i) => ({ ply: i + 1, san: m.san }))}
            currentPly={currentPly}
            onSelectPly={setCurrentPly}
            emptyText={t.analysis.emptyMoves}
            maxHeightClass="max-h-40"
            navLabels={{
              first: t.analysis.stepStart,
              prev: t.analysis.stepPrev,
              next: t.analysis.stepNext,
              last: t.analysis.stepEnd,
            }}
          />
        </div>

        {/* Right: Search & Filterable Opening Repertoire */}
        <div className="space-y-4 min-w-0">
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t.openings.searchPlaceholder}
                className="w-full ps-9 pe-3 py-2 rounded-lg text-xs bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            <select
              value={family}
              onChange={(e) => setFamily(e.target.value as OpeningFamily | 'all')}
              className="px-3 py-2 rounded-lg text-xs font-medium bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] text-slate-900 dark:text-slate-100"
            >
              {FAMILIES.map((f) => (
                <option key={f} value={f}>
                  {f === 'all' ? t.openings.allFamilies : t.openings.families[f]}
                </option>
              ))}
            </select>
          </div>

          <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl divide-y divide-slate-100 dark:divide-[#202A34] max-h-[560px] overflow-y-auto thin-scroll">
            {filtered.map((op) => {
              const isSelected = selectedOpening?.id === op.id;
              return (
                <button
                  key={op.id}
                  type="button"
                  onClick={() => loadOpening(op)}
                  className={`w-full text-start px-4 py-3.5 transition-colors flex items-start justify-between gap-4 ${
                    isSelected
                      ? 'bg-emerald-500/8 dark:bg-emerald-500/12'
                      : 'hover:bg-slate-50 dark:hover:bg-[#1C252F]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-xs">
                      <span dir="ltr" className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                        {op.eco}
                      </span>
                      <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                      <span className="text-slate-500 dark:text-slate-400">
                        {t.openings.families[op.family]}
                      </span>
                    </div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                      {settings.language === 'ar' ? op.nameAr : op.name}
                    </h3>
                    <p dir="ltr" className="font-mono text-[11px] text-slate-500 dark:text-slate-400 mt-1 truncate">
                      {op.moves.join(' ')}
                    </p>
                  </div>
                  <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400 shrink-0 self-center">
                    {t.openings.loadOnBoard}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Import Opening PGN Modal */}
      <Modal
        open={pgnOpen}
        title={t.openings.importPgn}
        onClose={() => setPgnOpen(false)}
        closeLabel={t.common.close}
      >
        <div className="space-y-3">
          <textarea
            dir="ltr"
            rows={6}
            value={pgnInput}
            onChange={(e) => {
              setPgnInput(e.target.value);
              setPgnError(null);
            }}
            placeholder={t.analysis.pgnPlaceholder}
            className="w-full px-3 py-2 rounded-lg font-mono text-xs bg-slate-50 dark:bg-[#0F1419] border border-slate-200 dark:border-[#2B3642] text-slate-900 dark:text-slate-100"
          />
          {pgnError && <p className="text-xs text-red-600 dark:text-red-400">{pgnError}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPgnOpen(false)}
              className="px-4 py-2 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300"
            >
              {t.common.cancel}
            </button>
            <button
              type="button"
              onClick={handleImportOpeningPgn}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white"
            >
              {t.common.load}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
