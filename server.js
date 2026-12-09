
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

// ======================================================
// THE ODDS API
// ======================================================

const SOCCER_MARKET_ALLOWLIST = new Set([
    'h2h', 'double_chance', 'btts', 'draw_no_bet', 'spreads', 'totals',
    'alternate_spreads', 'alternate_totals', 'team_totals',
    'alternate_team_totals', 'correct_score', 'correct_score_h1',
    'halftime_fulltime', 'h2h_h1', 'totals_h1', 'alternate_totals_corners',
    'alternate_spreads_corners', 'corners_1x2',
    'alternate_team_totals_corners', 'alternate_totals_cards',
    'alternate_spreads_cards'
]);

function closeTeamMatch(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;

    // Avoid matching very short names against unrelated clubs.
    return Math.min(a.length, b.length) >= 7 &&
        (a.includes(b) || b.includes(a));
}

function dayDistance(a, b) {
    if (!a || !b) return null;

    const ta = Date.parse(a);
    const tb = Date.parse(b);

    if (!Number.isFinite(ta) || !Number.isFinite(tb)) {
        return null;
    }

    return Math.abs(ta - tb) / 86400000;
}

function oddsQuota(headers) {
    return {
        remaining: headers['x-requests-remaining'] || null,
        used: headers['x-requests-used'] || null,
        last: headers['x-requests-last'] || null
    };
}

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
        // /api/odds/find?home=...&away=...&date=...&league=...
        // ----------------------------------------------

        if (action === 'find') {

            const home = normalizeTeamName(
                url.searchParams.get('home')
            );

            const away = normalizeTeamName(
                url.searchParams.get('away')
            );

            const targetDate = url.searchParams.get('date') || '';

            const targetLeague = normalizeTeamName(
                url.searchParams.get('league') || ''
            );

            if (!home || !away) {
                send(res, 400, {
                    success: false,
                    error: 'home and away are required'
                });
                return;
            }

            const cacheKey =
                `find:${home}:${away}:${targetDate.slice(0, 10)}:${targetLeague}`;

            const cached = ODDS_CACHE.get(cacheKey);

            if (
                cached &&
                Date.now() - cached.time < ODDS_CACHE_DURATION
            ) {
                send(res, 200, cached.data);
                return;
            }

            const sportsResult = await fetchJsonHttps(
                'api.the-odds-api.com',
                `/v4/sports/?apiKey=${encodeURIComponent(apiKey)}&all=true`
            );

            const soccerSports = (
                sportsResult.data || []
            ).filter(sport =>
                String(sport.key || '').startsWith('soccer_') &&
                sport.active !== false
            );

            const candidates = [];

            // Search all soccer competitions rather than stopping
            // at the first competition with a possible team match.

            for (const sport of soccerSports) {

                try {

                    const eventsResult = await fetchJsonHttps(
                        'api.the-odds-api.com',
                        `/v4/sports/${encodeURIComponent(sport.key)}/events/?apiKey=${encodeURIComponent(apiKey)}&dateFormat=iso`
                    );

                    for (const event of eventsResult.data || []) {

                        const eventHome = normalizeTeamName(
                            event.home_team
                        );

                        const eventAway = normalizeTeamName(
                            event.away_team
                        );

                        if (
                            !closeTeamMatch(eventHome, home) ||
                            !closeTeamMatch(eventAway, away)
                        ) {
                            continue;
                        }

                        const dateDiff = dayDistance(
                            event.commence_time,
                            targetDate
                        );

                        const leagueText = normalizeTeamName(
                            sport.title ||
                            sport.key.replace(/^soccer_/, '')
                        );

                        const leagueMatch = !!targetLeague &&
                            (
                                leagueText.includes(targetLeague) ||
                                targetLeague.includes(leagueText)
                            );

                        candidates.push({
                            id: event.id,
                            sportKey: sport.key,
                            sportTitle: sport.title || sport.key,
                            homeTeam: event.home_team,
                            awayTeam: event.away_team,
                            commenceTime: event.commence_time,
                            dateDifferenceDays: dateDiff,
                            leagueMatch
                        });
                    }

                } catch (error) {

                    console.log(
                        `Skipping ${sport.key}: ${error.message}`
                    );
                }
            }

            candidates.sort((a, b) => {

                const dateA = a.dateDifferenceDays == null
                    ? 999
                    : a.dateDifferenceDays;

                const dateB = b.dateDifferenceDays == null
                    ? 999
                    : b.dateDifferenceDays;

                if (dateA !== dateB) {
                    return dateA - dateB;
                }

                if (a.leagueMatch !== b.leagueMatch) {
                    return a.leagueMatch ? -1 : 1;
                }

                return Date.parse(a.commenceTime || 0) -
                    Date.parse(b.commenceTime || 0);
            });

            const result = {
                success: true,
                provider: 'The Odds API',
                matches: candidates.slice(0, 10)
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
        // /api/odds/event?sportKey=...&eventId=...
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

            const cacheKey =
                `event:${sportKey}:${eventId}:discovered-markets`;

            const cached = ODDS_CACHE.get(cacheKey);

            if (
                cached &&
                Date.now() - cached.time < ODDS_CACHE_DURATION
            ) {
                send(res, 200, cached.data);
                return;
            }

            // Discover the markets that bookmakers actually list
            // for this particular event.

            const marketPath =
                `/v4/sports/${encodeURIComponent(sportKey)}` +
                `/events/${encodeURIComponent(eventId)}/markets/` +
                `?apiKey=${encodeURIComponent(apiKey)}&regions=uk`;

            const discovered = await fetchJsonHttps(
                'api.the-odds-api.com',
                marketPath
            );

            const available = new Set();

            for (const bookmaker of discovered.data?.bookmakers || []) {

                for (const market of bookmaker.markets || []) {

                    if (
                        market.key &&
                        SOCCER_MARKET_ALLOWLIST.has(market.key)
                    ) {
                        available.add(market.key);
                    }
                }
            }

            // Request the featured match-winner market as well.
            available.add('h2h');

            const markets = [...available];

            const oddsPath =
                `/v4/sports/${encodeURIComponent(sportKey)}` +
                `/events/${encodeURIComponent(eventId)}/odds/` +
                `?apiKey=${encodeURIComponent(apiKey)}` +
                `&regions=uk` +
                `&markets=${encodeURIComponent(markets.join(','))}` +
                `&oddsFormat=decimal` +
                `&dateFormat=iso`;

            const oddsResult = await fetchJsonHttps(
                'api.the-odds-api.com',
                oddsPath
            );

            const data = {
                success: true,
                provider: 'The Odds API',
                event: oddsResult.data,
                availableMarkets: markets,
                quota: oddsQuota(oddsResult.headers),
                marketDiscoveryQuota: oddsQuota(discovered.headers)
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
