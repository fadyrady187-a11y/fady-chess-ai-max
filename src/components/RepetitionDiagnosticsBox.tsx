import React from 'react';
import { RepetitionDiagnostics } from '../chess/rules';

interface RepetitionDiagnosticsBoxProps {
  diagnostics: RepetitionDiagnostics;
  title?: string;
}

/**
 * Temporary diagnostic readout displaying authoritative repetition tracking
 * fields for verifying threefold/fivefold draw detection across modes.
 */
export const RepetitionDiagnosticsBox: React.FC<RepetitionDiagnosticsBoxProps> = ({
  diagnostics,
  title = 'Repetition Diagnostics',
}) => {
  return (
    <details
      open
      data-testid="repetition-diagnostics"
      className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-lg px-3 py-2 text-[11px] text-slate-600 dark:text-slate-300"
    >
      <summary className="cursor-pointer select-none font-semibold text-slate-800 dark:text-slate-100">
        {title}
      </summary>
      <dl dir="ltr" className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 font-mono text-[10px]">
        <div className="sm:col-span-2 min-w-0">
          <dt className="inline text-slate-400">FEN: </dt>
          <dd className="inline text-slate-800 dark:text-slate-200 break-all">{diagnostics.fen}</dd>
        </div>
        <div className="sm:col-span-2 min-w-0">
          <dt className="inline text-slate-400">Key: </dt>
          <dd className="inline text-emerald-700 dark:text-emerald-400 break-all">
            {diagnostics.positionKey}
          </dd>
        </div>
        <div>
          <dt className="inline text-slate-400">Occurrences: </dt>
          <dd className="inline font-bold text-slate-900 dark:text-white">
            {diagnostics.occurrences}
          </dd>
        </div>
        <div>
          <dt className="inline text-slate-400">Halfmove clock: </dt>
          <dd className="inline font-bold text-slate-900 dark:text-white">
            {diagnostics.halfMoveClock}
          </dd>
        </div>
        <div>
          <dt className="inline text-slate-400">Threefold claimable: </dt>
          <dd
            className={`inline font-bold ${
              diagnostics.threefoldClaimable
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-slate-700 dark:text-slate-300'
            }`}
          >
            {diagnostics.threefoldClaimable ? 'Yes' : 'No'}
          </dd>
        </div>
        <div>
          <dt className="inline text-slate-400">Fivefold automatic: </dt>
          <dd
            className={`inline font-bold ${
              diagnostics.fivefoldAutomatic
                ? 'text-red-600 dark:text-red-400'
                : 'text-slate-700 dark:text-slate-300'
            }`}
          >
            {diagnostics.fivefoldAutomatic ? 'Yes' : 'No'}
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="inline text-slate-400">Result / Reason: </dt>
          <dd className="inline font-bold text-slate-900 dark:text-white">
            {diagnostics.result} · {diagnostics.reasonKey}
          </dd>
        </div>
      </dl>
    </details>
  );
};
