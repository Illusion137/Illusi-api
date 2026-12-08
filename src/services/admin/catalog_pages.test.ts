import { describe, expect, it, vi } from 'vitest';

vi.mock('../../db', () => ({ db: {} }));
vi.mock('../animated_artwork', () => ({ process_album: vi.fn() }));

const { downsample } = await import('./catalog_pages');

describe('downsample', () => {
	it('keeps short curves and nulls as they are', () => {
		expect(downsample(null, 4)).toBeNull();
		expect(downsample([], 4)).toEqual([]);
		expect(downsample([0.1, 0.2], 4)).toEqual([0.1, 0.2]);
	});

	it('keeps the peak of every bucket', () => {
		expect(downsample([0, 0.9, 0, 0, 0.2, 0.1, 0, 0], 4)).toEqual([0.9, 0, 0.2, 0]);
		expect(downsample(Array.from({ length: 1000 }, (_, i) => (i === 777 ? 1 : 0)), 10)).toEqual([0, 0, 0, 0, 0, 0, 0, 1, 0, 0]);
	});
});
