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
async function proposeProposal(request, response) {
	try {
		var user = request.user;
		if (!user) {
			return response.status(401).json({ success: false, errors: ['Login required'] });
		}
		
		// Check if trades are enabled
		var tradesCheck = await checkTradesEnabled();
		if (!tradesCheck.enabled) {
			return response.status(400).json({ success: false, errors: [tradesCheck.error] });
		}
		
		var proposal = await Proposal.findOne({ publicId: request.params.slug });
		if (!proposal) {
			return response.status(404).json({ success: false, errors: ['Proposal not found'] });
		}
		
		if (proposal.status !== 'hypothetical') {
			return response.status(400).json({ success: false, errors: ['Only hypothetical trades can be proposed'] });
		}
		
		// Check user is a party to this proposal
		var userFranchises = await getUserFranchises(user);
		var isParty = proposal.parties.some(function(p) {
			return userFranchises.some(function(uf) { return uf.equals(p.franchiseId); });
		});
		
		if (!isParty) {
			return response.status(403).json({ success: false, errors: ['You must be party to this trade'] });
		}
		
		// Check expiration
		if (proposal.isExpired()) {
			proposal.status = 'expired';
			await proposal.save();
			return response.status(400).json({ success: false, errors: ['This proposal has expired'] });
		}
		
		var userParty = proposal.parties.find(function(p) {
			return userFranchises.some(function(uf) { return uf.equals(p.franchiseId); });
		});
		var submittedDropIds = request.body.facilitatingDropPlayerIds || [];
		if (!Array.isArray(submittedDropIds) || submittedDropIds.some(function(id) { return !mongoose.isValidObjectId(id); })) {
			return response.status(400).json({ success: false, errors: ['Invalid facilitating drop selection'] });
		}
		var dropOverrides = {};
		dropOverrides[userParty.franchiseId.toString()] = submittedDropIds;
		var validationParties = await buildValidationParties(proposal, dropOverrides);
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
		
		var requirement = validationResult.facilitatingDropRequirements[userParty.franchiseId.toString()];
		if (requirement && requirement.needsDrops && submittedDropIds.length === 0) {
			return response.status(409).json(await buildDropRequirementResponse(requirement));
		}
		
		proposal.status = 'pending';
		proposal.createdByFranchiseId = userParty.franchiseId;
		proposal.createdByPersonId = user._id;
		userParty.accepted = true;
		userParty.acceptedAt = new Date();
		userParty.acceptedBy = user._id;
		userParty.facilitatingDrops = submittedDropIds.map(function(playerId) { return { playerId: playerId }; });
		proposal.acceptanceWindowStart = new Date();
		
		await proposal.save();
		
		response.json({ success: true });
	} catch (err) {
		console.error('proposeProposal error:', err);
		response.status(500).json({ success: false, errors: ['Server error: ' + err.message] });
	}
}
async function acceptProposal(request, response) {
	try {
		var user = request.user;
		if (!user) {
			return response.status(401).json({ success: false, errors: ['Login required'] });
		}
		
		// Check if trades are enabled
		var tradesCheck = await checkTradesEnabled();
		if (!tradesCheck.enabled) {
			return response.status(400).json({ success: false, errors: [tradesCheck.error] });
		}
		
		var proposal = await Proposal.findOne({ publicId: request.params.slug });
		if (!proposal) {
			return response.status(404).json({ success: false, errors: ['Proposal not found'] });
		}
		
		if (proposal.status !== 'hypothetical' && proposal.status !== 'pending') {
			return response.status(400).json({ success: false, errors: ['Only hypothetical or pending proposals can be accepted'] });
		}
		
		// Check expiration
		if (proposal.isExpired()) {
			proposal.status = 'expired';
			await proposal.save();
			return response.status(400).json({ success: false, errors: ['This proposal has expired'] });
		}
		
		// For pending proposals, check acceptance window
		if (proposal.status === 'pending' && proposal.isAcceptanceWindowExpired()) {
			proposal.resetAcceptances();
			await proposal.save();
			return response.status(400).json({ 
				success: false, 
				errors: ['Acceptance window expired. Someone needs to accept again to restart the clock.'],
				windowReset: true
			});
		}
		
		// Find user's party
		var userFranchises = await getUserFranchises(user);
		var partyIndex = proposal.parties.findIndex(function(p) {
			return userFranchises.some(function(uf) { return uf.equals(p.franchiseId); });
		});
		
		if (partyIndex === -1) {
			return response.status(403).json({ success: false, errors: ['You are not a party to this trade'] });
		}
		
		var party = proposal.parties[partyIndex];
		if (party.accepted) {
			return response.status(400).json({ success: false, errors: ['You have already accepted'] });
		}
		
		// Revalidate on every acceptance. Other parties may remain merely feasible,
		// but this party must commit any drops it needs now.
		var submittedDropIds = request.body.facilitatingDropPlayerIds || [];
		if (!Array.isArray(submittedDropIds) || submittedDropIds.some(function(id) { return !mongoose.isValidObjectId(id); })) {
			return response.status(400).json({ success: false, errors: ['Invalid facilitating drop selection'] });
		}
		var dropOverrides = {};
		dropOverrides[party.franchiseId.toString()] = submittedDropIds;
		var validationParties = await buildValidationParties(proposal, dropOverrides);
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

		var requirement = validationResult.facilitatingDropRequirements[party.franchiseId.toString()];
		if (requirement && requirement.needsDrops && submittedDropIds.length === 0) {
			return response.status(409).json(await buildDropRequirementResponse(requirement));
		}
		if (proposal.status === 'hypothetical') {
			proposal.status = 'pending';
		}
		
		// Accept
		party.accepted = true;
		party.acceptedAt = new Date();
		party.acceptedBy = user._id;
		party.facilitatingDrops = submittedDropIds.map(function(playerId) { return { playerId: playerId }; });
		
		// Start acceptance window if this is the first acceptance (or restart after reset)
		// Also update creator since whoever starts/restarts the clock is the proposer
		if (!proposal.acceptanceWindowStart) {
			proposal.acceptanceWindowStart = new Date();
			proposal.createdByPersonId = user._id;
			proposal.createdByFranchiseId = party.franchiseId;
		}
		
		// Check if all parties have now accepted
		if (proposal.allPartiesAccepted()) {
			proposal.status = 'accepted';
		}
		
		await proposal.save();
		
		// If trade is now fully accepted, alert the commissioner with details
		if (proposal.status === 'accepted') {
			var summary = await buildProposalSummary(proposal);
			notifications.alertCommissioner(
				'Trade accepted!\n\n' + summary + '\n\nhttps://thedynastyleague.com/admin/proposals'
			);
		}
		
		response.json({ 
			success: true,
			allAccepted: proposal.status === 'accepted',
			showShareScreen: proposal.status === 'accepted',
			acceptanceWindowRemaining: proposal.getAcceptanceWindowRemaining()
		});
	} catch (err) {
		console.error('acceptProposal error:', err);
		response.status(500).json({ success: false, errors: ['Server error: ' + err.message] });
	}
}
async function rejectProposal(request, response) {
	try {
		var user = request.user;
		if (!user) {
			return response.status(401).json({ success: false, errors: ['Login required'] });
		}
		
		var proposal = await Proposal.findOne({ publicId: request.params.slug });
		if (!proposal) {
			return response.status(404).json({ success: false, errors: ['Proposal not found'] });
		}
		
		if (proposal.status !== 'pending' && proposal.status !== 'hypothetical') {
			return response.status(400).json({ success: false, errors: ['Cannot reject this proposal'] });
		}
		
		// Check user is a party
		var userFranchises = await getUserFranchises(user);
		var isParty = proposal.parties.some(function(p) {
			return userFranchises.some(function(uf) { return uf.equals(p.franchiseId); });
		});
		
		if (!isParty) {
			return response.status(403).json({ success: false, errors: ['You are not a party to this trade'] });
		}
		
		proposal.status = 'rejected';
		await proposal.save();
		
		response.json({ success: true });
	} catch (err) {
		console.error('rejectProposal error:', err);
		response.status(500).json({ success: false, errors: ['Server error: ' + err.message] });
	}
}
async function cancelProposal(request, response) {
	try {
		var user = request.user;
		if (!user) {
			return response.status(401).json({ success: false, errors: ['Login required'] });
		}
		
		var proposal = await Proposal.findOne({ publicId: request.params.slug });
		if (!proposal) {
			return response.status(404).json({ success: false, errors: ['Proposal not found'] });
		}
		
		if (proposal.status !== 'pending' && proposal.status !== 'hypothetical') {
			return response.status(400).json({ success: false, errors: ['Cannot cancel this proposal'] });
		}
		
		// Only creator can cancel
		if (!proposal.createdByPersonId.equals(user._id)) {
			return response.status(403).json({ success: false, errors: ['Only the creator can cancel'] });
		}
		
		proposal.status = 'canceled';
		await proposal.save();
		
		response.json({ success: true });
	} catch (err) {
		console.error('cancelProposal error:', err);
		response.status(500).json({ success: false, errors: ['Server error: ' + err.message] });
	}
}
module.exports = {
	proposeProposal: proposeProposal,
	acceptProposal: acceptProposal,
	rejectProposal: rejectProposal,
	cancelProposal: cancelProposal,
};
