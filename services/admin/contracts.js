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
async function contractsPage(request, response) {
	var config = await LeagueConfig.findById('pso');
	var season = config ? config.season : new Date().getFullYear();

	var franchises = await Franchise.find({}).lean();
	var regimes = await Regime.find({}).lean();

	var pendingContracts = await Contract.find({
		salary: { $ne: null },
		endYear: null
	}).populate('playerId').lean();

	var regimeMap = buildRegimeMap(regimes, season);

	var franchiseList = franchises.map(function(f) {
		var fIdStr = f._id.toString();

		var players = pendingContracts
			.filter(function(c) { return c.franchiseId.toString() === fIdStr; })
			.map(function(c) {
				return {
					playerId: c.playerId ? c.playerId._id.toString() : null,
					name: c.playerId ? c.playerId.name : 'Unknown',
					positions: c.playerId ? c.playerId.positions : [],
					salary: c.salary,
					pendingEndYear: c.pendingEndYear || null,
					pendingYears: c.pendingEndYear ? (c.pendingEndYear - season + 1) : null
				};
			})
			.sort(function(a, b) { return a.name.localeCompare(b.name); });

		return {
			_id: fIdStr,
			displayName: regimeMap[fIdStr] || 'Unknown',
			players: players
		};
	})
	.filter(function(f) { return f.players.length > 0; })
	.sort(function(a, b) { return a.displayName.localeCompare(b.displayName); });

	var totalPending = pendingContracts.length;
	var totalAssigned = pendingContracts.filter(function(c) { return c.pendingEndYear; }).length;

	var processResult = request.query.processResult
		? JSON.parse(decodeURIComponent(request.query.processResult))
		: null;

	response.render('admin-contracts', {
		franchises: franchiseList,
		currentSeason: season,
		totalPending: totalPending,
		totalAssigned: totalAssigned,
		processResult: processResult,
		activePage: 'admin'
	});
}
async function overrideContract(request, response) {
	var playerId = request.body.playerId;
	var years = parseInt(request.body.years, 10);

	try {
		var config = await LeagueConfig.findById('pso');
		var season = config ? config.season : new Date().getFullYear();

		var contract = await Contract.findOne({
			playerId: playerId,
			salary: { $ne: null },
			endYear: null
		});

		if (!contract) {
			return response.status(404).json({ error: 'Pending contract not found' });
		}

		if (years !== 0 && ![1, 2, 3].includes(years)) {
			return response.status(400).json({ error: 'Contract must be 1, 2, or 3 years (or 0 to clear)' });
		}

		contract.pendingEndYear = years > 0 ? season + years - 1 : null;
		await contract.save();

		response.json({ success: true, pendingEndYear: contract.pendingEndYear });
	} catch (err) {
		console.error('Override contract error:', err);
		response.status(500).json({ error: 'Server error' });
	}
}
async function processContracts(request, response) {
	try {
		var config = await LeagueConfig.findById('pso');
		var season = config ? config.season : new Date().getFullYear();
		var budgetHelper = require('../../helpers/budget');

		var pendingContracts = await Contract.find({
			salary: { $ne: null },
			endYear: null,
			pendingEndYear: { $ne: null }
		}).populate('playerId').lean();

		var unassignedCount = await Contract.countDocuments({
			salary: { $ne: null },
			endYear: null,
			pendingEndYear: null
		});

		if (unassignedCount > 0) {
			var errorResult = encodeURIComponent(JSON.stringify({
				success: false,
				error: unassignedCount + ' unsigned player' + (unassignedCount !== 1 ? 's' : '') + ' still need contracts'
			}));
			return response.redirect('/admin/contracts?processResult=' + errorResult);
		}

		// Create contract transactions
		var contractTimestamp = config.contractsDue || new Date();
		for (var i = 0; i < pendingContracts.length; i++) {
			var c = pendingContracts[i];
			await Transaction.create({
				type: 'contract',
				timestamp: new Date(contractTimestamp.getTime() + (i * 1000)),
				source: 'manual',
				franchiseId: c.franchiseId,
				playerId: c.playerId._id || c.playerId,
				salary: c.salary,
				startYear: season,
				endYear: c.pendingEndYear
			});
		}

		// Move pendingEndYear → endYear for all pending contracts
		await Contract.updateMany(
			{ salary: { $ne: null }, endYear: null, pendingEndYear: { $ne: null } },
			[{ $set: { startYear: season, endYear: '$pendingEndYear', pendingEndYear: null } }]
		);

		// Rebuild all budgets from scratch
		await budgetHelper.rebuildAllBudgets();

		var processResult = encodeURIComponent(JSON.stringify({
			success: true,
			successCount: pendingContracts.length
		}));
		response.redirect('/admin/contracts?processResult=' + processResult);
	} catch (err) {
		console.error('Process contracts error:', err);
		var errorResult = encodeURIComponent(JSON.stringify({
			success: false,
			error: 'Server error: ' + err.message
		}));
		response.redirect('/admin/contracts?processResult=' + errorResult);
	}
}
module.exports = {
	contractsPage: contractsPage,
	overrideContract: overrideContract,
	processContracts: processContracts,
};
