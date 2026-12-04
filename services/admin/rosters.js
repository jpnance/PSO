var PSO = require('../../config/pso');
var LeagueConfig = require('../../models/LeagueConfig');
var Franchise = require('../../models/Franchise');
var Regime = require('../../models/Regime');
var Person = require('../../models/Person');
var Contract = require('../../models/Contract');
var Budget = require('../../models/Budget');
var Pick = require('../../models/Pick');
var Player = require('../../models/Player');
var Transaction = require('../../models/Transaction');
var SleeperReview = require('../../models/SleeperReview');
var transactionService = require('../transaction');
var faValidation = require('../../helpers/fa-validation');
var rollbackService = require('../rollback');
var tz = require('../../helpers/timezone');
var { formatContractYears, getPositionIndex } = require('../../helpers/view');
var { isRfaRights, isSigned, affectsBudget } = require('../../helpers/contract');
var { getRegime, getRegimeName, buildRegimeMap } = require('../../helpers/regime');
var sleeper = require('../../helpers/sleeper');

var currentSeason = PSO.season;

// GET /admin - show config management page
var shared = require('./shared');
async function rostersPage(request, response) {
	var config = await LeagueConfig.findById('pso');
	var season = config ? config.season : new Date().getFullYear();
	var phase = config ? config.getPhase() : 'unknown';
	
	var franchises = await Franchise.find({}).lean();
	var regimes = await Regime.find({}).lean();
	var regimeMap = buildRegimeMap(regimes, season);
	
	var contracts = await Contract.find({
		endYear: { $gte: season }
	}).populate('playerId').lean();
	
	var markedContracts = contracts.filter(function(c) {
		return c.markedForCut && !isRfaRights(c);
	});
	var markedCount = markedContracts.length;
	
	var franchiseList = franchises.map(function(f) {
		var fIdStr = f._id.toString();
		
		// Get this franchise's players
		var roster = contracts
			.filter(function(c) { return c.franchiseId.equals(f._id); })
			.map(function(c) {
				var contract = null;
				if (isSigned(c)) {
					contract = formatContractYears(c.startYear, c.endYear);
				}
				
				return {
					playerId: c.playerId ? c.playerId._id.toString() : null,
					name: c.playerId ? c.playerId.name : 'Unknown',
					positions: c.playerId ? c.playerId.positions : [],
					salary: c.salary,
					contract: contract,
					markedForCut: c.markedForCut || false
				};
			})
			.sort(function(a, b) {
				return a.name.localeCompare(b.name);
			});
		
		return {
			_id: fIdStr,
			displayName: regimeMap[fIdStr] || 'Unknown',
			roster: roster
		};
	}).sort(function(a, b) {
		return a.displayName.localeCompare(b.displayName);
	});
	
	// Check for flash message from cut operation
	var cutResult = request.query.cutResult ? JSON.parse(decodeURIComponent(request.query.cutResult)) : null;
	
	response.render('admin-rosters', {
		franchises: franchiseList,
		currentSeason: season,
		phase: phase,
		cutResult: cutResult,
		markedCount: markedCount,
		activePage: 'admin'
	});
}
async function sanityPage(request, response) {
	var sanityService = require('../sanity');
	var results = await sanityService.runAllChecks();
	
	response.render('admin-sanity', Object.assign({}, results, {
		activePage: 'admin'
	}));
}
async function markForCut(request, response) {
	var playerId = request.body.playerId;

	try {
		if (!playerId) {
			return response.status(400).json({ error: 'Missing player ID' });
		}

		var contract = await Contract.findOne({
			playerId: playerId,
			salary: { $ne: null }
		});

		if (!contract) {
			return response.status(404).json({ error: 'Contract not found' });
		}

		contract.markedForCut = !contract.markedForCut;
		contract.markedForCutAt = contract.markedForCut ? new Date() : null;
		await contract.save();

		response.json({
			playerId: playerId,
			markedForCut: contract.markedForCut
		});
	} catch (err) {
		console.error('Admin mark-for-cut error:', err);
		response.status(500).json({ error: 'Server error' });
	}
}
async function processCutDay(request, response) {
	var config = await LeagueConfig.findById('pso');
	var season = config ? config.season : new Date().getFullYear();
	
	var markedContracts = await Contract.find({
		markedForCut: true,
		salary: { $ne: null },
		endYear: { $gte: season }
	}).populate('playerId').lean();
	
	if (markedContracts.length === 0) {
		var emptyResult = encodeURIComponent(JSON.stringify({
			success: false,
			error: 'No players are marked for cut'
		}));
		return response.redirect('/admin/rosters?cutResult=' + emptyResult);
	}
	
	var results = [];
	var successCount = 0;
	var failCount = 0;
	
	for (var i = 0; i < markedContracts.length; i++) {
		var contract = markedContracts[i];
		var playerName = contract.playerId ? contract.playerId.name : 'Unknown';
		
		var result = await transactionService.processCut({
			franchiseId: contract.franchiseId,
			playerId: contract.playerId._id,
			source: 'cuts',
			notes: 'Cut day batch processing'
		});
		
		if (result.success) {
			successCount++;
			results.push({ name: playerName, success: true });
		} else {
			failCount++;
			results.push({ name: playerName, success: false, error: result.errors ? result.errors.join(', ') : 'Unknown error' });
		}
	}
	
	var batchResult = encodeURIComponent(JSON.stringify({
		success: failCount === 0,
		batch: true,
		successCount: successCount,
		failCount: failCount,
		results: results
	}));
	response.redirect('/admin/rosters?cutResult=' + batchResult);
}
async function cutPlayer(request, response) {
	var franchiseId = request.body.franchiseId;
	var playerId = request.body.playerId;
	var playerName = request.body.playerName;
	
	if (!franchiseId || !playerId) {
		var errorResult = encodeURIComponent(JSON.stringify({ success: false, error: 'Missing franchise or player ID' }));
		return response.redirect('/admin/rosters?cutResult=' + errorResult);
	}
	
	var result = await transactionService.processCut({
		franchiseId: franchiseId,
		playerId: playerId,
		source: 'manual',
		notes: null
	});
	
	if (result.success) {
		var successResult = encodeURIComponent(JSON.stringify({
			success: true,
			playerName: playerName,
			buyOuts: result.buyOuts
		}));
		response.redirect('/admin/rosters?cutResult=' + successResult);
	} else {
		var errorResult = encodeURIComponent(JSON.stringify({
			success: false,
			error: result.errors ? result.errors.join(', ') : 'Unknown error'
		}));
		response.redirect('/admin/rosters?cutResult=' + errorResult);
	}
}
module.exports = {
	rostersPage: rostersPage,
	sanityPage: sanityPage,
	markForCut: markForCut,
	processCutDay: processCutDay,
	cutPlayer: cutPlayer,
};
