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
async function timeline(request, response) {
	try {
		var config = await LeagueConfig.findById('pso');
		var currentSeason = config ? config.season : new Date().getFullYear();
		
		var timelineData = await getTimelineData(currentSeason);
		
		response.render('timeline', {
			timeline: timelineData,
			currentSeason: currentSeason,
			activePage: 'timeline'
		});
	} catch (err) {
		console.error('Timeline error:', err);
		response.status(500).send('Error loading timeline');
	}
}
module.exports = {
	timeline: timeline,
};
