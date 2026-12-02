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
async function listProposalsForApproval(request, response) {
	try {
		var config = await LeagueConfig.findById('pso');
		var currentSeason = config ? config.season : new Date().getFullYear();
		var hardCapActive = config ? config.isHardCapActive() : false;
		
		var proposals = await Proposal.find({ status: 'accepted' })
			.populate('createdByPersonId', 'name');
		
		// Build display data for each proposal (same format as viewProposal)
		var proposalsDisplay = [];
		for (var i = 0; i < proposals.length; i++) {
			var proposal = proposals[i];
			
			var partiesDisplay = await buildProposalPartiesDisplay(proposal.parties, {
				includeAssetExtras: false,
				includePartyMeta: false
			});
			
			var finalAcceptedAt = proposal.getFinalAcceptedAt();
			
			var deal = proposalToDeal(proposal.parties);
			var budgetImpactData = await budgetHelper.calculateTradeImpact(deal, currentSeason, {
				hardCapActive: hardCapActive
			});
			
			proposalsDisplay.push({
				_id: proposal._id,
				publicId: proposal.publicId,
				finalAcceptedAt: finalAcceptedAt,
				parties: partiesDisplay,
				budgetImpact: budgetImpactData
			});
		}
		
		// Sort by acceptance time (chronological - oldest first)
		proposalsDisplay.sort(function(a, b) {
			if (!a.finalAcceptedAt) return 1;
			if (!b.finalAcceptedAt) return -1;
			return a.finalAcceptedAt - b.finalAcceptedAt;
		});
		
		response.render('admin-proposals', {
			proposals: proposalsDisplay,
			activePage: 'admin-proposals'
		});
	} catch (err) {
		console.error('listProposalsForApproval error:', err);
		response.status(500).send('Error loading proposals');
	}
}
async function approveProposal(request, response) {
	try {
		// Check if trades are enabled
		var tradesCheck = await checkTradesEnabled();
		if (!tradesCheck.enabled) {
			return response.status(400).json({ success: false, errors: [tradesCheck.error] });
		}
		
		var proposal = await Proposal.findById(request.params.id);
		if (!proposal) {
			return response.status(404).json({ success: false, errors: ['Proposal not found'] });
		}
		
		if (proposal.status !== 'accepted') {
			return response.status(400).json({ success: false, errors: ['Only fully-accepted proposals can be approved'] });
		}
		
		var parties = await buildValidationParties(proposal);
		
		// Execute the trade
		var result = await transactionService.processTrade({
			timestamp: proposal.getFinalAcceptedAt() || new Date(),
			source: 'manual',
			notes: request.body.notes || proposal.notes || null,
			parties: parties
		});
		
		if (result.success) {
			proposal.status = 'executed';
			proposal.executedTransactionId = result.transaction._id;
			await proposal.save();
			
			// Announce to the league
			notifications.postToLeague(
				'https://thedynastyleague.com/trades/' + result.transaction.tradeId
			);
			
			response.json({
				success: true,
				tradeId: result.transaction.tradeId
			});
		} else {
			response.status(400).json({
				success: false,
				errors: result.errors || ['Unknown error processing trade']
			});
		}
	} catch (err) {
		console.error('approveProposal error:', err);
		response.status(500).json({ success: false, errors: ['Server error: ' + err.message] });
	}
}
async function adminRejectProposal(request, response) {
	try {
		var proposal = await Proposal.findById(request.params.id);
		if (!proposal) {
			return response.status(404).json({ success: false, errors: ['Proposal not found'] });
		}
		
		if (proposal.status !== 'accepted' && proposal.status !== 'pending') {
			return response.status(400).json({ success: false, errors: ['Cannot reject this proposal'] });
		}
		
		proposal.status = 'rejected';
		await proposal.save();
		
		response.json({ success: true });
	} catch (err) {
		console.error('adminRejectProposal error:', err);
		response.status(500).json({ success: false, errors: ['Server error: ' + err.message] });
	}
}
module.exports = {
	listProposalsForApproval: listProposalsForApproval,
	approveProposal: approveProposal,
	adminRejectProposal: adminRejectProposal,
};
