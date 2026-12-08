import { describe, expect, it } from 'vitest';
import { parse_list_page } from '../media/remote';

describe('parse_list_page', () => {
	it('reads keys, sizes, dates and the continuation token', () => {
		const xml = `<?xml version="1.0"?><ListBucketResult><IsTruncated>true</IsTruncated>
			<Contents><Key>artwork/a&amp;b.jpg</Key><LastModified>2026-12-01T10:00:00.000Z</LastModified><Size>123</Size></Contents>
			<Contents><Key>x.m4a</Key><LastModified>2026-12-02T10:00:00.000Z</LastModified><Size>9</Size></Contents>
			<NextContinuationToken>tok/=</NextContinuationToken></ListBucketResult>`;
		const page = parse_list_page(xml);
		expect(page.objects).toEqual([
			{ key: 'artwork/a&b.jpg', size: 123, modified_at: new Date('2026-12-01T10:00:00.000Z') },
			{ key: 'x.m4a', size: 9, modified_at: new Date('2026-12-02T10:00:00.000Z') }
		]);
		expect(page.next).toBe('tok/=');
	});

	it('stops when the listing is complete', () => {
		expect(parse_list_page('<ListBucketResult><IsTruncated>false</IsTruncated><NextContinuationToken>x</NextContinuationToken></ListBucketResult>')).toEqual({ objects: [], next: null });
	});
});
