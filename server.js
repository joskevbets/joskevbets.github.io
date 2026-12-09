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

const ODDS_SPORTS_CACHE_MS = 10 * 60 * 1000;
const ODDS_EVENT_INDEX_CACHE_MS = 5 * 60 * 1000;
const ODDS_SPORT_ODDS_CACHE_MS = 55 * 1000;

const ODDS_SPORTS_CACHE = {
    expiresAt: 0,
    promise: null
};

const ODDS_EVENT_INDEX_CACHE = {
    expiresAt: 0,
    promise: null
};

const ODDS_SPORT_ODDS_CACHE = new Map();

// Cache only active soccer competitions.
async function getActiveSoccerSports(apiKey) {
    if (
        ODDS_SPORTS_CACHE.promise &&
        ODDS_SPORTS_CACHE.expiresAt > Date.now()
    ) {
        return ODDS_SPORTS_CACHE.promise;
    }

    const promise = fetchJsonHttps(
        'api.the-odds-api.com',
        `/v4/sports/?apiKey=${encodeURIComponent(apiKey)}`
    )
        .then(result =>
            (result.data || []).filter(sport =>
                sport &&
                sport.active !== false &&
                String(sport.key || '').startsWith('soccer_')
            )
        )
        .catch(error => {
            ODDS_SPORTS_CACHE.promise = null;
            ODDS_SPORTS_CACHE.expiresAt = 0;
            throw error;
        });

    ODDS_SPORTS_CACHE.promise = promise;
    ODDS_SPORTS_CACHE.expiresAt =
        Date.now() + ODDS_SPORTS_CACHE_MS;

    return promise;
}

// ======================================================
// ODDS EVENT CACHE
// ======================================================

async function getOddsEventsForSport(sportKey, apiKey) {
    const cached = ODDS_EVENTS_CACHE.get(sportKey);

    if (cached && cached.expiresAt > Date.now()) {
        return cached.promise;
    }

    const promise = fetchJsonHttps(
        'api.the-odds-api.com',
        `/v4/sports/${encodeURIComponent(sportKey)}/events/?apiKey=${encodeURIComponent(apiKey)}&dateFormat=iso`
    )
        .then(result => result.data || [])
        .catch(error => {
            ODDS_EVENTS_CACHE.delete(sportKey);
            throw error;
        });

    ODDS_EVENTS_CACHE.set(sportKey, {
        promise,
        expiresAt: Date.now() + ODDS_EVENT_INDEX_CACHE_MS
    });

    return promise;
}

// ======================================================
// BUILD SOCCER EVENT INDEX
// ======================================================

async function getSoccerEventIndex(apiKey) {
    if (
        ODDS_EVENT_INDEX_CACHE.promise &&
        ODDS_EVENT_INDEX_CACHE.expiresAt > Date.now()
    ) {
        return ODDS_EVENT_INDEX_CACHE.promise;
    }

    const promise = (async () => {
        const sports = await getActiveSoccerSports(apiKey);
        const events = [];

        let next = 0;

        const workers = Array.from(
            {
                length: Math.min(8, Math.max(1, sports.length))
            },
            async () => {
                while (next < sports.length) {
                    const sport = sports[next++];

                    try {
                        const list = await getOddsEventsForSport(
                            sport.key,
                            apiKey
                        );

                        for (const event of list) {
                            events.push({
                                ...event,
                                sport_key: sport.key,
                                sport_title: sport.title
                            });
                        }
                    } catch (error) {
                        console.warn(
                            `Odds event index skipped ${sport.key}:`,
                            error.message
                        );
                    }
                }
            }
        );

        await Promise.all(workers);

        return {
            sports,
            events
        };
    })().catch(error => {
        ODDS_EVENT_INDEX_CACHE.promise = null;
        ODDS_EVENT_INDEX_CACHE.expiresAt = 0;
        throw error;
    });

    ODDS_EVENT_INDEX_CACHE.promise = promise;
    ODDS_EVENT_INDEX_CACHE.expiresAt =
        Date.now() + ODDS_EVENT_INDEX_CACHE_MS;

    return promise;
}

// ======================================================
// MARKETS
// ======================================================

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
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Accept'
    });

    res.end(JSON.stringify(data));
}

// ======================================================
// HTTPS JSON REQUEST
// ======================================================

function fetchJsonHttps(hostname, path, headers = {}) {
    return new Promise((resolve, reject) => {
        const request = https.request(
            {
                hostname,
                path,
                method: 'GET',
                headers: {
                    'Accept': 'application/json',
                    'User-Agent': 'JOSKEV-SPORTS/1.0',
                    ...headers
                }
            },
            response => {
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
                        reject(
                            new Error(
                                'Provider returned a non-JSON response'
                            )
                        );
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
            }
        );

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

// ======================================================
// SPORTScore HANDLER
// ======================================================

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
            supportedSports: Array.from(
                SPORTScore_ALLOWED_SPORTS
            )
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

        if (
            !/^\d{4}-\d{2}-\d{2}$/.test(
                params.get('date')
            )
        ) {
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

    if (
        endpoint === 'matches' &&
        !params.has('limit')
    ) {
        params.set('limit', '50');
    }

    if (params.has('limit')) {
        const limit = Number(params.get('limit'));
        const maximum =
            endpoint === 'fixtures' ? 500 : 50;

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

    if (
        endpoint === 'tracker' &&
        !params.has('id')
    ) {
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
// READ JSON REQUEST BODY
// ======================================================

function readJsonBody(req, maxBytes = 128 * 1024) {
    return new Promise((resolve, reject) => {
        let body = '';
        let size = 0;

        req.setEncoding('utf8');

        req.on('data', chunk => {
            size += Buffer.byteLength(chunk, 'utf8');

            if (size > maxBytes) {
                reject(
                    new Error('Request body is too large.')
                );
                req.destroy();
                return;
            }

            body += chunk;
        });

        req.on('end', () => {
            try {
                resolve(body ? JSON.parse(body) : {});
            } catch {
                reject(
                    new Error('Request body must be valid JSON.')
                );
            }
        });

        req.on('error', reject);
    });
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
    const left = normalizeTeamName(a)
        .split(' ')
        .filter(Boolean);

    const right = normalizeTeamName(b)
        .split(' ')
        .filter(Boolean);

    if (!left.length || !right.length) return 0;

    const leftSet = new Set(left);
    const rightSet = new Set(right);

    const overlap = [...leftSet].filter(
        token => rightSet.has(token)
    ).length;

    const containment =
        left.join(' ').includes(right.join(' ')) ||
        right.join(' ').includes(left.join(' '));

    const dice =
        (2 * overlap) / (leftSet.size + rightSet.size);

    return containment
        ? Math.max(dice, 0.92)
        : dice;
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
// FIND THE BEST MATCH
// ======================================================

function findBestEventForFixture(fixture, events) {
    const kickoffMs = fixture.kickoff
        ? Date.parse(fixture.kickoff)
        : NaN;

    let best = null;

    for (const event of events) {
        const nameScore = eventTeamScore(
            event,
            fixture.home,
            fixture.away
        );

        if (nameScore < 0.72) continue;

        const eventMs = Date.parse(
            event.commence_time || ''
        );

        const hoursAway =
            Number.isFinite(kickoffMs) &&
            Number.isFinite(eventMs)
                ? Math.abs(eventMs - kickoffMs) / 3600000
                : null;

        if (
            hoursAway !== null &&
            hoursAway > 48
        ) {
            continue;
        }

        const dateScore = hoursAway === null
            ? 0
            : Math.max(0, 1 - hoursAway / 48);

        const score =
            nameScore * 0.8 + dateScore * 0.2;

        if (!best || score > best.score) {
            best = {
                id: event.id,
                sportKey: event.sport_key,
                sportTitle: event.sport_title,
                homeTeam: event.home_team,
                awayTeam: event.away_team,
                commenceTime: event.commence_time,
                score,
                nameScore,
                hoursAway
            };
        }
    }

    return best;
}

// ======================================================
// BULK 1X2 ODDS REQUEST
// ======================================================

async function fetchSportH2HOdds(
    sportKey,
    eventIds,
    apiKey,
    regions
) {
    const ids = [...new Set(eventIds)]
        .filter(Boolean)
        .sort();

    if (!ids.length) return [];

    const cacheKey =
        `${sportKey}:${regions}:${ids.join(',')}`;

    const cached = ODDS_SPORT_ODDS_CACHE.get(cacheKey);

    if (
        cached &&
        cached.expiresAt > Date.now()
    ) {
        return cached.promise;
    }

    const params = new URLSearchParams({
        apiKey,
        regions,
        markets: 'h2h',
        oddsFormat: 'decimal',
        dateFormat: 'iso',
        eventIds: ids.join(',')
    });

    const promise = fetchJsonHttps(
        'api.the-odds-api.com',
        `/v4/sports/${encodeURIComponent(sportKey)}/odds/?${params.toString()}`
    )
        .then(result => result.data || [])
        .catch(error => {
            ODDS_SPORT_ODDS_CACHE.delete(cacheKey);
            throw error;
        });

    ODDS_SPORT_ODDS_CACHE.set(cacheKey, {
        promise,
        expiresAt: Date.now() + ODDS_SPORT_ODDS_CACHE_MS
    });

    return promise;
}

// ======================================================
// BULK ODDS BOARD
// POST /api/odds/board
// ======================================================

async function handleOddsBoard(req, res) {
    const apiKey = process.env.ODDS_API_KEY;

    if (!apiKey) {
        send(res, 503, {
            success: false,
            provider: 'The Odds API',
            error: 'ODDS_API_KEY is missing from Render environment variables.'
        });
        return;
    }

    let body;

    try {
        body = await readJsonBody(req);
    } catch (error) {
        send(res, 400, {
            success: false,
            error: error.message
        });
        return;
    }

    const fixtures = Array.isArray(body.fixtures)
        ? body.fixtures.slice(0, 120)
        : [];

    if (!fixtures.length) {
        send(res, 400, {
            success: false,
            error: 'fixtures must be a non-empty array.'
        });
        return;
    }

    const cleanFixtures = fixtures.map((fixture, index) => ({
        fixtureId: String(
            fixture.id || index
        ).slice(0, 100),

        home: String(
            fixture.home || ''
        ).trim().slice(0, 120),

        away: String(
            fixture.away || ''
        ).trim().slice(0, 120),

        kickoff: String(
            fixture.kickoff || ''
        ).trim().slice(0, 50)

    })).filter(
        fixture => fixture.home && fixture.away
    );

    if (!cleanFixtures.length) {
        send(res, 400, {
            success: false,
            error: 'Each fixture requires home and away team names.'
        });
        return;
    }

    try {
        const index = await getSoccerEventIndex(apiKey);

        const matched = cleanFixtures.map(fixture => ({
            fixtureId: fixture.fixtureId,
            fixture,
            match: findBestEventForFixture(
                fixture,
                index.events
            )
        }));

        const grouped = new Map();

        for (const item of matched) {
            if (!item.match) continue;

            if (!grouped.has(item.match.sportKey)) {
                grouped.set(item.match.sportKey, []);
            }

            grouped.get(item.match.sportKey).push(
                item.match.id
            );
        }

        const regions =
            String(process.env.ODDS_REGIONS || 'uk,eu').trim() ||
            'uk,eu';

        const oddsByEventId = new Map();
        const groups = [...grouped.entries()];

        let groupIndex = 0;

        const workers = Array.from(
            {
                length: Math.min(
                    4,
                    Math.max(1, groups.length)
                )
            },
            async () => {
                while (groupIndex < groups.length) {
                    const [sportKey, ids] =
                        groups[groupIndex++];

                    const chunks = [];

                    for (
                        let i = 0;
                        i < ids.length;
                        i += 25
                    ) {
                        chunks.push(ids.slice(i, i + 25));
                    }

                    for (const chunk of chunks) {
                        try {
                            const odds = await fetchSportH2HOdds(
                                sportKey,
                                chunk,
                                apiKey,
                                regions
                            );

                            for (const event of odds) {
                                oddsByEventId.set(
                                    String(event.id),
                                    event
                                );
                            }

                        } catch (error) {
                            console.warn(
                                `Bulk h2h odds skipped ${sportKey}:`,
                                error.message
                            );
                        }
                    }
                }
            }
        );

        await Promise.all(workers);

        const results = matched.map(item => {
            const matchedEvent = item.match;

            const oddsEvent = matchedEvent
                ? oddsByEventId.get(
                    String(matchedEvent.id)
                )
                : null;

            return {
                fixtureId: item.fixtureId,

                found: Boolean(
                    oddsEvent &&
                    Array.isArray(oddsEvent.bookmakers) &&
                    oddsEvent.bookmakers.length
                ),

                event: oddsEvent || null,
                matchedEvent: matchedEvent || null
            };
        });

        const priced = results.filter(
            item => item.found
        ).length;

        send(res, 200, {
            success: true,
            provider: 'The Odds API',
            checked: results.length,
            priced,
            unavailable: results.length - priced,
            matches: results
        });

    } catch (error) {
        console.error(
            'Odds board error:',
            error.message
        );

        send(res, 502, {
            success: false,
            provider: 'The Odds API',
            error:
                error.message ||
                'Unable to load bookmaker odds.'
        });
    }
}

// ======================================================
// THE ODDS API HANDLER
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
        // GET /api/odds/find
        // ----------------------------------------------

        if (action === 'find') {
            const homeRaw = String(
                url.searchParams.get('home') || ''
            ).trim();

            const awayRaw = String(
                url.searchParams.get('away') || ''
            ).trim();

            const home = normalizeTeamName(homeRaw);
            const away = normalizeTeamName(awayRaw);

            const kickoffRaw = String(
                url.searchParams.get('kickoff') || ''
            ).trim();

            const kickoffMs = kickoffRaw
                ? Date.parse(kickoffRaw)
                : NaN;

            if (!home || !away) {
                send(res, 400, {
                    success: false,
                    error: 'home and away are required'
                });
                return;
            }

            const cacheKey =
                `find:${home}:${away}:` +
                `${
                    Number.isFinite(kickoffMs)
                        ? new Date(kickoffMs)
                            .toISOString()
                            .slice(0, 10)
                        : 'any'
                }`;

            const cached = ODDS_CACHE.get(cacheKey);

            if (
                cached &&
                Date.now() - cached.time < ODDS_CACHE_DURATION
            ) {
                send(res, 200, cached.data);
                return;
            }

            const index = await getSoccerEventIndex(apiKey);

            const fixture = {
                home: homeRaw,
                away: awayRaw,

                kickoff: Number.isFinite(kickoffMs)
                    ? new Date(kickoffMs).toISOString()
                    : ''
            };

            const best = findBestEventForFixture(
                fixture,
                index.events
            );

            const candidates = best ? [best] : [];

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
        // GET /api/odds/event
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

            const regions =
                String(process.env.ODDS_REGIONS || 'uk,eu').trim() ||
                'uk,eu';

            const marketListResult = await fetchJsonHttps(
                'api.the-odds-api.com',
                `/v4/sports/${encodeURIComponent(sportKey)}/events/${encodeURIComponent(eventId)}/markets/?apiKey=${encodeURIComponent(apiKey)}&regions=${encodeURIComponent(regions)}&dateFormat=iso`
            );

            const availableMarketKeys = [
                ...new Set(
                    (
                        marketListResult.data?.bookmakers || []
                    )
                        .flatMap(
                            bookmaker => bookmaker.markets || []
                        )
                        .map(market => market.key)
                        .filter(
                            key =>
                                typeof key === 'string' &&
                                /^[a-z0-9_]+$/.test(key)
                        )
                )
            ];

            const markets = (
                availableMarketKeys.length
                    ? availableMarketKeys
                    : SOCCER_MARKETS
            ).join(',');

            const cacheKey =
                `event:${sportKey}:${eventId}:${regions}:${markets}`;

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
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Accept',
            'Access-Control-Max-Age': '86400'
        });

        res.end();
        return;
    }

    const url = new URL(
        req.url,
        `http://${req.headers.host}`
    );

    const isOddsBoardPost =
        req.method === 'POST' &&
        url.pathname === '/api/odds/board';

    if (
        req.method !== 'GET' &&
        !isOddsBoardPost
    ) {
        send(res, 405, {
            error: 'Method not allowed'
        });
        return;
    }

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

            oddsConfigured: Boolean(
                process.env.ODDS_API_KEY
            ),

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
    // BULK ODDS BOARD
    // ----------------------------------------------

    if (
        url.pathname === '/api/odds/board' &&
        req.method === 'POST'
    ) {
        await handleOddsBoard(req, res);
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