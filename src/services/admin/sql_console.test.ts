import { describe, expect, it, vi } from 'vitest';
import { body_of, cell } from './sql_console';

vi.mock('../../db', () => ({ db: {}, owner_database_url: () => undefined }));

describe('body_of', () => {
	it('drops a trailing semicolon, whitespace and comments so the text fits inside DECLARE', () => {
		expect(body_of('select 1;')).toBe('select 1');
		expect(body_of('select 1 ;  \n-- done\n')).toBe('select 1');
		expect(body_of('select \';\'')).toBe('select \';\'');
	});

	it('keeps a second statement, which the extended protocol then refuses', () => {
		expect(body_of('select 1; delete from x;')).toBe('select 1; delete from x');
	});
});

describe('cell', () => {
	it('shortens what the browser shouldn\'t get whole', () => {
		expect(cell(Buffer.from('ab'))).toBe('\\x6162');
		expect(String(cell(Buffer.alloc(40)))).toMatch(/… \(40 bytes\)$/u);
		expect(String(cell('x'.repeat(20_000)))).toMatch(/… \(20000 chars\)$/u);
		expect(cell(new Date('2026-12-08T00:00:00Z'))).toBe('2026-12-08T00:00:00.000Z');
		expect(cell(10n)).toBe('10');
		expect(cell({ a: 1 })).toEqual({ a: 1 });
		expect(cell(null)).toBeNull();
	});
});
