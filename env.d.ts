declare namespace NodeJS {
	export interface ProcessEnv {
		DATABASE_URL: string;
		/** The browser sidecar for on-demand Genius lookups (src/config.ts); unset leaves Genius to the clients. */
		GENIUS_BROWSER_URL?: string;
	}
}
