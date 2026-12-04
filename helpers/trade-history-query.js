function tradeFilterToggle(id, ids) {
	return ids.includes(id) ? ids.filter(function(x) { return x !== id; }) : ids.concat(id);
}

function tradeFilterToggleNum(n, arr) {
	return arr.includes(n) ? arr.filter(function(x) { return x !== n; }) : arr.concat(n);
}

function buildTradeHistoryQuery(people, regimes, franchises, assets, rounds, positions, seasons, showPastPeople, showPastRegimes) {
	var parts = [];
	if (people.length) parts.push('people=' + people.join(','));
	if (regimes.length) parts.push('regimes=' + regimes.join(','));
	if (franchises.length) parts.push('franchises=' + franchises.join(','));
	if (assets.length) parts.push('assets=' + assets.join(','));
	if (rounds.length) parts.push('rounds=' + rounds.join(','));
	if (positions.length) parts.push('positions=' + positions.join(','));
	if (seasons.length) parts.push('seasons=' + seasons.join(','));
	if (showPastPeople) parts.push('showPastPeople=1');
	if (showPastRegimes) parts.push('showPastRegimes=1');
	return parts.length ? '?' + parts.join('&') : '';
}

function tradeHistoryHasAnyFilter(filterPeople, filterRegimes, filterFranchises, filterAssetTypes, filterPickRounds, filterPositions, filterSeasons) {
	return filterPeople.length > 0 || filterRegimes.length > 0 || filterFranchises.length > 0 ||
		filterAssetTypes.length > 0 || filterPickRounds.length > 0 || filterPositions.length > 0 ||
		filterSeasons.length > 0;
}

module.exports = {
	tradeFilterToggle: tradeFilterToggle,
	tradeFilterToggleNum: tradeFilterToggleNum,
	buildTradeHistoryQuery: buildTradeHistoryQuery,
	tradeHistoryHasAnyFilter: tradeHistoryHasAnyFilter
};