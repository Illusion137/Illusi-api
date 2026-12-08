import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
	// Built into its own image (Dockerfile) and run with `node server.js`.
	output: 'standalone',
	poweredByHeader: false,
	devIndicators: { position: 'bottom-right' },
	turbopack: {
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
