// Seeds the snapshot database with fixtures that the real data lacks
// (proposals, RFA rights, pending contracts, cut marks) so those template
// branches get rendered. Only ever run against the snapshot database.
//
// Everything here is deterministic: fixed ObjectIds and slugs, data chosen
// by stable sorts, and timestamps relative to SNAPSHOT_NOW.

var mongoose = require('mongoose');
var config = require('./config');

var Regime = require('../../models/Regime');
var Person = require('../../models/Person');
var Contract = require('../../models/Contract');
var Player = require('../../models/Player');
var Pick = require('../../models/Pick');
var Proposal = require('../../models/Proposal');
var Transaction = require('../../models/Transaction');
var LeagueConfig = require('../../models/LeagueConfig');

var ObjectId = mongoose.Types.ObjectId;

var now = Date.parse(process.env.SNAPSHOT_NOW);

function minutesFromNow(minutes) {
	return new Date(now + minutes * 60 * 1000);
}

function fixtureId(n) {
	return new ObjectId('5eed' + String(n).padStart(20, '0'));
}

async function franchiseFor(displayName) {
	var regime = await Regime.findOne({ displayName: displayName }).lean();
	return regime.tenures.find(function(t) { return t.endSeason === null; }).franchiseId;
}

async function personFor(username) {
	return (await Person.findOne({ username: username }).lean())._id;
}

async function contractsFor(franchiseId) {
	return Contract.find({ franchiseId: franchiseId }).sort({ salary: -1, playerId: 1 }).lean();
}

async function picksFor(franchiseId) {
	return Pick.find({ currentFranchiseId: franchiseId, status: 'available' }).sort({ season: 1, round: 1, _id: 1 }).lean();
}

function players(ids) {
	return ids.map(function(id) { return { playerId: id }; });
}

function picks(ids) {
	return ids.map(function(id) { return { pickId: id }; });
}

async function main() {
	if (mongoose.connection.name !== config.snapshotDb) {
		throw new Error('Refusing to seed fixtures into ' + mongoose.connection.name);
	}

	var season = (await LeagueConfig.findById('pso').lean()).season;

	var patrick = await franchiseFor('Patrick');
	var luke = await franchiseFor('Luke');
	var justin = await franchiseFor('Justin');
	var keyon = await franchiseFor('Keyon');
	var schexes = await franchiseFor('Schexes');

	var patrickPerson = await personFor('patrick-nance');
	var lukePerson = await personFor('luke-zimmermann');
	var justinPerson = await personFor('justin-laurence');
	var keyonPerson = await personFor('keyon-somandar');

	var patrickContracts = await contractsFor(patrick);
	var lukeContracts = await contractsFor(luke);
	var justinContracts = await contractsFor(justin);
	var keyonContracts = await contractsFor(keyon);
	var schexesContracts = await contractsFor(schexes);

	// Contract states the real data doesn't currently have
	await Contract.updateOne({ _id: patrickContracts[2]._id }, { $set: { startYear: season, endYear: null, pendingEndYear: null } });
	await Contract.updateOne({ _id: patrickContracts[3]._id }, { $set: { startYear: season, endYear: null, pendingEndYear: season + 1 } });
	await Contract.updateOne({ _id: patrickContracts[4]._id }, { $set: { markedForCut: true, markedForCutAt: minutesFromNow(-24 * 60) } });
	await Contract.updateOne({ _id: schexesContracts[1]._id }, { $set: { startYear: season, endYear: null, pendingEndYear: season + 2 } });

	var contractedIds = (await Contract.find({}, { playerId: 1 }).lean()).map(function(c) { return c.playerId; });
	var uncontracted = await Player.find({ _id: { $nin: contractedIds }, 'slugs.0': { $exists: true } }).sort({ _id: 1 }).limit(4).lean();

	var rfaForLuke = uncontracted[0]._id;
	var rfaForLuke2 = uncontracted[1]._id;
	var rfaForPatrick = uncontracted[2]._id;
	var noContractPlayer = uncontracted[3]._id;

	await Contract.create([
		{ _id: fixtureId(101), playerId: rfaForLuke, franchiseId: luke, salary: null, startYear: null, endYear: null },
		{ _id: fixtureId(102), playerId: rfaForLuke2, franchiseId: luke, salary: null, startYear: null, endYear: null },
		{ _id: fixtureId(103), playerId: rfaForPatrick, franchiseId: patrick, salary: null, startYear: null, endYear: null }
	]);

	var patrickPicks = await picksFor(patrick);
	var lukePicks = await picksFor(luke);
	var justinPicks = await picksFor(justin);
	var keyonPicks = await picksFor(keyon);

	var lastTrade = await Transaction.findOne({ type: 'trade' }).sort({ tradeId: -1 }).lean();

	function proposal(n, slug, fields) {
		return Object.assign({
			_id: fixtureId(n),
			publicId: slug,
			createdAt: minutesFromNow(-2 * 24 * 60),
			expiresAt: minutesFromNow(5 * 24 * 60)
		}, fields);
	}

	var accepted = { accepted: true, acceptedAt: minutesFromNow(-60) };

	await Proposal.create([
		proposal(1, 'fixture-hypothetical', {
			status: 'hypothetical',
			createdByFranchiseId: patrick,
			createdByPersonId: patrickPerson,
			parties: [
				{ franchiseId: patrick, receives: { players: players([lukeContracts[0].playerId, lukeContracts[5].playerId]), picks: picks([lukePicks[0]._id]), cash: [] } },
				{ franchiseId: luke, receives: { players: players([patrickContracts[0].playerId]), picks: [], cash: [{ amount: 25, season: season + 1, fromFranchiseId: patrick }] } }
			]
		}),
		proposal(2, 'fixture-pending-rfa', {
			status: 'pending',
			createdByFranchiseId: luke,
			createdByPersonId: lukePerson,
			parties: [
				{ franchiseId: luke, receives: { players: players([patrickContracts[1].playerId]), picks: [], cash: [] } },
				{ franchiseId: patrick, receives: { players: players([rfaForLuke, lukeContracts[1].playerId]), picks: [], cash: [] } }
			]
		}),
		proposal(3, 'fixture-pending-window', {
			status: 'pending',
			createdByFranchiseId: patrick,
			createdByPersonId: patrickPerson,
			acceptanceWindowStart: minutesFromNow(-3),
			parties: [
				{ franchiseId: patrick, receives: { players: players([justinContracts[0].playerId]), picks: [], cash: [] }, accepted: true, acceptedAt: minutesFromNow(-3), acceptedBy: patrickPerson, facilitatingDrops: players([patrickContracts[patrickContracts.length - 1].playerId]) },
				{ franchiseId: justin, receives: { players: [], picks: picks([patrickPicks[0]._id, patrickPicks[1]._id]), cash: [{ amount: 40, season: season, fromFranchiseId: patrick }] } }
			]
		}),
		proposal(4, 'fixture-accepted', {
			status: 'accepted',
			createdByFranchiseId: justin,
			createdByPersonId: justinPerson,
			acceptanceWindowStart: minutesFromNow(-90),
			parties: [
				{ franchiseId: justin, receives: { players: players([patrickContracts[5].playerId]), picks: picks([patrickPicks[2]._id]), cash: [{ amount: 10, season: season + 1, fromFranchiseId: patrick }] }, accepted: true, acceptedAt: minutesFromNow(-90), acceptedBy: justinPerson },
				{ franchiseId: patrick, receives: { players: players([justinContracts[1].playerId]), picks: picks([justinPicks[0]._id]), cash: [] }, accepted: true, acceptedAt: minutesFromNow(-85), acceptedBy: patrickPerson, facilitatingDrops: players([patrickContracts[patrickContracts.length - 2].playerId]) }
			]
		}),
		proposal(5, 'fixture-accepted-three-way', {
			status: 'accepted',
			createdByFranchiseId: keyon,
			createdByPersonId: keyonPerson,
			acceptanceWindowStart: minutesFromNow(-200),
			parties: [
				Object.assign({ franchiseId: keyon, receives: { players: players([lukeContracts[2].playerId]), picks: [], cash: [] }, acceptedBy: keyonPerson }, accepted),
				Object.assign({ franchiseId: luke, receives: { players: players([justinContracts[2].playerId, rfaForLuke2]), picks: [], cash: [{ amount: 5, season: season, fromFranchiseId: keyon }] }, acceptedBy: lukePerson }, accepted),
				Object.assign({ franchiseId: justin, receives: { players: players([keyonContracts[0].playerId]), picks: picks([keyonPicks[0]._id]), cash: [] }, acceptedBy: justinPerson }, accepted)
			]
		}),
		proposal(6, 'fixture-rejected', {
			status: 'rejected',
			createdByFranchiseId: patrick,
			createdByPersonId: patrickPerson,
			parties: [
				{ franchiseId: patrick, receives: { players: players([keyonContracts[1].playerId]), picks: [], cash: [] } },
				{ franchiseId: keyon, receives: { players: players([patrickContracts[6].playerId]), picks: [], cash: [] } }
			]
		}),
		proposal(7, 'fixture-canceled', {
			status: 'canceled',
			createdByFranchiseId: patrick,
			createdByPersonId: patrickPerson,
			parties: [
				{ franchiseId: patrick, receives: { players: [], picks: picks([keyonPicks[1]._id]), cash: [] } },
				{ franchiseId: keyon, receives: { players: [], picks: [], cash: [{ amount: 15, season: season + 1, fromFranchiseId: patrick }] } }
			]
		}),
		proposal(8, 'fixture-expired', {
			status: 'expired',
			createdByFranchiseId: luke,
			createdByPersonId: lukePerson,
			expiresAt: minutesFromNow(-24 * 60),
			parties: [
				{ franchiseId: luke, receives: { players: players([schexesContracts[0].playerId]), picks: [], cash: [] } },
				{ franchiseId: schexes, receives: { players: players([lukeContracts[3].playerId]), picks: [], cash: [] } }
			]
		}),
		proposal(9, 'fixture-executed', {
			status: 'executed',
			createdByFranchiseId: patrick,
			createdByPersonId: patrickPerson,
			executedTransactionId: lastTrade ? lastTrade._id : null,
			parties: [
				Object.assign({ franchiseId: patrick, receives: { players: players([schexesContracts[2].playerId]), picks: [], cash: [] }, acceptedBy: patrickPerson }, accepted),
				Object.assign({ franchiseId: schexes, receives: { players: players([patrickContracts[7].playerId]), picks: [], cash: [] }, acceptedBy: lukePerson }, accepted)
			]
		}),
		proposal(10, 'fixture-pending-past-expiry', {
			status: 'pending',
			createdByFranchiseId: luke,
			createdByPersonId: lukePerson,
			createdAt: minutesFromNow(-10 * 24 * 60),
			expiresAt: minutesFromNow(-60),
			parties: [
				{ franchiseId: luke, receives: { players: players([patrickContracts[8].playerId]), picks: [], cash: [] } },
				{ franchiseId: patrick, receives: { players: players([lukeContracts[4].playerId]), picks: [], cash: [] } }
			]
		}),
		proposal(11, 'fixture-pending-window-lapsed', {
			status: 'pending',
			createdByFranchiseId: justin,
			createdByPersonId: justinPerson,
			acceptanceWindowStart: minutesFromNow(-30),
			parties: [
				{ franchiseId: justin, receives: { players: players([patrickContracts[9].playerId]), picks: [], cash: [] }, accepted: true, acceptedAt: minutesFromNow(-30), acceptedBy: justinPerson },
				{ franchiseId: patrick, receives: { players: players([justinContracts[3].playerId]), picks: [], cash: [] } }
			]
		}),
		proposal(12, 'fixture-hypothetical-nothing', {
			status: 'hypothetical',
			createdByFranchiseId: patrick,
			createdByPersonId: patrickPerson,
			notes: 'Fixture notes',
			parties: [
				{ franchiseId: patrick, receives: { players: players([noContractPlayer, rfaForPatrick]), picks: [], cash: [] } },
				{ franchiseId: schexes, receives: { players: [], picks: [], cash: [] } }
			]
		})
	]);

	console.log('Seeded fixtures for ' + process.env.SNAPSHOT_NOW);
}

mongoose.connect(process.env.MONGODB_URI)
	.then(main)
	.then(function() { return mongoose.disconnect(); })
	.catch(function(err) {
		console.error(err);
		process.exit(1);
	});
