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
async function processPage(request, response) {
	try {
		var config = await LeagueConfig.findById('pso');
		var currentSeason = config ? config.season : new Date().getFullYear();
		
		var data = await getTradeData(currentSeason);
		
		// Determine if we're before cut day
		var cutDay = config && config.cutDay ? new Date(config.cutDay) : null;
		var isBeforeCutDay = !cutDay || new Date() < cutDay;
		
		// Get a random player not on an NFL team for the confirmation prompt
		var teamlessPlayers = await Player.find({ team: null }).select('name').lean();
		var randomPlayer = teamlessPlayers.length > 0 
			? teamlessPlayers[Math.floor(Math.random() * teamlessPlayers.length)]
			: { name: 'EXECUTE' };
		
		response.render('trade', {
			franchises: data.franchises,
			teams: data.teams,
			picks: data.picks,
			season: currentSeason,
			isPlural: isPluralName,
			isBeforeCutDay: isBeforeCutDay,
			isProcessingMode: true,
			confirmName: randomPlayer.name,
			activePage: 'admin'
		});
	} catch (err) {
		console.error(err);
		response.status(500).send('Error loading trade data');
	}
}
async function submitTrade(request, response) {
	try {
		var deal = request.body.deal;
		
		if (!deal || typeof deal !== 'object') {
			return response.status(400).json({ success: false, errors: ['Invalid trade data'] });
		}
		
		var franchiseIds = Object.keys(deal);
		
		if (franchiseIds.length < 2) {
			return response.status(400).json({ success: false, errors: ['Trade must have at least 2 parties'] });
		}
		
		// Check for duplicate players across parties (server-side validation)
		var allPlayerIds = [];
		var duplicatePlayers = [];
		
		for (var i = 0; i < franchiseIds.length; i++) {
			var bucket = deal[franchiseIds[i]];
			var players = bucket.players || [];
			
			for (var j = 0; j < players.length; j++) {
				var playerId = players[j].id;
				if (allPlayerIds.includes(playerId)) {
					duplicatePlayers.push(players[j].name || playerId);
				} else {
					allPlayerIds.push(playerId);
				}
			}
		}
		
		if (duplicatePlayers.length > 0) {
			return response.status(400).json({ 
				success: false, 
				errors: ['Duplicate player(s) in trade: ' + duplicatePlayers.join(', ')] 
			});
		}
		
		// Transform client deal format to processTrade format
		var parties = [];
		
		for (var i = 0; i < franchiseIds.length; i++) {
			var franchiseId = franchiseIds[i];
			var bucket = deal[franchiseId];
			
			var receives = {
				players: [],
				picks: [],
				cash: []
			};
			
			// Transform players
			for (var j = 0; j < (bucket.players || []).length; j++) {
				var player = bucket.players[j];
				
				// Look up the contract to get salary/terms
				var contract = await Contract.findOne({ playerId: player.id });
				if (!contract) {
					return response.status(400).json({ 
						success: false, 
						errors: ['Contract not found for player: ' + (player.name || player.id)] 
					});
				}
				
				receives.players.push({
					playerId: contract.playerId,
					salary: contract.salary,
					startYear: contract.startYear,
					endYear: contract.endYear
				});
			}
			
			// Transform picks
			for (var j = 0; j < (bucket.picks || []).length; j++) {
				var pick = bucket.picks[j];
				receives.picks.push({
					pickId: pick.id
				});
			}
			
			// Transform cash
			for (var j = 0; j < (bucket.cash || []).length; j++) {
				var cash = bucket.cash[j];
				receives.cash.push({
					amount: cash.amount,
					season: cash.season,
					fromFranchiseId: cash.from
				});
			}
			
			// franchiseId needs to be ObjectId because processTrade() uses .equals() on it
			parties.push({
				franchiseId: new mongoose.Types.ObjectId(franchiseId),
				receives: receives
			});
		}
		
		// Call processTrade (with validateOnly flag if set)
		var validateOnly = request.body.validateOnly === true;
		
		var result = await transactionService.processTrade({
			timestamp: new Date(),
			source: 'manual',
			notes: request.body.notes || null,
			parties: parties,
			validateOnly: validateOnly
		});

		if (result.success) {
			if (result.validated) {
				// Validation only - no transaction created yet
				response.json({
					success: true,
					validated: true,
					warnings: result.warnings || []
				});
			} else {
				// Trade executed - announce to the league
				notifications.postToLeague(
					'https://thedynastyleague.com/trades/' + result.transaction.tradeId
				);
				
				response.json({
					success: true,
					tradeId: result.transaction.tradeId,
					warnings: result.warnings || []
				});
			}
		} else {
			response.status(400).json({
				success: false,
				errors: result.errors || ['Unknown error processing trade']
			});
		}
	} catch (err) {
		console.error('submitTrade error:', err);
		response.status(500).json({ success: false, errors: ['Server error: ' + err.message] });
	}
}
module.exports = {
	processPage: processPage,
	submitTrade: submitTrade,
};
