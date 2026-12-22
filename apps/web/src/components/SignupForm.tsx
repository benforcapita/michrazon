'use client';

import { useMemo, useRef, useState, type FormEvent } from 'react';
import {
  EMPTY_PROFILE,
  FIELD_LABELS_HE,
  hasMatchingCriteria,
  matchLocally,
  understandLocally,
  type SubscriberProfile,
} from '@michrazon/core/match';
import { formBody, parseProfile } from '../lib/profileForm';
import { ProfessionField, ProfileFields } from './ProfileFields';
import { SAMPLE_TENDERS } from './sampleTenders';

const DAY_MS = 86_400_000;

/** The real matcher over example tenders, so the preview behaves like the email. */
function Preview({ profile }: { profile: SubscriberProfile }) {
  const { rows, personal, understood } = useMemo(() => {
    const now = new Date();
    const tenders = SAMPLE_TENDERS.map((t) => ({
      ...t,
      submission_deadline: new Date(now.getTime() + t.days * DAY_MS + 3_600_000).toISOString(),
    }));
    const personal = hasMatchingCriteria(profile);
    if (!personal)
      return {
        personal,
        understood: '',
        rows: tenders.map((t) => ({ ...t, reasons: [] as string[] })),
      };
    const understanding = understandLocally(profile);
    const byId = new Map(tenders.map((t) => [t.id, t]));
    return {
      personal,
      understood: understanding.fields.map((f) => FIELD_LABELS_HE[f]).join(' · '),
      rows: matchLocally(profile, understanding, tenders, now).map((m) => ({
        ...byId.get(m.tender_id)!,
        reasons: m.reasons,
      })),
    };
  }, [profile]);

  return (
    <aside className="preview" aria-label="תצוגה מקדימה של המייל">
      <p className="preview-head" role="status">
        <strong>
          {rows.length === 0
            ? 'אין דוגמה מתאימה'
            : personal
              ? `${rows.length} מתוך ${SAMPLE_TENDERS.length} דוגמאות מתאימות לכם`
              : 'כך תיראה הרשימה הכללית'}
        </strong>
        <span>מכרזים לדוגמה, לא אמיתיים</span>
      </p>
      {understood && <p className="understood">זיהינו: {understood}</p>}
      {rows.length === 0 ? (
        <p className="slip">
          ביום שאין בו מכרז מתאים, פשוט לא נשלח מייל. אפשר לבחור תחום או להוסיף מילת מפתח.
        </p>
      ) : (
        <ul>
          {rows.map((t) => (
            <li key={t.id} className="slip">
              <span className="slip-title">{t.title}</span>
              <span className="slip-meta">
                {t.publisher} · נשארו {t.days} ימים להגשה
              </span>
              {t.reasons.length > 0 && <mark>{t.reasons.join(' · ')}</mark>}
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}

export function SignupForm() {
  const [profile, setProfile] = useState<SubscriberProfile>(EMPTY_PROFILE);
  const [state, setState] = useState<'idle' | 'sending' | 'error'>('idle');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = formBody(new FormData(e.currentTarget));
    setState('sending');
    try {
      const res = await fetch('/api/subscribe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(String(res.status));
      setSentTo(String(body['email']));
    } catch {
      setState('error');
    }
  }

  if (sentTo) {
    return (
      <section className="hero">
        <div className="wrap sent" role="status" tabIndex={-1} ref={(el) => el?.focus()}>
          <h1>עוד צעד אחד, במייל שלכם</h1>
          <p>
            אם זו הרשמה חדשה, קישור אישור בדרך אל <bdi>{sentTo}</bdi>. לוחצים עליו וההרשמה מושלמת.
            הקישור תקף ל-48 שעות.
          </p>
          <p>לא הגיע? כדאי לבדוק בתיקיית הספאם. אם כבר נרשמתם בעבר, לא יישלח מייל נוסף.</p>
        </div>
      </section>
    );
  }

  const submitLabel = state === 'sending' ? 'שולחים…' : 'הרשמה לניוזלטר';
  const problem = state === 'error' && (
    <p className="problem" role="alert">
      ההרשמה לא נשלחה. הפרטים שמילאתם עדיין כאן, אפשר לנסות שוב.
    </p>
  );

  return (
    <form
      ref={formRef}
      className="wrap board"
      method="post"
      action="/api/subscribe"
      onSubmit={submit}
      onChange={() => setProfile(parseProfile(formBody(new FormData(formRef.current!))))}
    >
      <section className="hero">
        <h1>המכרזים שמתאימים לכם, בבוקר במייל</h1>
        <p className="lead">
          ספרו לנו מה המקצוע שלכם. מכרזון עובר על המכרזים הציבוריים החדשים ושולח לכם את מה שמתאים
          לעסק שלכם.
        </p>
        <div className="signup">
          <ProfessionField profile={EMPTY_PROFILE} />
          <label htmlFor="email">כתובת מייל</label>
          <div className="signup-row">
            <input
              id="email"
              type="email"
              name="email"
              required
              maxLength={254}
              autoComplete="email"
              dir="ltr"
              placeholder="name@company.co.il"
            />
            <button type="submit" disabled={state === 'sending'}>
              {submitLabel}
            </button>
          </div>
          {problem}
          <p className="fine">חינם בתקופת ההרצה. מאשרים במייל, ואפשר להסיר את עצמכם בכל רגע.</p>
        </div>
        <input
          className="trap"
          type="text"
          name="website"
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
        />
      </section>

      <section className="about" aria-labelledby="about-title">
        <h2 id="about-title">ספרו לנו מה אתם מחפשים</h2>
        <p className="intro">
          לא חובה, אבל זה מה שהופך רשימה כללית לרשימה שלכם. הדוגמאות משתנות תוך כדי מילוי.
        </p>
        <ProfileFields profile={EMPTY_PROFILE} />
        <p className="fine">
          הפרטים משמשים רק כדי להבין מה אתם עושים ולהתאים לכם מכרזים. ייתכן שנעביר את התיאור לשירות
          AI לצורך זה, בלי כתובת המייל ובלי פרטי קשר.
        </p>
        {problem}
        <button type="submit" disabled={state === 'sending'}>
          {submitLabel}
        </button>
      </section>
      <Preview profile={profile} />
    </form>
  );
}
