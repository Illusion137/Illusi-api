declare namespace NodeJS {
	export interface ProcessEnv {
		DATABASE_URL: string;
		/** Server-side Genius (src/config.ts): `auto` (default) or `off`. */
		GENIUS_SERVER?: 'auto' | 'off';
		/** curl-impersonate, the primary server-side Genius transport; set by the Docker image. */
		GENIUS_CURL_BIN?: string;
		/** The optional browser sidecar, a fallback for server-side Genius. */
		GENIUS_BROWSER_URL?: string;
	}
}
