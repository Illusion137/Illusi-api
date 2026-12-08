'use client';

import { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { sign_in } from '@/lib/server/auth_actions';
import type { SignInState } from '@/lib/server/auth_actions';

export function SignInForm({ next }: { next: string }) {
	const [state, action, pending] = useActionState<SignInState, FormData>(sign_in, { error: null, email: '' });
	return (
		<form action={action} className="space-y-4">
			<input type="hidden" name="next" value={next} />
			<div className="space-y-1.5">
				<Label htmlFor="email">Email</Label>
				<Input id="email" name="email" type="email" autoComplete="username" defaultValue={state.email} required autoFocus />
			</div>
			<div className="space-y-1.5">
				<Label htmlFor="password">Password</Label>
				<Input id="password" name="password" type="password" autoComplete="current-password" required />
			</div>
			{state.error && <p role="alert" className="text-[12px] text-destructive">{state.error}</p>}
			<Button type="submit" className="w-full" disabled={pending}>{pending ? 'Signing in…' : 'Sign in'}</Button>
		</form>
	);
}
