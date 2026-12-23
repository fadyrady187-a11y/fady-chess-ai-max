import React, { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { BackupRestorePanel } from '../components/BackupRestorePanel';
import { Modal } from '../components/Modal';
import { Translations } from '../localization/translations';
import { BOARD_THEMES, detectMobileDevice } from '../settings/defaults';
import { RestoreResult } from '../storage/backup';
import {
  AppSettings,
  BackupPayload,
  BackupValidationResult,
  BoardThemeId,
  DbIntegrityReport,
  Language,
  LayoutDirection,
  ReviewProfileId,
  ThemeMode,
} from '../types/chess';

interface SettingsPageProps {
  settings: AppSettings;
  t: Translations;
  onUpdate: (patch: Partial<AppSettings>) => void;
  onReplaceSettings?: (settings: AppSettings) => void;
  onReset: () => void;
  gamesCount?: number;
  analysesCount?: number;
  puzzlesCount?: number;
  onExportBackup?: () => Promise<boolean>;
  onPreviewBackup?: (rawText: string) => BackupValidationResult;
  onApplyBackup?: (payload: BackupPayload, mode: 'merge' | 'replace') => Promise<RestoreResult>;
  onCheckIntegrity?: () => Promise<DbIntegrityReport>;
  onRepairDuplicates?: () => Promise<number>;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  settings,
  t,
  onUpdate,
  onReplaceSettings,
  onReset,
  gamesCount = 0,
  analysesCount = 0,
  puzzlesCount = 0,
  onExportBackup,
  onPreviewBackup,
  onApplyBackup,
  onCheckIntegrity,
  onRepairDuplicates,
}) => {
  const [licenseOpen, setLicenseOpen] = useState(false);
  const [licenseText, setLicenseText] = useState<string>('');
  const isMobile = detectMobileDevice();

  const openLicense = async () => {
    setLicenseOpen(true);
    if (!licenseText) {
      try {
        const res = await fetch('/engine/STOCKFISH_LICENSE.txt');
        if (res.ok) {
          setLicenseText(await res.text());
        } else {
          setLicenseText(
            'Stockfish 19 WASM is distributed under the GNU General Public License v3.0 (https://www.gnu.org/licenses/gpl-3.0.html).'
          );
        }
      } catch {
        setLicenseText(
          'Stockfish 19 WASM is distributed under the GNU General Public License v3.0 (https://www.gnu.org/licenses/gpl-3.0.html).'
        );
      }
    }
  };

  return (
    <div className="max-w-3xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-900 dark:text-slate-100">
            {t.settings.title}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {t.settings.subtitle}
          </p>
        </div>
        <button
          type="button"
          onClick={onReset}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border border-slate-200 dark:border-[#26303B] bg-white dark:bg-[#171E26] hover:bg-slate-50 dark:hover:bg-[#1F2933] text-slate-700 dark:text-slate-200"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          {t.settings.resetDefaults}
        </button>
      </div>

      {/* Appearance & Language */}
      <section className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-5 space-y-5">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
          {t.settings.appearance}
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
              {t.settings.language}
            </label>
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-[#0F1419] rounded-lg">
              {(['en', 'ar'] as Language[]).map((lng) => (
                <button
                  key={lng}
                  type="button"
                  data-testid={`language-${lng}`}
                  aria-pressed={settings.language === lng}
                  onClick={() => onUpdate({ language: lng })}
                  className={`py-1.5 rounded-md text-xs font-semibold transition-colors ${
                    settings.language === lng
                      ? 'bg-white dark:bg-[#222C36] text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {lng === 'en' ? 'English' : 'العربية'}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
              {t.settings.theme}
            </label>
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-[#0F1419] rounded-lg">
              {(['dark', 'light'] as ThemeMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onUpdate({ theme: mode })}
                  className={`py-1.5 rounded-md text-xs font-semibold transition-colors ${
                    settings.theme === mode
                      ? 'bg-white dark:bg-[#222C36] text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {mode === 'dark' ? t.settings.dark : t.settings.light}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Board theme selector */}
        <div>
          <p className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-2">
            {t.settings.boardTheme}
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {(Object.keys(BOARD_THEMES) as BoardThemeId[]).map((id) => {
              const th = BOARD_THEMES[id];
              const active = settings.boardTheme === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onUpdate({ boardTheme: id })}
                  className={`p-2 rounded-lg border text-start transition-colors ${
                    active
                      ? 'border-emerald-500 bg-emerald-500/8'
                      : 'border-slate-200 dark:border-[#26303B] hover:border-slate-300 dark:hover:border-[#364453]'
                  }`}
                >
                  <div className="grid grid-cols-2 w-full h-7 rounded overflow-hidden mb-1.5">
                    <span style={{ backgroundColor: th.light }} />
                    <span style={{ backgroundColor: th.dark }} />
                    <span style={{ backgroundColor: th.dark }} />
                    <span style={{ backgroundColor: th.light }} />
                  </div>
                  <span className="text-xs font-medium text-slate-800 dark:text-slate-200 block truncate">
                    {settings.language === 'ar' ? th.nameAr : th.name}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* UI toggles */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100 dark:border-[#202A34] text-xs">
          {[
            { key: 'showCoordinates' as const, label: t.settings.showCoordinates },
            { key: 'showLegalMoves' as const, label: t.settings.showLegalMoves },
            { key: 'showBestMoveArrow' as const, label: t.settings.showBestMoveArrow },
            { key: 'soundEnabled' as const, label: t.settings.soundEnabled },
            { key: 'autoAnalyze' as const, label: t.settings.autoAnalyze },
            { key: 'reviewProgressive' as const, label: t.review.progressiveLabel },
            { key: 'trainingAutoAdvance' as const, label: t.settings.trainingAutoAdvance },
          ].map((item) => (
            <label
              key={item.key}
              className="flex items-center justify-between gap-2 text-slate-700 dark:text-slate-300 cursor-pointer py-1"
            >
              <span>{item.label}</span>
              <input
                type="checkbox"
                checked={Boolean(settings[item.key])}
                onChange={(e) => onUpdate({ [item.key]: e.target.checked })}
                className="accent-emerald-600 w-4 h-4"
              />
            </label>
          ))}
        </div>

        {/* Layout Direction & Default Review Profile */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100 dark:border-[#202A34] text-xs">
          <div>
            <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1.5">
              {t.settings.layoutDirection}
            </label>
            <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-[#0F1419] rounded-lg">
              {(['auto', 'ltr', 'rtl'] as LayoutDirection[]).map((dir) => (
                <button
                  key={dir}
                  type="button"
                  onClick={() => onUpdate({ layoutDir: dir })}
                  className={`py-1.5 rounded-md font-semibold uppercase transition-colors ${
                    (settings.layoutDir ?? 'auto') === dir
                      ? 'bg-white dark:bg-[#222C36] text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {dir}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1.5">
              {t.settings.defaultReviewProfile}
            </label>
            <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-[#0F1419] rounded-lg">
              {(['fast', 'balanced', 'deep'] as ReviewProfileId[]).map((pid) => (
                <button
                  key={pid}
                  type="button"
                  onClick={() => onUpdate({ reviewProfile: pid })}
                  className={`py-1.5 rounded-md font-semibold transition-colors ${
                    (settings.reviewProfile ?? 'balanced') === pid
                      ? 'bg-white dark:bg-[#222C36] text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {t.review.profiles[pid]}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Engine Settings */}
      <section className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-5 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            {t.settings.engineSection}
          </h2>
          {isMobile && (
            <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">
              {t.settings.mobileNotice}
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div>
            <div className="flex justify-between mb-1">
              <span className="text-slate-600 dark:text-slate-400">{t.settings.engineDepth}</span>
              <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                {settings.engineDepth}
              </span>
            </div>
            <input
              type="range"
              min={8}
              max={24}
              value={settings.engineDepth}
              onChange={(e) => onUpdate({ engineDepth: Number(e.target.value) })}
              className="w-full accent-emerald-600"
            />
          </div>

          <div>
            <div className="flex justify-between mb-1">
              <span className="text-slate-600 dark:text-slate-400">{t.settings.engineTime}</span>
              <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                {settings.engineTimeSec}s
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={30}
              value={settings.engineTimeSec}
              onChange={(e) => onUpdate({ engineTimeSec: Number(e.target.value) })}
              className="w-full accent-emerald-600"
            />
          </div>

          <div>
            <div className="flex justify-between mb-1">
              <span className="text-slate-600 dark:text-slate-400">{t.settings.multiPV}</span>
              <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                {settings.multiPV}
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={4}
              value={settings.multiPV}
              onChange={(e) => onUpdate({ multiPV: Number(e.target.value) })}
              className="w-full accent-emerald-600"
            />
          </div>

          <div>
            <div className="flex justify-between mb-1">
              <span className="text-slate-600 dark:text-slate-400">{t.settings.hashMB}</span>
              <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                {settings.hashMB} MB
              </span>
            </div>
            <select
              value={settings.hashMB}
              onChange={(e) => onUpdate({ hashMB: Number(e.target.value) })}
              className="w-full px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-[#0F1419] border border-slate-200 dark:border-[#2B3642] text-slate-900 dark:text-slate-100"
            >
              {[16, 32, 64, 128].map((mb) => (
                <option key={mb} value={mb}>
                  {mb} MB
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="flex justify-between mb-1">
              <span className="text-slate-600 dark:text-slate-400">{t.settings.reviewDepth}</span>
              <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                {settings.reviewDepth}
              </span>
            </div>
            <input
              type="range"
              min={6}
              max={16}
              value={settings.reviewDepth}
              onChange={(e) => onUpdate({ reviewDepth: Number(e.target.value) })}
              className="w-full accent-emerald-600"
            />
          </div>

          <div>
            <p className="text-slate-600 dark:text-slate-400 mb-1">{t.settings.threads}</p>
            <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
              {t.settings.threadsNote}
            </p>
          </div>
        </div>
      </section>

      {/* Classification Thresholds */}
      <section className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-5 space-y-4">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
          {t.settings.thresholdsSection}
        </h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
          {(
            [
              ['bestMaxLoss', t.settings.bestMax],
              ['excellentMaxLoss', t.settings.excellentMax],
              ['goodMaxLoss', t.settings.goodMax],
              ['inaccuracyMaxLoss', t.settings.inaccuracyMax],
              ['mistakeMaxLoss', t.settings.mistakeMax],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="space-y-1 block">
              <span className="text-slate-600 dark:text-slate-400 block">{label}</span>
              <input
                type="number"
                dir="ltr"
                min={0}
                max={1000}
                value={settings.thresholds[key]}
                onChange={(e) =>
                  onUpdate({
                    thresholds: {
                      ...settings.thresholds,
                      [key]: Math.max(0, Number(e.target.value) || 0),
                    },
                  })
                }
                className="w-full px-3 py-1.5 rounded-lg font-mono tabular-nums bg-slate-50 dark:bg-[#0F1419] border border-slate-200 dark:border-[#2B3642] text-slate-900 dark:text-slate-100"
              />
            </label>
          ))}
        </div>
      </section>

      {/* Backup & Restore */}
      {onExportBackup && onPreviewBackup && onApplyBackup && (
        <BackupRestorePanel
          t={t}
          language={settings.language}
          gamesCount={gamesCount}
          analysesCount={analysesCount}
          puzzlesCount={puzzlesCount}
          onExportBackup={onExportBackup}
          onPreviewBackup={onPreviewBackup}
          onApplyBackup={onApplyBackup}
          onCheckIntegrity={onCheckIntegrity}
          onRepairDuplicates={onRepairDuplicates}
          onAfterSettingsRestore={onReplaceSettings}
        />
      )}

      {/* GPL-3.0 Licensing & Storage Notice */}
      <section className="bg-white dark:bg-[#171E26] border border-slate-200 dark:border-[#26303B] rounded-xl p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
          {t.settings.licenseSection}
        </h2>
        <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
          {t.settings.licenseText}
        </p>
        <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
          {t.settings.storageNote}
        </p>
        <button
          type="button"
          onClick={openLicense}
          className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:underline"
        >
          {t.settings.viewLicense}
        </button>
      </section>

      <Modal
        open={licenseOpen}
        title="Stockfish 19 WASM — GNU GPL v3.0"
        onClose={() => setLicenseOpen(false)}
        maxWidthClass="max-w-2xl"
        closeLabel={t.common.close}
      >
        <pre
          dir="ltr"
          className="text-[11px] font-mono whitespace-pre-wrap leading-relaxed text-slate-700 dark:text-slate-300"
        >
          {licenseText || t.common.loading}
        </pre>
      </Modal>
    </div>
  );
};
