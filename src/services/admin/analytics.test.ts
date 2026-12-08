import { describe, expect, it, vi } from 'vitest';
import { fold_ids } from './analytics';

vi.mock('../../db', () => ({ db: {} }));

describe('fold_ids', () => {
	it('turns ids in a path into route parameters', () => {
		expect(fold_ids('/api/v1/tracks/00000000-0000-4000-8000-000000000000/lyrics')).toBe('/api/v1/tracks/:id/lyrics');
		expect(fold_ids('/api/v1/media/00000000-0000-4000-8000-000000000000.m4a')).toBe('/api/v1/media/:id');
		expect(fold_ids('/api/v1/audit/42/undo')).toBe('/api/v1/audit/:n/undo');
		expect(fold_ids('/api/v1/v2things')).toBe('/api/v1/v2things');
	});
});
