import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  RefreshCw,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { Translations } from '../localization/translations';
import { RestoreResult } from '../storage/backup';
import {
  BackupPayload,
  BackupValidationResult,
  DbIntegrityReport,
  Language,
} from '../types/chess';
import { Modal } from './Modal';

interface BackupRestorePanelProps {
  t: Translations;
  language: Language;
  gamesCount: number;
  analysesCount: number;
  puzzlesCount: number;
  onExportBackup: () => Promise<boolean>;
  onPreviewBackup: (rawText: string) => BackupValidationResult;
  onApplyBackup: (payload: BackupPayload, mode: 'merge' | 'replace') => Promise<RestoreResult>;
  onCheckIntegrity?: () => Promise<DbIntegrityReport>;
  onRepairDuplicates?: () => Promise<number>;
  onAfterSettingsRestore?: (settings: NonNullable<BackupPayload['settings']>) => void;
}

export const BackupRestorePanel: React.FC<BackupRestorePanelProps> = ({
  t,
  language,
  gamesCount,
  analysesCount,
  puzzlesCount,
  onExportBackup,
  onPreviewBackup,
  onApplyBackup,
  onCheckIntegrity,
  onRepairDuplicates,
  onAfterSettingsRestore,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [preview, setPreview] = useState<BackupValidationResult | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [integrityReport, setIntegrityReport] = useState<DbIntegrityReport | null>(null);

  const locale = language === 'ar' ? 'ar' : 'en';

  const handleExport = async () => {
    setBusy(true);
    setNotice(null);
    const ok = await onExportBackup();
    setBusy(false);
    setNotice(
      ok
        ? { type: 'ok', text: t.library.backupExported }
        : { type: 'err', text: t.errors.storageError }
    );
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setNotice(null);
    try {
      const text = await file.text();
      const result = onPreviewBackup(text);
      setPreview(result);
      setModalOpen(true);
    } catch {
      setNotice({ type: 'err', text: t.library.invalidBackup });
    }
  };

  const handleConfirmRestore = async (mode: 'merge' | 'replace') => {
    if (!preview?.valid || !preview.payload) return;
    setBusy(true);
    try {
      const res = await onApplyBackup(preview.payload, mode);
      if (mode === 'replace' && preview.payload.settings && onAfterSettingsRestore) {
        onAfterSettingsRestore(preview.payload.settings);
      } else if (mode === 'merge' && preview.payload.settings && onAfterSettingsRestore) {
        // Keep existing settings on merge unless user explicitly replaced
      }
      setModalOpen(false);
      setPreview(null);
      setNotice({
        type: 'ok',
        text: `${t.library.restoreComplete} (+${res.gamesAdded} ${t.library.gamesAdded}, ${res.gamesUpdated} ${t.library.gamesUpdated}, ${res.gamesSkipped} ${t.library.gamesSkipped})`,
      });
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : t.library.invalidBackup,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleIntegrityCheck = async () => {
    if (!onCheckIntegrity) return;
    setBusy(true);
    setNotice(null);
    try {
      const report = await onCheckIntegrity();
      setIntegrityReport(report);
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : t.errors.storageError,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRepairDuplicates = async () => {
    if (!onRepairDuplicates) return;
    setBusy(true);
    try {
      const removed = await onRepairDuplicates();
      setNotice({
        type: 'ok',
        text: `${t.library.duplicatesRemoved}: ${removed}`,
      });
      if (onCheckIntegrity) {
        setIntegrityReport(await onCheckIntegrity());
      }
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : t.errors.storageError,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              {t.library.backupTitle}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {t.library.backupSubtitle}
            </p>
          </div>
          <div className="flex flex-wrap gap-3 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
            <span>{t.library.tabGames}: {gamesCount}</span>
            <span>·</span>
            <span>{t.library.tabAnalyses}: {analysesCount}</span>
            <span>·</span>
            <span>{t.library.tabTraining}: {puzzlesCount}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={busy}
            data-testid="backup-export-btn"
            onClick={handleExport}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            {t.library.exportBackup}
          </button>

          <button
            type="button"
            disabled={busy}
            data-testid="backup-import-btn"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold border border-slate-300 dark:border-[#33404D] bg-white dark:bg-[#1E2731] hover:bg-slate-50 dark:hover:bg-[#25303C] disabled:opacity-50 text-slate-800 dark:text-slate-100 transition-colors"
          >
            <Upload className="w-3.5 h-3.5" />
            {t.library.importBackup}
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={handleFileSelected}
          />

          {onCheckIntegrity && (
            <button
              type="button"
              disabled={busy}
              onClick={handleIntegrityCheck}
              className="inline-flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#222C36] transition-colors"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              {t.library.integrityCheck}
            </button>
          )}
        </div>

        {notice && (
          <div
            className={`flex items-start gap-2 p-3 rounded-lg text-xs border ${
              notice.type === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                : 'bg-red-500/10 border-red-500/25 text-red-700 dark:text-red-300'
            }`}
          >
            {notice.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{notice.text}</span>
          </div>
        )}

        {integrityReport && (
          <div className="rounded-lg border border-slate-200 dark:border-[#2A3541] bg-slate-50 dark:bg-[#12181F] p-3 text-xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={`font-semibold ${integrityReport.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                {integrityReport.ok ? t.library.integrityHealthy : t.library.integrityIssues}
                {' · '}
                <span dir="ltr" className="font-mono">v{integrityReport.dbVersion}</span>
              </span>
              {integrityReport.duplicateGroupsCount > 0 && onRepairDuplicates && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleRepairDuplicates}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 font-semibold"
                >
                  <RefreshCw className="w-3 h-3" />
                  {t.library.repairDuplicates} ({integrityReport.duplicateGroupsCount})
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
              <span>{t.library.tabGames}: {integrityReport.gamesCount}</span>
              <span>{t.library.tabAnalyses}: {integrityReport.analysesCount}</span>
              <span>{t.library.duplicatesLabel}: {integrityReport.duplicateGroupsCount}</span>
              <span>{t.library.corruptLabel}: {integrityReport.invalidGamesCount}</span>
            </div>
          </div>
        )}

        <div className="flex items-start gap-2.5 pt-2 border-t border-slate-100 dark:border-[#202A34] text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-500" />
          <span>{t.library.privacyNotice}</span>
        </div>
      </div>

      {/* Backup Validation & Restore Confirmation Modal */}
      <Modal
        open={modalOpen}
        title={preview?.valid ? t.library.backupPreviewTitle : t.library.invalidBackup}
        onClose={() => {
          if (!busy) {
            setModalOpen(false);
            setPreview(null);
          }
        }}
        maxWidthClass="max-w-md"
        closeLabel={t.common.close}
      >
        {preview && !preview.valid && (
          <div className="space-y-3 text-xs">
            <p className="text-red-600 dark:text-red-400 font-medium">
              {t.library.backupRejectedBody}
            </p>
            <ul className="list-disc list-inside space-y-1 text-slate-600 dark:text-slate-300">
              {preview.errors.map((err, i) => (
                <li key={i}>{err}</li>
              ))}
            </ul>
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => {
                  setModalOpen(false);
                  setPreview(null);
                }}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-slate-200 dark:bg-[#26303B] text-slate-800 dark:text-slate-100"
              >
                {t.common.close}
              </button>
            </div>
          </div>
        )}

        {preview?.valid && preview.summary && (
          <div className="space-y-4 text-xs">
            <div className="rounded-lg bg-slate-50 dark:bg-[#12181F] border border-slate-200 dark:border-[#26303B] p-3 space-y-1.5 font-mono tabular-nums">
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">{t.common.date}</span>
                <span className="text-slate-900 dark:text-slate-100">
                  {new Date(preview.summary.exportedAt).toLocaleString(locale)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">{t.library.tabGames}</span>
                <span className="text-slate-900 dark:text-slate-100">
                  {preview.summary.gamesCount} ({preview.summary.newGamesCount} {t.library.newItems}, {preview.summary.duplicateGamesCount} {t.library.duplicatesLabel})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">{t.library.tabAnalyses}</span>
                <span className="text-slate-900 dark:text-slate-100">{preview.summary.analysesCount}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">{t.library.tabTraining}</span>
                <span className="text-slate-900 dark:text-slate-100">{preview.summary.puzzlesCount}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">{t.tabs.settings}</span>
                <span className="text-slate-900 dark:text-slate-100">
                  {preview.summary.hasSettings ? t.common.yes : t.common.no}
                </span>
              </div>
            </div>

            <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
              {t.library.restoreModeHelp}
            </p>

            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setModalOpen(false);
                  setPreview(null);
                }}
                className="px-3 py-2 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300"
              >
                {t.common.cancel}
              </button>
              <button
                type="button"
                disabled={busy}
                data-testid="backup-restore-replace-btn"
                onClick={() => handleConfirmRestore('replace')}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white"
              >
                {t.library.fullRestore}
              </button>
              <button
                type="button"
                disabled={busy}
                data-testid="backup-restore-merge-btn"
                onClick={() => handleConfirmRestore('merge')}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white"
              >
                {t.library.safeMerge}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
