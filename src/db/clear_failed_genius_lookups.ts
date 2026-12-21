/**
 * One-off: forgets failed Genius lookups so Genius is tried again for those tracks (by the apps, and by the server's
 * on-demand lookup while server-side Genius is on): `npx tsx src/db/clear_failed_genius_lookups.ts [--apply]`.
 * Without --apply it runs in a transaction, prints what it would delete and rolls back. Connects with
 * MIGRATE_DATABASE_URL (the owner role). Back up first (data/backups) when applying.
 *
 * A failed Genius lookup is a `track_lyrics_lookups_table` row with `service = 'GENIUS'` and status `NOT_FOUND`
 * (nothing found, or the found song was rejected as a mismatch), `ERROR` or `SKIPPED`. Rows of tracks that do have
 * stored Genius lyrics are kept, as are `FOUND` / `INSTRUMENTAL` rows, Genius lyrics themselves and every other
 * service's rows. Deleting the row makes Genius due again: a track with no lookup row for a service is "never tried".
 */
import { sql } from 'drizzle-orm';
import { db } from './index';
import { write_audit } from '../core/audit';

const apply = process.argv.includes('--apply');

class Rollback extends Error {}

/** The rows this deletes; `select` previews them, `delete` removes them. */
const FAILED_GENIUS_LOOKUPS = sql`
	l.service = 'GENIUS'
	and l.status in ('NOT_FOUND', 'ERROR', 'SKIPPED')
	and not exists (select 1 from track_lyrics_table v where v.track_id = l.track_id and v.service = 'GENIUS')`;

async function main() {
	try {
		await db.transaction(async (tx) => {
			const by_status = (await tx.execute<{ status: string; rows: number }>(sql`
				select l.status::text as status, count(*)::int as rows from track_lyrics_lookups_table l
				where ${FAILED_GENIUS_LOOKUPS} group by l.status order by l.status`)).rows;
			const [kept] = (await tx.execute<{ with_lyrics: number; succeeded: number }>(sql`
				select
					(select count(*)::int from track_lyrics_lookups_table l where l.service = 'GENIUS' and l.status in ('NOT_FOUND', 'ERROR', 'SKIPPED')
						and exists (select 1 from track_lyrics_table v where v.track_id = l.track_id and v.service = 'GENIUS')) as with_lyrics,
					(select count(*)::int from track_lyrics_lookups_table l where l.service = 'GENIUS' and l.status in ('FOUND', 'INSTRUMENTAL')) as succeeded`)).rows;
			const [{ deleted }] = (await tx.execute<{ deleted: number }>(sql`
				with gone as (delete from track_lyrics_lookups_table l where ${FAILED_GENIUS_LOOKUPS} returning 1) select count(*)::int as deleted from gone`)).rows;
			for (const r of by_status) console.log(`GENIUS ${r.status}: ${r.rows}`);
			console.log(`deleting ${deleted} failed Genius lookups; keeping ${kept.with_lyrics} failed ones on tracks with Genius lyrics and ${kept.succeeded} FOUND/INSTRUMENTAL`);
			await write_audit(tx, { action: 'clear_failed_genius_lookups', actor: 'admin', details: { deleted, by_status: Object.fromEntries(by_status.map(r => [r.status, r.rows])), kept } });
			if (!apply) throw new Rollback();
		});
		console.log('applied');
	} catch (err) {
		if (!(err instanceof Rollback)) throw err;
		console.log('dry run: rolled back (pass --apply to keep it)');
	} finally {
		await (db.$client as { end(): Promise<void> }).end();
	}
}

void main();
