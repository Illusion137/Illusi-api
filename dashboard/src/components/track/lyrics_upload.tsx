'use client';

import { UploadIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { ClientApiError, admin } from '@/lib/client_api';

/** What the API stores pasted text as; it tells the formats apart the same way. */
function detected(text: string) {
	if (/<tt[\s>]/u.test(text)) return 'TTML';
	if (/^\s*\[\d+:\d{1,2}(?:[.:]\d+)?\]/mu.test(text)) return /<\d+:\d{1,2}(?:[.:]\d+)?>/u.test(text) ? 'enhanced LRC' : 'LRC';
	return 'plain text';
}

/** Upload a TTML, LRC or plain-text file (or paste one) as the admin's own lyrics version of the track. */
export function LyricsUpload({ track_id }: { track_id: string }) {
	const router = useRouter();
	const [open, set_open] = useState(false);
	const [text, set_text] = useState('');
	const [busy, set_busy] = useState(false);
	const load = async (file: File | undefined) => {
		if (!file) return;
		if (file.size > 1_000_000) {
			toast.error('That file is over 1 MB');
			return;
		}
		set_text(await file.text());
	};
	const save = async () => {
		set_busy(true);
		try {
			const r = await admin<{ format: string; sync_type: string }>(`/tracks/${track_id}/lyrics`, { method: 'PUT', body: { raw_content: text } });
			toast.success(`Stored as ${r.format.toLowerCase()} · ${r.sync_type.toLowerCase()} sync`);
			set_open(false);
			set_text('');
			router.refresh();
		} catch (err) {
			const reason = err instanceof ClientApiError ? (err.body as { reason?: string } | null)?.reason : undefined;
			toast.error(reason ? `${(err as Error).message}: ${reason}` : (err as Error).message);
		} finally {
			set_busy(false);
		}
	};
	return (
		<>
			<Button variant="ghost" size="xs" onClick={() => set_open(true)}><UploadIcon />Upload</Button>
			<Dialog open={open} onOpenChange={set_open}>
				<DialogContent className="sm:max-w-[640px]">
					<DialogHeader><DialogTitle>Upload lyrics</DialogTitle></DialogHeader>
					<p className="text-[12px] text-muted-foreground">
						TTML, LRC (word-stamped too) or plain text. Stored as your own version of this track, replacing your previous upload, and ranked with the others.
					</p>
					<input
						type="file"
						accept=".ttml,.xml,.lrc,.elrc,.txt,application/ttml+xml,text/plain"
						onChange={e => void load(e.target.files?.[0])}
						className="text-[12px] file:mr-3 file:rounded-md file:border file:bg-transparent file:px-2 file:py-1 file:text-[12px] hover:file:bg-accent"
					/>
					<Textarea value={text} onChange={e => set_text(e.target.value)} placeholder="…or paste them here" className="h-64 font-mono text-[11px]" />
					<DialogFooter className="items-center">
						{text.trim() && <span className="mr-auto text-[12px] text-muted-foreground">Reads as {detected(text)}</span>}
						<Button variant="outline" onClick={() => set_open(false)}>Cancel</Button>
						<Button disabled={busy || !text.trim()} onClick={() => void save()}>Store</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}
