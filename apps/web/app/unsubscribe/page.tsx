export default async function Unsubscribe({
  searchParams,
}: {
  searchParams: Promise<{ t?: string }>;
}) {
  const { t } = await searchParams;
  return (
    <main className="wrap message">
      <h1>להסיר אתכם מהרשימה?</h1>
      <p>ההסרה מיידית, ולא יישלחו אליכם עוד מיילים.</p>
      <form method="post" action="/api/unsubscribe">
        <input type="hidden" name="t" value={t ?? ''} />
        <button type="submit">הסרה מהרשימה</button>
      </form>
    </main>
  );
}
