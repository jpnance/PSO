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
async function viewProposal(request, response) {
	try {
		var publicId = request.params.slug;
		
		var proposal = await Proposal.findOne({ publicId: publicId })
			.populate('createdByPersonId', 'name')
			.populate('parties.franchiseId');
		
		if (!proposal) {
			return response.status(404).render('proposal-not-found');
		}
		
		var config = await LeagueConfig.findById('pso');
		var currentSeason = config ? config.season : new Date().getFullYear();
		var auctionSeason = computeAuctionSeason(config);
		
		// Check and handle expiration
		if (proposal.status === 'hypothetical' || proposal.status === 'pending') {
			if (proposal.isExpired()) {
				proposal.status = 'expired';
				await proposal.save();
			} else if (proposal.status === 'pending' && proposal.isAcceptanceWindowExpired()) {
				// Reset acceptances if 10-minute window expired
				proposal.resetAcceptances();
				await proposal.save();
			}
		}
		
		// Get display data for parties (matching trade history format)
		var partiesDisplay = await buildProposalPartiesDisplay(proposal.parties, {
			includeAssetExtras: true,
			includePartyMeta: true
		});
		
		// Determine what the current user can do
		var user = request.user;
		var userFranchises = user ? await getUserFranchises(user) : [];
		var userParty = partiesDisplay.find(function(p) {
			return userFranchises.some(function(uf) { return uf.equals(p.franchiseId); });
		});
		var isCreator = user && proposal.createdByPersonId && 
			proposal.createdByPersonId._id.equals(user._id);
		var isParty = !!userParty;
		
		// Check if trades are currently enabled
		var tradesCheck = await checkTradesEnabled();
		var tradesEnabled = tradesCheck.enabled;
		var tradesDisabledReason = tradesCheck.error || null;
		
		// Compute acceptance window info
		var acceptanceWindowRemaining = proposal.getAcceptanceWindowRemaining();
		var acceptanceWindowActive = acceptanceWindowRemaining !== null && acceptanceWindowRemaining > 0;
		
		// Calculate budget impact using shared function
		var deal = proposalToDeal(proposal.parties);
		
		var hardCapActive = config ? config.isHardCapActive() : false;
		var budgetImpactData = await budgetHelper.calculateTradeImpact(deal, currentSeason, {
			hardCapActive: hardCapActive
		});
		
		// Dev mode: allow forcing the share screen via query param
		var forceShowShareScreen = process.env.NODE_ENV !== 'production' && request.query['test-share'] === '1';
		
		// For executed proposals, look up the trade ID for the history link
		var executedTradeId = null;
		if (proposal.status === 'executed' && proposal.executedTransactionId) {
			var transaction = await Transaction.findById(proposal.executedTransactionId, 'tradeId');
			if (transaction) {
				executedTradeId = transaction.tradeId;
			}
		}
		
		response.render('proposal', {
			proposal: proposal,
			executedTradeId: executedTradeId,
			parties: partiesDisplay,
			isCreator: isCreator,
			isParty: isParty || forceShowShareScreen,
			userParty: userParty,
			userHasAccepted: userParty ? userParty.accepted : false,
			acceptanceWindowActive: acceptanceWindowActive,
			acceptanceWindowRemaining: acceptanceWindowRemaining,
			tradesEnabled: tradesEnabled,
			tradesDisabledReason: tradesDisabledReason,
			budgetImpact: budgetImpactData,
			isCashNeutral: budgetImpactData.isCashNeutral,
			currentSeason: currentSeason,
			auctionSeason: auctionSeason,
			tradeYear: new Date(proposal.createdAt).getFullYear(),
			activePage: 'proposals',
			forceShowShareScreen: forceShowShareScreen
		});
	} catch (err) {
		console.error('viewProposal error:', err);
		response.status(500).send('Error loading proposal');
	}
}
module.exports = {
	viewProposal: viewProposal,
};
