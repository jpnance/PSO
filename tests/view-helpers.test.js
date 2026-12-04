/**
 * Characterization test for the pure helpers in helpers/view.js.
 *
 * Runs every helper over a generated set of inputs and compares the results
 * to tests/view-helpers.golden.json, which records what the code produced
 * when the test was written. Any difference is a behavior change.
 *
 * Usage:
 *   node tests/view-helpers.test.js            # compare against golden file
 *   node tests/view-helpers.test.js --update   # rewrite golden file (only for intended changes)
 */

var fs = require('fs');
var path = require('path');
var view = require('../helpers/view');
var formatPick = require('../helpers/formatPick');

var goldenPath = path.join(__dirname, 'view-helpers.golden.json');

var results = {};

function record(name, args, fn) {
	var key = name + '(' + JSON.stringify(args) + ')';
	var value;
	try {
		value = fn.apply(null, args);
	}
	catch (err) {
		value = 'THROWS: ' + err.message;
	}
	results[key] = value === undefined ? 'undefined' : value;
}

// === Formatting helpers ===

[0, 5, -5, 1234, -163, 1000000, null, undefined].forEach(function(n) {
	record('formatMoney', [n], view.formatMoney);
	['+', '-', 'auto', 'bogus'].forEach(function(sign) {
		record('formatMoney', [n, { sign: sign }], view.formatMoney);
	});
});

[[10, 5], [10, 5, 0], [10, 5, 1], [0, 0]].forEach(function(args) {
	record('formatRecord', args, view.formatRecord);
});

[0, 1.5, 1234.567, -12.3, null].forEach(function(n) {
	record('formatPoints', [n], view.formatPoints);
});

[0, 1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111, 112].forEach(function(n) {
	record('ordinal', [n], view.ordinal);
	record('numberToWord', [n], view.numberToWord);
});

[[2023, 2026], [null, 2026], [2023, null], [2009, 2009], [2023, 2026, null], [2023, 2026, 40], [2000, 2005]].forEach(function(args) {
	record('formatContractYears', args, view.formatContractYears);
});

[[45, 2024, 2026], [45, null, 2026], [45, 2024, null], [0, 2024, 2025]].forEach(function(args) {
	record('formatContractDisplay', args, view.formatContractDisplay);
});

['2026-01-17T20:45:00Z', '2026-07-04T03:30:00Z', '2026-11-12T02:00:00Z'].forEach(function(iso) {
	var date = new Date(iso);
	record('formatDateISO', [iso], view.formatDateISO);
	record('formatDateTime', [iso], function() { return view.formatDateTime(date); });
	record('formatDateTimeLong', [iso], function() { return view.formatDateTimeLong(date); });
	record('formatDateLong', [iso], function() { return view.formatDateLong(date); });
	record('formatDateMedium', [iso], view.formatDateMedium);
	record('formatTime', [iso], function() { return view.formatTime(date); });
});
record('formatDateISO', [null], view.formatDateISO);
record('formatDateTime', [null], view.formatDateTime);

[5, -5, 0].forEach(function(n) {
	record('deltaClass', [n], view.deltaClass);
});

[['K', 'QB'], ['WR', 'RB'], ['DB', 'LB', 'DL'], ['XX', 'TE'], []].forEach(function(positions) {
	record('sortedPositions', [positions], view.sortedPositions);
	record('getPositionIndex', [positions], view.getPositionIndex);
	record('getPositionKey', [{ positions: positions }], view.getPositionKey);
});
record('getPositionIndex', [null], view.getPositionIndex);
record('getPositionKey', [{}], view.getPositionKey);

["Ja'Marr Chase", 'Amon-Ra St. Brown', 'Odell Beckham Jr.', 'Madonna', '', null].forEach(function(name) {
	record('shortenPlayerName', [name], view.shortenPlayerName);
});

[[], ['A'], ['A', 'B'], ['A', 'B', 'C'], null].forEach(function(items) {
	record('oxfordJoin', [items], view.oxfordJoin);
});

[null, {}, { slugs: [] }, { slugs: ['josh-allen-a3f2', 'old'] }].forEach(function(player) {
	record('playerUrl', [player], view.playerUrl);
});

['draft-select', 'fa-pickup', 'trade', 'expansion-draft-select', 'fa-cut', 'auction-ufa', 'auction-rfa-matched',
	'auction-rfa-unmatched', 'rfa-rights-lapsed', 'rfa-rights-conversion', 'contract', 'something-else'].forEach(function(type) {
	record('transactionCategory', [type], view.transactionCategory);
});

['Schexes', 'Mitch/Karsten', 'Patrick'].forEach(function(name) {
	record('isPluralName', [name], view.isPluralName);
});

[[1, 12], [14, 12], [24, 12], [11, 10], [37, 12]].forEach(function(args) {
	record('formatPickNumber', args, formatPick.formatPickNumber);
});

// === Trade text helpers ===

var assets = {
	star: { type: 'player', playerName: "Ja'Marr Chase", salary: 60 },
	scrub: { type: 'player', playerName: 'Amon-Ra St. Brown', salary: 8 },
	rfa: { type: 'rfa', playerName: 'Odell Beckham Jr.', salary: 0 },
	first: { type: 'pick', pickMain: '1st round pick', round: 1, season: 2027 },
	second: { type: 'pick', pickMain: '2nd round pick', round: 2, season: 2026, pickNumber: 14 },
	firstNumbered: { type: 'pick', pickMain: 'Pick 1.04', round: 1, season: 2026, pickNumber: 4 },
	fifth: { type: 'pick', pickMain: '5th round pick', round: 5, season: 2027 },
	cashNext: { type: 'cash', cashMain: '$25', cashContext: 'from Luke in 2027', amount: 25, season: 2027 },
	cashNow: { type: 'cash', cashMain: '$10', cashContext: 'from Luke in 2026', amount: 10, season: 2026 },
	cashOld: { type: 'cash', cashMain: '$7', cashContext: 'from Luke in 2025', amount: 7, season: 2025 },
	nothing: { type: 'nothing', display: 'Nothing' }
};

var assetSets = {
	star: ['star'],
	twoPlayers: ['star', 'scrub'],
	rfa: ['rfa'],
	first: ['first'],
	twoFirsts: ['first', 'firstNumbered'],
	picksMixed: ['first', 'second', 'fifth'],
	fifthOnly: ['fifth'],
	cash: ['cashNext'],
	cashTwoSeasons: ['cashNext', 'cashNow'],
	cashOld: ['cashOld'],
	playerAndCash: ['scrub', 'cashNext'],
	kitchenSink: ['star', 'rfa', 'first', 'second', 'fifth', 'cashNext', 'cashNow'],
	nothing: ['nothing'],
	empty: []
};

function party(name, setName) {
	return {
		regimeName: name,
		assets: assetSets[setName].map(function(key) { return assets[key]; })
	};
}

var setNames = Object.keys(assetSets);
var statuses = ['hypothetical', 'pending', 'accepted', 'rejected', 'canceled', 'expired', 'executed'];

setNames.forEach(function(setName) {
	var p = party('Patrick', setName);
	record('formatPartyAssets', [setName], function() { return view.formatPartyAssets(p); });
	record('formatPartyAssets', [setName, 'shorten'], function() { return view.formatPartyAssets(p, { shorten: true }); });
	record('summarizeTradeAssets', [setName], function() { return view.summarizeTradeAssets(p); });
	record('formatPicksGrouped', [setName], function() {
		return view.formatPicksGrouped(p.assets.filter(function(a) { return a.type === 'pick'; }));
	});
});

setNames.forEach(function(a) {
	setNames.forEach(function(b) {
		var parties = [party('Patrick', a), party('Schexes', b)];
		var label = [a, b];

		['executed', 'hypothetical'].forEach(function(status) {
			[2026, 2027].forEach(function(auctionSeason) {
				var options = { status: status, auctionSeason: auctionSeason, tradeYear: 2026 };
				record('tradeOgTitle', label.concat([status, auctionSeason]), function() { return view.tradeOgTitle(parties, options); });
				record('tradeOgPlainEnglish', label.concat([status, auctionSeason]), function() { return view.tradeOgPlainEnglish(parties, options); });
			});
		});

		record('tradeOgDescription', label, function() { return view.tradeOgDescription(parties); });
		record('tradeOgDescription', label.concat(['maxLength 40']), function() { return view.tradeOgDescription(parties, { maxLength: 40 }); });
	});
});

statuses.concat(['bogus']).forEach(function(status) {
	var parties = [party('Patrick', 'twoPlayers'), party('Luke', 'picksMixed')];
	record('tradeOgTitle', ['status', status], function() { return view.tradeOgTitle(parties, { status: status, auctionSeason: 2026, tradeYear: 2026 }); });
	record('tradeOgPlainEnglish', ['status', status], function() { return view.tradeOgPlainEnglish(parties, { status: status, auctionSeason: 2026, tradeYear: 2026 }); });
});

[['star', 'first', 'cash'], ['kitchenSink', 'nothing', 'cashTwoSeasons'], ['rfa', 'twoFirsts', 'fifthOnly']].forEach(function(sets) {
	var parties = [party('Patrick', sets[0]), party('Luke', sets[1]), party('Mitch/Karsten', sets[2])];
	record('tradeOgTitle', ['three-way'].concat(sets), function() { return view.tradeOgTitle(parties, { status: 'executed', auctionSeason: 2026, tradeYear: 2026 }); });
	record('tradeOgPlainEnglish', ['three-way'].concat(sets), function() { return view.tradeOgPlainEnglish(parties, { status: 'executed', auctionSeason: 2026, tradeYear: 2026 }); });
	record('tradeOgDescription', ['three-way'].concat(sets), function() { return view.tradeOgDescription(parties); });
});

record('tradeOgTitle', ['no parties'], function() { return view.tradeOgTitle([], { status: 'hypothetical' }); });
record('tradeOgTitle', ['one party'], function() { return view.tradeOgTitle([party('Patrick', 'star')], {}); });
record('tradeOgPlainEnglish', ['no parties'], function() { return view.tradeOgPlainEnglish([], {}); });
record('tradeOgDescription', ['no parties'], function() { return view.tradeOgDescription([]); });

// === Compare ===

if (process.argv.includes('--update')) {
	fs.writeFileSync(goldenPath, JSON.stringify(results, null, '\t') + '\n');
	console.log('Wrote ' + Object.keys(results).length + ' results to ' + path.basename(goldenPath));
	process.exit(0);
}

var golden = JSON.parse(fs.readFileSync(goldenPath, 'utf8'));
var keys = Object.keys(Object.assign({}, golden, results));
var failures = keys.filter(function(key) {
	return JSON.stringify(golden[key]) !== JSON.stringify(results[key]);
});

failures.slice(0, 20).forEach(function(key) {
	console.log('✗', key);
	console.log('  Expected:', JSON.stringify(golden[key]));
	console.log('  Actual:  ', JSON.stringify(results[key]));
});

console.log((keys.length - failures.length) + ' passed, ' + failures.length + ' failed');
process.exit(failures.length ? 1 : 0);
