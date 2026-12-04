var LeagueConfig = require('../../models/LeagueConfig');
var Franchise = require('../../models/Franchise');
var Person = require('../../models/Person');
var Regime = require('../../models/Regime');
var Contract = require('../../models/Contract');
var Budget = require('../../models/Budget');
var Pick = require('../../models/Pick');
var Player = require('../../models/Player');
var Transaction = require('../../models/Transaction');
var Game = require('../../models/Game');
var Season = require('../../models/Season');
var standingsHelper = require('../../helpers/standings');
var scheduleHelper = require('../../helpers/schedule');
var transactionService = require('../transaction');
var { getPositionIndex, shortenPlayerName, formatMoney, formatContractYears, ordinal, isPluralName } = require('../../helpers/view');
var { formatPickMain } = require('../../helpers/formatPick');
var { isRfaRights, isPending, isSigned } = require('../../helpers/contract');
var { getRegime, getRegimeName, buildRegimeMap } = require('../../helpers/regime');

// Calendar helpers
function formatShortDate(date) {
	if (!date) return null;
	// Dates stored as actual timestamps, format in ET to show correct date
	var options = { month: 'short', day: 'numeric', timeZone: 'America/New_York' };
	return new Date(date).toLocaleDateString('en-US', options);
}
function isPast(date) {
	if (!date) return false;
	// Dates are stored as actual deadline timestamps, simple comparison works
	return new Date() >= new Date(date);
}
function formatRelativeDate(date) {
	if (!date) return null;
	
	// Get today's date and target date in ET
	var todayET = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
	var targetET = new Date(date).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
	
	// Parse as Date objects for diff calculation
	var todayParts = todayET.split('-');
	var targetParts = targetET.split('-');
	var today = new Date(todayParts[0], todayParts[1] - 1, todayParts[2]);
	var target = new Date(targetParts[0], targetParts[1] - 1, targetParts[2]);
	
	var diffMs = target - today;
	var diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));
	
	if (diffDays < 0) return null;
	if (diffDays === 0) return 'Today';
	if (diffDays === 1) return 'Tomorrow';
	if (diffDays < 7) return 'In ' + diffDays + ' days';
	
	var diffWeeks = Math.round(diffDays / 7);
	if (diffWeeks === 1) return 'In 1 week';
	if (diffWeeks < 5) return 'In ' + diffWeeks + ' weeks';
	
	var diffMonths = Math.round(diffDays / 30);
	if (diffMonths === 1) return 'In 1 month';
	return 'In ' + diffMonths + ' months';
}
function getUpcomingEvents(config) {
	var events = [
		{ key: 'tradeWindow', name: 'Trade Window Opens', date: config.tradeWindow },
		{ key: 'nflDraft', name: 'NFL Draft', date: config.nflDraft },
		{ key: 'cutDay', name: 'Cut Day', date: config.cutDay, tentative: config.cutDayTentative },
		{ key: 'draftDay', name: 'Draft Day', date: config.draftDay, tentative: config.draftDayTentative },
		{ key: 'contractsDue', name: 'Contracts Due', date: config.contractsDue, tentative: config.contractsDueTentative },
		{ key: 'faab', name: 'FAAB Begins', date: config.faab },
		{ key: 'nflSeason', name: 'NFL Season Kicks Off', date: config.nflSeason },
		{ key: 'tradeDeadline', name: 'Trade Deadline', date: config.tradeDeadline },
		{ key: 'playoffs', name: 'Playoffs Begin', date: config.playoffs },
		{ key: 'deadPeriod', name: 'Dead Period', date: config.deadPeriod }
	];

	// Filter to future events and format
	var upcoming = events
		.filter(function(e) { return e.date && !isPast(e.date); })
		.map(function(e) {
			return {
				name: e.name,
				date: e.date,
				shortDate: formatShortDate(e.date),
				relativeDate: formatRelativeDate(e.date),
				tentative: e.tentative || false
			};
		})
		.sort(function(a, b) { return new Date(a.date) - new Date(b.date); });

	return upcoming;
}
function getPhaseName(phase) {
	var names = {
		'dead-period': 'Dead Period',
		'early-offseason': 'Offseason',
		'pre-season': 'Pre-Season',
		'regular-season': 'Regular Season',
		'post-deadline': 'Post-Deadline',
		'playoff-fa': 'Playoff FA Period',
		'unknown': 'Unknown'
	};
	return names[phase] || phase;
}
async function getBudgetsForFranchise(franchiseId, currentSeason) {
	var seasons = [currentSeason, currentSeason + 1, currentSeason + 2];
	var budgets = await Budget.find({ 
		franchiseId: franchiseId, 
		season: { $in: seasons } 
	}).lean();
	
	// Build lookup by season
	var budgetBySeason = {};
	budgets.forEach(function(b) {
		budgetBySeason[b.season] = b;
	});
	
	// Return array
	return seasons.map(function(season) {
		var budget = budgetBySeason[season] || {
			season: season,
			baseAmount: 1000,
			payroll: 0,
			buyOuts: 0,
			cashIn: 0,
			cashOut: 0,
			available: 1000,
			recoverable: 0
		};
		
		return {
			season: budget.season,
			baseAmount: budget.baseAmount,
			payroll: budget.payroll,
			buyOuts: budget.buyOuts,
			cashIn: budget.cashIn,
			cashOut: budget.cashOut,
			available: budget.available,
			recoverable: budget.recoverable
		};
	});
}
async function getLeagueOverview(currentSeason) {
	var franchises = await Franchise.find({}).lean();
	var regimes = await Regime.find({}).populate('ownerIds').lean();
	
	var contracts = await Contract.find({}).populate('playerId').lean();
	
	// Load budgets for current season and next season
	var budgets = await Budget.find({ season: { $in: [currentSeason, currentSeason + 1] } }).lean();
	var budgetByFranchiseSeason = {};
	budgets.forEach(function(b) {
		var key = b.franchiseId.toString() + ':' + b.season;
		budgetByFranchiseSeason[key] = b;
	});
	
	// Load picks for upcoming draft (next available draft season)
	var picks = await Pick.find({ 
		season: { $gte: currentSeason },
		status: 'available'
	}).lean();
	
	// Build pick counts by franchise and season
	var pickCountsByFranchise = {};
	picks.forEach(function(p) {
		var fid = p.currentFranchiseId.toString();
		if (!pickCountsByFranchise[fid]) {
			pickCountsByFranchise[fid] = {};
		}
		if (!pickCountsByFranchise[fid][p.season]) {
			pickCountsByFranchise[fid][p.season] = 0;
		}
		pickCountsByFranchise[fid][p.season]++;
	});
	
	// Build franchise data
	var result = [];
	for (var i = 0; i < franchises.length; i++) {
		var franchise = franchises[i];
		var fid = franchise._id.toString();
		
		var regime = getRegime(regimes, fid, currentSeason);
		
		// Find roster (contracts for this franchise) - separate actual contracts from RFA rights
		var franchiseContracts = contracts.filter(function(c) { 
			return c.franchiseId.equals(franchise._id); 
		});
		
		var actualContracts = franchiseContracts.filter(function(c) { return !isRfaRights(c); });
		var rfaContracts = franchiseContracts.filter(function(c) { return isRfaRights(c); });
		
		var roster = actualContracts
			.map(function(c) {
				return {
					name: c.playerId ? c.playerId.name : 'Unknown',
					positions: c.playerId ? c.playerId.positions : [],
					salary: c.salary,
					startYear: c.startYear,
					endYear: c.endYear
				};
			})
			.sort(function(a, b) {
				var posA = getPositionIndex(a.positions);
				var posB = getPositionIndex(b.positions);
				if (posA !== posB) return posA - posB;
				return (b.salary || 0) - (a.salary || 0);
			});
		
		// Count positions and salary for distribution bars
		var positionCounts = { QB: 0, RB: 0, WR: 0, TE: 0, IDP: 0, K: 0 };
		var salaryCounts = { QB: 0, RB: 0, WR: 0, TE: 0, IDP: 0, K: 0 };
		roster.forEach(function(player) {
			var pos = player.positions[0];
			var salary = player.salary || 0;
			if (pos === 'QB') { positionCounts.QB++; salaryCounts.QB += salary; }
			else if (pos === 'RB') { positionCounts.RB++; salaryCounts.RB += salary; }
			else if (pos === 'WR') { positionCounts.WR++; salaryCounts.WR += salary; }
			else if (pos === 'TE') { positionCounts.TE++; salaryCounts.TE += salary; }
			else if (['DL', 'LB', 'DB'].includes(pos)) { positionCounts.IDP++; salaryCounts.IDP += salary; }
			else if (pos === 'K') { positionCounts.K++; salaryCounts.K += salary; }
		});
		
		// Get budget from Budget documents
		var budget = budgetByFranchiseSeason[fid + ':' + currentSeason] || {
			payroll: 0,
			available: 1000,
			buyOuts: 0
		};
		var nextBudget = budgetByFranchiseSeason[fid + ':' + (currentSeason + 1)] || {
			payroll: 0,
			available: 1000
		};
		
		// Find next draft season with picks
		var franchisePicks = pickCountsByFranchise[fid] || {};
		var nextDraftSeason = null;
		var nextDraftPickCount = 0;
		var draftSeasons = Object.keys(franchisePicks).map(Number).sort();
		if (draftSeasons.length > 0) {
			nextDraftSeason = draftSeasons[0];
			nextDraftPickCount = franchisePicks[nextDraftSeason];
		}
		
		result.push({
			_id: franchise._id,
			rosterId: franchise.rosterId,
			displayName: regime ? regime.displayName : 'Unknown',
			owners: regime ? Regime.sortOwnerNames(regime.ownerIds) : [],
			roster: roster,
			rosterCount: roster.length,
			rfaCount: rfaContracts.length,
			positionCounts: positionCounts,
			salaryCounts: salaryCounts,
			payroll: budget.payroll,
			available: budget.available,
			buyOuts: budget.buyOuts,
			nextYearAvailable: nextBudget.available,
			nextDraftSeason: nextDraftSeason,
			nextDraftPickCount: nextDraftPickCount
		});
	}
	
	// Sort by display name
	result.sort(function(a, b) {
		return a.displayName.localeCompare(b.displayName);
	});
	
	return result;
}
async function getFranchise(franchiseId, currentSeason) {
	var franchise = await Franchise.findById(franchiseId).lean();
	if (!franchise) return null;
	
	var fIdStr = franchiseId.toString();
	
	// Find all regimes that have had a tenure on this franchise
	var regimes = await Regime.find({ 'tenures.franchiseId': franchiseId })
		.populate('ownerIds')
		.lean();
	
	// Sort by most recent tenure for this franchise
	regimes.sort(function(a, b) {
		var aTenure = a.tenures.find(function(t) { return t.franchiseId.toString() === fIdStr; });
		var bTenure = b.tenures.find(function(t) { return t.franchiseId.toString() === fIdStr; });
		return (bTenure ? bTenure.startSeason : 0) - (aTenure ? aTenure.startSeason : 0);
	});
	
	var contracts = await Contract.find({ franchiseId: franchiseId })
		.populate('playerId')
		.lean();
	
	var picks = await Pick.find({ currentFranchiseId: franchiseId })
		.sort({ season: 1, round: 1 })
		.lean();
	
	// Get original franchise names for picks
	var allFranchises = await Franchise.find({}).lean();
	var allRegimes = await Regime.find({}).lean();
	
	var actualContracts = contracts.filter(function(c) { return !isRfaRights(c); });
	var rfaContracts = contracts.filter(function(c) { return isRfaRights(c); });
	
	var roster = actualContracts
		.map(function(c) {
			var salary = c.salary || 0;
			var startYear = c.startYear;
			var endYear = c.endYear;
			var yearsLeft = endYear ? Math.max(0, endYear - currentSeason + 1) : 0;
			
			// Calculate recoverable (salary - buyout) for current and future seasons
			function getRecoverable(cutSeason) {
				if (!endYear || endYear < cutSeason) return null;
				var buyOut = transactionService.computeBuyOutForSeason(salary, startYear, endYear, cutSeason, cutSeason);
				return salary - buyOut;
			}
			
		return {
			_id: c.playerId ? c.playerId._id : null,
			name: c.playerId ? c.playerId.name : 'Unknown',
			slug: c.playerId && c.playerId.slugs ? c.playerId.slugs[0] : null,
			positions: c.playerId ? c.playerId.positions : [],
			salary: salary,
			startYear: startYear,
			endYear: endYear,
			pendingEndYear: c.pendingEndYear || null,
			yearsLeft: yearsLeft,
			recoverable: getRecoverable(currentSeason),
			recoverable1: getRecoverable(currentSeason + 1),
			recoverable2: getRecoverable(currentSeason + 2),
			markedForCut: c.markedForCut || false
		};
		})
		.sort(function(a, b) {
			var posA = getPositionIndex(a.positions);
			var posB = getPositionIndex(b.positions);
			if (posA !== posB) return posA - posB;
			return (b.salary || 0) - (a.salary || 0);
		});
	
	var rfaRights = rfaContracts
		.map(function(c) {
		return {
			_id: c.playerId ? c.playerId._id : null,
			name: c.playerId ? c.playerId.name : 'Unknown',
			slug: c.playerId && c.playerId.slugs ? c.playerId.slugs[0] : null,
			positions: c.playerId ? c.playerId.positions : [],
			salary: null
		};
		})
		.sort(function(a, b) {
			var posA = getPositionIndex(a.positions);
			var posB = getPositionIndex(b.positions);
			if (posA !== posB) return posA - posB;
			return a.name.localeCompare(b.name);
		});
	
	var pickData = picks.map(function(p) {
		var originalOwner = getRegimeName(allRegimes, p.originalFranchiseId, p.season);
		var isOwn = p.originalFranchiseId.equals(p.currentFranchiseId);
		return {
			season: p.season,
			round: p.round,
			pickNumber: p.pickNumber,
			status: p.status,
			originalOwner: isOwn ? null : originalOwner
		};
	});
	
	var currentRegime = getRegime(regimes, fIdStr, currentSeason);
	
	// Get budgets from Budget documents
	var budgets = await getBudgetsForFranchise(franchise._id, currentSeason);
	
	// Expand regimes into one entry per tenure for this franchise
	// (a regime may have had multiple tenures on the same franchise)
	var regimesWithSortedOwners = [];
	regimes.forEach(function(r) {
		var matchingTenures = r.tenures.filter(function(t) {
			return t.franchiseId.toString() === fIdStr;
		});
		matchingTenures.forEach(function(tenure) {
			regimesWithSortedOwners.push({
				displayName: r.displayName,
				ownerIds: r.ownerIds,
				sortedOwnerNames: Regime.sortOwnerNames(r.ownerIds),
				startSeason: tenure.startSeason,
				endSeason: tenure.endSeason
			});
		});
	});
	// Sort by most recent first
	regimesWithSortedOwners.sort(function(a, b) {
		return (b.startSeason || 0) - (a.startSeason || 0);
	});
	
	return {
		_id: franchise._id,
		rosterId: franchise.rosterId,
		displayName: currentRegime ? currentRegime.displayName : 'Unknown',
		owners: currentRegime ? Regime.sortOwnerNames(currentRegime.ownerIds) : [],
		ownerIds: currentRegime ? currentRegime.ownerIds.map(function(o) { return o._id || o; }) : [],
		regimes: regimesWithSortedOwners,
		roster: roster,
		rosterCount: roster.length,
		rfaRights: rfaRights,
		budgets: budgets,
		picks: pickData
	};
}
async function getRecentActivity(currentSeason) {
	// Query recent transactions, excluding offseason cuts at the database level
	// Offseason cuts are FA transactions with drops (all isOffseason:true) and no adds
	var transactions = await Transaction.find({
		type: { $in: ['trade', 'fa'] },
		$or: [
			{ type: 'trade' },
			{ 'adds.0': { $exists: true } },
			{ 'drops.isOffseason': { $ne: true } }
		]
	}).sort({ timestamp: -1 }).limit(5).lean();

	// Check for current season cuts separately
	var seasonStart = new Date(currentSeason, 2, 1); // March 1
	var seasonEnd = new Date(currentSeason + 1, 2, 1); // March 1 next year

	var cutTransactions = await Transaction.find({
		type: 'fa',
		timestamp: { $gte: seasonStart, $lt: seasonEnd },
		'drops.isOffseason': true,
		$or: [{ adds: { $exists: false } }, { adds: { $size: 0 } }]
	}).lean();

	var cutsItem = null;
	if (cutTransactions.length > 0) {
		var totalCuts = 0;
		var totalRecovered = 0;
		var cutTimestamp = cutTransactions[0].timestamp;

		cutTransactions.forEach(function(tx) {
			if (tx.timestamp > cutTimestamp) cutTimestamp = tx.timestamp;
			(tx.drops || []).forEach(function(drop) {
				if (drop.isOffseason) {
					totalCuts++;
					var salary = drop.salary || 0;
					var buyout = 0;
					if (drop.buyOuts && drop.buyOuts.length > 0) {
						var entry = drop.buyOuts.find(function(bo) { return bo.season === currentSeason; });
						if (entry) buyout = entry.amount;
					}
					totalRecovered += salary - buyout;
				}
			});
		});

		cutsItem = {
			_isCutsItem: true,
			timestamp: cutTimestamp,
			season: currentSeason,
			totalCuts: totalCuts,
			totalRecovered: totalRecovered
		};
	}

	var playerIds = new Set();
	transactions.forEach(function(tx) {
		if (tx.playerId) playerIds.add(tx.playerId.toString());
		(tx.adds || []).forEach(function(a) { playerIds.add(a.playerId.toString()); });
		(tx.drops || []).forEach(function(d) { playerIds.add(d.playerId.toString()); });
		(tx.parties || []).forEach(function(p) {
			(p.receives.players || []).forEach(function(pl) { playerIds.add(pl.playerId.toString()); });
			(p.receives.rfaRights || []).forEach(function(r) { playerIds.add(r.playerId.toString()); });
		});
	});

	var pickLookups = [];
	transactions.forEach(function(tx) {
		(tx.parties || []).forEach(function(p) {
			(p.receives.picks || []).forEach(function(pk) {
				pickLookups.push({ season: pk.season, round: pk.round, originalFranchiseId: pk.originalFranchiseId });
			});
		});
	});

	var players = await Player.find({ _id: { $in: Array.from(playerIds) } }).select('name slugs').lean();
	var playerMap = {};
	players.forEach(function(p) {
		playerMap[p._id.toString()] = { name: p.name, slug: p.slugs && p.slugs[0] };
	});

	var pickMap = {};
	if (pickLookups.length > 0) {
		var pickQuery = pickLookups.map(function(pl) {
			return { season: pl.season, round: pl.round, originalFranchiseId: pl.originalFranchiseId };
		});
		var picks = await Pick.find({ $or: pickQuery }).select('season round originalFranchiseId pickNumber').lean();
		picks.forEach(function(pk) {
			var key = pk.season + '-' + pk.round + '-' + pk.originalFranchiseId.toString();
			pickMap[key] = pk.pickNumber;
		});
	}

	var allFranchises = await Franchise.find({}).lean();
	var franchiseRosterIds = {};
	allFranchises.forEach(function(f) { franchiseRosterIds[f._id.toString()] = f.rosterId; });

	var regimes = await Regime.find({}).lean();

	function playerLink(id) {
		var p = playerMap[id.toString()] || {};
		var name = p.name || 'Unknown';
		return p.slug ? '<a href="/players/' + p.slug + '">' + name + '</a>' : name;
	}

	function franchiseLinkForSeason(id, season) {
		var fid = id ? id.toString() : '';
		var name = getRegimeName(regimes, id, season);
		var rid = franchiseRosterIds[fid];
		return rid ? '<a href="/franchises/' + rid + '">' + name + '</a>' : name;
	}

	function formatFullDate(d) {
		return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
	}

	function oxfordJoin(arr) {
		if (arr.length <= 2) return arr.join(' and ');
		return arr.slice(0, -1).join(', ') + ', and ' + arr[arr.length - 1];
	}

	function txSeason(tx) {
		var month = tx.timestamp.getMonth();
		var year = tx.timestamp.getFullYear();
		return month >= 2 ? year : year - 1;
	}

	// Build display items from transactions
	var displayItems = transactions.map(function(tx) {
		var season = txSeason(tx);

		if (tx.type === 'trade') {
			var parties = tx.parties || [];

			function assetList(receives) {
				var list = [];
				(receives.players || []).forEach(function(pl) { list.push(playerLink(pl.playerId)); });
				(receives.rfaRights || []).forEach(function(r) { list.push(playerLink(r.playerId) + ' (RFA)'); });
				(receives.picks || []).forEach(function(pk) {
					var key = pk.season + '-' + pk.round + '-' + (pk.fromFranchiseId ? pk.fromFranchiseId.toString() : '');
					list.push(formatPickMain({ season: pk.season, round: pk.round, pickNumber: pickMap[key] }));
				});
				(receives.cash || []).forEach(function(c) { list.push(formatMoney(c.amount)); });
				return list.length > 0 ? list : ['nothing'];
			}

			var sides = parties.map(function(p) {
				var name = getRegimeName(regimes, p.franchiseId, season);
				var plural = isPluralName(name);
				return {
					regimeName: name,
					franchise: franchiseLinkForSeason(p.franchiseId, season),
					verb: plural ? 'receive' : 'receives',
					assets: oxfordJoin(assetList(p.receives))
				};
			}).sort(function(a, b) {
				return a.regimeName.localeCompare(b.regimeName);
			});

			return {
				category: 'trade',
				icon: 'fa-exchange',
				label: 'Trade #' + tx.tradeId,
				labelHref: tx.tradeId ? '/trades/' + tx.tradeId : null,
				sides: sides,
				date: formatFullDate(tx.timestamp),
				_timestamp: tx.timestamp
			};
		} else {
			var fname = '<strong>' + franchiseLinkForSeason(tx.franchiseId, season) + '</strong>';
			var addNames = (tx.adds || []).map(function(a) { return playerLink(a.playerId); });
			var dropNames = (tx.drops || []).map(function(d) { return playerLink(d.playerId); });
			var parts = [];
			if (addNames.length) parts.push('added ' + addNames.join(', '));
			if (dropNames.length) parts.push('dropped ' + dropNames.join(', '));

			return {
				category: 'fa',
				icon: 'fa-user-plus',
				summary: fname + ' ' + parts.join(', '),
				date: formatFullDate(tx.timestamp),
				_timestamp: tx.timestamp
			};
		}
	});

	// Add grouped cuts item if cuts exist for current season
	if (cutsItem) {
		displayItems.push({
			category: 'cuts',
			icon: 'fa-scissors',
			label: cutsItem.season + ' Offseason Cuts',
			labelHref: '/cuts/' + cutsItem.season,
			summary: cutsItem.totalCuts + ' players cut · ' + formatMoney(cutsItem.totalRecovered) + ' recovered',
			date: formatFullDate(cutsItem.timestamp),
			_timestamp: cutsItem.timestamp
		});
	}

	// Sort by timestamp descending and take first 5
	displayItems.sort(function(a, b) {
		return b._timestamp - a._timestamp;
	});

	return displayItems.slice(0, 5).map(function(item) {
		delete item._timestamp;
		return item;
	});
}
async function getBudgetOverview(currentSeason) {
	var seasons = [currentSeason, currentSeason + 1, currentSeason + 2];
	var budgets = await Budget.find({ season: { $in: seasons } }).lean();
	var allFranchises = await Franchise.find({}).lean();
	var regimes = await Regime.find({}).lean();

	var regimeNames = {};
	regimes.forEach(function(r) {
		r.tenures.forEach(function(t) {
			if (t.endSeason === null || t.endSeason >= currentSeason) {
				regimeNames[t.franchiseId.toString()] = r.displayName;
			}
		});
	});

	var rosterIds = {};
	allFranchises.forEach(function(f) { rosterIds[f._id.toString()] = f.rosterId; });

	var byFranchise = {};
	budgets.forEach(function(b) {
		var fid = b.franchiseId.toString();
		if (!byFranchise[fid]) {
			byFranchise[fid] = {};
		}
		byFranchise[fid][b.season] = b.available || 0;
	});

	var rows = Object.keys(byFranchise).map(function(fid) {
		return {
			displayName: regimeNames[fid] || 'Unknown',
			href: rosterIds[fid] ? '/franchises/' + rosterIds[fid] : null,
			seasons: seasons.map(function(s) {
				return byFranchise[fid][s] != null ? byFranchise[fid][s] : null;
			})
		};
	}).sort(function(a, b) {
		return a.displayName.localeCompare(b.displayName);
	});

	return { seasons: seasons, rows: rows };
}
async function getFranchiseSeasonHistory(franchiseId) {
	var seasons = await Season.find().sort({ _id: -1 }).lean();
	
	var history = [];
	
	seasons.forEach(function(seasonDoc) {
		if (!seasonDoc.standings) return;
		var standing = seasonDoc.standings.find(function(s) {
			return s.franchiseId === franchiseId;
		});
		
		if (standing) {
			history.push({
				season: seasonDoc._id,
				rank: standing.rank,
				wins: standing.wins,
				losses: standing.losses,
				ties: standing.ties,
				pointsFor: standing.pointsFor,
				playoffSeed: standing.playoffSeed,
				playoffFinish: standing.playoffFinish,
				isChampion: standing.playoffFinish === 'champion',
				isRunnerUp: standing.playoffFinish === 'runner-up',
				madePlayoffs: standing.playoffFinish != null
			});
		}
	});
	
	return history;
}
function buildFlexibleNamePattern(query) {
	// Escape special regex characters, but we'll handle . specially
	var escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	
	// Split into characters and allow optional punctuation between each
	var chars = escaped.split('');
	var pattern = chars.map(function(char, i) {
		// After each character, allow optional periods, apostrophes, hyphens, spaces
		if (i < chars.length - 1) {
			return char + "[.\\s'-]*";
		}
		return char;
	}).join('');
	
	return pattern;
}
function formatPickRound(round) {
	switch (round) {
		case 1: return '1st';
		case 2: return '2nd';
		case 3: return '3rd';
		default: return round + 'th';
	}
}
function buildTradeSummary(trade, searchedPlayerIds, allPlayerNames) {
	var matchedPlayerName = null;
	var matchedPlayerId = null;
	
	// Collect all assets across all parties
	var playerNames = [];
	var picks = []; // { season, round }
	var cashItems = []; // { amount, season }
	
	for (var i = 0; i < (trade.parties || []).length; i++) {
		var party = trade.parties[i];
		
		// Players
		for (var j = 0; j < (party.receives.players || []).length; j++) {
			var p = party.receives.players[j];
			var playerId = p.playerId.toString();
			var name = allPlayerNames[playerId] || 'Unknown';
			
			// Check if this is a searched player
			if (searchedPlayerIds[playerId] && !matchedPlayerName) {
				matchedPlayerName = name;
				matchedPlayerId = playerId;
			}
			
			playerNames.push({ id: playerId, name: name });
		}
		
		// RFA rights
		for (var j = 0; j < (party.receives.rfaRights || []).length; j++) {
			var r = party.receives.rfaRights[j];
			var playerId = r.playerId.toString();
			var name = allPlayerNames[playerId] || 'Unknown';
			
			if (searchedPlayerIds[playerId] && !matchedPlayerName) {
				matchedPlayerName = name;
				matchedPlayerId = playerId;
			}
			
			playerNames.push({ id: playerId, name: name + ' (RFA)' });
		}
		
		// Picks
		for (var j = 0; j < (party.receives.picks || []).length; j++) {
			var pick = party.receives.picks[j];
			picks.push({ season: pick.season, round: pick.round });
		}
		
		// Cash
		for (var j = 0; j < (party.receives.cash || []).length; j++) {
			var cash = party.receives.cash[j];
			cashItems.push({ amount: cash.amount, season: cash.season });
		}
	}
	
	// Sort picks: by round (1sts first), then by season (future first)
	picks.sort(function(a, b) {
		if (a.round !== b.round) return a.round - b.round;
		return b.season - a.season; // Future seasons first
	});
	
	// Sort cash: by season descending (future cash first)
	cashItems.sort(function(a, b) {
		return b.season - a.season;
	});
	
	// Build asset list with searched player first
	var otherAssets = [];
	var otherAssetsShort = [];
	
	// Add other players (not the searched player)
	var otherPlayers = playerNames.filter(function(p) { return p.id !== matchedPlayerId; });
	otherPlayers.forEach(function(p) {
		otherAssets.push(p.name);
		otherAssetsShort.push(shortenPlayerName(p.name));
	});
	
	// Add picks
	picks.forEach(function(pick) {
		var pickStr = pick.season + ' ' + formatPickRound(pick.round);
		otherAssets.push(pickStr);
		otherAssetsShort.push(pickStr);
	});
	
	// Add cash
	cashItems.forEach(function(cash) {
		var cashStr = '$' + cash.amount;
		otherAssets.push(cashStr);
		otherAssetsShort.push(cashStr);
	});
	
	return {
		matchedPlayerName: matchedPlayerName,
		matchedPlayerShort: matchedPlayerName ? shortenPlayerName(matchedPlayerName) : null,
		otherAssets: otherAssets.join(', '),
		otherAssetsShort: otherAssetsShort.join(', ')
	};
}
function formatTradeResult(trade, tradeNumber, summary) {
	var date = new Date(trade.timestamp);
	var monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
	var dateStr = monthNames[date.getMonth()] + ' ' + date.getFullYear();
	
	// Handle missing summary (for searches without player context)
	summary = summary || {};
	
	return {
		type: 'trade',
		tradeNumber: tradeNumber,
		matchedPlayerName: summary.matchedPlayerName || null,
		matchedPlayerShort: summary.matchedPlayerShort || null,
		otherAssets: summary.otherAssets || null,
		otherAssetsShort: summary.otherAssetsShort || null,
		dateStr: dateStr,
		url: '/trades/' + tradeNumber
	};
}
function collectPlayerIdsFromTrades(trades) {
	var playerIds = new Set();
	trades.forEach(function(trade) {
		(trade.parties || []).forEach(function(party) {
			(party.receives.players || []).forEach(function(p) {
				playerIds.add(p.playerId.toString());
			});
			(party.receives.rfaRights || []).forEach(function(r) {
				playerIds.add(r.playerId.toString());
			});
		});
	});
	return Array.from(playerIds);
}
async function buildTradeSummaries(trades) {
	if (!trades || trades.length === 0) return [];
	
	// Collect all player IDs and fetch names
	var playerIds = collectPlayerIdsFromTrades(trades);
	var playerDocs = await Player.find({ _id: { $in: playerIds } }).select('name').lean();
	
	var allPlayerNames = {};
	playerDocs.forEach(function(p) {
		allPlayerNames[p._id.toString()] = p.name;
	});
	
	// Build summary for each trade (no searched player to highlight)
	return trades.map(function(trade) {
		return buildTradeSummary(trade, {}, allPlayerNames);
	});
}
async function findTradesForPlayers(players, limit) {
	if (!players || players.length === 0) return [];
	
	var playerIds = players.map(function(p) { return p._id; });
	
	// Find trades where any party received these players (or their RFA rights)
	var trades = await Transaction.find({
		type: 'trade',
		$or: [
			{ 'parties.receives.players.playerId': { $in: playerIds } },
			{ 'parties.receives.rfaRights.playerId': { $in: playerIds } }
		]
	})
		.sort({ timestamp: -1 })
		.limit(limit)
		.lean();
	
	if (trades.length === 0) return [];
	
	// Build a lookup of searched player IDs
	var searchedPlayerIds = {};
	players.forEach(function(p) {
		searchedPlayerIds[p._id.toString()] = true;
	});
	
	// Collect all player IDs from all trades for name lookup
	var allPlayerIds = new Set();
	trades.forEach(function(trade) {
		(trade.parties || []).forEach(function(party) {
			(party.receives.players || []).forEach(function(p) {
				allPlayerIds.add(p.playerId.toString());
			});
			(party.receives.rfaRights || []).forEach(function(r) {
				allPlayerIds.add(r.playerId.toString());
			});
		});
	});
	
	// Look up all player names
	var playerDocs = await Player.find({ 
		_id: { $in: Array.from(allPlayerIds) } 
	}).select('name').lean();
	
	var allPlayerNames = {};
	playerDocs.forEach(function(p) {
		allPlayerNames[p._id.toString()] = p.name;
	});
	
	// Build summaries for each trade
	var results = trades.map(function(trade) {
		var summary = buildTradeSummary(trade, searchedPlayerIds, allPlayerNames);
		return { trade: trade, summary: summary };
	});
	
	return results;
}
async function getPlayerYearRanges(playerIds) {
	if (!playerIds || playerIds.length === 0) {
		return {};
	}
	
	var yearsByPlayer = {};
	
	function updateYears(playerId, year) {
		var id = playerId.toString();
		if (!yearsByPlayer[id]) {
			yearsByPlayer[id] = { firstYear: year, lastYear: year };
		} else {
			if (year < yearsByPlayer[id].firstYear) yearsByPlayer[id].firstYear = year;
			if (year > yearsByPlayer[id].lastYear) yearsByPlayer[id].lastYear = year;
		}
	}
	
	// Query transactions with direct playerId (draft, auction, contract, etc.)
	var directTx = await Transaction.find({
		playerId: { $in: playerIds }
	}).select('playerId timestamp').lean();
	
	directTx.forEach(function(tx) {
		updateYears(tx.playerId, tx.timestamp.getFullYear());
	});
	
	// Query FA transactions for adds/drops
	var faTx = await Transaction.find({
		type: 'fa',
		$or: [
			{ 'adds.playerId': { $in: playerIds } },
			{ 'drops.playerId': { $in: playerIds } }
		]
	}).select('timestamp adds drops').lean();
	
	faTx.forEach(function(tx) {
		var year = tx.timestamp.getFullYear();
		(tx.adds || []).forEach(function(a) {
			if (playerIds.some(function(id) { return id.toString() === a.playerId.toString(); })) {
				updateYears(a.playerId, year);
			}
		});
		(tx.drops || []).forEach(function(d) {
			if (playerIds.some(function(id) { return id.toString() === d.playerId.toString(); })) {
				updateYears(d.playerId, year);
			}
		});
	});
	
	// Query trade transactions for players received
	var tradeTx = await Transaction.find({
		type: 'trade',
		'parties.receives.players.playerId': { $in: playerIds }
	}).select('timestamp parties').lean();
	
	tradeTx.forEach(function(tx) {
		var year = tx.timestamp.getFullYear();
		(tx.parties || []).forEach(function(party) {
			((party.receives || {}).players || []).forEach(function(p) {
				if (playerIds.some(function(id) { return id.toString() === p.playerId.toString(); })) {
					updateYears(p.playerId, year);
				}
			});
		});
	});
	
	return yearsByPlayer;
}
async function getTimelineData(currentSeason) {
	var startYear = 2008;
	var endYear = currentSeason;
	var years = [];
	for (var y = startYear; y <= endYear; y++) {
		years.push(y);
	}
	
	// Fetch all regimes with populated owners
	var regimes = await Regime.find({})
		.populate('ownerIds')
		.lean();
	
	// Get all franchises
	var franchises = await Franchise.find({}).lean();
	var franchiseById = {};
	franchises.forEach(function(f) {
		franchiseById[f._id.toString()] = f;
	});
	
	// Build a map of person -> seasons -> franchises they managed
	var personSeasons = {};
	var peopleMap = {};
	
	regimes.forEach(function(regime) {
		// For each tenure in this regime
		regime.tenures.forEach(function(tenure) {
			var franchise = franchiseById[tenure.franchiseId.toString()];
			var rosterId = franchise ? franchise.rosterId : null;
			
			var start = tenure.startSeason;
			var end = tenure.endSeason || currentSeason;
			
			// For each owner of this regime
			(regime.ownerIds || []).forEach(function(owner) {
				if (!owner || !owner._id) return;
				
				var personId = owner._id.toString();
				var personName = owner.name;
				
				if (!personSeasons[personId]) {
					personSeasons[personId] = {};
					peopleMap[personId] = personName;
				}
				
				// Mark each season they were active
				for (var y = start; y <= end && y <= currentSeason; y++) {
					if (!personSeasons[personId][y]) {
						personSeasons[personId][y] = [];
					}
					personSeasons[personId][y].push({
						rosterId: rosterId,
						displayName: regime.displayName
					});
				}
			});
		});
	});
	
	// Determine the color for each franchise (consistent across the chart)
	// Using 12 distinct colors that work well together
	var franchiseColors = {
		1: '#e74c3c',   // red
		2: '#3498db',   // blue
		3: '#2ecc71',   // green
		4: '#9b59b6',   // purple
		5: '#f39c12',   // orange
		6: '#1abc9c',   // teal
		7: '#e91e63',   // pink
		8: '#00bcd4',   // cyan
		9: '#ff5722',   // deep orange
		10: '#8bc34a',  // light green
		11: '#ffc107',  // amber
		12: '#607d8b'   // blue grey
	};
	
	// Build rows for each person
	var rows = [];
	Object.keys(personSeasons).forEach(function(personId) {
		var personName = peopleMap[personId];
		var seasons = personSeasons[personId];
		
		// Find first and last active seasons
		var activeYears = Object.keys(seasons).map(Number).sort(function(a, b) { return a - b; });
		var firstSeason = activeYears[0];
		var lastSeason = activeYears[activeYears.length - 1];
		var isCurrent = lastSeason >= currentSeason;
		
		// Build cells for each year
		var cells = years.map(function(year) {
			var active = seasons[year] || [];
			if (active.length === 0) {
				return { year: year, active: false };
			}
			
			// Handle co-ownership: could be on multiple franchises (rare but possible)
			// For display, just use the first one
			var franchise = active[0];
			
			return {
				year: year,
				active: true,
				rosterId: franchise.rosterId,
				displayName: franchise.displayName,
				color: franchiseColors[franchise.rosterId] || '#666'
			};
		});
		
		rows.push({
			personId: personId,
			personName: personName,
			cells: cells,
			firstSeason: firstSeason,
			lastSeason: lastSeason,
			isCurrent: isCurrent,
			yearsActive: activeYears.length
		});
	});
	
	// Sort rows: current owners first (sorted by first season), then past owners (sorted by last season desc)
	rows.sort(function(a, b) {
		if (a.isCurrent && !b.isCurrent) return -1;
		if (!a.isCurrent && b.isCurrent) return 1;
		
		if (a.isCurrent && b.isCurrent) {
			// Both current: sort by first season (veterans first)
			return a.firstSeason - b.firstSeason;
		}
		
		// Both past: sort by last season (most recent first)
		return b.lastSeason - a.lastSeason;
	});
	
	// Build franchise legend
	var regimeMap = buildRegimeMap(regimes, currentSeason);
	var franchiseByRosterId = {};
	franchises.forEach(function(f) {
		franchiseByRosterId[f.rosterId] = f;
	});
	
	var legend = Object.keys(franchiseColors).map(function(rosterIdStr) {
		var targetRosterId = parseInt(rosterIdStr);
		var f = franchiseByRosterId[targetRosterId];
		var displayName = f ? (regimeMap[f._id.toString()] || 'Franchise ' + rosterIdStr) : 'Franchise ' + rosterIdStr;
		
		return {
			rosterId: targetRosterId,
			displayName: displayName,
			color: franchiseColors[rosterIdStr]
		};
	}).sort(function(a, b) {
		return a.displayName.localeCompare(b.displayName);
	});
	
	// Build per-franchise breakdowns
	var franchiseBreakdowns = legend.map(function(legendItem) {
		var rosterId = legendItem.rosterId;
		
		// Filter rows to only people who were ever on this franchise
		var franchiseRows = rows.filter(function(row) {
			return row.cells.some(function(cell) {
				return cell.active && cell.rosterId === rosterId;
			});
		}).map(function(row) {
			// Rebuild cells to only show this franchise
			var cells = row.cells.map(function(cell) {
				if (cell.active && cell.rosterId === rosterId) {
					return cell;
				}
				return { year: cell.year, active: false };
			});
			
			return {
				personName: row.personName,
				cells: cells,
				isCurrent: row.isCurrent && row.cells.find(function(c) { 
					return c.year === currentSeason && c.active && c.rosterId === rosterId; 
				})
			};
		});
		
		// Sort: waterfall - who got there first, tiebreak by who left last
		// (current owners naturally end up at bottom since they haven't left)
		franchiseRows.sort(function(a, b) {
			var aFirst = a.cells.findIndex(function(c) { return c.active; });
			var bFirst = b.cells.findIndex(function(c) { return c.active; });
			
			if (aFirst !== bFirst) return aFirst - bFirst;
			
			// Tiebreak: who left last (find last active cell)
			var aLast = a.cells.length - 1 - a.cells.slice().reverse().findIndex(function(c) { return c.active; });
			var bLast = b.cells.length - 1 - b.cells.slice().reverse().findIndex(function(c) { return c.active; });
			return aLast - bLast;
		});
		
		return {
			rosterId: rosterId,
			displayName: legendItem.displayName,
			color: legendItem.color,
			rows: franchiseRows
		};
	});
	
	return {
		years: years,
		rows: rows,
		legend: legend,
		franchises: franchiseBreakdowns,
		currentSeason: currentSeason,
		totalPeople: rows.length
	};
}
async function getFranchiseScheduleData(rosterId, season) {
	var games = await Game.find({
		season: season,
		$or: [
			{ 'away.franchiseId': rosterId },
			{ 'home.franchiseId': rosterId }
		]
	}).sort({ week: 1 }).lean();
	
	// Separate regular season and playoffs
	var regularGames = [];
	var playoffGames = [];
	
	games.forEach(function(g) {
		var isHome = g.home.franchiseId === rosterId;
		var team = isHome ? g.home : g.away;
		var opponent = isHome ? g.away : g.home;
		var won = g.winner && g.winner.franchiseId === rosterId;
		var lost = g.loser && g.loser.franchiseId === rosterId;
		var hasScore = team.score != null && opponent.score != null;
		
		var gameData = {
			week: g.week,
			type: g.type,
			opponent: { 
				name: opponent.name, 
				franchiseId: opponent.franchiseId,
				record: opponent.record && opponent.record.straight && opponent.record.straight.cumulative
					? opponent.record.straight.cumulative
					: null
			},
			score: team.score,
			opponentScore: opponent.score,
			hasScore: hasScore,
			result: won ? 'W' : (lost ? 'L' : null),
			record: team.record && team.record.straight && team.record.straight.cumulative 
				? team.record.straight.cumulative 
				: null
		};
		
		// Categorize by game type
		if (g.type === 'regular') {
			regularGames.push(gameData);
		} else if (g.type === 'semifinal' || g.type === 'championship' || g.type === 'thirdPlace') {
			// Format playoff round label
			if (g.type === 'semifinal') {
				gameData.roundLabel = 'Semifinal';
			} else if (g.type === 'championship') {
				gameData.roundLabel = 'Championship';
			} else if (g.type === 'thirdPlace') {
				gameData.roundLabel = 'Third Place';
			}
			playoffGames.push(gameData);
		}
		// Consolation games are intentionally excluded
	});
	
	return {
		regularGames: regularGames,
		playoffGames: playoffGames
	};
}
async function getFranchiseSeasons(rosterId) {
	var seasons = await Game.distinct('season', {
		$or: [
			{ 'away.franchiseId': rosterId },
			{ 'home.franchiseId': rosterId }
		]
	});
	return seasons.sort();
}
function adjustBudgetsForPendingContracts(budgets, roster, currentSeason) {
	var pendingWithChoice = roster.filter(function(p) {
		return isPending(p) && p.pendingEndYear;
	});
	if (pendingWithChoice.length === 0) return { budgets: budgets, pendingCount: 0 };

	var adjusted = budgets.map(function(b, idx) {
		var season = currentSeason + idx;
		var extraPayroll = 0;
		var recoverableDelta = 0;
		pendingWithChoice.forEach(function(p) {
			if (p.pendingEndYear >= season) {
				var newRecoverable = transactionService.computeRecoverableForContract(
					p.salary, currentSeason, p.pendingEndYear, season
				);
				if (season === currentSeason) {
					var oldRecoverable = transactionService.computeRecoverableForContract(
						p.salary, p.startYear || currentSeason, currentSeason, currentSeason
					);
					recoverableDelta += newRecoverable - oldRecoverable;
				} else {
					extraPayroll += p.salary;
					recoverableDelta += newRecoverable;
				}
			}
		});
		if (extraPayroll > 0 || recoverableDelta !== 0) {
			return {
				season: b.season,
				baseAmount: b.baseAmount,
				payroll: b.payroll + extraPayroll,
				buyOuts: b.buyOuts,
				cashIn: b.cashIn,
				cashOut: b.cashOut,
				available: b.available - extraPayroll,
				recoverable: b.recoverable + recoverableDelta
			};
		}
		return b;
	});
	return { budgets: adjusted, pendingCount: pendingWithChoice.length };
}
module.exports = {
	formatShortDate: formatShortDate,
	isPast: isPast,
	formatRelativeDate: formatRelativeDate,
	getUpcomingEvents: getUpcomingEvents,
	getPhaseName: getPhaseName,
	getBudgetsForFranchise: getBudgetsForFranchise,
	getLeagueOverview: getLeagueOverview,
	getFranchise: getFranchise,
	getRecentActivity: getRecentActivity,
	getBudgetOverview: getBudgetOverview,
	getFranchiseSeasonHistory: getFranchiseSeasonHistory,
	buildFlexibleNamePattern: buildFlexibleNamePattern,
	formatPickRound: formatPickRound,
	buildTradeSummary: buildTradeSummary,
	formatTradeResult: formatTradeResult,
	collectPlayerIdsFromTrades: collectPlayerIdsFromTrades,
	buildTradeSummaries: buildTradeSummaries,
	findTradesForPlayers: findTradesForPlayers,
	getPlayerYearRanges: getPlayerYearRanges,
	getTimelineData: getTimelineData,
	getFranchiseScheduleData: getFranchiseScheduleData,
	getFranchiseSeasons: getFranchiseSeasons,
	adjustBudgetsForPendingContracts: adjustBudgetsForPendingContracts,
};
