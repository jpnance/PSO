function isGameComplete(game) {
	return game.away.score != null && game.home.score != null;
}

module.exports = {
	isGameComplete: isGameComplete
};