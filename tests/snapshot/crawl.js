// Crawls the snapshot server and writes every response to disk.
//
// Usage (run inside the snapshot container by run.sh):
//   node tests/snapshot/crawl.js <output-dir> <full|phase>
//
// Each response is saved with its status, redirect location, and content type
// above the body, so redirects and error codes are compared as well as HTML.

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

var fs = require('fs');
var path = require('path');
var mongoose = require('mongoose');
var config = require('./config');

var Franchise = require('../../models/Franchise');
var Regime = require('../../models/Regime');
var Person = require('../../models/Person');
var Contract = require('../../models/Contract');
var Player = require('../../models/Player');
var Pick = require('../../models/Pick');
var Proposal = require('../../models/Proposal');
var Transaction = require('../../models/Transaction');
var LeagueConfig = require('../../models/LeagueConfig');
var SleeperReview = require('../../models/SleeperReview');

var outDir = process.argv[2];
var mode = process.argv[3] || 'full';
var baseUrl = 'https://127.0.0.1:' + config.webPort;

var cookies = {
	anon: null,
	owner: 'sessionKey=owner.' + config.ownerUsername,
	admin: 'sessionKey=admin.' + config.ownerUsername
};

var ALL = ['anon', 'owner', 'admin'];

function range(start, end) {
	var values = [];
	for (var i = start; i <= end; i++) {
		values.push(i);
	}
	return values;
}

function everyNth(items, n) {
	return items.filter(function(item, i) { return i % n === 0; });
}

async function buildUrls() {
	var leagueConfig = await LeagueConfig.findById('pso').lean();
	var season = leagueConfig.season;
	var seasons = range(2008, season);

	var franchises = await Franchise.find({}).sort({ rosterId: 1 }).lean();
	var rosterIds = franchises.map(function(f) { return f.rosterId; });
	var regimes = await Regime.find({}).sort({ displayName: 1 }).lean();
	var people = await Person.find({}).sort({ username: 1 }).lean();
	var proposals = await Proposal.find({}).sort({ publicId: 1 }).lean();
	var trades = await Transaction.find({ type: 'trade' }, { tradeId: 1 }).sort({ tradeId: 1 }).lean();
	var tradeIds = trades.map(function(t) { return t.tradeId; });

	var contracts = await Contract.find({}, { playerId: 1 }).sort({ playerId: 1 }).lean();
	var contractedIds = contracts.map(function(c) { return c.playerId; });
	var contractedPlayers = await Player.find({ _id: { $in: contractedIds } }, { slugs: 1 }).sort({ _id: 1 }).lean();
	var otherPlayers = await Player.find({ _id: { $nin: contractedIds }, 'slugs.0': { $exists: true } }, { slugs: 1 }).sort({ _id: 1 }).lean();
	var playerSample = contractedPlayers.concat(everyNth(otherPlayers, 20)).filter(function(p) { return p.slugs && p.slugs.length; });

	var picks = await Pick.find({ season: season, status: 'available' }).sort({ round: 1, _id: 1 }).limit(2).lean();
	var rookies = await Player.find({ rookieYear: season }).sort({ _id: 1 }).limit(1).lean();
	var sleeperReviews = await SleeperReview.find({}).sort({ _id: 1 }).lean();

	var urls = [];

	function add(paths, auths) {
		[].concat(paths).forEach(function(p) {
			urls.push({ path: p, auths: auths || ALL });
		});
	}

	// Pages whose output depends on the phase or the viewer: crawled in every phase
	add([
		'/',
		'/league',
		'/franchises',
		'/calendar',
		'/rfa',
		'/ufa',
		'/cuts',
		'/standings',
		'/schedule',
		'/timeline',
		'/draft',
		'/rookies',
		'/jaguar',
		'/auction/results',
		'/trades',
		'/trade-machine',
		'/proposals/does-not-exist',
		'/admin',
		'/admin/schedule',
		'/admin/advance-season',
		'/admin/transfer-franchise',
		'/admin/rosters',
		'/admin/contracts',
		'/admin/transactions',
		'/admin/process-trade',
		'/admin/proposals',
		'/admin/draft/live',
		'/auction/admin'
	]);
	add(rosterIds.map(function(id) { return '/franchises/' + id; }));
	add(rosterIds.map(function(id) { return '/franchises/' + id + '/budget'; }));
	add(proposals.map(function(p) { return '/proposals/' + p.publicId; }));
	add(proposals.map(function(p) { return '/trade-machine?from=' + p.publicId; }));
	if (contractedPlayers.length) {
		add('/trade-machine?player=' + contractedPlayers[0]._id, ['owner', 'admin']);
	}

	if (mode !== 'full') {
		return urls;
	}

	// Phase-independent pages: crawled once, mostly anonymously
	add(['/components', '/sunk', '/rules', '/login', '/scuttlebot', '/players/does-not-exist-0000']);
	add(['no-token', 'not-found', 'invalid-email', 'no-user', 'retrieve-failed', 'unknown'].map(function(e) { return '/login?error=' + e; }), ['anon']);
	add('/login?success=email-sent', ['anon']);

	add(['allen', 'josh allen', 'smith', 'patrick', 'schex', 'trade', 'zzzzqqq', 'a'].map(function(q) {
		return '/league/search?q=' + encodeURIComponent(q);
	}));

	rosterIds.forEach(function(id) {
		add('/franchises/' + id + '/schedule', ['anon']);
		seasons.forEach(function(s) {
			add('/franchises/' + id + '/schedule/' + s, ['anon']);
		});
	});

	seasons.forEach(function(s) {
		add(['/standings/' + s, '/schedule/' + s], ['anon']);
		range(1, 17).forEach(function(w) {
			add('/schedule/' + s + '/' + w, ['anon']);
		});
	});

	range(2008, season + 1).forEach(function(s) {
		add(['/draft/' + s, '/rookies/' + s, '/cuts/' + s, '/auction/results/' + s], ['anon']);
	});

	// Jaguar data starts in 2012; earlier seasons crash the server (see doc/refactoring-findings.md)
	range(2012, season).forEach(function(s) {
		add('/jaguar/' + s, ['anon']);
	});
	add('/cuts?animate=1', ['anon']);

	add(tradeIds.map(function(id) { return '/trades/' + id; }), ['anon']);
	add(everyNth(tradeIds, 40).map(function(id) { return '/trades/' + id; }), ['owner', 'admin']);
	add(['/trades?page=2', '/trades?page=5'], ['anon']);

	var franchiseId = franchises[0]._id.toString();
	var regimeId = regimes[0]._id.toString();
	var personId = people[0]._id.toString();
	add([
		'/trades?franchises=' + franchiseId,
		'/trades?franchises=' + franchiseId + ',' + franchises[1]._id,
		'/trades?regimes=' + regimeId,
		'/trades?people=' + personId,
		'/trades?people=' + personId + '&showPastPeople=1',
		'/trades?showPastRegimes=1',
		'/trades?assets=pick',
		'/trades?assets=cash,rfa',
		'/trades?rounds=1',
		'/trades?positions=QB,WR',
		'/trades?seasons=2020,2021',
		'/trades?franchises=' + franchiseId + '&assets=player&positions=RB&seasons=2019',
		'/trades?page=2&assets=pick'
	], ['owner']);

	add(playerSample.map(function(p) { return '/players/' + p.slugs[0]; }), ['anon']);
	add(everyNth(playerSample, 25).map(function(p) { return '/players/' + p.slugs[0]; }), ['owner', 'admin']);

	// Admin-only pages
	add([
		'/admin/sanity',
		'/admin/sleeper-transactions',
		'/admin/players',
		'/admin/players?q=allen',
		'/admin/players?filter=historical',
		'/admin/players?filter=no-position',
		'/admin/players/new',
		'/admin/trades',
		'/admin/trades?q=allen',
		'/admin/people',
		'/admin/people/new',
		'/admin/transactions?page=2',
		'/admin/transactions?type=trade',
		'/admin/transactions?source=manual',
		'/admin/transactions?rollback=success&message=Done',
		'/admin/prep',
		'/admin/prep/data',
		'/admin/draft/live/search?q=a',
		'/admin/draft/live/search?q=jo',
		'/admin/draft/live/confirm-pass',
		'/admin/draft/live/confirm-pass-all?ownerName=Patrick',
		'/auction/admin/search?q=allen',
		'/auction/admin/preview-remove?owner=Patrick',
		'/auction/admin/preview-remove?owner=Luke'
	], ['admin']);
	add(people.map(function(p) { return '/admin/people/' + p._id; }), ['admin']);
	add(everyNth(playerSample, 15).map(function(p) { return '/admin/players/' + p._id; }), ['admin']);
	add(everyNth(trades, 30).map(function(t) { return '/admin/trades/' + t._id; }), ['admin']);
	if (rookies.length && picks.length) {
		add('/admin/draft/live/salary?playerId=' + rookies[0]._id + '&pickId=' + picks[0]._id, ['admin']);
	}
	add(['2025', '2026'].map(function(s) { return '/admin/sleeper-transactions?season=' + s + '&week=3'; }), ['admin']);
	sleeperReviews.forEach(function(r) {
		if (r.sleeperTransactionId) {
			add('/admin/sleeper-transactions/' + r.sleeperTransactionId + '/replace?season=' + r.season + '&week=' + r.week, ['admin']);
		}
	});

	return urls;
}

function fileNameFor(urlPath) {
	return urlPath.replace(/[^a-zA-Z0-9._-]/g, function(c) {
		return '%' + c.charCodeAt(0).toString(16).padStart(2, '0');
	}) + '.html';
}

async function fetchOne(entry, auth) {
	var headers = {};
	if (cookies[auth]) {
		headers.Cookie = cookies[auth];
	}

	var response = await fetch(baseUrl + entry.path, { headers: headers, redirect: 'manual' });
	var body = await response.text();

	var output = [
		'STATUS ' + response.status,
		'LOCATION ' + (response.headers.get('location') || ''),
		'CONTENT-TYPE ' + (response.headers.get('content-type') || ''),
		'',
		body
	].join('\n');

	var dir = path.join(outDir, auth);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, fileNameFor(entry.path)), output);
}

async function main() {
	var urls = await buildUrls();
	await mongoose.disconnect();

	var jobs = [];
	urls.forEach(function(entry) {
		entry.auths.forEach(function(auth) {
			jobs.push({ entry: entry, auth: auth });
		});
	});

	// Proposal views can write to the database (expiry, lapsed acceptance
	// windows), so they run one at a time, in order, before everything else.
	var serial = jobs.filter(function(j) { return /proposal|trade-machine/.test(j.entry.path); });
	var parallel = jobs.filter(function(j) { return !/proposal|trade-machine/.test(j.entry.path); });

	for (var i = 0; i < serial.length; i++) {
		await fetchOne(serial[i].entry, serial[i].auth);
	}

	var next = 0;
	async function worker() {
		while (next < parallel.length) {
			var job = parallel[next++];
			await fetchOne(job.entry, job.auth);
		}
	}

	var workers = [];
	for (var w = 0; w < 6; w++) {
		workers.push(worker());
	}
	await Promise.all(workers);

	console.log('Crawled ' + jobs.length + ' responses (' + urls.length + ' URLs) into ' + outDir);
}

mongoose.connect(process.env.MONGODB_URI)
	.then(main)
	.catch(function(err) {
		console.error(err);
		process.exit(1);
	});
