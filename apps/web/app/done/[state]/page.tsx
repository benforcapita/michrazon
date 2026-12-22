import { notFound } from 'next/navigation';

const STATES: Record<string, { title: string; text: string; link?: string }> = {
  'check-email': {
    title: 'עוד צעד אחד, במייל שלכם',
    text: 'אם הכתובת תקינה, נשלח אליה קישור אישור. לוחצים עליו וההרשמה מושלמת. הקישור תקף ל-48 שעות.',
  },
  confirmed: {
    title: 'ההרשמה אושרה',
    text: 'הרשימה תגיע בבוקר, בימים א׳ עד ה׳. ככל שנדע יותר על העסק שלכם, היא תהיה מדויקת יותר.',
  },
  unsubscribed: {
    title: 'הוסרתם מהרשימה',
    text: 'לא יישלחו אליכם עוד מיילים. אפשר לחזור ולהירשם בכל זמן.',
    link: 'לעמוד הראשי',
  },
  'link-expired': {
    title: 'הקישור כבר לא תקף',
    text: 'ייתכן שפג תוקפו או שהועתק רק חלק ממנו. אפשר להירשם מחדש בעמוד הראשי, או להשתמש בקישור מהמייל האחרון שקיבלתם.',
    link: 'להרשמה מחדש',
  },
  problem: {
    title: 'משהו השתבש אצלנו',
    text: 'הבקשה לא נשמרה. כדאי לנסות שוב בעוד כמה דקות.',
    link: 'לעמוד הראשי',
  },
};

export default async function Done({
  params,
  searchParams,
}: {
  params: Promise<{ state: string }>;
  searchParams: Promise<{ t?: string }>;
}) {
  const { state } = await params;
  const { t } = await searchParams;
  const view = Object.hasOwn(STATES, state) ? STATES[state] : undefined;
  if (!view) notFound();
  return (
    <main className="wrap message">
      <h1>{view.title}</h1>
      <p>{view.text}</p>
      {state === 'confirmed' && t && (
        <a className="button" href={`/prefs?t=${encodeURIComponent(t)}`}>
          השלמת הפרופיל
        </a>
      )}
      {view.link && <a href="/">{view.link}</a>}
    </main>
  );
}
