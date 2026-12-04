var mongoose = require('mongoose');
var LeagueConfig = require('../../models/LeagueConfig');
var Franchise = require('../../models/Franchise');
var Regime = require('../../models/Regime');
var Contract = require('../../models/Contract');
var Pick = require('../../models/Pick');
var Player = require('../../models/Player');
var Transaction = require('../../models/Transaction');
var Proposal = require('../../models/Proposal');
var transactionService = require('../transaction');
var budgetHelper = require('../../helpers/budget');
var notifications = require('../../helpers/notifications');
var { formatMoney, formatContractYears, formatContractDisplay, ordinal, getPositionIndex, isPluralName, sortedPositions } = require('../../helpers/view');
var { formatPickMain, formatPickDisplay } = require('../../helpers/formatPick');

var computeBuyOutIfCut = budgetHelper.computeBuyOutIfCut;
var { isRfaRights, isPending, isSigned } = require('../../helpers/contract');
var { getRegimeName, buildRegimeMap } = require('../../helpers/regime');

// Cached player names for slug generation
var cachedFirstNames = null;
var cachedLastNames = null;

// Load and cache player names for slug generation
async function loadPlayerNames() {
	if (cachedFirstNames && cachedLastNames) {
		return { firstNames: cachedFirstNames, lastNames: cachedLastNames };
	}
	
	var players = await Player.find({}).select('name').lean();
	
	var firstNames = [];
	var lastNames = [];
	
	players.forEach(function(p) {
		if (!p.name) return;
		var parts = p.name.split(' ');
		if (parts.length >= 1) {
			var first = parts[0].toLowerCase().replace(/[^a-z-]/g, '');
			if (first) firstNames.push(first);
		}
		if (parts.length >= 2) {
			var last = parts[parts.length - 1].toLowerCase().replace(/[^a-z-]/g, '');
			if (last) lastNames.push(last);
		}
	});
	
	// Dedupe
	cachedFirstNames = Array.from(new Set(firstNames));
	cachedLastNames = Array.from(new Set(lastNames));
	
	return { firstNames: cachedFirstNames, lastNames: cachedLastNames };
}
async function generateTradeSlug() {
	var names = await loadPlayerNames();
	
	function pick(arr) {
		return arr[Math.floor(Math.random() * arr.length)];
	}
	
	var first1 = pick(names.firstNames);
	var last1 = pick(names.lastNames);
	var first2 = pick(names.firstNames);
	var last2 = pick(names.lastNames);
	
	return first1 + '-' + last1 + '-for-' + first2 + '-' + last2;
}
async function getTradeData(currentSeason) {
	// Get all franchises and their current regimes
	var franchises = await Franchise.find({}).lean();
	var regimes = await Regime.find({}).lean();
	
	// Get all contracts with player data
	var contracts = await Contract.find({})
		.populate('playerId')
		.lean();
	
	// Get all available picks for upcoming seasons
	var picks = await Pick.find({
		status: 'available',
		season: { $gte: currentSeason }
	})
		.populate('originalFranchiseId')
		.populate('currentFranchiseId')
		.sort({ season: 1, round: 1 })
		.lean();
	
	var regimeMap = buildRegimeMap(regimes, currentSeason);
	
	var franchiseList = franchises.map(function(f) {
		return {
			_id: f._id,
			displayName: regimeMap[f._id.toString()] || 'Unknown'
		};
	}).sort(function(a, b) {
		return a.displayName.localeCompare(b.displayName);
	});
	
	// Build teams object: { franchiseId: [players] }
	var teams = {};
	franchiseList.forEach(function(f) {
		teams[f._id.toString()] = [];
	});
	
	contracts.forEach(function(c) {
		if (!c.playerId) return;
		
		var franchiseId = c.franchiseId.toString();
		if (!teams[franchiseId]) return;
		
		var terms, contract;
		
		if (isRfaRights(c)) {
			terms = 'rfa-rights';
			contract = null;
		} else if (isPending(c)) {
			terms = 'pending';
			contract = null;
		} else {
			terms = 'signed';
			contract = formatContractYears(c.startYear, c.endYear);
		}
		
		// Pending contracts use first-year buyout rate (60% buyout, 40% recoverable)
		var playerRecoverable = 0;
		if (!isRfaRights(c) && (c.endYear >= currentSeason || isPending(c))) {
			var effectiveStart = c.startYear || currentSeason;
			var effectiveEnd = c.endYear || currentSeason;
			var buyOut = computeBuyOutIfCut(c.salary, effectiveStart, effectiveEnd, currentSeason);
			playerRecoverable = c.salary - buyOut;
		}
		
		var contractDisplay = null;
		if (isRfaRights(c)) {
			contractDisplay = 'RFA rights';
		} else if (isPending(c)) {
			contractDisplay = formatContractDisplay(c.salary, null, null);
		} else {
			contractDisplay = formatContractDisplay(c.salary, c.startYear, c.endYear);
		}
		
		teams[franchiseId].push({
			id: c.playerId._id.toString(),
			name: c.playerId.name,
			positions: c.playerId.positions || [],
			salary: c.salary,
			terms: terms,
			contract: contract,
			contractDisplay: contractDisplay,
			recoverable: playerRecoverable
		});
	});
	
	// Sort each team's roster
	Object.keys(teams).forEach(function(franchiseId) {
		teams[franchiseId].sort(function(a, b) {
			return a.name.localeCompare(b.name);
		});
	});
	
	// Build picks list with origin info
	var pickList = picks.map(function(p) {
		var owner = getRegimeName(regimes, p.currentFranchiseId._id || p.currentFranchiseId, p.season);
		var origin = getRegimeName(regimes, p.originalFranchiseId._id || p.originalFranchiseId, p.season);
		
		return {
			id: p._id.toString(),
			season: p.season,
			round: p.round,
			pickNumber: p.pickNumber || null,
			owner: owner,
			ownerId: (p.currentFranchiseId._id || p.currentFranchiseId).toString(),
			origin: origin
		};
	});
	
	// Sort picks by season, then by pick number (or round + origin if no pick number)
	pickList.sort(function(a, b) {
		// First by season
		if (a.season !== b.season) return a.season - b.season;
		// Then by pick number if both have one
		if (a.pickNumber && b.pickNumber) return a.pickNumber - b.pickNumber;
		// If only one has a pick number, numbered picks first
		if (a.pickNumber && !b.pickNumber) return -1;
		if (!a.pickNumber && b.pickNumber) return 1;
		// Neither has pick number: sort by round, then origin
		if (a.round !== b.round) return a.round - b.round;
		return a.origin.localeCompare(b.origin);
	});
	
	return {
		franchises: franchiseList,
		teams: teams,
		picks: pickList,
		currentSeason: currentSeason
	};
}
async function buildValidationParties(proposal, dropOverrides) {
	dropOverrides = dropOverrides || {};
	var validationParties = [];

	for (var i = 0; i < proposal.parties.length; i++) {
		var party = proposal.parties[i];
		var franchiseId = party.franchiseId.toString();
		var receives = { players: [], picks: [], cash: [] };

		for (var j = 0; j < (party.receives.players || []).length; j++) {
			var contract = await Contract.findOne({ playerId: party.receives.players[j].playerId });
			if (contract) {
				receives.players.push({
					playerId: contract.playerId,
					salary: contract.salary,
					startYear: contract.startYear,
					endYear: contract.endYear
				});
			}
		}

		for (var j = 0; j < (party.receives.picks || []).length; j++) {
			receives.picks.push({ pickId: party.receives.picks[j].pickId });
		}

		for (var j = 0; j < (party.receives.cash || []).length; j++) {
			var cash = party.receives.cash[j];
			receives.cash.push({
				amount: cash.amount,
				season: cash.season,
				fromFranchiseId: cash.fromFranchiseId
			});
		}

		var dropIds = Object.prototype.hasOwnProperty.call(dropOverrides, franchiseId)
			? dropOverrides[franchiseId]
			: (party.facilitatingDrops || []).map(function(drop) { return drop.playerId; });

		validationParties.push({
			franchiseId: party.franchiseId,
			receives: receives,
			facilitatingDrops: (dropIds || []).map(function(playerId) { return { playerId: playerId }; })
		});
	}

	return validationParties;
}
async function buildFacilitatingDropAsset(playerId) {
	var player = await Player.findById(playerId);
	return {
		type: 'drop',
		playerName: player ? player.name : 'Unknown player',
		positions: player ? sortedPositions(player.positions || []) : [],
		href: player && player.slugs && player.slugs[0] ? '/players/' + player.slugs[0] : null
	};
}
async function buildProposalPartiesDisplay(parties, options) {
	options = options || {};
	var includeAssetExtras = !!options.includeAssetExtras;
	var includePartyMeta = !!options.includePartyMeta;

	var partiesDisplay = [];
	for (var i = 0; i < parties.length; i++) {
		var party = parties[i];
		var displayName = await getRegimeDisplayName(party.franchiseId);
		var usePlural = isPluralName(displayName);

		var assets = [];

		var playerData = [];
		for (var j = 0; j < party.receives.players.length; j++) {
			var player = await Player.findById(party.receives.players[j].playerId);
			var contract = await Contract.findOne({ playerId: party.receives.players[j].playerId });
			playerData.push({ player: player, contract: contract });
		}
		playerData.sort(function(a, b) {
			return ((b.contract ? b.contract.salary : 0) || 0) - ((a.contract ? a.contract.salary : 0) || 0);
		});

		for (var j = 0; j < playerData.length; j++) {
			var player = playerData[j].player;
			var contract = playerData[j].contract;
			var playerName = player ? player.name : 'Unknown';
			var positions = player ? player.positions : [];
			var playerHref = player && player.slugs && player.slugs[0] ? '/players/' + player.slugs[0] : null;

			if (contract && isRfaRights(contract)) {
				var rfaAsset = {
					type: 'rfa',
					playerName: playerName,
					href: playerHref,
					contractInfo: 'RFA rights',
					positions: positions
				};
				if (includeAssetExtras) {
					rfaAsset.salary = 0;
				}
				assets.push(rfaAsset);
			} else if (contract) {
				var playerAsset = {
					type: 'player',
					playerName: playerName,
					href: playerHref,
					contractInfo: formatContractDisplay(contract.salary || 0, contract.startYear, contract.endYear),
					positions: positions
				};
				if (includeAssetExtras) {
					playerAsset.salary = contract.salary || 0;
				}
				assets.push(playerAsset);
			} else {
				var noContractAsset = {
					type: 'player',
					playerName: playerName,
					href: playerHref,
					contractInfo: '(no contract)',
					positions: positions
				};
				if (includeAssetExtras) {
					noContractAsset.salary = 0;
				}
				assets.push(noContractAsset);
			}
		}

		var pickData = [];
		for (var j = 0; j < party.receives.picks.length; j++) {
			var pick = await Pick.findById(party.receives.picks[j].pickId);
			if (pick) {
				var origin = await getRegimeDisplayName(pick.originalFranchiseId);
				pickData.push({ pick: pick, origin: origin });
			}
		}
		pickData.sort(function(a, b) {
			if (a.pick.season !== b.pick.season) return a.pick.season - b.pick.season;
			return a.pick.round - b.pick.round;
		});

		for (var j = 0; j < pickData.length; j++) {
			var pick = pickData[j].pick;
			var origin = pickData[j].origin;
			var pickAsset = {
				type: 'pick',
				pickMain: formatPickMain(pick),
				pickContext: 'in ' + pick.season + ' (' + origin + ')'
			};
			if (includeAssetExtras) {
				pickAsset.round = pick.round;
				pickAsset.season = pick.season;
				pickAsset.pickNumber = pick.pickNumber || null;
			}
			assets.push(pickAsset);
		}

		var cashData = [];
		for (var j = 0; j < party.receives.cash.length; j++) {
			var c = party.receives.cash[j];
			var fromName = await getRegimeDisplayName(c.fromFranchiseId);
			cashData.push({ cash: c, fromName: fromName });
		}
		cashData.sort(function(a, b) { return a.cash.season - b.cash.season; });

		for (var j = 0; j < cashData.length; j++) {
			var c = cashData[j].cash;
			var fromName = cashData[j].fromName;
			var cashAsset = {
				type: 'cash',
				cashMain: formatMoney(c.amount),
				cashContext: 'from ' + fromName + ' in ' + c.season
			};
			if (includeAssetExtras) {
				cashAsset.amount = c.amount;
				cashAsset.season = c.season;
			}
			assets.push(cashAsset);
		}

		if (assets.length === 0) {
			assets.push({
				type: 'nothing',
				display: 'Nothing'
			});
		}

		var facilitatingDrops = [];
		for (var j = 0; j < (party.facilitatingDrops || []).length; j++) {
			facilitatingDrops.push(await buildFacilitatingDropAsset(party.facilitatingDrops[j].playerId));
		}

		var partyDisplay = {
			regimeName: displayName,
			usePlural: usePlural,
			assets: assets,
			facilitatingDrops: facilitatingDrops
		};
		if (includePartyMeta) {
			partyDisplay.franchiseId = party.franchiseId._id || party.franchiseId;
			partyDisplay.accepted = party.accepted;
			partyDisplay.acceptedAt = party.acceptedAt;
		}
		partiesDisplay.push(partyDisplay);
	}

	return partiesDisplay;
}
function proposalToDeal(parties) {
	var deal = {};
	for (var i = 0; i < parties.length; i++) {
		var party = parties[i];
		var fId = (party.franchiseId._id || party.franchiseId).toString();
		deal[fId] = {
			players: party.receives.players.map(function(p) {
				return { id: p.playerId.toString() };
			}),
			picks: [],
			drops: (party.facilitatingDrops || []).map(function(drop) {
				return { id: drop.playerId.toString() };
			}),
			cash: party.receives.cash.map(function(c) {
				return {
					from: c.fromFranchiseId.toString(),
					season: c.season,
					amount: c.amount
				};
			})
		};
	}
	return deal;
}
async function buildDropRequirementResponse(requirement) {
	var playerIds = requirement.candidates.map(function(candidate) { return candidate.playerId; });
	var players = await Player.find({ _id: { $in: playerIds } }).select('name positions slugs').lean();
	var playerMap = {};
	players.forEach(function(player) { playerMap[player._id.toString()] = player; });

	return {
		requiresDrops: true,
		rosterDropsNeeded: requirement.rosterDropsNeeded,
		capShortfall: requirement.capShortfall,
		postTradeRosterCount: requirement.postTradeRosterCount,
		postTradeAvailable: requirement.postTradeAvailable,
		candidates: requirement.candidates.map(function(candidate) {
			var player = playerMap[candidate.playerId.toString()] || {};
			return {
				playerId: candidate.playerId.toString(),
				name: player.name || 'Unknown player',
				positions: sortedPositions(player.positions || []),
				salary: candidate.salary,
				startYear: candidate.startYear,
				endYear: candidate.endYear,
				recoverable: candidate.recoverable
			};
		}).sort(function(a, b) {
			return b.recoverable - a.recoverable || a.name.localeCompare(b.name);
		})
	};
}
async function buildProposalSummary(proposal) {
	var partyBlocks = [];

	for (var i = 0; i < proposal.parties.length; i++) {
		var party = proposal.parties[i];
		var name = await getRegimeDisplayName(party.franchiseId);
		var items = [];

		for (var j = 0; j < party.receives.players.length; j++) {
			var player = await Player.findById(party.receives.players[j].playerId);
			var contract = await Contract.findOne({ playerId: party.receives.players[j].playerId });
			var label = player ? player.name : 'Unknown';
			if (contract && !isRfaRights(contract)) {
				label += ' (' + formatContractDisplay(contract.salary, contract.startYear, contract.endYear) + ')';
			} else if (contract && isRfaRights(contract)) {
				label += ' (RFA rights)';
			}
			items.push(label);
		}

		for (var j = 0; j < party.receives.picks.length; j++) {
			var pick = await Pick.findById(party.receives.picks[j].pickId);
			if (pick) {
				var origin = await getRegimeDisplayName(pick.originalFranchiseId);
				items.push(formatPickDisplay({ round: pick.round, pickNumber: pick.pickNumber, season: pick.season, origin: origin }));
			}
		}

		for (var j = 0; j < party.receives.cash.length; j++) {
			var c = party.receives.cash[j];
			items.push(formatMoney(c.amount) + ' in ' + c.season);
		}

		if (items.length === 0) {
			items.push('Nothing');
		}

		var block = name + ' receives:\n' + items.map(function(item) {
			return '• ' + item;
		}).join('\n');
		if (party.facilitatingDrops && party.facilitatingDrops.length > 0) {
			var dropNames = [];
			for (var j = 0; j < party.facilitatingDrops.length; j++) {
				var dropPlayer = await Player.findById(party.facilitatingDrops[j].playerId);
				dropNames.push(dropPlayer ? dropPlayer.name : 'Unknown');
			}
			block += '\nFacilitating ' + (dropNames.length === 1 ? 'drop' : 'drops') + ': ' + dropNames.join(', ');
		}
		partyBlocks.push(block);
	}

	return partyBlocks.join('\n\n');
}
async function createProposalWithRetry(data, maxRetries) {
	maxRetries = maxRetries || 5;
	
	// Generate a fun slug for this proposal
	data.publicId = await generateTradeSlug();
	
	for (var attempt = 0; attempt < maxRetries; attempt++) {
		try {
			return await Proposal.create(data);
		} catch (err) {
			// Check if it's a duplicate key error on publicId
			if (err.code === 11000 && err.keyPattern && err.keyPattern.publicId) {
				// Regenerate slug and retry
				data.publicId = await generateTradeSlug();
				continue;
			}
			// Some other error, rethrow
			throw err;
		}
	}
	
	throw new Error('Failed to generate unique publicId after ' + maxRetries + ' attempts');
}
async function computeExpiresAt() {
	var sevenDaysFromNow = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
	
	var config = await LeagueConfig.findById('pso');
	if (config && config.tradeDeadline) {
		var deadline = new Date(config.tradeDeadline);
		if (deadline < sevenDaysFromNow) {
			return deadline;
		}
	}
	
	return sevenDaysFromNow;
}
async function getRegimeDisplayName(franchiseId) {
	var regimes = await Regime.find({}).lean();
	var config = await LeagueConfig.findById('pso');
	var season = config ? config.season : new Date().getFullYear();
	return getRegimeName(regimes, franchiseId, season);
}
async function getUserFranchises(user) {
	if (!user) return [];
	
	var regimes = await Regime.find({
		ownerIds: user._id,
		'tenures.endSeason': null
	});
	
	// Extract franchise IDs from active tenures
	var franchiseIds = [];
	regimes.forEach(function(r) {
		r.tenures.forEach(function(t) {
			if (t.endSeason === null) {
				franchiseIds.push(t.franchiseId);
			}
		});
	});
	return franchiseIds;
}
async function userOwnsFranchise(user, franchiseId) {
	var userFranchises = await getUserFranchises(user);
	return userFranchises.some(function(fid) {
		return fid.equals(franchiseId);
	});
}
async function checkTradesEnabled() {
	var config = await LeagueConfig.findById('pso');
	if (!config) return { enabled: true };
	
	if (!config.areTradesEnabled()) {
		var message = 'The trade deadline has passed. Trades resume when the trade window opens';
		
		// If we have a future tradeWindow date, include it
		if (config.tradeWindow && new Date(config.tradeWindow) > new Date()) {
			var options = { month: 'long', day: 'numeric' };
			var dateStr = new Date(config.tradeWindow).toLocaleDateString('en-US', options);
			message += ' on ' + dateStr + '.';
		} else {
			message += ' in February.';
		}

		return { enabled: false, error: message };
	}
	
	return { enabled: true };
}
function computeAuctionSeason(config) {
	var currentSeason = config ? config.season : new Date().getFullYear();
	if (!config) return currentSeason;
	
	var phase = config.getPhase();
	// Post-auction phases: regular-season, post-deadline, playoff-fa, dead-period
	var postAuctionPhases = ['regular-season', 'post-deadline', 'playoff-fa', 'dead-period'];
	if (postAuctionPhases.includes(phase)) {
		return currentSeason + 1;
	}
	return currentSeason;
}
module.exports = {
	loadPlayerNames: loadPlayerNames,
	generateTradeSlug: generateTradeSlug,
	getTradeData: getTradeData,
	buildValidationParties: buildValidationParties,
	buildFacilitatingDropAsset: buildFacilitatingDropAsset,
	buildProposalPartiesDisplay: buildProposalPartiesDisplay,
	proposalToDeal: proposalToDeal,
	buildDropRequirementResponse: buildDropRequirementResponse,
	buildProposalSummary: buildProposalSummary,
	createProposalWithRetry: createProposalWithRetry,
	computeExpiresAt: computeExpiresAt,
	getRegimeDisplayName: getRegimeDisplayName,
	getUserFranchises: getUserFranchises,
	userOwnsFranchise: userOwnsFranchise,
	checkTradesEnabled: checkTradesEnabled,
	computeAuctionSeason: computeAuctionSeason,
};
