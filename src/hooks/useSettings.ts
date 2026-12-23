import { useCallback, useEffect, useState } from 'react';
import { createDefaultSettings } from '../settings/defaults';
import { classifyStorageError, loadSettingsFromDb, saveSettingsToDb } from '../storage/db';
import { AppSettings } from '../types/chess';

export function useSettings() {
  const [settings, setSettings] = useState<AppSettings>(() => createDefaultSettings());
  const [loaded, setLoaded] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    loadSettingsFromDb()
      .then((stored) => {
        if (!active) return;
        if (stored) {
          const defaults = createDefaultSettings();
          setSettings({
            ...defaults,
            ...stored,
            thresholds: {
              ...defaults.thresholds,
              ...(stored.thresholds ?? {}),
            },
          });
        }
        setStorageError(null);
        setLoaded(true);
      })
      .catch((err) => {
        if (!active) return;
        setStorageError(classifyStorageError(err).message);
        setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  // Apply dark/light theme and explicit/auto RTL/LTR layout direction immediately
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'dark') {
      root.classList.add('dark');
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#0F1419');
    } else {
      root.classList.remove('dark');
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#F5F7F9');
    }
    const dir =
      settings.layoutDir && settings.layoutDir !== 'auto'
        ? settings.layoutDir
        : settings.language === 'ar'
        ? 'rtl'
        : 'ltr';
    root.dir = dir;
    root.lang = settings.language;
  }, [settings.theme, settings.language, settings.layoutDir]);

  const persist = useCallback((next: AppSettings) => {
    saveSettingsToDb(next)
      .then(() => setStorageError(null))
      .catch((err) => setStorageError(classifyStorageError(err).message));
  }, []);

  const updateSettings = useCallback(
    (patch: Partial<AppSettings>) => {
      setSettings((prev) => {
        const next: AppSettings = {
          ...prev,
          ...patch,
          thresholds: patch.thresholds
            ? { ...prev.thresholds, ...patch.thresholds }
            : prev.thresholds,
        };
        persist(next);
        return next;
      });
    },
    [persist]
  );

  const replaceSettings = useCallback(
    (nextSettings: AppSettings) => {
      const defaults = createDefaultSettings();
      const merged: AppSettings = {
        ...defaults,
        ...nextSettings,
        thresholds: {
          ...defaults.thresholds,
          ...(nextSettings.thresholds ?? {}),
        },
      };
      setSettings(merged);
      persist(merged);
    },
    [persist]
  );

  const resetSettings = useCallback(() => {
    const fresh = createDefaultSettings();
    setSettings(fresh);
    persist(fresh);
  }, [persist]);

  const clearStorageError = useCallback(() => setStorageError(null), []);

  return {
    settings,
    loaded,
    storageError,
    clearStorageError,
    updateSettings,
    replaceSettings,
    resetSettings,
  };
}
