import { OpeningEntry } from '../types/chess';

/**
 * Curated ECO opening catalog with verified legal move sequences.
 * Intentionally omits fabricated win/draw/loss percentages.
 */
export const OPENING_BOOK: OpeningEntry[] = [
  {
    id: 'italian-giuoco-piano',
    eco: 'C53',
    name: 'Italian Game: Giuoco Piano',
    nameAr: 'الافتتاح الإيطالي: اللعبة الهادئة',
    family: 'Open Games',
    moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'c3', 'Nf6', 'd3'],
    description: 'Classical development targeting f7 while fighting for the center with c3 and d4.',
    descriptionAr: 'تطوير كلاسيكي يضغط على مربع f7 ويهيئ لدفع c3 و d4 في الوسط.',
  },
  {
    id: 'italian-two-knights',
    eco: 'C55',
    name: 'Italian Game: Two Knights Defense',
    nameAr: 'دفاع الحصانين',
    family: 'Open Games',
    moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'Ng5', 'd5', 'exd5'],
    description: 'Sharp tactical reply where Black counterattacks the center instead of mirroring Bc5.',
    descriptionAr: 'رد تكتيكي حاد يهاجم فيه الأسود الوسط مبكراً.',
  },
  {
    id: 'ruy-lopez-morphy',
    eco: 'C78',
    name: 'Ruy Lopez: Morphy Defense',
    nameAr: 'روي لوبيز: دفاع مورفي',
    family: 'Open Games',
    moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O'],
    description: 'One of the richest strategic openings, pressuring the defender of the e5 pawn.',
    descriptionAr: 'من أغنى الافتتاحيات الاستراتيجية ويضغط على الحصان المدافع عن e5.',
  },
  {
    id: 'ruy-lopez-berlin',
    eco: 'C65',
    name: 'Ruy Lopez: Berlin Defense',
    nameAr: 'روي لوبيز: دفاع برلين',
    family: 'Open Games',
    moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'Nf6', 'O-O', 'Nxe4', 'd4'],
    description: 'Solid elite defense known for durable pawn structure and queenless endgames.',
    descriptionAr: 'دفاع صلب وموثوق يشتهر بنهايات متماسكة.',
  },
  {
    id: 'scotch-game',
    eco: 'C45',
    name: 'Scotch Game',
    nameAr: 'الافتتاح الأسكتلندي',
    family: 'Open Games',
    moves: ['e4', 'e5', 'Nf3', 'Nc6', 'd4', 'exd4', 'Nxd4', 'Bc5', 'Be3'],
    description: 'Direct central clash on move three leading to open lines and active pieces.',
    descriptionAr: 'صدام مباشر في الوسط في النقلة الثالثة يفتح الخطوط بسرعة.',
  },
  {
    id: 'petroff-defense',
    eco: 'C42',
    name: 'Petroff Defense',
    nameAr: 'دفاع بتروف',
    family: 'Open Games',
    moves: ['e4', 'e5', 'Nf3', 'Nf6', 'Nxe5', 'd6', 'Nf3', 'Nxe4', 'd4'],
    description: 'Symmetrical counterattacking defense aiming for equality and clean structure.',
    descriptionAr: 'دفاع متماثل وهجومي مضاد يهدف لتعادل سريع وبنية سليمة.',
  },
  {
    id: 'vienna-game',
    eco: 'C25',
    name: 'Vienna Game',
    nameAr: 'افتتاح فيينا',
    family: 'Open Games',
    moves: ['e4', 'e5', 'Nc3', 'Nf6', 'f4', 'd5', 'fxe5', 'Nxe4'],
    description: 'Flexible alternative to 2.Nf3 preparing kingside pressure with f4.',
    descriptionAr: 'بديل مرن يمهد لدفعة f4 والضغط على جناح الملك.',
  },
  {
    id: 'kings-gambit',
    eco: 'C30',
    name: "King's Gambit",
    nameAr: 'جامبيت الملك',
    family: 'Open Games',
    moves: ['e4', 'e5', 'f4', 'exf4', 'Nf3', 'g5', 'h4'],
    description: 'Romantic sacrifice opening the f-file and challenging Black immediately.',
    descriptionAr: 'تضحية كلاسيكية تفتح عمود f وتدخل المباراة في صراع تكتيكي فوري.',
  },
  {
    id: 'sicilian-najdorf',
    eco: 'B90',
    name: 'Sicilian Defense: Najdorf Variation',
    nameAr: 'الدفاع الصقلي: تفريعة نايدورف',
    family: 'Semi-Open Games',
    moves: ['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'a6'],
    description: 'Dynamic asymmetrical battleground prized for rich counterplay and attacking chances.',
    descriptionAr: 'أحد أكثر التفريعات ديناميكية ويمنح الأسود فرصاً هجومية مضادة قوية.',
  },
  {
    id: 'sicilian-dragon',
    eco: 'B70',
    name: 'Sicilian Defense: Dragon Variation',
    nameAr: 'الدفاع الصقلي: تفريعة التنين',
    family: 'Semi-Open Games',
    moves: ['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'g6'],
    description: 'Fianchettoes the dark-squared bishop along the long diagonal against castled kings.',
    descriptionAr: 'تطوير الفيل في الوتر الطويل لهجوم معاكس شرس.',
  },
  {
    id: 'sicilian-rossolimo',
    eco: 'B30',
    name: 'Sicilian Defense: Rossolimo Variation',
    nameAr: 'الدفاع الصقلي: روسوليمو',
    family: 'Semi-Open Games',
    moves: ['e4', 'c5', 'Nf3', 'Nc6', 'Bb5', 'g6', 'O-O', 'Bg7'],
    description: 'Positional Anti-Sicilian sidestepping Open Sicilian theory.',
    descriptionAr: 'أسلوب موضعي لتجنب تعقيدات الصقلي المفتوح.',
  },
  {
    id: 'french-winawer',
    eco: 'C15',
    name: 'French Defense: Winawer Variation',
    nameAr: 'الدفاع الفرنسي: تفريعة فيناور',
    family: 'Semi-Open Games',
    moves: ['e4', 'e6', 'd4', 'd5', 'Nc3', 'Bb4', 'e5', 'c5', 'a3'],
    description: 'Imbalanced pawn chain struggle pitting Black pressure on d4 against White space.',
    descriptionAr: 'صراع سلاسل بيادق يضغط فيه الأسود على d4 مقابل مساحة للأبيض.',
  },
  {
    id: 'french-advance',
    eco: 'C02',
    name: 'French Defense: Advance Variation',
    nameAr: 'الدفاع الفرنسي: التفريعة المتقدمة',
    family: 'Semi-Open Games',
    moves: ['e4', 'e6', 'd4', 'd5', 'e5', 'c5', 'c3', 'Nc6', 'Nf3'],
    description: 'White claims kingside space immediately while Black targets the d4 pawn chain base.',
    descriptionAr: 'يكسب الأبيض مساحة مبكرة بينما يهاجم الأسود قاعدة سلسلة البيادق.',
  },
  {
    id: 'caro-kann-classical',
    eco: 'B18',
    name: 'Caro-Kann Defense: Classical Variation',
    nameAr: 'دفاع كارو كان: التفريعة الكلاسيكية',
    family: 'Semi-Open Games',
    moves: ['e4', 'c6', 'd4', 'd5', 'Nc3', 'dxe4', 'Nxe4', 'Bf5', 'Ng3', 'Bg6'],
    description: 'Reliable defense developing the light-squared bishop outside the pawn chain.',
    descriptionAr: 'دفاع متين يطور الفيل خارج سلسلة البيادق.',
  },
  {
    id: 'scandinavian-defense',
    eco: 'B01',
    name: 'Scandinavian Defense',
    nameAr: 'الدفاع الإسكندنافي',
    family: 'Semi-Open Games',
    moves: ['e4', 'd5', 'exd5', 'Qxd5', 'Nc3', 'Qa5', 'd4', 'Nf6'],
    description: 'Immediately contests White e4 pawn and aims for straightforward piece development.',
    descriptionAr: 'تحدٍ مباشر للبيدق e4 مع تطوير سهل وواضح للقطع.',
  },
  {
    id: 'queens-gambit-declined',
    eco: 'D37',
    name: "Queen's Gambit Declined",
    nameAr: 'جامبيت الوزير المرفوض',
    family: 'Closed Games',
    moves: ['d4', 'd5', 'c4', 'e6', 'Nc3', 'Nf6', 'Nf3', 'Be7', 'Bf4'],
    description: 'Cornerstone of classical chess emphasizing central stability and harmonious pieces.',
    descriptionAr: 'حجر الزاوية في الشطرنج الكلاسيكي باستقرار قوي في الوسط.',
  },
  {
    id: 'slav-defense',
    eco: 'D15',
    name: 'Slav Defense',
    nameAr: 'الدفاع السلافي',
    family: 'Closed Games',
    moves: ['d4', 'd5', 'c4', 'c6', 'Nf3', 'Nf6', 'Nc3', 'dxc4', 'a4'],
    description: 'Reinforces d5 without blocking the c8 bishop.',
    descriptionAr: 'يعزز البيدق d5 دون إغلاق طريق الفيل في c8.',
  },
  {
    id: 'london-system',
    eco: 'D02',
    name: 'London System',
    nameAr: 'نظام لندن',
    family: 'Closed Games',
    moves: ['d4', 'd5', 'Bf4', 'Nf6', 'e3', 'c5', 'c3', 'Nc6', 'Nd2'],
    description: 'Robust, repeatable d4 structure built around Bf4 and a solid central triangle.',
    descriptionAr: 'هيكل صلب ومنهجي يعتمد على الفيل في f4 ومثلث بيادق متماسك.',
  },
  {
    id: 'kings-indian-defense',
    eco: 'E97',
    name: "King's Indian Defense: Classical",
    nameAr: 'الدفاع الهندي الملكي',
    family: 'Indian Defenses',
    moves: ['d4', 'Nf6', 'c4', 'g6', 'Nc3', 'Bg7', 'e4', 'd6', 'Nf3', 'O-O'],
    description: 'Hypermodern counterattack conceding the center temporarily before launching ...e5 or ...c5.',
    descriptionAr: 'دفاع ديناميكي يسمح للأبيض بالوسط مؤقتاً ثم يشن هجوماً مضاداً.',
  },
  {
    id: 'nimzo-indian-defense',
    eco: 'E32',
    name: 'Nimzo-Indian Defense',
    nameAr: 'دفاع نيمزو-إنديان',
    family: 'Indian Defenses',
    moves: ['d4', 'Nf6', 'c4', 'e6', 'Nc3', 'Bb4', 'Qc2', 'O-O'],
    description: 'Controls e4 by pinning the knight and fighting for long-term structural targets.',
    descriptionAr: 'يسيطر على e4 عبر تثبيت الحصان وصراع هيكلي عميق.',
  },
  {
    id: 'grunfeld-defense',
    eco: 'D85',
    name: 'Grünfeld Defense',
    nameAr: 'دفاع غرونفيلد',
    family: 'Indian Defenses',
    moves: ['d4', 'Nf6', 'c4', 'g6', 'Nc3', 'd5', 'cxd5', 'Nxd5', 'e4', 'Nxc3'],
    description: 'Invites a broad White center to hammer it with pieces and fianchetto pressure.',
    descriptionAr: 'يدعو الأبيض لبناء وسط واسع ثم يقوضه بالقطع والوتر الطويل.',
  },
  {
    id: 'english-opening',
    eco: 'A15',
    name: 'English Opening',
    nameAr: 'الافتتاح الإنجليزي',
    family: 'Flank Openings',
    moves: ['c4', 'Nf6', 'Nc3', 'e6', 'Nf3', 'd5', 'd4'],
    description: 'Flexible flank opening exerting indirect control over d5 with rich transpositions.',
    descriptionAr: 'افتتاح جناحي مرن يتحكم في d5 مع انتقالات استراتيجية متنوعة.',
  },
  {
    id: 'reti-opening',
    eco: 'A05',
    name: 'Réti Opening',
    nameAr: 'افتتاح ريتي',
    family: 'Flank Openings',
    moves: ['Nf3', 'd5', 'g3', 'Nf6', 'Bg2', 'c6', 'O-O'],
    description: 'Hypermodern setup delaying central pawn advances while developing smoothly.',
    descriptionAr: 'تطوير هادئ ومرن يؤخر تحريك بيادق الوسط.',
  },
  {
    id: 'catalan-opening',
    eco: 'E06',
    name: 'Catalan Opening',
    nameAr: 'الافتتاح الكاتالاني',
    family: 'Flank Openings',
    moves: ['d4', 'Nf6', 'c4', 'e6', 'g3', 'd5', 'Bg2', 'Be7', 'Nf3', 'O-O'],
    description: 'Combines Queen’s Gambit pressure with a powerful kingside fianchetto bishop.',
    descriptionAr: 'يدمج ضغط جامبيت الوزير مع قوة الفيل على الوتر الطويل.',
  },
];

/**
 * Find the deepest matching opening for a given SAN move history.
 */
export function identifyOpening(sanHistory: string[]): OpeningEntry | null {
  let best: OpeningEntry | null = null;
  let bestMatchLen = 0;

  for (const entry of OPENING_BOOK) {
    let matched = 0;
    const minLen = Math.min(sanHistory.length, entry.moves.length);
    for (let i = 0; i < minLen; i++) {
      if (sanHistory[i] === entry.moves[i]) {
        matched++;
      } else {
        break;
      }
    }
    if (matched >= 2 && matched > bestMatchLen) {
      bestMatchLen = matched;
      best = entry;
    }
  }

  return best;
}

/**
 * Checks whether the exact sequence `sanHistory[0..ply]` (1-indexed move count)
 * matches a verified prefix in `OPENING_BOOK`.
 * Returns the matched OpeningEntry strictly when every move up to `ply` is in book.
 */
export function matchBookMoveAtPly(sanHistory: string[]): OpeningEntry | null {
  if (sanHistory.length === 0) return null;
  for (const entry of OPENING_BOOK) {
    if (sanHistory.length > entry.moves.length) continue;
    let exact = true;
    for (let i = 0; i < sanHistory.length; i++) {
      if (sanHistory[i] !== entry.moves[i]) {
        exact = false;
        break;
      }
    }
    if (exact) return entry;
  }
  return null;
}
