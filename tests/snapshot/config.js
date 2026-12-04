// Shared settings for the HTML snapshot harness (see tests/snapshot/run.sh).

module.exports = {
	sourceDb: 'pso',
	snapshotDb: 'pso_snapshot',
	webPort: 9529,
	authPort: 9600,
	ownerUsername: 'patrick-nance',

	// Each phase restores the frozen database, seeds fixtures relative to `now`,
	// restarts the snapshot server with the clock pinned to `now`, and crawls.
	// The first phase gets the full crawl; the rest re-crawl the phase-sensitive pages.
	phases: [
		{ name: 'post-deadline', now: '2026-12-02T18:00:00.000Z', full: true },
		{ name: 'early-offseason', now: '2026-03-15T17:00:00.000Z' },
		{ name: 'pre-season', now: '2026-08-25T17:00:00.000Z' },
		{ name: 'regular-season', now: '2026-10-01T17:00:00.000Z' },
		{ name: 'playoff-fa', now: '2026-12-28T17:00:00.000Z' },
		{ name: 'dead-period', now: '2027-01-10T17:00:00.000Z' }
	]
};
