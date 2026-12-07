
'use strict';

const http = require('http');
const https = require('https');
const PORT = process.env.PORT || 10000;
const API_KEY = process.env.API_SPORTS_KEY;

const ALLOWED_ORIGIN = 'https://joskevbets.github.io';
const CACHE_DURATION = 60 * 1000;

const cache = new Map();

const SPORTS = {
    football: {
        host: 'v3.football.api-sports.io',
        path: '/fixtures'
    },
    basketball: {
        host: 'v1.basketball.api-sports.io',
        path: '/games'
    },
    baseball: {
        host: 'v1.baseball.api-sports.io',
        path: '/games'
    },
    formula1: {
        host: 'v1.formula-1.api-sports.io',
        path: '/races'
    },
    handball: {
        host: 'v1.handball.api-sports.io',
        path: '/games'
    },
    hockey: {
        host: 'v1.hockey.api-sports.io',
        path: '/games'
    },
    mma: {
        host: 'v1.mma.api-sports.io',
        path: '/fights'
    },
    nfl: {
        host: 'v1.american-football.api-sports.io',
        path: '/games'
    },
    rugby: {
        host: 'v1.rugby.api-sports.io',
        path: '/games'
    },
    volleyball: {
        host: 'v1.volleyball.api-sports.io',
        path: '/games'
    },
    afl: {
        host: 'v1.afl.api-sports.io',
        path: '/games'
    }
};

function send(res, status, data, extraHeaders = {}) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Accept',
        ...extraHeaders
    });

    res.end(JSON.stringify(data));
}

function fetchApi(host, path) {
    return new Promise((resolve, reject) => {
        const options = {
            hostname: host,
            path,
            method: 'GET',
            headers: {
                'x-apisports-key': API_KEY,
                'Accept': 'application/json'
            }
        };

        const request = https.request(options, response => {
            let body = '';

            response.setEncoding('utf8');

            response.on('data', chunk => {
                body += chunk;
            });

            response.on('end', () => {
                let parsed;

                try {
                    parsed = JSON.parse(body);
                } catch {
                    reject(new Error('Invalid response from sports provider'));
                    return;
                }

                if (response.statusCode < 200 ||
                    response.statusCode >= 300) {
                    reject(new Error(
                        parsed.message ||
                        `Sports provider returned ${response.statusCode}`
                    ));
                    return;
                }

                if (parsed.errors &&
                    Object.keys(parsed.errors).length > 0) {
                    reject(new Error(JSON.stringify(parsed.errors)));
                    return;
                }

                resolve(parsed);
            });
        });

        request.setTimeout(20000, () => {
            request.destroy(new Error('Sports API request timed out'));
        });

        request.on('error', reject);
        request.end();
    });
}

function serveStatic(req, res) {
    if (req.url === '/' || req.url === '/index.html') {
        res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8'
        });

        res.end(
            '<h2>JOSKEV SPORTS API is running.</h2>' +
            '<p>Frontend: https://joskevbets.github.io/</p>'
        );

        return true;
    }

    return false;
}

async function handleRequest(req, res) {
    const origin = req.headers.origin;

    if (origin && origin !== ALLOWED_ORIGIN) {
        send(res, 403, { error: 'Origin not allowed' });
        return;
    }

    if (req.method === 'OPTIONS') {
        res.writeHead(204, {
            'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Accept',
            'Access-Control-Max-Age': '86400'
        });

        res.end();
        return;
    }

    if (req.method !== 'GET') {
        send(res, 405, { error: 'Method not allowed' });
        return;
    }

    const url = new URL(req.url, `http://${req.headers.host}`);

    if (url.pathname === '/api/health') {
        send(res, 200, {
            ok: true,
            apiKeyConfigured: Boolean(API_KEY),
            sports: Object.keys(SPORTS)
        });
        return;
    }

    const match = url.pathname.match(
        /^\/api\/sports\/([a-z0-9-]+)\/events$/
    );

    if (match) {
        if (!API_KEY) {
            send(res, 500, {
                error: 'API_SPORTS_KEY is not configured on Render'
            });
            return;
        }

        const sport = match[1].toLowerCase();
        const config = SPORTS[sport];

        if (!config) {
            send(res, 404, {
                error: 'Unsupported sport',
                availableSports: Object.keys(SPORTS)
            });
            return;
        }

        const date = url.searchParams.get('date') ||
            new Date().toISOString().slice(0, 10);

        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            send(res, 400, { error: 'Date must be YYYY-MM-DD' });
            return;
        }

        const cacheKey = `${sport}:${date}`;
        const force = url.searchParams.get('refresh') === '1';

        const cached = cache.get(cacheKey);

        if (!force && cached &&
            Date.now() - cached.time < CACHE_DURATION) {
            send(res, 200, cached.data);
            return;
        }

        try {
            const query = new URLSearchParams({ date });

            const apiPath = `${config.path}?${query.toString()}`;

            const providerData = await fetchApi(
                config.host,
                apiPath
            );

            const events = Array.isArray(providerData.response)
                ? providerData.response
                : [];

            const result = {
                success: true,
                sport,
                date,
                count: events.length,
                events,
                updatedAt: new Date().toISOString()
            };

            cache.set(cacheKey, {
                time: Date.now(),
                data: result
            });

            send(res, 200, result);
        } catch (error) {
            console.error(`API error (${sport}):`, error.message);

            send(res, 502, {
                error: 'Unable to retrieve sports data',
                details: error.message,
                sport,
                date
            });
        }

        return;
    }

    if (serveStatic(req, res)) return;

    send(res, 404, { error: 'Route not found' });
}

const server = http.createServer((req, res) => {
    handleRequest(req, res).catch(error => {
        console.error('Server error:', error);
        send(res, 500, { error: 'Internal server error' });
    });
});

server.listen(PORT, '0.0.0.0', () => {
    console.log(`JOSKEV SPORTS API running on port ${PORT}`);
    console.log(`API key configured: ${Boolean(API_KEY)}`);
});
