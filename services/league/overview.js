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
async function overview(request, response) {
	try {
		var config = await LeagueConfig.findById('pso');
		var currentSeason = config ? config.season : new Date().getFullYear();
		var phase = config ? config.getPhase() : 'unknown';
		
		// Get standings for current season
		// During regular season, show current standings even if 0-0
		// Only fall back to previous season in offseason when no current season games exist
		var standingsData = await standingsHelper.getStandingsForSeason(currentSeason);
		var isRegularSeason = phase === 'regular-season' || phase === 'post-deadline' || phase === 'playoff-fa';
		
		if (!isRegularSeason && (!standingsData || standingsData.gamesPlayed === 0)) {
			standingsData = await standingsHelper.getStandingsForSeason(currentSeason - 1);
			if (standingsData) {
				standingsData.isPreviousSeason = true;
			}
		}
		
		// Get calendar data
		var phaseName = getPhaseName(phase);
		var upcomingEvents = config ? getUpcomingEvents(config) : [];
		
		// Get schedule widget data
		var cutDay = config ? config.cutDay : null;
		var scheduleData = await scheduleHelper.getScheduleWidget(currentSeason, phase, cutDay);
		
		// Get recent activity and budget overview
		var recentActivity = await getRecentActivity(currentSeason);
		var budgetOverview = await getBudgetOverview(currentSeason);
		
		// Find current user's franchise name (if logged in)
		var userFranchiseName = null;
		if (request.user) {
			var userRegime = await Regime.findOne({
				ownerIds: request.user._id,
				'tenures.endSeason': null
			});
			if (userRegime) {
				userFranchiseName = userRegime.displayName;
			}
		}
		
		var hasSchedule = scheduleData && scheduleData.sections && scheduleData.sections.length > 0;
		var hasStandings = standingsData && standingsData.standings && standingsData.standings.length > 0;
		
		response.render('league', { 
			currentSeason: currentSeason,
			standings: standingsData,
			schedule: scheduleData,
			recentActivity: recentActivity,
			budgetOverview: budgetOverview,
			userFranchiseName: userFranchiseName,
			phase: phase,
			phaseName: phaseName,
			upcomingEvents: upcomingEvents,
			activePage: 'league',
			hasSchedule: hasSchedule,
			hasStandings: hasStandings,
			sortGamesForUser: sortGamesForUser
		});
	} catch (err) {
		console.error(err);
		response.status(500).send('Error loading league data');
	}
}
function sortGamesForUser(games, userName) {
	if (!userName || !games) return games;
	if (games.some(function(g) { return g.type === 'championship' || g.type === 'thirdPlace'; })) {
		return games;
	}
	return games.slice().sort(function(a, b) {
		var aHasUser = a.away.name === userName || a.home.name === userName;
		var bHasUser = b.away.name === userName || b.home.name === userName;
		if (aHasUser && !bHasUser) return -1;
		if (!aHasUser && bHasUser) return 1;
		return 0;
	});
}
module.exports = {
	overview: overview,
	sortGamesForUser: sortGamesForUser,
};
