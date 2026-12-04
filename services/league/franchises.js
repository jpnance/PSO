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
var shared = require('./shared');
var formatShortDate = shared.formatShortDate;
var isPast = shared.isPast;
var formatRelativeDate = shared.formatRelativeDate;
var getUpcomingEvents = shared.getUpcomingEvents;
var getPhaseName = shared.getPhaseName;
var getBudgetsForFranchise = shared.getBudgetsForFranchise;
var getLeagueOverview = shared.getLeagueOverview;
var getFranchise = shared.getFranchise;
var getRecentActivity = shared.getRecentActivity;
var getBudgetOverview = shared.getBudgetOverview;
var getFranchiseSeasonHistory = shared.getFranchiseSeasonHistory;
var buildFlexibleNamePattern = shared.buildFlexibleNamePattern;
var formatPickRound = shared.formatPickRound;
var buildTradeSummary = shared.buildTradeSummary;
var formatTradeResult = shared.formatTradeResult;
var collectPlayerIdsFromTrades = shared.collectPlayerIdsFromTrades;
var buildTradeSummaries = shared.buildTradeSummaries;
var findTradesForPlayers = shared.findTradesForPlayers;
var getPlayerYearRanges = shared.getPlayerYearRanges;
var getTimelineData = shared.getTimelineData;
var getFranchiseScheduleData = shared.getFranchiseScheduleData;
var getFranchiseSeasons = shared.getFranchiseSeasons;
var adjustBudgetsForPendingContracts = shared.adjustBudgetsForPendingContracts;
async function franchisesList(request, response) {
	try {
		var config = await LeagueConfig.findById('pso');
		var currentSeason = config ? config.season : new Date().getFullYear();
		var phase = config ? config.getPhase() : 'unknown';
		
		var franchises = await getLeagueOverview(currentSeason);
		
		// Get standings for record display
		var standingsData = await standingsHelper.getStandingsForSeason(currentSeason);
		if (!standingsData || standingsData.gamesPlayed === 0) {
			standingsData = await standingsHelper.getStandingsForSeason(currentSeason - 1);
			if (standingsData) {
				standingsData.isPreviousSeason = true;
			}
		}
		
		// Attach standings info to each franchise
		if (standingsData && standingsData.standings) {
			var standingsById = {};
			standingsData.standings.forEach(function(team) {
				standingsById[team.franchiseId] = team;
			});
			
			franchises.forEach(function(f) {
				var standing = standingsById[f.rosterId];
				if (standing) {
					f.record = {
						wins: standing.wins,
						losses: standing.losses,
						ties: standing.ties,
						rank: standing.rank
					};
				}
			});
		}
		
		response.render('franchises', {
			franchises: franchises,
			currentSeason: currentSeason,
			phase: phase,
			standings: standingsData,
			rosterLimit: LeagueConfig.ROSTER_LIMIT,
			activePage: 'franchises'
		});
	} catch (err) {
		console.error('Franchises list error:', err);
		response.status(500).send('Error loading franchises');
	}
}
async function franchiseDetail(request, response) {
	try {
		var config = await LeagueConfig.findById('pso');
		var currentSeason = config ? config.season : new Date().getFullYear();
		var phase = config ? config.getPhase() : 'unknown';
		
		var rosterId = parseInt(request.params.id, 10);
		if (isNaN(rosterId)) {
			return response.status(404).send('Franchise not found');
		}
		
		var franchiseDoc = await Franchise.findOne({ rosterId: rosterId }).lean();
		if (!franchiseDoc) {
			return response.status(404).send('Franchise not found');
		}
		
		var data = await getFranchise(franchiseDoc._id, currentSeason);
		if (!data) {
			return response.status(404).send('Franchise not found');
		}
		
		// Check if current user is an owner of this franchise
		var isOwner = false;
		if (request.user && data.ownerIds) {
			isOwner = data.ownerIds.some(function(ownerId) {
				return ownerId.toString() === request.user._id.toString();
			});
		}
		
		// Determine if cuts are allowed for this franchise
		var canCut = false;
		if (config && config.areCutsEnabled()) {
			if (phase === 'playoff-fa') {
				// During playoff-fa, only playoff teams can cut
				var isPlayoffTeam = await Game.exists({
					season: currentSeason,
					type: 'semifinal',
					$or: [
						{ 'away.franchiseId': franchiseDoc.rosterId },
						{ 'home.franchiseId': franchiseDoc.rosterId }
					]
				});
				canCut = !!isPlayoffTeam;
			} else {
				canCut = true;
			}
		}
		
		// Get season-by-season results from Season model
		var seasonHistory = await getFranchiseSeasonHistory(franchiseDoc.rosterId);
		
		// Get current season schedule for the schedule widget
		var scheduleData = await getFranchiseScheduleData(rosterId, currentSeason);
		
		// Get current standings for opponent records in schedule widget
		var currentSeasonDoc = await Season.findById(currentSeason).lean();
		var standingsMap = {};
		if (currentSeasonDoc && currentSeasonDoc.standings) {
			currentSeasonDoc.standings.forEach(function(s) {
				standingsMap[s.franchiseId] = {
					wins: s.wins,
					losses: s.losses,
					allPlay: s.allPlay
				};
			});
		}
		
		// Can mark for cut during early-offseason only
		var canMarkForCut = isOwner && phase === 'early-offseason';
		
		// Contract setting: allowed for owner during pre-season, before contracts deadline
		var contractsDeadlinePassed = config && config.contractsDue && new Date() >= config.contractsDue;
		var canSetContracts = isOwner && phase === 'pre-season' && !contractsDeadlinePassed;
		var pendingContractCount = 0;
		
		// Show contract picks (read-only) even after deadline, as long as they exist
		var hasPendingContracts = isOwner && data.roster.some(function(p) {
			return isPending(p) && p.pendingEndYear;
		});
		var showContracts = canSetContracts || hasPendingContracts;
		
		if (showContracts) {
			pendingContractCount = data.roster.filter(function(p) {
				return isPending(p) && p.pendingEndYear;
			}).length;
		}
		
		// Adjust budget for owner to reflect pending contract choices
		var budgets = data.budgets;
		if (isOwner) {
			var result = adjustBudgetsForPendingContracts(budgets, data.roster, currentSeason);
			budgets = result.budgets;
			pendingContractCount = result.pendingCount;
		}
		
		// Hide pendingEndYear from non-owners
		if (!isOwner) {
			data.roster.forEach(function(p) { p.pendingEndYear = null; });
		}
		
		var franchiseView = buildFranchiseViewModel(data, seasonHistory, phase, isOwner, currentSeason);
		
		response.render('franchise', { 
			franchise: data, 
			currentSeason: currentSeason, 
			phase: phase,
			rosterLimit: LeagueConfig.ROSTER_LIMIT,
			activePage: 'franchise',
			currentRosterId: data.rosterId,
			isOwner: isOwner,
			canCut: canCut,
			canMarkForCut: canMarkForCut,
			canSetContracts: canSetContracts,
			showContracts: showContracts,
			pendingContractCount: pendingContractCount,
			budgets: budgets,
			contractsDue: config ? config.contractsDue : null,
			seasonHistory: seasonHistory,
			scheduleData: scheduleData,
			standingsMap: standingsMap,
			regimeHistory: franchiseView.regimeHistory,
			franchiseChampionships: franchiseView.franchiseChampionships,
			franchiseTotalWins: franchiseView.franchiseTotalWins,
			franchiseTotalLosses: franchiseView.franchiseTotalLosses,
			franchisePlayoffAppearances: franchiseView.franchisePlayoffAppearances,
			isCurrentChampion: franchiseView.isCurrentChampion,
			currentRegime: franchiseView.currentRegime,
			championsWithRegimes: franchiseView.championsWithRegimes,
			rosterByPosition: franchiseView.rosterByPosition,
			positionKeys: franchiseView.positionKeys,
			showRfa: franchiseView.showRfa,
			picksBySeason: franchiseView.picksBySeason,
			pickSeasons: franchiseView.pickSeasons
		});
	} catch (err) {
		console.error(err);
		response.status(500).send('Error loading franchise data');
	}
}
async function franchiseSchedule(request, response) {
	try {
		var config = await LeagueConfig.findById('pso');
		var currentSeason = config ? config.season : new Date().getFullYear();
		
		var rosterId = parseInt(request.params.id, 10);
		if (isNaN(rosterId)) {
			return response.status(404).send('Franchise not found');
		}
		
		var franchiseDoc = await Franchise.findOne({ rosterId: rosterId }).lean();
		if (!franchiseDoc) {
			return response.status(404).send('Franchise not found');
		}
		
		// Get available seasons for this franchise
		var availableSeasons = await getFranchiseSeasons(rosterId);
		if (availableSeasons.length === 0) {
			return response.render('franchise-schedule', {
				franchise: { rosterId: rosterId },
				regimeName: 'Unknown',
				season: currentSeason,
				scheduleData: null,
				seasonSummary: null,
				availableSeasons: [],
				activePage: 'franchise'
			});
		}
		
		// Parse requested season, default to most recent with games
		var requestedSeason = parseInt(request.params.season, 10);
		var season = requestedSeason && availableSeasons.includes(requestedSeason) 
			? requestedSeason 
			: availableSeasons[0];
		
		// Get the regime name for this franchise in this season
		var regimes = await Regime.find({ 'tenures.franchiseId': franchiseDoc._id }).lean();
		var regimeName = 'Unknown';
		regimes.forEach(function(r) {
			r.tenures.forEach(function(t) {
				if (t.franchiseId.toString() === franchiseDoc._id.toString() &&
					t.startSeason <= season &&
					(t.endSeason === null || t.endSeason >= season)) {
					regimeName = r.displayName;
				}
			});
		});
		
		// Get schedule data
		var scheduleData = await getFranchiseScheduleData(rosterId, season);
		
		// Get season summary from Season model
		var seasonDoc = await Season.findById(season).lean();
		var seasonSummary = null;
		if (seasonDoc && seasonDoc.standings) {
			var standing = seasonDoc.standings.find(function(s) {
				return s.franchiseId === rosterId;
			});
			if (standing) {
				seasonSummary = {
					wins: standing.wins,
					losses: standing.losses,
					rank: standing.rank,
					pointsFor: standing.pointsFor,
					pointsAgainst: standing.pointsAgainst,
					playoffSeed: standing.playoffSeed,
					playoffFinish: standing.playoffFinish
				};
			}
		}
		
		// Calculate average and standard deviation from regular season games
		var scoredGames = scheduleData.regularGames.filter(function(g) { return g.hasScore; });
		if (scoredGames.length > 0) {
			var scores = scoredGames.map(function(g) { return g.score; });
			var sum = scores.reduce(function(a, b) { return a + b; }, 0);
			var avg = sum / scores.length;
			
			var variance = scores.reduce(function(acc, s) {
				return acc + Math.pow(s - avg, 2);
			}, 0) / scores.length;
			var stdDev = Math.sqrt(variance);
			
			if (!seasonSummary) {
				seasonSummary = {};
			}
			seasonSummary.averageScore = avg;
			seasonSummary.stdDev = stdDev;
		}
		
		response.render('franchise-schedule', {
			franchise: { rosterId: rosterId },
			regimeName: regimeName,
			season: season,
			scheduleData: scheduleData,
			seasonSummary: seasonSummary,
			availableSeasons: availableSeasons,
			activePage: 'franchise'
		});
	} catch (err) {
		console.error('Franchise schedule error:', err);
		response.status(500).send('Error loading franchise schedule');
	}
}
async function cutPlayer(request, response) {
	var rosterId = parseInt(request.params.id, 10);
	var playerId = request.body.playerId;
	var playerName = request.body.playerName || 'Player';
	
	function redirectWithError(msg) {
		// For now, just redirect back - could add flash messages later
		return response.redirect('/franchises/' + rosterId);
	}
	
	try {
		if (!playerId) {
			return redirectWithError('Missing player ID');
		}
		
		// Get franchise
		var franchiseDoc = await Franchise.findOne({ rosterId: rosterId }).lean();
		if (!franchiseDoc) {
			return redirectWithError('Franchise not found');
		}
		
		// Check config - are drops enabled?
		var config = await LeagueConfig.findById('pso');
		var currentSeason = config ? config.season : new Date().getFullYear();
		
		// Check if cuts are allowed in the current phase
		if (config) {
			var phase = config.getPhase();
			
			if (!config.areCutsEnabled()) {
				return redirectWithError('Cuts are not allowed during the ' + phase.replace(/-/g, ' ') + ' phase');
			}
			
			// During playoff-fa, only playoff teams can cut players
			if (phase === 'playoff-fa') {
				var isPlayoffTeam = await Game.exists({
					season: currentSeason,
					type: 'semifinal',
					$or: [
						{ 'away.franchiseId': franchiseDoc.rosterId },
						{ 'home.franchiseId': franchiseDoc.rosterId }
					]
				});
				
				if (!isPlayoffTeam) {
					return redirectWithError('Only playoff teams can cut players during the playoffs');
				}
			}
		}
		
		// Check ownership
		var regime = await Regime.findOne({
			ownerIds: request.user._id,
			'tenures': {
				$elemMatch: {
					franchiseId: franchiseDoc._id,
					endSeason: null
				}
			}
		});
		
		if (!regime) {
			return redirectWithError('You do not own this franchise');
		}
		
		// Verify player is on this franchise's roster
		var contract = await Contract.findOne({
			franchiseId: franchiseDoc._id,
			playerId: playerId,
			salary: { $ne: null }
		});
		
		if (!contract) {
			return redirectWithError('Player is not on this roster');
		}
		
		// Process the cut
		var result = await transactionService.processCut({
			franchiseId: franchiseDoc._id,
			playerId: playerId,
			source: 'manual',
			notes: 'Cut by owner via web'
		});
		
		// Redirect back to franchise page
		response.redirect('/franchises/' + rosterId);
	} catch (err) {
		console.error('Cut player error:', err);
		response.redirect('/franchises/' + rosterId);
	}
}
async function markForCut(request, response) {
	var rosterId = parseInt(request.params.id, 10);
	var playerId = request.body.playerId;
	
	try {
		if (!playerId) {
			return response.status(400).json({ error: 'Missing player ID' });
		}
		
		// Get franchise
		var franchiseDoc = await Franchise.findOne({ rosterId: rosterId }).lean();
		if (!franchiseDoc) {
			return response.status(404).json({ error: 'Franchise not found' });
		}
		
		// Check config - only allowed during early-offseason
		var config = await LeagueConfig.findById('pso');
		if (config) {
			var phase = config.getPhase();
			if (phase !== 'early-offseason') {
				return response.status(400).json({ error: 'Cut marking is only allowed during the offseason (before cut day)' });
			}
		}
		
		// Check ownership
		var regime = await Regime.findOne({
			ownerIds: request.user._id,
			'tenures': {
				$elemMatch: {
					franchiseId: franchiseDoc._id,
					endSeason: null
				}
			}
		});
		
		if (!regime) {
			return response.status(403).json({ error: 'You do not own this franchise' });
		}
		
		// Find the contract (must be a real contract, not RFA rights)
		var contract = await Contract.findOne({
			franchiseId: franchiseDoc._id,
			playerId: playerId,
			salary: { $ne: null }
		});
		
		if (!contract) {
			return response.status(404).json({ error: 'Player is not on this roster' });
		}
		
		// Toggle the mark
		var newMarked = !contract.markedForCut;
		contract.markedForCut = newMarked;
		contract.markedForCutAt = newMarked ? new Date() : null;
		await contract.save();
		
		// Compute recoverable for display
		var currentSeason = config ? config.season : new Date().getFullYear();
		var recoverable = transactionService.computeRecoverableForContract(
			contract.salary,
			contract.startYear,
			contract.endYear,
			currentSeason
		);
		
		response.json({
			playerId: playerId,
			markedForCut: newMarked,
			recoverable: recoverable
		});
	} catch (err) {
		console.error('Mark for cut error:', err);
		response.status(500).json({ error: 'Server error' });
	}
}
async function setContract(request, response) {
	var rosterId = parseInt(request.params.id, 10);
	var playerId = request.body.playerId;
	var years = request.body.years;
	
	try {
		if (!playerId) {
			return response.status(400).json({ error: 'Missing player ID' });
		}
		
		if (years !== null && years !== 0 && ![1, 2, 3].includes(years)) {
			return response.status(400).json({ error: 'Contract must be 1, 2, or 3 years (or null to clear)' });
		}
		
		var franchiseDoc = await Franchise.findOne({ rosterId: rosterId }).lean();
		if (!franchiseDoc) {
			return response.status(404).json({ error: 'Franchise not found' });
		}
		
		var config = await LeagueConfig.findById('pso');
		if (config) {
			var phase = config.getPhase();
			if (phase !== 'pre-season') {
				return response.status(400).json({ error: 'Contract setting is only allowed during the pre-season' });
			}
			if (config.contractsDue && new Date() >= config.contractsDue) {
				return response.status(400).json({ error: 'The contract deadline has passed' });
			}
		}
		
		var regime = await Regime.findOne({
			ownerIds: request.user._id,
			'tenures': {
				$elemMatch: {
					franchiseId: franchiseDoc._id,
					endSeason: null
				}
			}
		});
		
		if (!regime) {
			return response.status(403).json({ error: 'You do not own this franchise' });
		}
		
		var contract = await Contract.findOne({
			franchiseId: franchiseDoc._id,
			playerId: playerId,
			salary: { $ne: null }
		});
		
		if (!contract) {
			return response.status(404).json({ error: 'Player is not on this roster' });
		}
		
		if (isSigned(contract)) {
			return response.status(400).json({ error: 'Player already has a signed contract' });
		}
		
		var currentSeason = config ? config.season : new Date().getFullYear();
		var pendingEndYear = (years && years > 0) ? currentSeason + years - 1 : null;
		
		contract.pendingEndYear = pendingEndYear;
		await contract.save();
		
		response.json({
			playerId: playerId,
			pendingEndYear: pendingEndYear
		});
	} catch (err) {
		console.error('Set contract error:', err);
		response.status(500).json({ error: 'Server error' });
	}
}
async function budgetPartial(request, response) {
	var rosterId = parseInt(request.params.id, 10);

	try {
		var franchiseDoc = await Franchise.findOne({ rosterId: rosterId }).lean();
		if (!franchiseDoc) {
			return response.status(404).send('Franchise not found');
		}

		var config = await LeagueConfig.findById('pso');
		var currentSeason = config ? config.season : new Date().getFullYear();

		var data = await getFranchise(franchiseDoc._id, currentSeason);
		if (!data) {
			return response.status(404).send('Franchise not found');
		}

		var budgets = data.budgets;
		var pendingContractCount = 0;

		if (request.user && data.ownerIds) {
			var isOwner = data.ownerIds.some(function(ownerId) {
				return ownerId.toString() === request.user._id.toString();
			});
			if (isOwner) {
				var result = adjustBudgetsForPendingContracts(budgets, data.roster, currentSeason);
				budgets = result.budgets;
				pendingContractCount = result.pendingCount;
			}
		}

		response.render('partials/franchise-budget', {
			b: budgets,
			currentSeason: currentSeason,
			pendingContractCount: pendingContractCount,
			layout: false
		});
	} catch (err) {
		console.error('Budget partial error:', err);
		response.status(500).send('Error loading budget');
	}
}
function buildFranchiseViewModel(franchise, seasonHistory, phase, isOwner, currentSeason) {
	var regimeHistory = [];
	if (franchise.regimes && seasonHistory) {
		franchise.regimes.forEach(function(r) {
			var regimeSeasons = seasonHistory.filter(function(s) {
				return s.season >= r.startSeason && (r.endSeason === null || s.season <= r.endSeason);
			});
			var regimeChamps = regimeSeasons.filter(function(s) { return s.isChampion; });
			var regimePlayoffApps = regimeSeasons.filter(function(s) { return s.madePlayoffs; }).length;
			var regimeWins = regimeSeasons.reduce(function(sum, s) { return sum + s.wins; }, 0);
			var regimeLosses = regimeSeasons.reduce(function(sum, s) { return sum + s.losses; }, 0);
			regimeHistory.push({
				displayName: r.displayName,
				owners: r.sortedOwnerNames,
				startSeason: r.startSeason,
				endSeason: r.endSeason,
				seasons: regimeSeasons,
				championships: regimeChamps,
				playoffAppearances: regimePlayoffApps,
				wins: regimeWins,
				losses: regimeLosses,
				isCurrent: r.endSeason === null
			});
		});
	}

	var franchiseChampionships = [];
	var franchiseTotalWins = 0;
	var franchiseTotalLosses = 0;
	var franchisePlayoffAppearances = 0;
	if (regimeHistory) {
		regimeHistory.forEach(function(r) {
			r.championships.forEach(function(c) { franchiseChampionships.push(c); });
			franchiseTotalWins += r.wins;
			franchiseTotalLosses += r.losses;
			franchisePlayoffAppearances += r.playoffAppearances || 0;
		});
	}

	var mostRecentSeason = seasonHistory && seasonHistory.length > 0 ? seasonHistory[0] : null;
	var isCurrentChampion = mostRecentSeason && mostRecentSeason.isChampion;
	var currentRegime = regimeHistory ? regimeHistory.find(function(r) { return r.isCurrent; }) : null;

	var championsWithRegimes = [];
	if (regimeHistory) {
		regimeHistory.forEach(function(r) {
			r.championships.forEach(function(c) {
				championsWithRegimes.push({ season: c.season, regime: r.displayName });
			});
		});
		championsWithRegimes.sort(function(a, b) { return a.season - b.season; });
	}

	var rosterByPosition = {};
	var positionKeys = [];
	var rosterOrder = ['QB', 'RB', 'WR', 'TE', 'DL', 'LB', 'DB', 'K'];
	var offseasonPhases = ['dead-period', 'early-offseason', 'pre-season'];
	var showRfa = offseasonPhases.indexOf(phase) !== -1 && franchise.rfaRights && franchise.rfaRights.length > 0;
	franchise.roster.forEach(function(player) {
		var positions = player.positions && player.positions.length ? player.positions : ['Unknown'];
		player.expiring = (Number(player.endYear) === Number(currentSeason)) ? 'true' : 'false';
		if (!isOwner) player.markedForCut = false;
		player.playerId = player._id;
		player.salary = formatMoney(player.salary);
		player.contract = formatContractYears(player.startYear, player.endYear);
		positions.forEach(function(pos) {
			if (!rosterByPosition[pos]) {
				rosterByPosition[pos] = [];
				positionKeys.push(pos);
			}
			rosterByPosition[pos].push(player);
		});
	});
	positionKeys.sort(function(a, b) {
		var idxA = rosterOrder.indexOf(a);
		var idxB = rosterOrder.indexOf(b);
		if (idxA === -1) idxA = 99;
		if (idxB === -1) idxB = 99;
		return idxA - idxB;
	});
	positionKeys.forEach(function(key) {
		rosterByPosition[key].sort(function(a, b) {
			return a.name.localeCompare(b.name);
		});
	});
	if (showRfa) {
		rosterByPosition.RFA = franchise.rfaRights.slice().sort(function(a, b) {
			var posA = a.positions && a.positions[0] ? rosterOrder.indexOf(a.positions[0]) : 99;
			var posB = b.positions && b.positions[0] ? rosterOrder.indexOf(b.positions[0]) : 99;
			if (posA === -1) posA = 99;
			if (posB === -1) posB = 99;
			if (posA !== posB) return posA - posB;
			return a.name.localeCompare(b.name);
		});
		positionKeys.push('RFA');
	}

	var availablePicks = franchise.picks.filter(function(p) { return p.status === 'available'; });
	var picksBySeason = {};
	availablePicks.forEach(function(p) {
		if (!picksBySeason[p.season]) picksBySeason[p.season] = [];
		picksBySeason[p.season].push(p);
	});
	var pickSeasons = [currentSeason, currentSeason + 1, currentSeason + 2].filter(function(s) {
		return picksBySeason[s];
	});

	return {
		regimeHistory: regimeHistory,
		franchiseChampionships: franchiseChampionships,
		franchiseTotalWins: franchiseTotalWins,
		franchiseTotalLosses: franchiseTotalLosses,
		franchisePlayoffAppearances: franchisePlayoffAppearances,
		isCurrentChampion: isCurrentChampion,
		currentRegime: currentRegime,
		championsWithRegimes: championsWithRegimes,
		rosterByPosition: rosterByPosition,
		positionKeys: positionKeys,
		showRfa: showRfa,
		picksBySeason: picksBySeason,
		pickSeasons: pickSeasons
	};
}
module.exports = {
	franchisesList: franchisesList,
	franchiseDetail: franchiseDetail,
	franchiseSchedule: franchiseSchedule,
	cutPlayer: cutPlayer,
	markForCut: markForCut,
	setContract: setContract,
	budgetPartial: budgetPartial,
	buildFranchiseViewModel: buildFranchiseViewModel,
};
