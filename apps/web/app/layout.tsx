import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';

export const metadata: Metadata = {
  title: 'Bid Takeoff Assistant',
  description: 'Extract, review and post sheet metal takeoffs from bid documents.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <Link href="/" className="brand">
            <span className="brand-mark">BTA</span> Bid Takeoff Assistant
          </Link>
          <span className="topbar-note">Every number traced to its source. Nothing posts without an estimator.</span>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
