
'use strict';

const http = require('http');
const https = require('https');

const PORT = process.env.PORT || 10000;
const ALLOWED_ORIGIN = 'https://joskevbets.github.io';
const ODDS_API_HOST = 'api.the-odds-api.com';
const ODDS_API_BASE = '/v4';
const REGION = process.env.ODDS_REGION || 'uk';

const cache = new Map();
const inFlight = new Map();
const SPORTS_CACHE_MS = 6 * 60 * 60 * 1000;
const FIXTURES_CACHE_MS = 3 * 60 * 1000;
const ODDS_CACHE_MS = 60 * 1000;
const MAX_CACHE_ITEMS = 2500;
const EVENT_WORKERS = 3;
const ALLOWED_CATEGORIES = new Set(['football', 'basketball']);
const ALLOWED_MARKETS = new Set([
    'h2h', 'spreads', 'totals', 'double_chance', 'btts',
    'draw_no_bet', 'alternate_spreads', 'alternate_totals'
]);

let rateLimitedUntil = 0;

function send(res, status, data) {
    if (res.writableEnded) return;
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Accept'
    });
    res.end(JSON.stringify(data));
}

function cacheGet(key, ttl) {
    const entry = cache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.time > ttl) {
        cache.delete(key);
        return null;
    }
    return entry.data;
}

function cacheSet(key, data) {
    cache.set(key, { time: Date.now(), data });
    while (cache.size > MAX_CACHE_ITEMS) {
        cache.delete(cache.keys().next().value);
    }
}

function singleFlight(key, task) {
    if (inFlight.has(key)) return inFlight.get(key);
    const promise = Promise.resolve()
        .then(task)
        .finally(() => inFlight.delete(key));
    inFlight.set(key, promise);
    return promise;
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function apiRequest(path) {
    const apiKey = process.env.ODDS_API_KEY;

    if (!apiKey) {
        const error = new Error(
            'ODDS_API_KEY is missing from Render environment variables.'
        );
        error.statusCode = 503;
        return Promise.reject(error);
    }

    if (Date.now() < rateLimitedUntil) {
        const seconds = Math.ceil(
            (rateLimitedUntil - Date.now()) / 1000
        );
        const error = new Error(
            `The Odds API is rate-limiting requests. Try again in ${seconds} seconds.`
        );
        error.statusCode = 429;
        error.retryAfter = seconds;
        return Promise.reject(error);
    }

    return new Promise((resolve, reject) => {
        const request = https.request({
            hostname: ODDS_API_HOST,
            path: `${ODDS_API_BASE}${path}`,
            method: 'GET',
            headers: {
                Accept: 'application/json',
                'User-Agent': 'JOSKEV-SPORTS/2.0',
                'x-api-key': apiKey
            }
        }, response => {
            let body = '';

            response.setEncoding('utf8');
            response.on('data', chunk => body += chunk);

            response.on('end', () => {
                let data;

                try {
                    data = body ? JSON.parse(body) : {};
                } catch {
                    const error = new Error(
                        'The Odds API returned an invalid JSON response.'
                    );
                    error.statusCode = response.statusCode || 502;
                    return reject(error);
                }

                if (
                    response.statusCode < 200 ||
                    response.statusCode >= 300
                ) {
                    const error = new Error(
                        data.message ||
                        data.error ||
                        `The Odds API request failed (HTTP ${response.statusCode}).`
                    );

                    error.statusCode = response.statusCode;
                    error.retryAfter =
                        Number(response.headers['retry-after']) || 60;

                    if (error.statusCode === 429) {
                        rateLimitedUntil =
                            Date.now() + error.retryAfter * 1000;
                    }

                    return reject(error);
                }

                resolve({
                    data,
                    headers: response.headers
                });
            });
        });

        request.setTimeout(20000, () =>
            request.destroy(
                new Error('The Odds API request timed out.')
            )
        );

        request.on('error', reject);
        request.end();
    });
}

async function getActiveSports() {
    const cached = cacheGet(
        'active-sports',
        SPORTS_CACHE_MS
    );

    if (cached) return cached;

    return singleFlight('active-sports', async () => {
        const secondCheck = cacheGet(
            'active-sports',
            SPORTS_CACHE_MS
        );

        if (secondCheck) return secondCheck;

        const result = await apiRequest('/sports/');

        const sports = Array.isArray(result.data)
            ? result.data.filter(s =>
                s && s.key && s.active !== false
            )
            : [];

        cacheSet('active-sports', sports);
        return sports;
    });
}

function sportPrefix(category) {
    if (category === 'football') return 'soccer_';
    if (category === 'basketball') return 'basketball_';
    return null;
}

function nairobiDayBounds(dateText) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateText)) {
        return null;
    }

    const start = new Date(
        `${dateText}T00:00:00+03:00`
    );

    const end = new Date(
        start.getTime() + 24 * 60 * 60 * 1000
    );

    if (
        !Number.isFinite(start.getTime()) ||
        !Number.isFinite(end.getTime())
    ) {
        return null;
    }

    return {
        from: start.toISOString(),
        to: end.toISOString()
    };
}

function nairobiDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';

    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Nairobi',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(date);

    const values = {};
    for (const part of parts) {
        values[part.type] = part.value;
    }

    return `${values.year}-${values.month}-${values.day}`;
}

async function getEventsForCompetition(sportKey, bounds) {
    const key =
        `events:${sportKey}:${bounds.from.slice(0, 10)}`;

    const cached = cacheGet(key, FIXTURES_CACHE_MS);
    if (cached) return cached;

    return singleFlight(key, async () => {
        const again = cacheGet(key, FIXTURES_CACHE_MS);
        if (again) return again;

        const query = new URLSearchParams({
            dateFormat: 'iso',
            commenceTimeFrom: bounds.from,
            commenceTimeTo: bounds.to
        });

        const result = await apiRequest(
            `/sports/${encodeURIComponent(sportKey)}/events/?${query.toString()}`
        );

        const events = Array.isArray(result.data)
            ? result.data
            : [];

        cacheSet(key, events);
        return events;
    });
}

async function getFixtures(category, dateText) {
    const bounds = nairobiDayBounds(dateText);

    if (!bounds) {
        const error = new Error(
            'date must use YYYY-MM-DD format.'
        );
        error.statusCode = 400;
        throw error;
    }

    const cacheKey = `fixtures:${category}:${dateText}`;
    const cached = cacheGet(cacheKey, FIXTURES_CACHE_MS);

    if (cached) {
        return { ...cached, cached: true };
    }

    return singleFlight(cacheKey, async () => {
        const secondCheck = cacheGet(
            cacheKey,
            FIXTURES_CACHE_MS
        );

        if (secondCheck) {
            return { ...secondCheck, cached: true };
        }

        const prefix = sportPrefix(category);

        const sports = (await getActiveSports()).filter(
            s => String(s.key).startsWith(prefix)
        );

        let nextIndex = 0;
        const allEvents = [];
        const failures = [];

        async function worker() {
            while (nextIndex < sports.length) {
                const sport = sports[nextIndex++];

                try {
                    const events = await getEventsForCompetition(
                        sport.key,
                        bounds
                    );

                    for (const event of events) {
                        if (
                            !event ||
                            !event.id ||
                            !event.commence_time
                        ) continue;

                        // The Odds API events endpoint returns
                        // in-play and pre-match events, not completed events.
                        if (
                            nairobiDate(event.commence_time) !==
                            dateText
                        ) continue;

                        allEvents.push({
                            ...event,
                            sport_key: event.sport_key || sport.key,
                            sport_title:
                                event.sport_title ||
                                sport.title ||
                                sport.key
                        });
                    }
                } catch (error) {
                    failures.push({
                        sport: sport.key,
                        message: error.message
                    });

                    if (error.statusCode === 429) {
                        throw error;
                    }
                }

                await delay(120);
            }
        }

        await Promise.all(
            Array.from(
                { length: Math.min(EVENT_WORKERS, sports.length) },
                worker
            )
        );

        const unique = new Map();

        for (const event of allEvents) {
            unique.set(event.id, event);
        }

        const events = [...unique.values()].sort(
            (a, b) =>
                Date.parse(a.commence_time) -
                Date.parse(b.commence_time)
        );

        const result = {
            success: true,
            provider: 'The Odds API',
            category,
            date: dateText,
            competitionsCount: sports.length,
            events,
            note: failures.length
                ? 'Some competitions could not be loaded. Other available fixtures are shown.'
                : undefined
        };

        cacheSet(cacheKey, result);

        return {
            ...result,
            cached: false
        };
    });
}

async function getEventOdds(sportKey, eventId, markets) {
    const cacheKey =
        `odds:${sportKey}:${eventId}:${markets}`;

    const cached = cacheGet(cacheKey, ODDS_CACHE_MS);

    if (cached) {
        return { ...cached, cached: true };
    }

    return singleFlight(cacheKey, async () => {
        const secondCheck = cacheGet(
            cacheKey,
            ODDS_CACHE_MS
        );

        if (secondCheck) {
            return { ...secondCheck, cached: true };
        }

        const query = new URLSearchParams({
            regions: REGION,
            markets,
            oddsFormat: 'decimal',
            dateFormat: 'iso'
        });

        const result = await apiRequest(
            `/sports/${encodeURIComponent(sportKey)}/events/${encodeURIComponent(eventId)}/odds/?${query.toString()}`
        );

        const payload = {
            success: true,
            provider: 'The Odds API',
            event: result.data,
            quota: {
                remaining:
                    result.headers['x-requests-remaining'] || null,
                used:
                    result.headers['x-requests-used'] || null,
                last:
                    result.headers['x-requests-last'] || null
            }
        };

        cacheSet(cacheKey, payload);

        return {
            ...payload,
            cached: false
        };
    });
}

async function handleRequest(req, res) {
    const origin = req.headers.origin;

    if (origin && origin !== ALLOWED_ORIGIN) {
        return send(res, 403, {
            success: false,
            error: 'Origin not allowed.'
        });
    }

    if (req.method === 'OPTIONS') {
        res.writeHead(204, {
            'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Accept',
            'Access-Control-Max-Age': '86400'
        });

        return res.end();
    }

    if (req.method !== 'GET') {
        return send(res, 405, {
            success: false,
            error: 'Method not allowed.'
        });
    }

    const url = new URL(
        req.url,
        `http://${req.headers.host || 'localhost'}`
    );

    if (
        url.pathname === '/' ||
        url.pathname === '/index.html'
    ) {
        res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Access-Control-Allow-Origin': ALLOWED_ORIGIN
        });

        return res.end(
            '<h2>JOSKEV SPORTS API is running.</h2>' +
            '<p>Fixtures and odds provider: The Odds API</p>'
        );
    }

    if (url.pathname === '/api/health') {
        return send(res, 200, {
            ok: true,
            providers: {
                fixtures: 'The Odds API',
                odds: 'The Odds API'
            },
            oddsConfigured: Boolean(
                process.env.ODDS_API_KEY
            ),
            rateLimited: Date.now() < rateLimitedUntil,
            supportedCategories: [
                'football',
                'basketball'
            ]
        });
    }

    try {
        if (url.pathname === '/api/odds/fixtures') {
            const category = String(
                url.searchParams.get('sport') || 'football'
            ).toLowerCase();

            const date =
                url.searchParams.get('date') ||
                new Intl.DateTimeFormat('en-CA', {
                    timeZone: 'Africa/Nairobi'
                }).format(new Date());

            if (!ALLOWED_CATEGORIES.has(category)) {
                return send(res, 400, {
                    success: false,
                    provider: 'The Odds API',
                    error: 'The Odds API fixture feed is currently configured for Soccer and Basketball. Virtual sports are not available from this provider.'
                });
            }

            const result = await getFixtures(
                category,
                date
            );

            return send(res, 200, result);
        }

        if (url.pathname === '/api/odds/event') {
            const sportKey = String(
                url.searchParams.get('sportKey') || ''
            );

            const eventId = String(
                url.searchParams.get('eventId') || ''
            );

            const markets = String(
                url.searchParams.get('markets') || 'h2h'
            ).split(',').map(v => v.trim()).filter(Boolean);

            if (
                !/^(soccer|basketball)_[a-z0-9_]+$/.test(sportKey) ||
                !/^[a-zA-Z0-9_-]+$/.test(eventId)
            ) {
                return send(res, 400, {
                    success: false,
                    provider: 'The Odds API',
                    error: 'Valid sportKey and eventId are required.'
                });
            }

            if (
                !markets.length ||
                markets.some(m => !ALLOWED_MARKETS.has(m))
            ) {
                return send(res, 400, {
                    success: false,
                    provider: 'The Odds API',
                    error: 'One or more requested markets are not enabled.'
                });
            }

            const result = await getEventOdds(
                sportKey,
                eventId,
                markets.join(',')
            );

            return send(res, 200, result);
        }

        if (url.pathname === '/api/odds/find') {
            return send(res, 410, {
                success: false,
                provider: 'The Odds API',
                error: 'Fixture matching has been retired. Fixtures now include their direct Odds API event IDs.'
            });
        }

        return send(res, 404, {
            success: false,
            error: 'Route not found.'
        });

    } catch (error) {
        console.error(
            'The Odds API error:',
            error.message
        );

        const status =
            error.statusCode &&
            error.statusCode >= 400 &&
            error.statusCode < 600
                ? error.statusCode
                : 502;

        return send(res, status, {
            success: false,
            provider: 'The Odds API',
            error: error.message ||
                'Unable to retrieve data from The Odds API.',
            retryAfter: error.retryAfter || undefined
        });
    }
}

const server = http.createServer((req, res) => {
    handleRequest(req, res).catch(error => {
        console.error('Unhandled server error:', error);

        if (!res.headersSent) {
            send(res, 500, {
                success: false,
                error: 'Internal server error.'
            });
        }
    });
});

server.listen(PORT, '0.0.0.0', () => {
    console.log(
        `JOSKEV SPORTS API listening on port ${PORT}`
    );
    console.log('Fixtures provider: The Odds API');
    console.log('Odds provider: The Odds API');
    console.log(
        'Odds API key configured:',
        Boolean(process.env.ODDS_API_KEY)
    );
});
