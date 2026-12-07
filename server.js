
'use strict';

const http = require('http');
const https = require('https');

const PORT = process.env.PORT || 10000;
const API_KEY = process.env.API_SPORTS_KEY;

const ALLOWED_ORIGIN = 'https://joskevbets.github.io';

const CACHE_DURATION = 60 * 1000;
const DETAILS_CACHE_DURATION = 5 * 60 * 1000;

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


/* RESPONSE */

function send(res, status, data) {
    if (res.headersSent) return;

    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Accept'
    });

    res.end(JSON.stringify(data));
}


/* API REQUEST */

function fetchApi(host, path) {
    return new Promise((resolve, reject) => {

        const request = https.request({
            hostname: host,
            path,
            method: 'GET',
            headers: {
                'x-apisports-key': API_KEY,
                'Accept': 'application/json'
            }
        }, response => {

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
                    reject(new Error(
                        `Invalid JSON response. HTTP ${response.statusCode}`
                    ));
                    return;
                }

                if (
                    response.statusCode < 200 ||
                    response.statusCode >= 300
                ) {
                    reject(new Error(
                        parsed.message ||
                        `Provider returned HTTP ${response.statusCode}`
                    ));
                    return;
                }

                if (
                    parsed.errors &&
                    Object.keys(parsed.errors).length > 0
                ) {
                    reject(new Error(
                        JSON.stringify(parsed.errors)
                    ));
                    return;
                }

                resolve(parsed);
            });
        });

        request.setTimeout(20000, () => {
            request.destroy(
                new Error('Sports API request timed out')
            );
        });

        request.on('error', reject);

        request.end();
    });
}


/* CACHE */

function cachedResult(key, duration) {
    const item = cache.get(key);

    if (
        item &&
        Date.now() - item.time < duration
    ) {
        return item.data;
    }

    return null;
}

function saveCache(key, data) {
    cache.set(key, {
        time: Date.now(),
        data
    });
}


/* CHECK WHETHER RESPONSE CONTAINS DATA */

function hasData(value) {
    if (Array.isArray(value)) {
        return value.length > 0;
    }

    if (value && typeof value === 'object') {
        return Object.keys(value).length > 0;
    }

    return value !== null && value !== undefined;
}


/* STATIC PAGE */

function serveStatic(req, res) {
    if (
        req.url === '/' ||
        req.url === '/index.html'
    ) {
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


/* FIXTURES ENDPOINT */

async function handleEvents(url, res, sport) {

    const config = SPORTS[sport];

    if (!config) {
        send(res, 404, {
            error: 'Unsupported sport',
            availableSports: Object.keys(SPORTS)
        });

        return;
    }

    const date =
        url.searchParams.get('date') ||
        new Date().toISOString().slice(0, 10);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        send(res, 400, {
            error: 'Date must be YYYY-MM-DD'
        });

        return;
    }

    const key = `events:${sport}:${date}`;

    const force =
        url.searchParams.get('refresh') === '1';

    if (!force) {
        const cached = cachedResult(
            key,
            CACHE_DURATION
        );

        if (cached) {
            send(res, 200, cached);
            return;
        }
    }

    const query = new URLSearchParams({
        date,
        timezone: 'Africa/Nairobi'
    });

    try {

        const providerData = await fetchApi(
            config.host,
            `${config.path}?${query.toString()}`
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

        saveCache(key, result);

        send(res, 200, result);

    } catch (error) {

        console.error(
            `EVENTS ERROR (${sport}):`,
            error.message
        );

        send(res, 502, {
            success: false,
            error: 'Unable to retrieve sports data',
            details: error.message,
            sport,
            date
        });
    }
}


/* FOOTBALL MATCH DETAILS */

async function handleFootballDetails(url, res) {

    const home = url.searchParams.get('home');
    const away = url.searchParams.get('away');
    const league = url.searchParams.get('league');
    const season = url.searchParams.get('season');

    /* Validate IDs */

    if (
        !/^\d+$/.test(home || '') ||
        !/^\d+$/.test(away || '') ||
        !/^\d+$/.test(league || '') ||
        !/^\d{4}$/.test(season || '')
    ) {

        send(res, 400, {
            success: false,
            error: 'Invalid match information.',
            received: {
                home,
                away,
                league,
                season
            }
        });

        return;
    }

    console.log(
        'MATCH DETAILS REQUEST:',
        JSON.stringify({
            home,
            away,
            league,
            season
        })
    );

    const key =
        `details:${home}:${away}:${league}:${season}`;

    const cached = cachedResult(
        key,
        DETAILS_CACHE_DURATION
    );

    if (cached) {
        send(res, 200, cached);
        return;
    }

    const host = SPORTS.football.host;

    /*
       Each endpoint is requested independently.
       A failure in one endpoint will not stop the others.
    */

    const requests = {

        headToHead:
            '/fixtures/headtohead?' +
            new URLSearchParams({
                h2h: `${home}-${away}`,
                last: '5'
            }),

        homeForm:
            '/fixtures?' +
            new URLSearchParams({
                team: home,
                last: '5',
                season
            }),

        awayForm:
            '/fixtures?' +
            new URLSearchParams({
                team: away,
                last: '5',
                season
            }),

        homeStatistics:
            '/teams/statistics?' +
            new URLSearchParams({
                league,
                season,
                team: home
            }),

        awayStatistics:
            '/teams/statistics?' +
            new URLSearchParams({
                league,
                season,
                team: away
            }),

        standings:
            '/standings?' +
            new URLSearchParams({
                league,
                season
            })
    };

    const entries = Object.entries(requests);

    const results = await Promise.allSettled(
        entries.map(([, path]) => fetchApi(host, path))
    );

    const details = {};
    const availability = {};
    const diagnostics = {};

    let successfulDataCount = 0;

    entries.forEach(([name, path], index) => {

        const result = results[index];

        if (result.status === 'fulfilled') {

            const responseData =
                result.value.response ?? [];

            details[name] = responseData;

            availability[name] = true;

            if (hasData(responseData)) {
                successfulDataCount++;
                diagnostics[name] = {
                    success: true,
                    message: 'Data received',
                    records: Array.isArray(responseData)
                        ? responseData.length
                        : 1
                };
            } else {
                diagnostics[name] = {
                    success: true,
                    message: 'API returned an empty response',
                    records: 0
                };
            }

        } else {

            details[name] = [];
            availability[name] = false;

            diagnostics[name] = {
                success: false,
                message: result.reason.message,
                endpoint: path
            };

            console.error(
                `MATCH DETAILS ERROR (${name}):`,
                result.reason.message
            );
        }
    });

    const result = {
        success: true,

        home,
        away,
        league,
        season,

        details,

        availability,

        diagnostics,

        hasData: successfulDataCount > 0,

        updatedAt: new Date().toISOString()
    };

    /*
       Important:
       Do not cache a completely empty response.
       This prevents failed requests being stored for five minutes.
    */

    if (successfulDataCount > 0) {
        saveCache(key, result);
    }

    send(res, 200, result);
}


/* MAIN REQUEST HANDLER */

async function handleRequest(req, res) {

    const origin = req.headers.origin;

    if (
        origin &&
        origin !== ALLOWED_ORIGIN
    ) {
        send(res, 403, {
            error: 'Origin not allowed'
        });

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
        send(res, 405, {
            error: 'Method not allowed'
        });

        return;
    }

    const url = new URL(
        req.url,
        `http://${req.headers.host}`
    );

    /* HEALTH CHECK */

    if (url.pathname === '/api/health') {

        send(res, 200, {
            ok: true,
            apiKeyConfigured: Boolean(API_KEY),
            sports: Object.keys(SPORTS)
        });

        return;
    }

    if (serveStatic(req, res)) return;

    if (!API_KEY) {

        send(res, 500, {
            success: false,
            error: 'API_SPORTS_KEY is not configured on Render'
        });

        return;
    }

    /* SPORTS FIXTURES */

    const eventsMatch = url.pathname.match(
        /^\/api\/sports\/([a-z0-9-]+)\/events$/
    );

    if (eventsMatch) {

        await handleEvents(
            url,
            res,
            eventsMatch[1].toLowerCase()
        );

        return;
    }

    /* MATCH DETAILS */

    if (
        url.pathname ===
        '/api/football/match-details'
    ) {

        await handleFootballDetails(url, res);

        return;
    }

    send(res, 404, {
        error: 'Route not found'
    });
}


/* SERVER */

const server = http.createServer((req, res) => {

    handleRequest(req, res).catch(error => {

        console.error(
            'SERVER ERROR:',
            error.message
        );

        if (!res.headersSent) {
            send(res, 500, {
                success: false,
                error: 'Internal server error',
                details: error.message
            });
        }
    });
});


server.listen(PORT, '0.0.0.0', () => {

    console.log(
        `JOSKEV SPORTS API running on port ${PORT}`
    );

    console.log(
        `API key configured: ${Boolean(API_KEY)}`
    );
});
