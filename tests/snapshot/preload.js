// Loaded with `node -r` in front of index.js by the snapshot server only.
// Makes rendering deterministic without touching app code:
//   - the clock is pinned to SNAPSHOT_NOW
//   - Math.random is constant
//   - a fake login service answers /sessions/retrieve for the crawler's cookies
//   - Sleeper API responses are recorded on first use and replayed afterwards

var crypto = require('crypto');
var fs = require('fs');
var http = require('http');
var path = require('path');
var config = require('./config');

var frozenMs = Date.parse(process.env.SNAPSHOT_NOW);
if (isNaN(frozenMs)) {
	throw new Error('SNAPSHOT_NOW must be set to an ISO timestamp');
}

var RealDate = Date;

class FrozenDate extends RealDate {
	constructor(...args) {
		if (args.length === 0) {
			super(frozenMs);
		}
		else {
			super(...args);
		}
	}

	static now() {
		return frozenMs;
	}

	static [Symbol.hasInstance](value) {
		return value instanceof RealDate;
	}
}

// Mongoose resolves schema types by constructor name
Object.defineProperty(FrozenDate, 'name', { value: 'Date' });

global.Date = FrozenDate;

Math.random = function() {
	return 0.5;
};

var httpCacheDir = path.join(__dirname, 'out', 'http-cache');
var realFetch = global.fetch;

global.fetch = async function(url, options) {
	var key = crypto.createHash('sha1')
		.update(String(url) + '\n' + JSON.stringify(options || {}))
		.digest('hex');
	var cachePath = path.join(httpCacheDir, key + '.json');

	if (!fs.existsSync(cachePath)) {
		var live = await realFetch(url, options);
		var text = await live.text();

		fs.mkdirSync(httpCacheDir, { recursive: true });
		fs.writeFileSync(cachePath, JSON.stringify({ url: String(url), status: live.status, body: text }));
	}

	var cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
	return new Response(cached.body, { status: cached.status });
};

// Session keys look like "owner.<username>" or "admin.<username>".
http.createServer(function(request, response) {
	var body = '';

	request.on('data', function(chunk) {
		body += chunk;
	});

	request.on('end', function() {
		var result = {};

		if (request.url === '/sessions/retrieve') {
			var key = '';

			try {
				key = JSON.parse(body).key || '';
			}
			catch (e) {}

			var match = key.match(/^(owner|admin)\.(.+)$/);

			if (match) {
				result = { user: { username: match[2], admin: match[1] === 'admin' } };
			}
		}

		response.setHeader('Content-Type', 'application/json');
		response.end(JSON.stringify(result));
	});
}).listen(config.authPort, '127.0.0.1');
