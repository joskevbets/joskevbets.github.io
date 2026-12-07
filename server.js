
'use strict';

const http = require('http');
const https = require('https');

const PORT = process.env.PORT || 10000;
const API_KEY = process.env.API_SPORTS_KEY;

const ALLOWED_ORIGIN = 'https://joskevbets.github.io';

const CACHE_DURATION = 15 * 60 * 1000;
const DETAILS_CACHE_DURATION = 15 * 60 * 1000;
const DAILY_LIMIT_COOLDOWN = 12 * 60 * 60 * 1000;

const cache = new Map();
let providerQuotaBlockedUntil = 0;
let providerQuotaMessage = null;

const SPORTS = {
    football: { host: 'v3.football.api-sports.io', path: '/fixtures' },
    basketball: { host: 'v1.basketball.api-sports.io', path: '/games' },
    baseball: { host: 'v1.baseball.api-sports.io', path: '/games' },
    formula1: { host: 'v1.formula-1.api-sports.io', path: '/races' },
    handball: { host: 'v1.handball.api-sports.io', path: '/games' },
    hockey: { host: 'v1.hockey.api-sports.io', path: '/games' },
    mma: { host: 'v1.mma.api-sports.io', path: '/fights' },
    nfl: { host: 'v1.american-football.api-sports.io', path: '/games' },
    rugby: { host: 'v1.rugby.api-sports.io', path: '/games' },
    volleyball: { host: 'v1.volleyball.api-sports.io', path: '/games' },
    afl: { host: 'v1.afl.api-sports.io', path: '/games' }
};

const FREE_PLAN_SEASONS = [2024, 2023, 2022];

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

function fetchApi(host, path) {
    if (isProviderQuotaBlocked()) {
        const error = new Error(providerQuotaMessage || 'Daily API request limit reached');
        error.code = 'DAILY_API_LIMIT';
        return Promise.reject(error);
    }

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
                    reject(new Error('Invalid response from sports provider'));
                    return;
                }

                if (response.statusCode < 200 || response.statusCode >= 300) {
                    reject(new Error(parsed.message || `Provider returned ${response.statusCode}`));
                    return;
                }

                if (parsed.errors && Object.keys(parsed.errors).length) {
                    const errorText = JSON.stringify(parsed.errors);
                    const lowerError = errorText.toLowerCase();

                    const quotaError =
                        lowerError.includes('request limit for the day') ||
                        lowerError.includes('daily request limit') ||
                        lowerError.includes('quota exceeded') ||
                        lowerError.includes('too many requests');

                    const error = new Error(errorText);

                    if (quotaError) {
                        error.code = 'DAILY_API_LIMIT';
                        blockProviderForDailyLimit(errorText);
                    }

                    reject(error);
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

function cachedResult(key, duration) {
    const item = cache.get(key);

    if (item && Date.now() - item.time < duration) {
        return item.data;
    }

    return null;
}

function staleCachedResult(key) {
    const item = cache.get(key);
    return item ? item.data : null;
}

function saveCache(key, data) {
    cache.set(key, {
        time: Date.now(),
        data
    });
}

function isProviderQuotaBlocked() {
    return Date.now() < providerQuotaBlockedUntil;
}

function blockProviderForDailyLimit(message) {
    providerQuotaBlockedUntil = Date.now() + DAILY_LIMIT_COOLDOWN;
    providerQuotaMessage = message || 'Daily API request limit reached';
    console.error('API-FOOTBALL DAILY LIMIT: pausing provider requests for 12 hours');
}

function quotaRetryMinutes() {
    return Math.max(1, Math.ceil((providerQuotaBlockedUntil - Date.now()) / 60000));
}


// SPORTScore public API (no API key).
// This test integration returns the provider's raw JSON until its live schema is verified.

const SPORTScore_BASE = 'https://sportscore.com';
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

function fetchSportScore(path) {
    return new Promise((resolve, reject) => {
        const request = https.request({
            hostname: 'sportscore.com',
            path,
            method: 'GET',
            headers: {
                'Accept': 'application/json',
                'User-Agent': 'JOSKEV-SPORTS/1.0'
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
                    reject(new Error('SportScore returned a non-JSON response'));
                    return;
                }

                if (response.statusCode < 200 || response.statusCode >= 300) {
                    reject(new Error(`SportScore returned HTTP ${response.statusCode}: ${body.slice(0, 300)}`));
                    return;
                }

                resolve(parsed);
            });
        });

        request.setTimeout(15000, () => {
            request.destroy(new Error('SportScore request timed out'));
        });

        request.on('error', reject);
        request.end();
    });
}

async function handleSportScore(url, res, endpoint) {
    if (!SPORTScore_ENDPOINTS.has(endpoint)) {
        send(res, 404, {
            success: false,
            error: 'Unsupported SportScore endpoint'
        });
        return;
    }

    const sport = String(url.searchParams.get('sport') || 'football').toLowerCase();

    if (!SPORTScore_ALLOWED_SPORTS.has(sport)) {
        send(res, 400, {
            success: false,
            error: 'SportScore currently supports football, basketball, cricket and tennis.',
            supportedSports: Array.from(SPORTScore_ALLOWED_SPORTS)
        });
        return;
    }

    const params = new URLSearchParams({
        sport,
        src: 'joskevbets.github.io'
    });

    const allowedParams = ['id', 'slug', 'limit', 'stat'];

    for (const name of allowedParams) {
        const value = url.searchParams.get(name);

        if (value !== null && value !== '') {
            params.set(name, value);
        }
    }

    if (endpoint === 'matches' && !params.has('limit')) {
        params.set('limit', '50');
    }

    if (params.has('limit')) {
        const limit = Number(params.get('limit'));

        if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
            send(res, 400, {
                success: false,
                error: 'limit must be an integer from 1 to 50'
            });
            return;
        }
    }

    if (endpoint === 'match' && !params.has('id') && !params.has('slug')) {
        send(res, 400, {
            success: false,
            error: 'The match endpoint requires id or slug'
        });
        return;
    }

    if (
        ['team', 'standings', 'topscorers', 'player', 'leaders', 'team-leaders', 'bracket'].includes(endpoint) &&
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

    const cacheKey = `sportscore:${endpoint}:${params.toString()}`;
    const cached = SPORTScore_CACHE.get(cacheKey);

    if (cached && Date.now() - cached.time < SPORTScore_CACHE_DURATION) {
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
        const data = await fetchSportScore(
            `/api/widget/${endpoint}/?${params.toString()}`
        );

        SPORTScore_CACHE.set(cacheKey, {
            time: Date.now(),
            data
        });

        send(res, 200, {
            ...data,
            _joskev: {
                provider: 'SportScore',
                cached: false,
                fetchedAt: new Date().toISOString()
            }
        });

    } catch (error) {
        console.error(`SportScore ${endpoint} error:`, error.message);

        send(res, 502, {
            success: false,
            provider: 'SportScore',
            error: 'Unable to retrieve data from SportScore',
            details: error.message
        });
    }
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
    const force = url.searchParams.get('refresh') === '1';

    if (isProviderQuotaBlocked()) {
        const stale = staleCachedResult(key);

        if (stale) {
            send(res, 200, {
                ...stale,
                stale: true,
                quotaLimited: true,
                notice: 'Showing the last successfully cached fixtures because the sports data provider daily limit has been reached.'
            });
            return;
        }

        send(res, 429, {
            success: false,
            error: 'The sports data provider daily request limit has been reached.',
            quotaLimited: true,
            retryAfterMinutes: quotaRetryMinutes(),
            details: providerQuotaMessage || 'Daily API request limit reached',
            sport,
            date
        });
        return;
    }

    if (!force) {
        const cached = cachedResult(key, CACHE_DURATION);

        if (cached) {
            send(res, 200, cached);
            return;
        }
    }

    const query = new URLSearchParams({
        date
    });

    if (sport === 'football') {
        query.set('timezone', 'Africa/Nairobi');
    }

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
        console.error(`Events error (${sport}):`, error.message);

        if (error.code === 'DAILY_API_LIMIT') {
            blockProviderForDailyLimit(error.message);

            const stale = staleCachedResult(key);

            if (stale) {
                send(res, 200, {
                    ...stale,
                    stale: true,
                    quotaLimited: true,
                    notice: 'Showing the last successfully cached fixtures because the sports data provider daily limit has been reached.'
                });
                return;
            }

            send(res, 429, {
                success: false,
                error: 'The sports data provider daily request limit has been reached.',
                quotaLimited: true,
                retryAfterMinutes: quotaRetryMinutes(),
                details: error.message,
                sport,
                date
            });
            return;
        }

        const stale = staleCachedResult(key);

        if (stale) {
            send(res, 200, {
                ...stale,
                stale: true,
                notice: 'Showing the last successfully cached fixtures because fresh data is temporarily unavailable.'
            });
            return;
        }

        send(res, 502, {
            error: 'Unable to retrieve sports data',
            details: error.message,
            sport,
            date
        });
    }
}

function hasData(value) {
    if (Array.isArray(value)) return value.length > 0;
    if (value && typeof value === 'object') return Object.keys(value).length > 0;
    return Boolean(value);
}

function isCompletedFixture(fixture) {
    const status = String(fixture?.fixture?.status?.short || '').toUpperCase();
    const completed = ['FT', 'AET', 'PEN'];
    const home = fixture?.goals?.home;
    const away = fixture?.goals?.away;

    return completed.includes(status) &&
        home !== null && home !== undefined &&
        away !== null && away !== undefined;
}

function fixtureDateValue(fixture) {
    const value = fixture?.fixture?.date;
    const time = value ? new Date(value).getTime() : 0;

    return Number.isFinite(time) ? time : 0;
}

function isUsableStatistics(data) {
    const played = Number(data?.fixtures?.played?.total);

    return Number.isFinite(played) && played > 0;
}

function isUsableStandings(data) {
    const standings = data?.[0]?.league?.standings?.[0];

    return Array.isArray(standings) && standings.length > 0;
}

async function fetchFootballDetailsForSeason(name, home, away, league, season) {
    const host = SPORTS.football.host;
    let path;

    if (name === 'headToHead') {
        path = `/fixtures/headtohead?h2h=${home}-${away}`;
    } else if (name === 'homeForm') {
        path = `/fixtures?team=${home}&season=${season}&timezone=Africa%2FNairobi`;
    } else if (name === 'awayForm') {
        path = `/fixtures?team=${away}&season=${season}&timezone=Africa%2FNairobi`;
    } else if (name === 'homeStatistics') {
        path = `/teams/statistics?league=${league}&season=${season}&team=${home}`;
    } else if (name === 'awayStatistics') {
        path = `/teams/statistics?league=${league}&season=${season}&team=${away}`;
    } else if (name === 'standings') {
        path = `/standings?league=${league}&season=${season}`;
    } else {
        throw new Error(`Unsupported match detail type: ${name}`);
    }

    const result = await fetchApi(host, path);

    const response = Array.isArray(result.response)
        ? result.response
        : (result.response && typeof result.response === 'object'
            ? [result.response]
            : []);

    if (name === 'headToHead') {
        return response
            .filter(isCompletedFixture)
            .sort((a, b) => fixtureDateValue(b) - fixtureDateValue(a));
    }

    if (name === 'homeForm' || name === 'awayForm') {
        return response
            .filter(isCompletedFixture)
            .sort((a, b) => fixtureDateValue(b) - fixtureDateValue(a))
            .slice(0, 5);
    }

    if (name === 'homeStatistics' || name === 'awayStatistics') {
        return isUsableStatistics(response[0]) ? response : [];
    }

    if (name === 'standings') {
        return isUsableStandings(response) ? response : [];
    }

    return response;
}

async function fetchWithSeasonFallback(name, home, away, league, requestedSeason) {
    const seasons = [
        Number(requestedSeason),
        ...FREE_PLAN_SEASONS
    ].filter((season, index, array) =>
        Number.isInteger(season) && array.indexOf(season) === index
    );

    const attempts = [];

    for (const season of seasons) {
        try {
            const data = await fetchFootballDetailsForSeason(
                name,
                home,
                away,
                league,
                season
            );

            if (hasData(data)) {
                return {
                    success: true,
                    data,
                    season,
                    historical: season !== Number(requestedSeason),
                    message: null
                };
            }

            attempts.push({
                season,
                message: 'No eligible data returned'
            });

        } catch (error) {
            attempts.push({
                season,
                message: error.message
            });

            console.error(
                `MATCH DETAILS ERROR (${name}, ${season}):`,
                error.message
            );
        }
    }

    return {
        success: false,
        data: [],
        season: null,
        historical: false,
        message: attempts.map(item =>
            `${item.season}: ${item.message}`
        ).join(' | ')
    };
}

async function handleFootballDetails(url, res) {
    const home = url.searchParams.get('home');
    const away = url.searchParams.get('away');
    const league = url.searchParams.get('league');
    const season = url.searchParams.get('season');

    if (
        !/^\d+$/.test(home || '') ||
        !/^\d+$/.test(away || '') ||
        !/^\d+$/.test(league || '') ||
        !/^\d{4}$/.test(season || '')
    ) {
        send(res, 400, {
            error: 'Valid home, away, league and season IDs are required.'
        });
        return;
    }

    const key = `details:${home}:${away}:${league}:${season}`;
    const cached = cachedResult(key, DETAILS_CACHE_DURATION);

    if (cached) {
        send(res, 200, cached);
        return;
    }

    console.log(
        'MATCH DETAILS REQUEST:',
        JSON.stringify({ home, away, league, season })
    );

    const details = {};
    const availability = {};
    const diagnostics = {};
    const actualSeasons = {};

    try {
        const h2h = await fetchFootballDetailsForSeason(
            'headToHead',
            home,
            away,
            league,
            season
        );

        details.headToHead = h2h;
        availability.headToHead = h2h.length > 0;

        diagnostics.headToHead = {
            success: true,
            records: h2h.length,
            message: h2h.length
                ? null
                : 'No completed head-to-head results available'
        };

    } catch (error) {
        details.headToHead = [];
        availability.headToHead = false;

        diagnostics.headToHead = {
            success: false,
            message: error.message
        };

        console.error(
            'MATCH DETAILS ERROR (headToHead):',
            error.message
        );
    }

    const names = [
        'homeForm',
        'awayForm',
        'homeStatistics',
        'awayStatistics',
        'standings'
    ];

    const results = await Promise.all(
        names.map(name =>
            fetchWithSeasonFallback(
                name,
                home,
                away,
                league,
                season
            )
        )
    );

    names.forEach((name, index) => {
        const result = results[index];

        details[name] = result.data;
        availability[name] = result.success;

        diagnostics[name] = {
            success: result.success,
            message: result.message,
            records: Array.isArray(result.data)
                ? result.data.length
                : 0,
            seasonUsed: result.season,
            historical: result.historical
        };

        if (result.season !== null) {
            actualSeasons[name] = result.season;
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
        actualSeasons,
        updatedAt: new Date().toISOString()
    };

    if (Object.values(details).some(hasData)) {
        saveCache(key, result);
    }

    send(res, 200, result);
}

async function handleRequest(req, res) {
    const origin = req.headers.origin;

    if (origin && origin !== ALLOWED_ORIGIN) {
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

    if (url.pathname === '/' || url.pathname === '/index.html') {
        serveStatic(req, res);
        return;
    }

    if (url.pathname === '/api/health') {
        send(res, 200, {
            ok: true,
            apiKeyConfigured: Boolean(API_KEY),
            sports: Object.keys(SPORTS)
        });

        return;
    }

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

    if (!API_KEY) {
        send(res, 500, {
            error: 'API_SPORTS_KEY is not configured on Render'
        });

        return;
    }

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

    if (url.pathname === '/api/football/match-details') {
        await handleFootballDetails(url, res);
        return;
    }

    send(res, 404, {
        error: 'Route not found'
    });
}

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

    console.log(
        `API key configured: ${Boolean(API_KEY)}`
    );
});
