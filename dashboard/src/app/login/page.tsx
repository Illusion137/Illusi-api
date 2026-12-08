import type { Metadata } from 'next';
import { Wordmark } from '@/components/brand';
import { SignInForm } from './sign_in_form';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
	const { next } = await searchParams;
	return (
		<main className="grid min-h-svh place-items-center px-4">
			<div className="w-full max-w-[340px]">
				<div className="mb-10 flex items-baseline gap-2">
					<Wordmark className="text-[34px]" />
					<span className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted-foreground">admin</span>
				</div>
				<SignInForm next={typeof next === 'string' ? next : ''} />
				<p className="mt-10 text-[12px] text-muted-foreground">
					Reachable only on the tailnet. Sign in with an Illusi admin account.
				</p>
			</div>
		</main>
	);
}
