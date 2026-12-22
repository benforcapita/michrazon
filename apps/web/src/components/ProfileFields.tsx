import {
  BUSINESS_TYPE_LABELS_HE,
  BUSINESS_TYPES,
  FIELD_LABELS_HE,
  FIELDS,
  PROFILE_LIMITS,
  type SubscriberProfile,
} from '@michrazon/core/match';

const LEAD_DAYS = [0, 7, 14, 21, 30];

export function ProfessionField({ profile: p }: { profile: SubscriberProfile }) {
  return (
    <label className="field">
      <span>מה המקצוע או התחום שלכם?</span>
      <input
        type="text"
        name="profession"
        maxLength={PROFILE_LIMITS.profession}
        defaultValue={p.profession ?? ''}
        placeholder="למשל: קייטרינג, אדריכלות נוף, קבלן שיפוצים"
      />
    </label>
  );
}

export function ProfileFields({ profile: p }: { profile: SubscriberProfile }) {
  return (
    <>
      <fieldset>
        <legend>באילו תחומים לחפש? אפשר לבחור כמה</legend>
        <div className="chips">
          {FIELDS.map((f) => (
            <label key={f} className="chip">
              <input
                type="checkbox"
                name="fields"
                value={f}
                defaultChecked={p.fields.includes(f)}
              />
              <span>{FIELD_LABELS_HE[f]}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <label className="field">
        <span>מה אתם מחפשים?</span>
        <textarea
          name="looking_for"
          rows={3}
          maxLength={PROFILE_LIMITS.text}
          defaultValue={p.looking_for ?? ''}
          placeholder="למשל: אירוח לכנסים ולאירועים של עד 300 איש, באזור הדרום"
        />
      </label>

      <label className="field">
        <span>מילות מפתח</span>
        <input
          type="text"
          name="keywords"
          defaultValue={p.keywords.join(', ')}
          placeholder="קייטרינג כשר, כיבוד קל"
          aria-describedby="keywords-hint"
        />
        <small id="keywords-hint">מפרידים בפסיקים. מכרז עם אחת המילים ייכנס לרשימה.</small>
      </label>

      <label className="field">
        <span>מה לא לשלוח?</span>
        <input
          type="text"
          name="exclude_keywords"
          defaultValue={p.exclude_keywords.join(', ')}
          placeholder="הפעלת מזנון, מטבח מוסדי"
        />
      </label>

      <fieldset>
        <legend>איזה עסק אתם?</legend>
        <div className="chips">
          {BUSINESS_TYPES.map((b) => (
            <label key={b} className="chip">
              <input
                type="radio"
                name="business_type"
                value={b}
                defaultChecked={p.business_type === b}
              />
              <span>{BUSINESS_TYPE_LABELS_HE[b]}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <label className="field">
        <span>כמה מילים על העסק</span>
        <textarea
          name="about"
          rows={3}
          maxLength={PROFILE_LIMITS.text}
          defaultValue={p.about ?? ''}
          placeholder="ניסיון, גודל צוות, לקוחות קודמים"
        />
      </label>

      <div className="pair">
        <label className="field">
          <span>גופים שמעניינים אתכם במיוחד</span>
          <input
            type="text"
            name="preferred_publishers"
            defaultValue={p.preferred_publishers.join(', ')}
            placeholder="משרד הבריאות, באר שבע"
          />
        </label>
        <label className="field">
          <span>זמן מינימלי להכנת הצעה</span>
          <select name="min_lead_days" defaultValue={p.min_lead_days}>
            {[...new Set([...LEAD_DAYS, p.min_lead_days])]
              .sort((a, b) => a - b)
              .map((d) => (
                <option key={d} value={d}>
                  {d === 0 ? 'לא משנה' : `${d} ימים לפחות`}
                </option>
              ))}
          </select>
        </label>
      </div>
    </>
  );
}
