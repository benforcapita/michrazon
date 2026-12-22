import type { Metadata } from 'next';
import { Assistant, Karantina } from 'next/font/google';
import './globals.css';

// Fonts are downloaded at build time and served from our own domain.
const display = Karantina({
  subsets: ['hebrew', 'latin'],
  weight: '700',
  variable: '--font-display',
});
const body = Assistant({ subsets: ['hebrew', 'latin'], variable: '--font-body' });

export const metadata: Metadata = {
  title: 'מכרזון: המכרזים שמתאימים לכם, במייל',
  description: 'ניוזלטר של מכרזים ציבוריים, מותאם למקצוע שלכם.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="he" dir="rtl" className={`${display.variable} ${body.variable}`}>
      <body>
        <header>
          <div className="wrap">
            <a href="/" className="wordmark">
              מכרזון
            </a>
          </div>
        </header>
        {children}
        <footer>
          <div className="wrap">
            <p>
              מכרזון הוא שירות פרטי ואינו קשור לגוף ממשלתי. לפני הגשה יש לבדוק תמיד את מסמכי המכרז
              הרשמיים.
            </p>
            <p>אין באתר עוגיות או כלי מעקב.</p>
          </div>
        </footer>
      </body>
    </html>
  );
}
