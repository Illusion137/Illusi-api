import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
	// Built into its own image (Dockerfile) and run with `node server.js`.
	output: 'standalone',
	// This folder is the app's root, not the repo's (whose lockfile Next would pick): server.js at the top of standalone/.
	outputFileTracingRoot: import.meta.dirname,
	poweredByHeader: false,
	experimental: {
		// The proxy (src/proxy.ts) buffers request bodies up to this; animated artwork uploads go up to the API's 200 MB.
		proxyClientMaxBodySize: '210mb'
	},
	devIndicators: { position: 'bottom-right' },
	turbopack: {
		root: import.meta.dirname,
		rules: {
			'*.css': { loaders: ['@tailwindcss/turbopack'], as: '*.css' }
		}
	},
	// Every page is per-admin and live, so nothing is prerendered or cached across requests.
	async headers() {
		return [{
			source: '/:path*',
			headers: [
				{ key: 'X-Frame-Options', value: 'DENY' },
				{ key: 'X-Content-Type-Options', value: 'nosniff' },
				{ key: 'Referrer-Policy', value: 'no-referrer' },
				{ key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' }
			]
		}];
	}
};

export default nextConfig;
