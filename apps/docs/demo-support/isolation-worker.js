// The default scope is the demos directory, leaving all Starlight pages alone.
self.addEventListener('activate', event => {
	event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', event => {
	const { request } = event;
	if (request.destination !== 'document' && request.destination !== 'worker') {
		return;
	}
	if (!request.url.startsWith(self.registration.scope)) {
		return;
	}

	event.respondWith(fetch(request).then(response => {
		const headers = new Headers(response.headers);
		headers.set('Cross-Origin-Opener-Policy', 'same-origin');
		headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers,
		});
	}));
});
