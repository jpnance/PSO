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
var shared = require('./shared');
var loadPlayerNames = shared.loadPlayerNames;
var generateTradeSlug = shared.generateTradeSlug;
var getTradeData = shared.getTradeData;
var buildValidationParties = shared.buildValidationParties;
var buildFacilitatingDropAsset = shared.buildFacilitatingDropAsset;
var buildProposalPartiesDisplay = shared.buildProposalPartiesDisplay;
var proposalToDeal = shared.proposalToDeal;
var buildDropRequirementResponse = shared.buildDropRequirementResponse;
var buildProposalSummary = shared.buildProposalSummary;
var createProposalWithRetry = shared.createProposalWithRetry;
var computeExpiresAt = shared.computeExpiresAt;
var getRegimeDisplayName = shared.getRegimeDisplayName;
var getUserFranchises = shared.getUserFranchises;
var userOwnsFranchise = shared.userOwnsFranchise;
var checkTradesEnabled = shared.checkTradesEnabled;
var computeAuctionSeason = shared.computeAuctionSeason;
async function tradeMachinePage(request, response) {
	try {
		var config = await LeagueConfig.findById('pso');
		var currentSeason = config ? config.season : new Date().getFullYear();
		
		var data = await getTradeData(currentSeason);
		
		// Determine if we're before cut day
		var cutDay = config && config.cutDay ? new Date(config.cutDay) : null;
		var isBeforeCutDay = !cutDay || new Date() < cutDay;
		
		// Check if user is logged in and owns any franchise
		var user = request.user;
		var userFranchiseIds = [];
		if (user) {
			var franchises = await getUserFranchises(user);
			userFranchiseIds = franchises.map(function(f) { return f.toString(); });
		}
		
		// Check if trades are currently enabled
		var tradesCheck = await checkTradesEnabled();
		var tradesEnabled = tradesCheck.enabled;
		
		// Check for pre-population from an existing proposal or player
		var initialDeal = null;
		if (request.query.from) {
			var sourceProposal = await Proposal.findOne({ publicId: request.query.from });
			if (sourceProposal) {
				// Build initialDeal structure: { franchiseId: { players: [id, ...], picks: [id, ...], cash: [...] } }
				initialDeal = {};
				for (var i = 0; i < sourceProposal.parties.length; i++) {
					var party = sourceProposal.parties[i];
					var franchiseId = party.franchiseId.toString();
					
					initialDeal[franchiseId] = {
						players: party.receives.players.map(function(p) { return p.playerId.toString(); }),
						picks: party.receives.picks.map(function(p) { return p.pickId.toString(); }),
						cash: party.receives.cash.map(function(c) {
							return {
								amount: c.amount,
								from: c.fromFranchiseId.toString(),
								season: c.season
							};
						})
					};
				}
			}
		} else if (request.query.player && user) {
			// Pre-select franchises for "Start Trade" from player page
			var playerContract = await Contract.findOne({ playerId: request.query.player })
				.populate('franchiseId')
				.lean();
			if (playerContract && playerContract.franchiseId) {
				var ownerFranchiseId = playerContract.franchiseId._id.toString();
				var userOwnsPlayer = userFranchiseIds.includes(ownerFranchiseId);
				
				initialDeal = {};
				
				if (userOwnsPlayer) {
					// My player: just select my franchise, I'll pick a partner
					initialDeal[ownerFranchiseId] = {
						players: [],
						picks: [],
						cash: []
					};
				} else {
					// Someone else's player: select both franchises, add player to my receives
					var myFranchiseId = userFranchiseIds[0]; // Use first franchise if user has multiple
					
					// Their franchise (sending the player)
					initialDeal[ownerFranchiseId] = {
						players: [],
						picks: [],
						cash: []
					};
					
					// My franchise (receiving the player)
					initialDeal[myFranchiseId] = {
						players: [request.query.player],
						picks: [],
						cash: []
					};
				}
			}
		}
		
		response.render('trade', {
			franchises: data.franchises,
			teams: data.teams,
			picks: data.picks,
			season: currentSeason,
			isPlural: isPluralName,
			isBeforeCutDay: isBeforeCutDay,
			isLoggedIn: !!user,
			userFranchiseIds: userFranchiseIds,
			tradesEnabled: tradesEnabled,
			initialDeal: initialDeal,
			activePage: 'trade-machine'
		});
	} catch (err) {
		console.error(err);
		response.status(500).send('Error loading trade data');
	}
}
async function createProposal(request, response) {
	try {
		var user = request.user;
		if (!user) {
			return response.status(401).json({ success: false, errors: ['Login required'] });
		}
		
		var deal = request.body.deal;
		if (!deal || typeof deal !== 'object') {
			return response.status(400).json({ success: false, errors: ['Invalid trade data'] });
		}
		
		var franchiseIds = Object.keys(deal);
		if (franchiseIds.length < 2) {
			return response.status(400).json({ success: false, errors: ['Trade must have at least 2 parties'] });
		}
		
		// Check if user owns any of the franchises in the trade
		var userFranchises = await getUserFranchises(user);
		var userFranchiseInTrade = franchiseIds.find(function(fid) {
			return userFranchises.some(function(uf) { return uf.equals(fid); });
		});
		
		var isHypothetical = request.body.isHypothetical === true;
		
		// For pending proposals, check if trades are enabled (hypothetical trades can be shared anytime)
		if (!isHypothetical) {
			var tradesCheck = await checkTradesEnabled();
			if (!tradesCheck.enabled) {
				return response.status(400).json({ success: false, errors: [tradesCheck.error] });
			}
		}
		
		// For pending proposals, user must be a party. For hypothetical trades, anyone with a franchise can share.
		if (!isHypothetical && !userFranchiseInTrade) {
			return response.status(403).json({ success: false, errors: ['You must be party to this trade to propose it'] });
		}
		
		if (!userFranchises.length) {
			return response.status(403).json({ success: false, errors: ['You must own a franchise to share trades'] });
		}
		
		// Build parties array (with full contract info for validation)
		var parties = [];
		var validationParties = [];
		
		for (var i = 0; i < franchiseIds.length; i++) {
			var franchiseId = franchiseIds[i];
			var bucket = deal[franchiseId];
			
			var receives = {
				players: [],
				picks: [],
				cash: []
			};
			
			var validationReceives = {
				players: [],
				picks: [],
				cash: []
			};
			
			// Players - store IDs for proposal, full contract info for validation
			for (var j = 0; j < (bucket.players || []).length; j++) {
				var playerData = bucket.players[j];
				receives.players.push({ playerId: playerData.id });
				
				// Look up contract for validation
				var contract = await Contract.findOne({ playerId: playerData.id });
				if (contract) {
					validationReceives.players.push({
						playerId: contract.playerId,
						salary: contract.salary,
						startYear: contract.startYear,
						endYear: contract.endYear
					});
				}
			}
			
			// Picks
			for (var j = 0; j < (bucket.picks || []).length; j++) {
				var pickData = { pickId: bucket.picks[j].id };
				receives.picks.push(pickData);
				validationReceives.picks.push(pickData);
			}
			
			// Cash
			for (var j = 0; j < (bucket.cash || []).length; j++) {
				var cash = bucket.cash[j];
				var cashData = {
					amount: cash.amount,
					season: cash.season,
					fromFranchiseId: cash.from
				};
				receives.cash.push(cashData);
				validationReceives.cash.push(cashData);
			}
			
			var franchiseOid = new mongoose.Types.ObjectId(franchiseId);
			
			parties.push({
				franchiseId: franchiseOid,
				receives: receives,
				accepted: false,
				acceptedAt: null,
				acceptedBy: null,
				facilitatingDrops: []
			});
			
			validationParties.push({
				franchiseId: franchiseOid,
				receives: validationReceives
			});
		}
		
		// Validate the trade before creating proposal
		var validationResult = await transactionService.processTrade({
			timestamp: new Date(),
			source: 'manual',
			parties: validationParties,
			validateOnly: true,
			allowFacilitatingDrops: true
		});
		if (!validationResult.success) {
			return response.status(400).json({
				success: false,
				errors: validationResult.errors || ['Trade validation failed']
			});
		}
		
		var expiresAt = await computeExpiresAt();
		var now = new Date();
		
		// For pending proposals, auto-accept the proposer unless they must first
		// commit to facilitating drops.
		var proposerAutoAccepted = false;
		if (!isHypothetical) {
			for (var i = 0; i < parties.length; i++) {
				if (parties[i].franchiseId.equals(userFranchiseInTrade)) {
					var proposerRequirement = validationResult.facilitatingDropRequirements[userFranchiseInTrade.toString()];
					if (!proposerRequirement || !proposerRequirement.needsDrops) {
						parties[i].accepted = true;
						parties[i].acceptedAt = now;
						parties[i].acceptedBy = user._id;
						proposerAutoAccepted = true;
					}
				}
			}
		}
		
		// For hypothetical trades where user isn't a party, use their first franchise as creator
		var creatorFranchiseId = userFranchiseInTrade || userFranchises[0];
		
		var proposal = await createProposalWithRetry({
			status: isHypothetical ? 'hypothetical' : 'pending',
			createdByFranchiseId: creatorFranchiseId,
			createdByPersonId: user._id,
			createdAt: now,
			expiresAt: expiresAt,
			acceptanceWindowStart: isHypothetical || !proposerAutoAccepted ? null : now,
			parties: parties,
			notes: request.body.notes || null
		});
		
		response.json({
			success: true,
			proposalId: proposal.publicId
		});
	} catch (err) {
		console.error('createProposal error:', err);
		response.status(500).json({ success: false, errors: ['Server error: ' + err.message] });
	}
}
async function budgetImpactPartial(request, response) {
	try {
		var deal = request.body.deal;
		
		if (!deal || typeof deal !== 'object') {
			return response.status(400).send('Invalid deal data');
		}
		
		var config = await LeagueConfig.findById('pso');
		var currentSeason = config ? config.season : new Date().getFullYear();
		var hardCapActive = config ? config.isHardCapActive() : false;
		
		var budgetImpact = await budgetHelper.calculateTradeImpact(deal, currentSeason, {
			hardCapActive: hardCapActive
		});
		
		// Use table partial for trade machine
		response.render('partials/budget-impact-table', {
			budgetImpact: budgetImpact,
			showCashNeutralButtons: true,
			layout: false
		});
	} catch (err) {
		console.error('budgetImpactPartial error:', err);
		response.status(500).send('Error calculating budget impact');
	}
}
module.exports = {
	tradeMachinePage: tradeMachinePage,
	createProposal: createProposal,
	budgetImpactPartial: budgetImpactPartial,
};
