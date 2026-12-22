import { redirect } from 'next/navigation';
import { FIELD_LABELS_HE } from '@michrazon/core/match';
import { ProfessionField, ProfileFields } from '../../src/components/ProfileFields';
import { getWebDeps } from '../../src/lib/deps';
import { loadPrefs } from '../../src/lib/handlers';

export default async function Prefs({
  searchParams,
}: {
  searchParams: Promise<{ t?: string; saved?: string }>;
}) {
  const { t, saved } = await searchParams;
  const prefs = await loadPrefs(typeof t === 'string' ? t : undefined, getWebDeps());
  if (!prefs) redirect('/done/link-expired');
  return (
    <main className="wrap prefs">
      <h1>ההעדפות שלכם</h1>
      <p className="intro">
        הרשימה נשלחת אל <bdi>{prefs.email}</bdi>. שינויים ייכנסו לתוקף ברשימה הבאה שתיבנה.
      </p>
      {saved && (
        <p className="saved" role="status">
          ההעדפות נשמרו.
        </p>
      )}
      {prefs.understanding && (
        <section className="understanding">
          <h2>כך הבנו אתכם</h2>
          <dl>
            {prefs.understanding.profession && (
              <>
                <dt>המקצוע</dt>
                <dd>{prefs.understanding.profession}</dd>
              </>
            )}
            {prefs.understanding.summary && (
              <>
                <dt>מה מחפשים</dt>
                <dd>{prefs.understanding.summary}</dd>
              </>
            )}
            <dt>תחומים</dt>
            <dd>
              {prefs.understanding.fields.map((f) => FIELD_LABELS_HE[f]).join(' · ') ||
                'לא זיהינו תחום. בחירה ברשימה למטה תעזור.'}
            </dd>
            {prefs.understanding.avoid_terms.length > 0 && (
              <>
                <dt>לא לשלוח</dt>
                <dd>{prefs.understanding.avoid_terms.join(', ')}</dd>
              </>
            )}
          </dl>
          <p className="fine">לא מדויק? עדכון הפרטים כאן ישנה את ההבנה ואת הרשימה.</p>
        </section>
      )}
      <form method="post" action="/api/prefs">
        <input type="hidden" name="t" value={t} />
        <input type="hidden" name="profile" value="1" />
        <ProfessionField profile={prefs.profile} />
        <ProfileFields profile={prefs.profile} />
        <button type="submit">שמירת ההעדפות</button>
      </form>
      <p className="fine">
        <a href={`/unsubscribe?t=${encodeURIComponent(prefs.unsubscribeToken)}`}>הסרה מהרשימה</a>
      </p>
    </main>
  );
}
