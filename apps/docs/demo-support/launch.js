// GitHub Pages cannot set isolation headers on the first navigation. Wait for
// control before reloading so the demo only creates one world per visit.
const enableIsolation = async () => {
	if (window.crossOriginIsolated || !navigator.serviceWorker || navigator.serviceWorker.controller) {
		return false;
	}

	const workers = navigator.serviceWorker;
	await workers.register(new URL('./isolation-worker.js', import.meta.url));
	if (!workers.controller) {
		await new Promise(resolve => workers.addEventListener('controllerchange', resolve, { once: true }));
	}
	return Boolean(workers.controller);
};

// A blocked or stalled registration must still allow single-threaded play.
const TIMEOUT_MS = 5000;
const reload = await Promise.race([
	enableIsolation().catch(() => false),
	new Promise(resolve => setTimeout(() => resolve(false), TIMEOUT_MS)),
]);

if (reload) {
	location.reload();
} else {
	const { entry } = document.querySelector('script[data-entry]').dataset;
	await import(new URL(entry, document.baseURI).href);
}
