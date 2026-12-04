// Fast structural checks: every Pug template compiles, every web-facing module
// loads, and every route in routes.js is wired to a real function.
//
// Usage:
//   docker run --rm -v "$PWD":/app -w /app node:22-alpine node tests/smoke.js

var fs = require('fs');
var path = require('path');
var pug = require('pug');

var root = path.join(__dirname, '..');
var failures = [];
var counts = { templates: 0, modules: 0, routes: 0 };

function walk(dir, extension) {
	var files = [];
	fs.readdirSync(dir, { withFileTypes: true }).forEach(function(entry) {
		var full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			files = files.concat(walk(full, extension));
		}
		else if (entry.name.endsWith(extension)) {
			files.push(full);
		}
	});
	return files.sort();
}

walk(path.join(root, 'views'), '.pug').forEach(function(file) {
	try {
		pug.compileFile(file, { basedir: path.join(root, 'views') });
		counts.templates++;
	}
	catch (err) {
		failures.push('template ' + path.relative(root, file) + ': ' + err.message);
	}
});

['services', 'helpers', 'models', 'middleware'].forEach(function(dir) {
	walk(path.join(root, dir), '.js').forEach(function(file) {
		try {
			require(file);
			counts.modules++;
		}
		catch (err) {
			failures.push('module ' + path.relative(root, file) + ': ' + err.message);
		}
	});
});

var fakeApp = {};
['get', 'post', 'put', 'delete', 'use'].forEach(function(method) {
	fakeApp[method] = function(routePath) {
		var handlers = Array.prototype.slice.call(arguments, 1);
		handlers.forEach(function(handler, i) {
			if (typeof handler !== 'function') {
				failures.push('route ' + method.toUpperCase() + ' ' + routePath + ': handler ' + i + ' is ' + typeof handler);
			}
		});
		counts.routes++;
	};
});

try {
	require(path.join(root, 'routes'))(fakeApp);
}
catch (err) {
	failures.push('routes.js: ' + err.message);
}

console.log(counts.templates + ' templates compiled, ' + counts.modules + ' modules loaded, ' + counts.routes + ' routes wired');

if (failures.length) {
	console.log('\nFAILURES:\n' + failures.join('\n'));
	process.exit(1);
}

process.exit(0);
