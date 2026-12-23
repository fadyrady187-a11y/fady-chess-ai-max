import { Language } from '../types/chess';

/**
 * Translates technical validation error messages from rules.ts into clear Arabic
 * while keeping chess notation (FEN, PGN, SAN, move numbers) strictly intact.
 */
export function localizeValidationError(raw: string | undefined, lang: Language): string {
  if (!raw) {
    return lang === 'ar' ? 'حدث خطأ غير معروف.' : 'Unknown error.';
  }
  if (lang !== 'ar') return raw;

  if (raw.includes('FEN string cannot be empty')) {
    return 'لا يمكن أن يكون حقل FEN فارغاً.';
  }
  if (raw.includes('PGN text cannot be empty')) {
    return 'لا يمكن أن يكون نص PGN فارغاً.';
  }
  if (raw.includes('looks like a FEN position')) {
    return 'يبدو أن هذا النص هو وضعية FEN وليس مباراة PGN. استخدم خيار "تحميل FEN" بدلاً من ذلك.';
  }
  if (raw.startsWith('PGN contains an invalid starting FEN:')) {
    const detail = raw.slice('PGN contains an invalid starting FEN:'.length).trim();
    return `يحتوي PGN على وضعية FEN ابتدائية غير صالحة: ${detail}`;
  }
  if (raw.startsWith('Illegal move at move ')) {
    const movePart = raw.slice('Illegal move at move '.length).trim();
    return `نقلة غير قانونية عند النقلة ${movePart}`;
  }
  if (raw.startsWith('Invalid move syntax in PGN:')) {
    const detail = raw.slice('Invalid move syntax in PGN:'.length).trim();
    return `صيغة نقلة غير صالحة في PGN: ${detail}`;
  }
  if (raw.startsWith('Malformed PGN syntax:')) {
    const detail = raw.slice('Malformed PGN syntax:'.length).trim();
    return `صيغة PGN غير صحيحة: ${detail}`;
  }
  if (raw.includes('Invalid FEN')) {
    return `صيغة FEN غير صالحة: ${raw}`;
  }
  if (raw.includes('Cannot analyze an invalid FEN')) {
    return 'لا يمكن تحليل وضعية FEN غير صالحة.';
  }
  if (raw.includes('Engine initialization timed out')) {
    return 'انتهت مهلة تهيئة محرك ستوكفيش.';
  }
  if (raw.includes('Engine did not respond to isready')) {
    return 'لم يستجب المحرك في الوقت المحدد.';
  }
  if (raw.includes('Unable to start Stockfish Web Worker')) {
    return 'تعذر تشغيل محرك ستوكفيش (Web Worker).';
  }
  return raw;
}
