export default async function Confirm({ searchParams }: { searchParams: Promise<{ t?: string }> }) {
  const { t } = await searchParams;
  return (
    <main className="wrap message">
      <h1>מאשרים את ההרשמה?</h1>
      <p>אחרי האישור תתחילו לקבל את רשימת המכרזים, בימים א׳ עד ה׳ בבוקר.</p>
      <form method="post" action="/api/confirm">
        <input type="hidden" name="t" value={t ?? ''} />
        <button type="submit">אישור ההרשמה</button>
      </form>
    </main>
  );
}
