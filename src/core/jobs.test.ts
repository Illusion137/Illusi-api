import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ row: { paused: false, settings: {}, run_now: false } }));
vi.mock('../db', () => {
	const chain = { from: () => chain, where: async () => [state.row] };
	return {
		db: {
			select: () => chain,
			insert: () => ({ values: () => ({ onConflictDoUpdate: async () => undefined, then: (r: (v: unknown) => void) => r(undefined) }) }),
			update: () => ({ set: () => ({ where: async () => undefined }) })
		}
	};
});
vi.mock('./events', () => ({ emit: vi.fn(), subscribe: () => () => undefined }));
vi.mock('./log', () => ({ logger: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }) }));

import { JobTracker, error_key } from './jobs';

describe('error_key', () => {
	it('groups the same failure across ids, numbers and quoted values', () => {
		const a = error_key('album 3f2c1a4e-1111-4222-8333-944445555666 failed: HTTP 503 from "https://x/1"');
		const b = error_key('album 00000000-1111-4222-8333-944445555777 failed: HTTP 502 from "https://y/2"');
		expect(a).toBe(b);
		expect(a).toBe('album <id> failed: HTTP <n> from <value>');
	});
});

describe('JobTracker', () => {
	it('waits at the gate while paused and goes on when resumed', async () => {
		state.row = { paused: true, settings: { batch: 5 }, run_now: false };
		const t = new JobTracker('cleanup');
		await t.started();
		expect(t.setting('batch', 1)).toBe(5);
		expect(t.setting('other', 7)).toBe(7);
		let passed = false;
		const gate = t.gate().then(() => { passed = true; });
		await new Promise(r => setTimeout(r, 10));
		expect(passed).toBe(false);
		state.row = { paused: false, settings: {}, run_now: false };
		await (t as unknown as { read_controls: () => Promise<void> }).read_controls();
		await gate;
		expect(passed).toBe(true);
		await t.stopped();
	});

	it('lets a paused loop past the gate when the process stops', async () => {
		state.row = { paused: true, settings: {}, run_now: false };
		const t = new JobTracker('cleanup');
		await t.started();
		const gate = t.gate();
		t.halt();
		await gate;
		await t.stopped();
	});

	it('calls the run-now handler once, unless paused', async () => {
		const t = new JobTracker('cleanup');
		const run = vi.fn();
		t.on_run_now(run);
		state.row = { paused: false, settings: {}, run_now: true };
		await t.started();
		expect(run).toHaveBeenCalledTimes(1);
		await t.stopped();
	});
});
