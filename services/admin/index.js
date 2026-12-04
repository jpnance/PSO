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
var configRoutes = require('./config');
var rosterRoutes = require('./rosters');
var contractRoutes = require('./contracts');
var transactionRoutes = require('./transactions');
var sleeperRoutes = require('./sleeper');

module.exports = Object.assign({}, shared, configRoutes, rosterRoutes, contractRoutes, transactionRoutes, sleeperRoutes);
