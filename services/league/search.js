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
async function search(request, response) {
	try {
		var query = (request.query.q || '').trim();
		
		// Require at least 2 characters
		if (query.length < 2) {
			return response.render('search-results', { players: [], trades: [] });
		}
		
		var config = await LeagueConfig.findById('pso');
		var currentSeason = config ? config.season : new Date().getFullYear();
		
		// Check for direct trade number patterns: "trade 456", "trade #456", "#456", or just "456"
		var tradeNumberMatch = query.match(/^(?:trade\s*)?#?(\d+)$/i);
		if (tradeNumberMatch) {
			var tradeNumber = parseInt(tradeNumberMatch[1], 10);
			var trade = await Transaction.findOne({ type: 'trade', tradeId: tradeNumber }).lean();
			
			if (trade) {
				var summaries = await buildTradeSummaries([trade]);
				return response.render('search-results', {
					players: [],
					trades: [formatTradeResult(trade, tradeNumber, summaries[0])]
				});
			}
			// If no trade found with that number, fall through to regular search
		}
		
		// Check if query is "trade" or "trades" - we'll show recent trades alongside any player results
		var isTradeKeyword = (query.toLowerCase() === 'trade' || query.toLowerCase() === 'trades');
		
		// Build flexible regex pattern to handle punctuation variations (A.J. vs AJ)
		var namePattern = buildFlexibleNamePattern(query);
		
		// Find all players matching the query
		// Sort by: searchRank ascending (lower = more relevant), nulls last, then name
		var players = await Player.aggregate([
			{ $match: { name: { $regex: namePattern, $options: 'i' } } },
			{ $addFields: { 
				searchRankSort: { $ifNull: ['$searchRank', 999999999] }
			}},
			{ $sort: { searchRankSort: 1, name: 1 } },
			{ $limit: 20 }
		]);
		
		if (players.length === 0) {
			// No player matches - but if it's a trade keyword, show recent trades
			if (isTradeKeyword) {
				var recentTrades = await Transaction.find({ type: 'trade' })
					.sort({ timestamp: -1 })
					.limit(5)
					.lean();
				
				var summaries = await buildTradeSummaries(recentTrades);
				var tradeResults = recentTrades.map(function(trade, i) {
					return formatTradeResult(trade, trade.tradeId, summaries[i]);
				});
				
				return response.render('search-results', { players: [], trades: tradeResults });
			}
			return response.render('search-results', { players: [], trades: [] });
		}
		
		var playerIds = players.map(function(p) { return p._id; });
		
		// Find all contracts for those players (both active contracts and RFA rights)
		// Active contracts have salary != null, RFA rights have salary = null
		var contracts = await Contract.find({
			playerId: { $in: playerIds }
		}).lean();
		
		// Build contract lookup by player ID
		var contractByPlayer = {};
		contracts.forEach(function(c) {
			contractByPlayer[c.playerId.toString()] = c;
		});
		
		// Get first/last PSO transaction years for year context display
		var yearsByPlayer = await getPlayerYearRanges(playerIds);
		
		var regimes = await Regime.find({}).lean();
		var regimeMap = buildRegimeMap(regimes, currentSeason);
		
		// Get all franchises to get rosterId
		var franchises = await Franchise.find({}).lean();
		var franchiseById = {};
		franchises.forEach(function(f) {
			franchiseById[f._id.toString()] = f;
		});
		
		// Build player results
		var { formatContractDisplay } = require('../../helpers/view');
		
		// Format year context for a player
		function formatYearContext(player, years, hasContract) {
			if (years) {
				// Player has PSO transaction history
				var isPresent = hasContract || (player.active && years.lastYear >= currentSeason - 1);
				if (isPresent) {
					return years.firstYear + '–present';
				} else {
					return years.firstYear + '–' + years.lastYear;
				}
			} else {
				// No PSO history - show NFL active status
				return player.active ? 'active' : 'inactive';
			}
		}
		
		var playerResults = players.map(function(player) {
			var contract = contractByPlayer[player._id.toString()];
			var years = yearsByPlayer[player._id.toString()];
			var yearContext = formatYearContext(player, years, !!contract);
			
			if (contract && !isRfaRights(contract)) {
				var franchise = franchiseById[contract.franchiseId.toString()];
				
			return {
				type: 'player',
				_id: player._id,
				name: player.name,
				slug: player.slugs ? player.slugs[0] : null,
				positions: player.positions || [],
				franchiseId: franchise ? franchise.rosterId : null,
				regimeName: regimeMap[contract.franchiseId.toString()] || 'Unknown',
				contractDisplay: formatContractDisplay(contract.salary, contract.startYear, contract.endYear),
				status: 'rostered',
				yearContext: yearContext
			};
			} else if (contract && isRfaRights(contract)) {
				var franchise = franchiseById[contract.franchiseId.toString()];
				
			return {
				type: 'player',
				_id: player._id,
				name: player.name,
				slug: player.slugs ? player.slugs[0] : null,
				positions: player.positions || [],
				franchiseId: franchise ? franchise.rosterId : null,
				regimeName: regimeMap[contract.franchiseId.toString()] || 'Unknown',
				contractDisplay: null,
				status: 'rfa',
				yearContext: yearContext
			};
			} else {
				// Player is an unrestricted free agent (no contract)
			return {
				type: 'player',
				_id: player._id,
				name: player.name,
				slug: player.slugs ? player.slugs[0] : null,
				positions: player.positions || [],
				franchiseId: null,
				regimeName: null,
				contractDisplay: null,
				status: 'ufa',
				yearContext: yearContext
			};
			}
		});
		
		// Sort: rostered first, then RFA, then UFA - preserve searchRank order within each group
		var statusOrder = { rostered: 0, rfa: 1, ufa: 2 };
		playerResults.sort(function(a, b) {
			return statusOrder[a.status] - statusOrder[b.status];
		});
		
		// Only show yearContext for UFAs with duplicate names (disambiguation needed)
		var ufaNameCounts = {};
		playerResults.forEach(function(r) {
			if (r.status === 'ufa') {
				ufaNameCounts[r.name] = (ufaNameCounts[r.name] || 0) + 1;
			}
		});
		playerResults.forEach(function(r) {
			if (r.status !== 'ufa' || ufaNameCounts[r.name] < 2) {
				delete r.yearContext;
			}
		});
		
		// Show 5 players, track extras
		var totalPlayers = playerResults.length;
		var displayedPlayers = playerResults.slice(0, 5);
		var extraPlayersCount = Math.max(0, totalPlayers - 5);
		
		// Find trades to display
		var displayedTrades = [];
		var extraTrades = [];
		
		if (isTradeKeyword) {
			// For "trade"/"trades" keyword, show recent trades (not player-specific)
			var recentTrades = await Transaction.find({ type: 'trade' })
				.sort({ timestamp: -1 })
				.limit(5)
				.lean();
			
			var summaries = await buildTradeSummaries(recentTrades);
			displayedTrades = recentTrades.map(function(trade, i) {
				return formatTradeResult(trade, trade.tradeId, summaries[i]);
			});
		} else {
			// Find trades involving the displayed players (fetch more to show extras as links)
			var topPlayers = players.slice(0, 5);
			var playerTradeResults = await findTradesForPlayers(topPlayers, 6);
			
			var allTradeResults = playerTradeResults.map(function(result) {
				return formatTradeResult(result.trade, result.trade.tradeId, result.summary);
			});
			
			// Show 3 trades, track extras as quick links
			displayedTrades = allTradeResults.slice(0, 3);
			extraTrades = allTradeResults.slice(3).map(function(t) {
				return { tradeNumber: t.tradeNumber, url: t.url };
			});
		}
		
		response.render('search-results', { 
			players: displayedPlayers,
			extraPlayersCount: extraPlayersCount,
			trades: displayedTrades,
			extraTrades: extraTrades
		});
	} catch (err) {
		console.error('Search error:', err);
		response.render('search-results', { players: [], trades: [] });
	}
}
module.exports = {
	search: search,
};
