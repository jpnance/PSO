const dotenv = require('dotenv').config({ path: '/app/.env' });
const PSO = require('../../config/pso');

const mongoose = require('mongoose');
mongoose.connect(process.env.MONGODB_URI);

const Game = require('../models/Game');

const regimeSwitchBranches = Object.entries(PSO.regimes).map(([from, to]) => ({
	case: { $eq: ['$loser.name', from] },
	then: to
}));

Game.aggregate([
	{
		$match: {
			type: 'regular',
			'away.score': { $exists: true },
			'home.score': { $exists: true }
		}
	},
	{
		$addFields: {
			regimeKey: {
				$switch: {
					branches: regimeSwitchBranches,
					default: '$loser.name'
				}
			}
		}
	},
	{
		$group: {
			_id: '$regimeKey',
			value: { $sum: 1 }
		}
	},
	{
		$out: 'regularSeasonLosses'
	}
]).then(() => {
	mongoose.disconnect();
	process.exit();
}).catch(err => {
	console.error(err);
	mongoose.disconnect();
	process.exit(1);
});
