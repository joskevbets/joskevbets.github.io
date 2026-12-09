'use strict';

const http = require('http');
const https = require('https');

const PORT = process.env.PORT || 10000;
const ALLOWED_ORIGIN = 'https://joskevbets.github.io';

// ======================================================
// JOSKEV SPORTS
// SportScore = fixtures and scores
// The Odds API = bookmaker odds
// ======================================================

const SPORTScore_CACHE_DURATION = 60 * 1000;
const SPORTScore_CACHE = new Map();

const SPORTScore_ALLOWED_SPORTS = new Set([
    'football',
    'basketball',
    'cricket',
    'tennis'
]);

const SPORTScore_ENDPOINTS = new Set([
    'matches',
    'fixtures',
    'match',
    'team',
    'standings',
    'topscorers',
    'player',
    'leaders',
    'team-leaders',
    'bracket',
    'tracker'
]);

// ======================================================
// ODDS API SETTINGS
// ======================================================

const ODDS_API_BASE = 'https://api.the-odds-api.com/v4';
const ODDS_CACHE = new Map();
const ODDS_CACHE_DURATION = 60 * 1000;
const ODDS_EVENTS_CACHE = new Map();

async function getOddsEventsForSport(sportKey, apiKey) {
    const cached = ODDS_EVENTS_CACHE.get(sportKey);
    if (cached && cached.expiresAt > Date.now()) return cached.promise;

    const promise = fetchJsonHttps(
        'api.the-odds-api.com',
        `/v4/sports/${encodeURIComponent(sportKey)}/events/?apiKey=${encodeURIComponent(apiKey)}&dateFormat=iso`
    ).then(result => result.data || []).catch(error => {
        ODDS_EVENTS_CACHE.delete(sportKey);
        throw error;
    });

    ODDS_EVENTS_CACHE.set(sportKey, {
        promise,
        expiresAt: Date.now() + ODDS_CACHE_DURATION
    });

    return promise;
}

const SOCCER_MARKETS = [
    'h2h',
    'double_chance',
    'btts',
    'draw_no_bet',
    'spreads',
    'totals',
    'alternate_spreads',
    'alternate_totals',
    'team_totals',
    'alternate_team_totals',
    'correct_score',
    'correct_score_h1',
    'halftime_fulltime',
    'h2h_h1',
    'totals_h1',
    'alternate_totals_corners',
    'alternate_spreads_corners',
    'corners_1x2',
    'alternate_team_totals_corners',
    'alternate_totals_cards',
    'alternate_spreads_cards'
];

// ======================================================
// RESPONSE HELPER
// ======================================================

function send(res, status, data) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Accept'
    });

    res.end(JSON.stringify(data));
}

// ======================================================
// HTTPS JSON REQUEST
// ======================================================

function fetchJsonHttps(hostname, path, headers = {}) {
    return new Promise((resolve, reject) => {
        const request = https.request({
            hostname,
            path,
            method: 'GET',
            headers: {
                'Accept': 'application/json',
                'User-Agent': 'JOSKEV-SPORTS/1.0',
                ...headers
            }
        }, response => {
            let body = '';

            response.setEncoding('utf8');

            response.on('data', chunk => {
                body += chunk;
            });

            response.on('end', () => {
                let data;

                try {
                    data = JSON.parse(body);
                } catch {
                    reject(new Error('Provider returned a non-JSON response'));
                    return;
                }

                if (
                    response.statusCode < 200 ||
                    response.statusCode >= 300
                ) {
                    const message =
                        data.message ||
                        data.error ||
                        `HTTP ${response.statusCode}`;

                    reject(new Error(message));
                    return;
                }

                resolve({
                    data,
                    headers: response.headers
                });
            });
        });

        request.setTimeout(20000, () => {
            request.destroy(
                new Error('Provider request timed out')
            );
        });

        request.on('error', reject);
        request.end();
    });
}

// ======================================================
// SPORTScore REQUEST
// ======================================================

function fetchSportScore(path) {
    return fetchJsonHttps('sportscore.com', path);
}

async function handleSportScore(url, res, endpoint) {

    if (!SPORTScore_ENDPOINTS.has(endpoint)) {
        send(res, 404, {
            success: false,
            error: 'Unsupported SportScore endpoint'
        });
        return;
    }

    const sport = String(
        url.searchParams.get('sport') || 'football'
    ).toLowerCase();

    if (!SPORTScore_ALLOWED_SPORTS.has(sport)) {
        send(res, 400, {
            success: false,
            error: 'SportScore supports football, basketball, cricket and tennis.',
            supportedSports: Array.from(SPORTScore_ALLOWED_SPORTS)
        });
        return;
    }

    const params = new URLSearchParams({ sport });

    if (endpoint !== 'fixtures') {
        params.set('src', 'joskevbets.github.io');
    }

    const allowedParams = [
        'id',
        'slug',
        'limit',
        'stat',
        'date',
        'status',
        'competition',
        'team'
    ];

    for (const name of allowedParams) {
        const value = url.searchParams.get(name);

        if (value !== null && value !== '') {
            params.set(name, value);
        }
    }

    if (endpoint === 'fixtures') {

        if (!params.has('date')) {
            params.set(
                'date',
                new Date().toISOString().slice(0, 10)
            );
        }

        if (!/^\d{4}-\d{2}-\d{2}$/.test(params.get('date'))) {
            send(res, 400, {
                success: false,
                error: 'date must use YYYY-MM-DD format'
            });
            return;
        }

        const status = params.get('status');

        if (
            status &&
            !['live', 'finished', 'upcoming'].includes(status)
        ) {
            send(res, 400, {
                success: false,
                error: 'status must be live, finished or upcoming'
            });
            return;
        }
    }

    if (endpoint === 'matches' && !params.has('limit')) {
        params.set('limit', '50');
    }

    if (params.has('limit')) {
        const limit = Number(params.get('limit'));
        const maximum = endpoint === 'fixtures' ? 500 : 50;

        if (
            !Number.isInteger(limit) ||
            limit < 1 ||
            limit > maximum
        ) {
            send(res, 400, {
                success: false,
                error: `limit must be an integer from 1 to ${maximum}`
            });
            return;
        }
    }

    if (
        endpoint === 'match' &&
        !params.has('id') &&
        !params.has('slug')
    ) {
        send(res, 400, {
            success: false,
            error: 'The match endpoint requires id or slug'
        });
        return;
    }

    if (
        [
            'team',
            'standings',
            'topscorers',
            'player',
            'leaders',
            'team-leaders',
            'bracket'
        ].includes(endpoint) &&
        !params.has('slug')
    ) {
        send(res, 400, {
            success: false,
            error: `${endpoint} requires a slug`
        });
        return;
    }

    if (endpoint === 'tracker' && !params.has('id')) {
        send(res, 400, {
            success: false,
            error: 'tracker requires a match id'
        });
        return;
    }

    const cacheKey =
        `sportscore:${endpoint}:${params.toString()}`;

    const cached = SPORTScore_CACHE.get(cacheKey);

    if (
        cached &&
        Date.now() - cached.time < SPORTScore_CACHE_DURATION
    ) {
        send(res, 200, {
            ...cached.data,
            _joskev: {
                provider: 'SportScore',
                cached: true
            }
        });
        return;
    }

    try {

        const providerPath = endpoint === 'fixtures'
            ? `/api/v1/fixtures/?${params.toString()}`
            : `/api/widget/${endpoint}/?${params.toString()}`;

        const result = await fetchSportScore(providerPath);

        SPORTScore_CACHE.set(cacheKey, {
            time: Date.now(),
            data: result.data
        });

        send(res, 200, {
            ...result.data,
            _joskev: {
                provider: 'SportScore',
                cached: false,
                fetchedAt: new Date().toISOString()
            }
        });

    } catch (error) {

        console.error(
            `SportScore ${endpoint} error:`,
            error.message
        );

        send(res, 502, {
            success: false,
            provider: 'SportScore',
            error: 'Unable to retrieve data from SportScore',
            details: error.message
        });
    }
}

// ======================================================
// TEAM NAME NORMALIZATION
// ======================================================

function normalizeTeamName(value) {
    return String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

function teamNameScore(a, b) {
    const left = normalizeTeamName(a).split(' ').filter(Boolean);
    const right = normalizeTeamName(b).split(' ').filter(Boolean);

    if (!left.length || !right.length) return 0;

    const leftSet = new Set(left);
    const rightSet = new Set(right);

    const overlap = [...leftSet].filter(token => rightSet.has(token)).length;

    const containment =
        left.join(' ').includes(right.join(' ')) ||
        right.join(' ').includes(left.join(' '));

    const dice = (2 * overlap) / (leftSet.size + rightSet.size);

    return containment ? Math.max(dice, 0.92) : dice;
}

function eventTeamScore(event, home, away) {
    const direct = Math.min(
        teamNameScore(event.home_team, home),
        teamNameScore(event.away_team, away)
    );

    const reversed = Math.min(
        teamNameScore(event.home_team, away),
        teamNameScore(event.away_team, home)
    );

    return Math.max(direct, reversed);
}

// ======================================================
// THE ODDS API
// ======================================================

async function handleOdds(url, res, action) {

    const apiKey = process.env.ODDS_API_KEY;

    if (!apiKey) {
        send(res, 503, {
            success: false,
            provider: 'The Odds API',
            error: 'ODDS_API_KEY is missing from Render environment variables.'
        });
        return;
    }

    try {

        // ----------------------------------------------
        // FIND MATCH
        // GET /api/odds/find?home=...&away=...
        // ----------------------------------------------

        if (action === 'find') {
            const homeRaw = String(url.searchParams.get('home') || '').trim();
            const awayRaw = String(url.searchParams.get('away') || '').trim();

            const home = normalizeTeamName(homeRaw);
            const away = normalizeTeamName(awayRaw);

            const kickoffRaw = String(url.searchParams.get('kickoff') || '').trim();
            const kickoffMs = kickoffRaw ? Date.parse(kickoffRaw) : NaN;

            if (!home || !away) {
                send(res, 400, {
                    success: false,
                    error: 'home and away are required'
                });
                return;
            }

            const cacheKey = `find:${home}:${away}:${Number.isFinite(kickoffMs) ? new Date(kickoffMs).toISOString().slice(0, 10) : 'any'}`;

            const cached = ODDS_CACHE.get(cacheKey);

            if (cached && Date.now() - cached.time < ODDS_CACHE_DURATION) {
                send(res, 200, cached.data);
                return;
            }

            const sportsResult = await fetchJsonHttps(
                'api.the-odds-api.com',
                `/v4/sports/?apiKey=${encodeURIComponent(apiKey)}&all=true`
            );

            const soccerSports = (sportsResult.data || []).filter(sport =>
                String(sport.key || '').startsWith('soccer_')
            );

            const candidates = [];

            for (const sport of soccerSports) {
                try {
                    const sportEvents = await getOddsEventsForSport(sport.key, apiKey);

                    for (const event of sportEvents) {
                        const nameScore = eventTeamScore(event, homeRaw, awayRaw);

                        if (nameScore < 0.72) continue;

                        const eventTime = Date.parse(event.commence_time || '');

                        const hoursAway = Number.isFinite(kickoffMs) && Number.isFinite(eventTime)
                            ? Math.abs(eventTime - kickoffMs) / 3600000
                            : null;

                        // A date-aware search avoids attaching odds to a different meeting of the same clubs.
                        if (hoursAway !== null && hoursAway > 72) continue;

                        const dateScore = hoursAway === null ? 0 : Math.max(0, 1 - hoursAway / 72);

                        candidates.push({
                            id: event.id,
                            sportKey: sport.key,
                            sportTitle: sport.title,
                            homeTeam: event.home_team,
                            awayTeam: event.away_team,
                            commenceTime: event.commence_time,
                            nameScore,
                            hoursAway,
                            score: nameScore * 0.8 + dateScore * 0.2
                        });
                    }
                } catch (error) {
                    console.log(`Skipping ${sport.key}:`, error.message);
                }
            }

            candidates.sort((a, b) => b.score - a.score);

            const result = {
                success: true,
                provider: 'The Odds API',
                matches: candidates.slice(0, 5)
            };

            ODDS_CACHE.set(cacheKey, {
                time: Date.now(),
                data: result
            });

            send(res, 200, result);
            return;
        }

        // ----------------------------------------------
        // GET MATCH ODDS
        // GET /api/odds/event?sportKey=...&eventId=...
        // ----------------------------------------------

        if (action === 'event') {

            const sportKey = String(
                url.searchParams.get('sportKey') || ''
            );

            const eventId = String(
                url.searchParams.get('eventId') || ''
            );

            if (
                !/^soccer_[a-z0-9_]+$/.test(sportKey) ||
                !/^[a-zA-Z0-9_-]+$/.test(eventId)
            ) {
                send(res, 400, {
                    success: false,
                    error: 'Valid sportKey and eventId are required'
                });
                return;
            }

            const regions = String(process.env.ODDS_REGIONS || 'uk,eu').trim() || 'uk,eu';

            const marketListResult = await fetchJsonHttps(
                'api.the-odds-api.com',
                `/v4/sports/${encodeURIComponent(sportKey)}/events/${encodeURIComponent(eventId)}/markets/?apiKey=${encodeURIComponent(apiKey)}&regions=${encodeURIComponent(regions)}&dateFormat=iso`
            );

            const availableMarketKeys = [...new Set((marketListResult.data?.bookmakers || [])
                .flatMap(bookmaker => bookmaker.markets || [])
                .map(market => market.key)
                .filter(key => typeof key === 'string' && /^[a-z0-9_]+$/.test(key)))];

            const markets = (availableMarketKeys.length ? availableMarketKeys : SOCCER_MARKETS).join(',');

            const cacheKey = `event:${sportKey}:${eventId}:${regions}:${markets}`;

            const cached = ODDS_CACHE.get(cacheKey);

            if (
                cached &&
                Date.now() - cached.time < ODDS_CACHE_DURATION
            ) {
                send(res, 200, cached.data);
                return;
            }

            const path =
                `/v4/sports/${encodeURIComponent(sportKey)}` +
                `/events/${encodeURIComponent(eventId)}/odds/` +
                `?apiKey=${encodeURIComponent(apiKey)}` +
                `&regions=${encodeURIComponent(regions)}` +
                `&markets=${encodeURIComponent(markets)}` +
                `&oddsFormat=decimal` +
                `&dateFormat=iso`;

            const result = await fetchJsonHttps(
                'api.the-odds-api.com',
                path
            );

            const data = {
                success: true,
                provider: 'The Odds API',
                event: result.data,
                availableMarkets: availableMarketKeys,
                quota: {
                    remaining:
                        result.headers['x-requests-remaining'] || null,
                    used:
                        result.headers['x-requests-used'] || null,
                    last:
                        result.headers['x-requests-last'] || null
                }
            };

            ODDS_CACHE.set(cacheKey, {
                time: Date.now(),
                data
            });

            send(res, 200, data);
            return;
        }

        send(res, 404, {
            success: false,
            error: 'Unknown odds action'
        });

    } catch (error) {

        console.error(
            `Odds API ${action} error:`,
            error.message
        );

        send(res, 502, {
            success: false,
            provider: 'The Odds API',
            error: error.message
        });
    }
}

// ======================================================
// BASIC SERVER PAGE
// ======================================================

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
            '<p>Frontend: https://joskevbets.github.io/</p>' +
            '<p>Fixtures provider: SportScore</p>' +
            '<p>Odds provider: The Odds API</p>'
        );

        return true;
    }

    return false;
}

// ======================================================
// MAIN REQUEST HANDLER
// ======================================================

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

    if (
        url.pathname === '/' ||
        url.pathname === '/index.html'
    ) {
        serveStatic(req, res);
        return;
    }

    // ----------------------------------------------
    // HEALTH CHECK
    // ----------------------------------------------

    if (url.pathname === '/api/health') {

        send(res, 200, {
            ok: true,
            providers: {
                fixtures: 'SportScore',
                odds: 'The Odds API'
            },
            oddsConfigured: Boolean(process.env.ODDS_API_KEY),
            supportedSports: Array.from(
                SPORTScore_ALLOWED_SPORTS
            )
        });

        return;
    }

    // ----------------------------------------------
    // SPORTScore ROUTES
    // ----------------------------------------------

    const sportScoreMatch = url.pathname.match(
        /^\/api\/sportscore\/([a-z-]+)$/
    );

    if (sportScoreMatch) {

        await handleSportScore(
            url,
            res,
            sportScoreMatch[1].toLowerCase()
        );

        return;
    }

    // ----------------------------------------------
    // ODDS ROUTES
    // ----------------------------------------------

    const oddsRoute = url.pathname.match(
        /^\/api\/odds\/(find|event)$/
    );

    if (oddsRoute) {

        await handleOdds(
            url,
            res,
            oddsRoute[1]
        );

        return;
    }

    // ----------------------------------------------
    // RETIRED OLD ROUTES
    // ----------------------------------------------

    if (
        /^\/api\/sports\/[a-z0-9-]+\/events$/.test(url.pathname) ||
        url.pathname === '/api/football/match-details'
    ) {

        send(res, 410, {
            success: false,
            provider: 'SportScore',
            error: 'This legacy API-Football route has been retired. Use /api/sportscore/matches instead.'
        });

        return;
    }

    send(res, 404, {
        error: 'Route not found'
    });
}

// ======================================================
// START SERVER
// ======================================================

const server = http.createServer((req, res) => {

    handleRequest(req, res).catch(error => {

        console.error('Server error:', error);

        if (!res.headersSent) {

            send(res, 500, {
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

    console.log('Fixtures provider: SportScore');
    console.log('Odds provider: The Odds API');

    console.log(
        'Odds API key configured:',
        Boolean(process.env.ODDS_API_KEY)
    );
});