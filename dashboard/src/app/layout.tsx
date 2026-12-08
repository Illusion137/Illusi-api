import type { Metadata } from 'next';
import { IBM_Plex_Mono, IBM_Plex_Sans } from 'next/font/google';
import localFont from 'next/font/local';
import { cookies } from 'next/headers';
import { Toaster } from '@/components/ui/sonner';
import './globals.css';

const plex_sans = IBM_Plex_Sans({ variable: '--font-plex-sans', subsets: ['latin'], weight: ['400', '500', '600'] });
const plex_mono = IBM_Plex_Mono({ variable: '--font-plex-mono', subsets: ['latin'], weight: ['400', '500'] });
/** The Illusi app's display face, for the wordmark only. */
const lemon = localFont({ variable: '--font-lemon', src: './fonts/LEMON.otf', display: 'block' });

export const metadata: Metadata = {
	title: { default: 'Illusi Admin', template: '%s · Illusi Admin' },
	robots: { index: false, follow: false }
};

export default async function RootLayout({ children }: LayoutProps<'/'>) {
	const theme = (await cookies()).get('theme')?.value === 'light' ? 'light' : 'dark';
	return (
		<html lang="en" className={`${plex_sans.variable} ${plex_mono.variable} ${lemon.variable} ${theme} h-full antialiased`}>
			<body className="min-h-full text-[13px] leading-5">
				{children}
				<Toaster position="bottom-right" />
			</body>
		</html>
	);
}
