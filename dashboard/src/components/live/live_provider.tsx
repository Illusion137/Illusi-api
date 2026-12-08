'use client';

import { createContext, use, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { LiveEvent, SystemStatus } from '@/lib/types';

export type Connection = 'connecting' | 'live' | 'offline';
interface Live { status: SystemStatus | null; events: LiveEvent[]; connection: Connection }

const LiveContext = createContext<Live>({ status: null, events: [], connection: 'connecting' });
const MAX_EVENTS = 200;

/**
 * One event stream per tab (`/api/events`): the latest status snapshot and the most recent domain events. The
 * browser's EventSource reconnects on its own; the stream ends every few minutes so it reopens with a fresh token.
 */
export function LiveProvider({ initial, children }: { initial: SystemStatus | null; children: ReactNode }) {
	const [status, set_status] = useState(initial);
	const [events, set_events] = useState<LiveEvent[]>([]);
	const [connection, set_connection] = useState<Connection>('connecting');

	useEffect(() => {
		const source = new EventSource('/api/events');
		source.onopen = () => set_connection('live');
		source.onerror = () => set_connection(source.readyState === EventSource.CLOSED ? 'offline' : 'connecting');
		source.addEventListener('status', (e) => {
			set_status(JSON.parse((e as MessageEvent<string>).data) as SystemStatus);
			set_connection('live');
		});
		source.addEventListener('event', (e) => {
			const event = JSON.parse((e as MessageEvent<string>).data) as LiveEvent;
			set_events(prev => [event, ...prev].slice(0, MAX_EVENTS));
		});
		return () => source.close();
	}, []);

	return <LiveContext value={{ status, events, connection }}>{children}</LiveContext>;
}

export function useLive(): Live {
	return use(LiveContext);
}
