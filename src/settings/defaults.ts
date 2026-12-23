import { AppSettings, BoardThemeId, PlayDifficultyPreset } from '../types/chess';

export function detectMobileDevice(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.innerWidth < 768 ||
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '')
  );
}

export const BOARD_THEMES: Record<
  BoardThemeId,
  { name: string; nameAr: string; light: string; dark: string; highlight: string; coordLight: string; coordDark: string }
> = {
  classic: {
    name: 'Classic Green',
    nameAr: 'أخضر كلاسيكي',
    light: '#EEEED2',
    dark: '#769656',
    highlight: 'rgba(245, 224, 92, 0.55)',
    coordLight: '#769656',
    coordDark: '#EEEED2',
  },
  walnut: {
    name: 'Walnut Wood',
    nameAr: 'خشب الجوز',
    light: '#F0D9B5',
    dark: '#B58863',
    highlight: 'rgba(245, 208, 92, 0.52)',
    coordLight: '#B58863',
    coordDark: '#F0D9B5',
  },
  slate: {
    name: 'Slate Steel',
    nameAr: 'فولاذي أزرق',
    light: '#DEE3E6',
    dark: '#748798',
    highlight: 'rgba(56, 189, 248, 0.42)',
    coordLight: '#5C6F80',
    coordDark: '#DEE3E6',
  },
  midnight: {
    name: 'Midnight',
    nameAr: 'منتصف الليل',
    light: '#C5CFD8',
    dark: '#4A5F75',
    highlight: 'rgba(16, 185, 129, 0.42)',
    coordLight: '#3C4E62',
    coordDark: '#D8E0E8',
  },
};

export const PLAY_DIFFICULTIES: PlayDifficultyPreset[] = [
  {
    id: 'beginner',
    label: 'Beginner',
    labelAr: 'مبتدئ',
    skillLevel: 1,
    depth: 4,
    moveTimeMs: 350,
    approxStrength: 'Skill 1 · Depth 4',
  },
  {
    id: 'casual',
    label: 'Casual',
    labelAr: 'هاوٍ',
    skillLevel: 5,
    depth: 6,
    moveTimeMs: 500,
    approxStrength: 'Skill 5 · Depth 6',
  },
  {
    id: 'club',
    label: 'Club',
    labelAr: 'لاعب نادٍ',
    skillLevel: 10,
    depth: 9,
    moveTimeMs: 800,
    approxStrength: 'Skill 10 · Depth 9',
  },
  {
    id: 'strong',
    label: 'Strong',
    labelAr: 'قوي',
    skillLevel: 15,
    depth: 12,
    moveTimeMs: 1200,
    approxStrength: 'Skill 15 · Depth 12',
  },
  {
    id: 'maximum',
    label: 'Maximum',
    labelAr: 'أقصى قوة',
    skillLevel: 20,
    depth: 15,
    moveTimeMs: 2000,
    approxStrength: 'Skill 20 · Depth 15',
  },
];

export function getEngineEmitThrottleMs(): number {
  return detectMobileDevice() ? 200 : 140;
}

export function getMaxMultiPV(): number {
  return detectMobileDevice() ? 3 : 4;
}

export function createDefaultSettings(): AppSettings {
  const isMobile = detectMobileDevice();
  return {
    language: 'en',
    layoutDir: 'auto',
    theme: 'dark',
    boardTheme: 'walnut',
    soundEnabled: true,
    showCoordinates: true,
    showLegalMoves: true,
    showBestMoveArrow: true,
    autoAnalyze: true,
    engineDepth: isMobile ? 12 : 18,
    engineTimeSec: isMobile ? 4 : 10,
    multiPV: isMobile ? 1 : 3,
    hashMB: isMobile ? 16 : 32,
    threads: 1,
    reviewDepth: isMobile ? 10 : 12,
    reviewProfile: 'balanced',
    reviewProgressive: true,
    trainingAutoAdvance: false,
    thresholds: {
      bestMaxLoss: 10,
      excellentMaxLoss: 25,
      goodMaxLoss: 50,
      inaccuracyMaxLoss: 100,
      mistakeMaxLoss: 200,
    },
  };
}
