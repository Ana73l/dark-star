import type { APIRoute } from 'astro';

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

export const GET: APIRoute = () => {
	const summaryPath = '../../coverage/coverage-summary.json';
	let coverage = 'pending';
	if (existsSync(summaryPath)) {
		const percentage = JSON.parse(readFileSync(summaryPath, 'utf8')).total.lines.pct;
		assert(Number.isFinite(percentage) && percentage >= 0 && percentage <= 100, 'Invalid Vitest line coverage');
		coverage = `${percentage.toFixed(1)}%`;
	}

	const badge = `<svg xmlns="http://www.w3.org/2000/svg" width="112" height="20" role="img" aria-label="Line coverage ${coverage}">
	<title>Vitest line coverage ${coverage}</title>
	<defs><clipPath id="rounded"><rect width="112" height="20" rx="3"/></clipPath></defs>
	<g clip-path="url(#rounded)">
		<rect width="112" height="20" fill="#424752"/>
		<rect x="62" width="50" height="20" fill="#6844b2"/>
	</g>
	<g fill="#fff" font-family="Verdana, sans-serif" font-size="11" text-anchor="middle">
		<text x="31" y="14">coverage</text>
		<text x="87" y="14">${coverage}</text>
	</g>
</svg>`;

	return new Response(badge, { headers: { 'Content-Type': 'image/svg+xml' } });
};
