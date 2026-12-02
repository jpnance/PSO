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
async function configPage(request, response) {
	var config = await LeagueConfig.findById('pso');
	if (!config) {
		config = new LeagueConfig({ _id: 'pso', season: currentSeason });
		await config.save();
	}
	
	response.render('admin', { 
		config: config,
		phase: config.getPhase(),
		hardCapActive: config.isHardCapActive(),
		tradesEnabled: config.areTradesEnabled(),
		faEnabled: config.isFAEnabled(),
		faPlayoffOnly: config.isFAPlayoffOnly(),
		activePage: 'admin'
	});
}
async function schedulePage(request, response) {
	var config = await LeagueConfig.findById('pso');
	if (!config) {
		config = new LeagueConfig({ _id: 'pso', season: currentSeason });
		await config.save();
	}
	
	response.render('admin-schedule', {
		config: config,
		activePage: 'admin'
	});
}
async function updateConfig(request, response) {
	var config = await LeagueConfig.findById('pso');
	if (!config) {
		config = new LeagueConfig({ _id: 'pso', season: currentSeason });
	}
	
	var body = request.body;
	
	// Update dates - store as actual deadline timestamps in UTC
	// Different dates have different conventional times:
	//   - cutDay: 11:59pm ET (cuts due by end of day)
	//   - tradeDeadline: 9pm ET
	//   - Other dates: midnight ET (phase changes at start of day)
	var dateConverters = {
		cutDay: tz.toEndOfDayET,
		tradeDeadline: tz.to9pmET
	};
	var defaultConverter = tz.toMidnightET;
	
	var dateFields = [
		'tradeWindow', 'nflDraft', 'cutDay', 'draftDay', 'contractsDue',
		'nflSeason', 'faab', 'tradeDeadline', 'playoffs', 'deadPeriod'
	];
	
	dateFields.forEach(function(field) {
		if (body[field] !== undefined) {
			var converter = dateConverters[field] || defaultConverter;
			config[field] = body[field] ? converter(body[field]) : null;
		}
	});
	
	// Update tentative flags
	config.cutDayTentative = body.cutDayTentative === 'true' || body.cutDayTentative === true;
	config.draftDayTentative = body.draftDayTentative === 'true' || body.draftDayTentative === true;
	config.contractsDueTentative = body.contractsDueTentative === 'true' || body.contractsDueTentative === true;
	
	// Update banner (if provided in request)
	if (body.clearBanner) {
		config.banner = '';
	} else if (body.banner !== undefined) {
		config.banner = body.banner || '';
	}
	if (body.bannerStyle !== undefined) {
		config.bannerStyle = body.bannerStyle;
	}
	
	await config.save();
	
	response.redirect('/admin');
}
async function advanceSeasonForm(request, response) {
	var config = await LeagueConfig.findById('pso');
	if (!config) {
		return response.status(404).send('Config not found');
	}
	
	var newSeason = config.season + 1;
	var defaults = LeagueConfig.computeDefaultDates(newSeason);
	
	var franchises = await Franchise.find({}).lean();
	var regimes = await Regime.find({}).lean();
	var regimeMap = buildRegimeMap(regimes, newSeason);
	
	var franchiseList = franchises.map(function(f) {
		var fIdStr = f._id.toString();
		return {
			id: fIdStr,
			name: regimeMap[fIdStr] || 'Unknown'
		};
	}).sort(function(a, b) {
		return a.name.localeCompare(b.name);
	});
	
	// Count expiring contracts
	var expiringContracts = await Contract.find({ endYear: config.season }).populate('playerId').lean();
	var rfaCount = 0;
	var ufaCount = 0;
	
	expiringContracts.forEach(function(c) {
		if (!c.startYear || !c.endYear) {
			ufaCount++; // FA contract
		} else {
			var contractLength = c.endYear - c.startYear + 1;
			if (contractLength >= 2 && contractLength <= 3) {
				rfaCount++;
			} else {
				ufaCount++;
			}
		}
	});
	
	response.render('advance-season', {
		config: config,
		newSeason: newSeason,
		defaults: defaults,
		franchises: franchiseList,
		pickCount: franchiseList.length * 10, // 10 rounds
		rfaCount: rfaCount,
		ufaCount: ufaCount,
		activePage: 'admin'
	});
}
async function advanceSeason(request, response) {
	var config = await LeagueConfig.findById('pso');
	if (!config) {
		return response.status(404).json({ error: 'Config not found' });
	}
	
	var body = request.body;
	var newSeason = config.season + 1;
	var pickSeason = newSeason + 2; // Create picks for season+2
	
	// Get franchises
	var franchises = await Franchise.find({}).lean();
	
	// Validate draft order: each slot 1-12 must appear exactly once
	var slots = [];
	for (var i = 0; i < franchises.length; i++) {
		var franchise = franchises[i];
		var slot = parseInt(body['draftOrder_' + franchise._id.toString()], 10);
		if (isNaN(slot) || slot < 1 || slot > 12) {
			return response.status(400).json({ error: 'Invalid draft slot for franchise ' + franchise._id });
		}
		if (slots.includes(slot)) {
			return response.status(400).json({ error: 'Draft slot ' + slot + ' is assigned to multiple franchises' });
		}
		slots.push(slot);
	}
	if (slots.length !== 12) {
		return response.status(400).json({ error: 'Expected 12 draft slots, got ' + slots.length });
	}
	
	// 1. Create 120 picks for season+2 (10 rounds × 12 franchises)
	var picksCreated = 0;
	for (var round = 1; round <= 10; round++) {
		for (var i = 0; i < franchises.length; i++) {
			var franchise = franchises[i];
			
			// Check if pick already exists
			var existing = await Pick.findOne({
				season: pickSeason,
				round: round,
				originalFranchiseId: franchise._id
			});
			
			if (!existing) {
				await Pick.create({
					season: pickSeason,
					round: round,
					originalFranchiseId: franchise._id,
					currentFranchiseId: franchise._id,
					status: 'available'
				});
				picksCreated++;
			}
		}
	}
	
	// 2. Create Budget for season+2
	var budgetsCreated = 0;
	for (var i = 0; i < franchises.length; i++) {
		var franchise = franchises[i];
		
		var existing = await Budget.findOne({
			franchiseId: franchise._id,
			season: pickSeason
		});
		
		if (!existing) {
			await Budget.create({
				franchiseId: franchise._id,
				season: pickSeason,
				baseAmount: 1000,
				payroll: 0,
				buyOuts: 0,
				cashIn: 0,
				cashOut: 0,
				available: 1000
			});
			budgetsCreated++;
		}
	}
	
	// 3. Process expiring contracts
	var expiringContracts = await Contract.find({ endYear: config.season });
	var rfaConverted = 0;
	var ufaDeleted = 0;
	
	// RFA/contract-expiry timestamp: January 15 at 12:00:00 ET
	var expiryTimestamp = new Date(Date.UTC(newSeason, 0, 15, 17, 0, 0));
	
	for (var i = 0; i < expiringContracts.length; i++) {
		var contract = expiringContracts[i];
		
		var contractLength = (contract.startYear && contract.endYear) 
			? (contract.endYear - contract.startYear + 1) 
			: 1;
		
		if (contractLength >= 2 && contractLength <= 3) {
			// Convert to RFA rights - create transaction record if one doesn't already exist
			var existingConversion = await Transaction.findOne({
				type: 'rfa-rights-conversion',
				playerId: contract.playerId,
				timestamp: { $gte: new Date(newSeason, 0, 1), $lt: new Date(newSeason, 1, 1) }
			});
			
			if (!existingConversion) {
				await Transaction.create({
					type: 'rfa-rights-conversion',
					timestamp: expiryTimestamp,
					source: 'manual',
					franchiseId: contract.franchiseId,
					playerId: contract.playerId,
					salary: contract.salary,
					startYear: contract.startYear,
					endYear: contract.endYear
				});
			}
			
			// Update contract to RFA-only state
			contract.salary = null;
			contract.startYear = null;
			contract.endYear = null;
			await contract.save();
			rfaConverted++;
		} else {
			// Contract expires without RFA - create transaction record if one doesn't already exist
			var existingExpiry = await Transaction.findOne({
				type: 'contract-expiry',
				playerId: contract.playerId,
				timestamp: { $gte: new Date(newSeason, 0, 1), $lt: new Date(newSeason, 1, 1) }
			});
			
			if (!existingExpiry) {
				await Transaction.create({
					type: 'contract-expiry',
					timestamp: new Date(expiryTimestamp.getTime() + 1000), // 1 second later for ordering
					source: 'manual',
					franchiseId: contract.franchiseId,
					playerId: contract.playerId,
					salary: contract.salary,
					startYear: contract.startYear,
					endYear: contract.endYear
				});
			}
			
			// Delete contract (player becomes UFA)
			await Contract.deleteOne({ _id: contract._id });
			ufaDeleted++;
		}
	}
	
	// 4. Set draft order for newSeason picks
	var draftOrderPicks = await Pick.find({ season: newSeason });
	for (var i = 0; i < draftOrderPicks.length; i++) {
		var pick = draftOrderPicks[i];
		var franchiseId = pick.originalFranchiseId.toString();
		var slot = parseInt(body['draftOrder_' + franchiseId], 10);
		
		if (slot >= 1 && slot <= 12) {
			// pickNumber = (round - 1) * 12 + slot
			pick.pickNumber = (pick.round - 1) * 12 + slot;
			await pick.save();
		}
	}
	
	// 5. Update LeagueConfig
	// Defaults already have correct timestamps; form inputs need conversion
	var defaults = LeagueConfig.computeDefaultDates(newSeason);
	
	config.season = newSeason;
	config.tradeWindow = body.tradeWindow ? tz.toMidnightET(body.tradeWindow) : defaults.tradeWindow;
	config.nflDraft = body.nflDraft ? tz.toMidnightET(body.nflDraft) : defaults.nflDraft;
	config.cutDay = body.cutDay ? tz.toEndOfDayET(body.cutDay) : defaults.cutDay;
	config.cutDayTentative = true;
	config.draftDay = body.draftDay ? tz.toMidnightET(body.draftDay) : defaults.draftDay;
	config.draftDayTentative = true;
	config.contractsDue = body.contractsDue ? tz.toMidnightET(body.contractsDue) : defaults.contractsDue;
	config.contractsDueTentative = true;
	config.nflSeason = body.nflSeason ? tz.toMidnightET(body.nflSeason) : defaults.nflSeason;
	config.faab = body.faab ? tz.toMidnightET(body.faab) : defaults.faab;
	config.tradeDeadline = body.tradeDeadline ? tz.to9pmET(body.tradeDeadline) : defaults.tradeDeadline;
	config.playoffs = body.playoffs ? tz.toMidnightET(body.playoffs) : defaults.playoffs;
	config.deadPeriod = body.deadPeriod ? tz.toMidnightET(body.deadPeriod) : defaults.deadPeriod;
	
	await config.save();
	
	// 6. Reset cut marks for new offseason (everyone starts fresh)
	await Contract.updateMany(
		{},
		{ $set: { markedForCut: false, markedForCutAt: null } }
	);
	
	response.redirect('/admin');
}
async function transferFranchiseForm(request, response) {
	var config = await LeagueConfig.findById('pso');
	var currentSeason = config ? config.season : new Date().getFullYear();
	
	// Get all franchises with their current regimes
	var franchises = await Franchise.find({}).lean();
	var regimes = await Regime.find({
		'tenures.endSeason': null
	}).populate('ownerIds').lean();
	
	var franchiseList = franchises.map(function(f) {
		var fIdStr = f._id.toString();
		var regime = getRegime(regimes, fIdStr, currentSeason);
		var ownerNames = regime && regime.ownerIds 
			? Regime.sortOwnerNames(regime.ownerIds)
			: [];
		return {
			id: fIdStr,
			displayName: regime ? regime.displayName : 'Unknown',
			ownerList: ownerNames,
			rosterId: f.rosterId
		};
	}).sort(function(a, b) {
		return a.displayName.localeCompare(b.displayName);
	});
	
	// Get all people for autocomplete
	var people = await Person.find({}).sort({ name: 1 }).lean();
	
	response.render('transfer-franchise', {
		franchises: franchiseList,
		people: people,
		currentSeason: currentSeason,
		activePage: 'admin'
	});
}
async function transferFranchise(request, response) {
	var body = request.body;
	var franchiseId = body.franchiseId;
	var newDisplayName = (body.newDisplayName || '').trim();
	var effectiveSeason = parseInt(body.effectiveSeason, 10);

	// Normalize ownerNames to an array
	var rawOwnerNames = body.ownerNames || [];
	if (typeof rawOwnerNames === 'string') {
		rawOwnerNames = [rawOwnerNames];
	}
	var ownerNames = rawOwnerNames
		.map(function(n) { return (n || '').trim(); })
		.filter(function(n) { return n.length > 0; });
	
	// Validation
	if (!franchiseId) {
		return response.status(400).json({ error: 'Franchise is required' });
	}
	if (ownerNames.length === 0) {
		return response.status(400).json({ error: 'At least one owner is required' });
	}
	if (!newDisplayName) {
		return response.status(400).json({ error: 'New display name is required' });
	}
	if (isNaN(effectiveSeason)) {
		return response.status(400).json({ error: 'Effective season is required' });
	}
	
	// Find or create Person records for each owner
	var ownerIds = [];
	for (var i = 0; i < ownerNames.length; i++) {
		var name = ownerNames[i];
		var person = await Person.findOne({ name: name });
		if (!person) {
			var username = Person.generateUsername(name);
			person = await Person.create({ name: name, username: username });
		}
		ownerIds.push(person._id);
	}
	
	// End the current tenure for this franchise
	var currentRegime = await Regime.findOne({
		'tenures': {
			$elemMatch: {
				franchiseId: franchiseId,
				endSeason: null
			}
		}
	});
	
	if (currentRegime) {
		currentRegime.tenures.forEach(function(t) {
			if (t.franchiseId.toString() === franchiseId && t.endSeason === null) {
				t.endSeason = effectiveSeason - 1;
			}
		});
		await currentRegime.save();
	}
	
	// Find or create the new regime (by displayName)
	var newRegime = await Regime.findOne({ displayName: newDisplayName });
	
	if (newRegime) {
		newRegime.tenures.push({
			franchiseId: franchiseId,
			startSeason: effectiveSeason,
			endSeason: null
		});
		ownerIds.forEach(function(ownerId) {
			if (!newRegime.ownerIds.some(function(id) { return id.equals(ownerId); })) {
				newRegime.ownerIds.push(ownerId);
			}
		});
		await newRegime.save();
	} else {
		await Regime.create({
			displayName: newDisplayName,
			ownerIds: ownerIds,
			tenures: [{
				franchiseId: franchiseId,
				startSeason: effectiveSeason,
				endSeason: null
			}]
		});
	}
	
	response.redirect('/admin');
}
module.exports = {
	configPage: configPage,
	schedulePage: schedulePage,
	updateConfig: updateConfig,
	advanceSeasonForm: advanceSeasonForm,
	advanceSeason: advanceSeason,
	transferFranchiseForm: transferFranchiseForm,
	transferFranchise: transferFranchise,
};
