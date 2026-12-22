import type { MatchableTender } from '@michrazon/core/match';

/** Invented examples for the signup preview. Always labelled as examples. */
export const SAMPLE_TENDERS: (MatchableTender & { days: number })[] = [
  { id: '1', title: 'שירותי קייטרינג והסעדה לכנסים', publisher: 'משרד ממשלתי', days: 24 },
  { id: '2', title: 'שיפוצים ועבודות איטום במבני ציבור', publisher: 'עירייה בדרום', days: 17 },
  { id: '3', title: 'גינון ואחזקת שטחים פתוחים', publisher: 'עירייה בדרום', days: 31 },
  { id: '4', title: 'הסעות תלמידים וטיולים', publisher: 'רשות ממשלתית', days: 9 },
  { id: '5', title: 'הקמת אתר אינטרנט ופורטל שירותים', publisher: 'תאגיד ציבורי', days: 20 },
  { id: '6', title: 'עיצוב גרפי, דפוס ושילוט', publisher: 'משרד ממשלתי', days: 13 },
  { id: '7', title: 'סדנאות והדרכות לעובדי ציבור', publisher: 'רשות ממשלתית', days: 6 },
  { id: '8', title: 'ייעוץ משפטי בתחום המקרקעין', publisher: 'תאגיד ציבורי', days: 27 },
  { id: '9', title: 'תכנון אדריכלי של מרכז קהילתי', publisher: 'עירייה בדרום', days: 35 },
];
