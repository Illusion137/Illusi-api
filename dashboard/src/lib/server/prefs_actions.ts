'use server';

import { cookies } from 'next/headers';

export async function set_theme(theme: 'light' | 'dark'): Promise<void> {
	(await cookies()).set('theme', theme, { path: '/', maxAge: 365 * 86_400, sameSite: 'strict', httpOnly: false });
}
