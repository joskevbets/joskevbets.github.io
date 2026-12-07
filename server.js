'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const PORT = Number(process.env.PORT || 3000);
const API_KEY = process.env.API_SPORTS_KEY;
const ROOT = __dirname;
const CACHE_TTL_MS = 60 * 1000;
const cache = new Map();

// API-Sports hosts and read-only fixture endpoints.
const PROVIDERS = {
  football:    { host: 'v3.football.api-sports.io', endpoint: '/fixtures' },
  basketball:  { host: 'v1.basketball.api-sports.io', endpoint: '/games' },
  nba:         { host: 'v1.basketball.api-sports.io', endpoint: '/games' },
  baseball:    { host: 'v1.baseball.api-sports.io', endpoint: '/games' },
  formula1:    { host: 'v1.formula-1.api-sports.io', endpoint: '/races' },
  handball:    { host: 'v1.handball.api-sports.io', endpoint: '/games' },
  hockey:      { host: 'v1.hockey.api-sports.io', endpoint: '/games' },
  mma:         { host: 'v1.mma.api-sports.io', endpoint: '/fights' },
  nfl:         { host: 'v1.american-football.api-sports.io', endpoint: '/games' },
  rugby:       { host: 'v1.rugby.api-sports.io', endpoint: '/games' },
  volleyball:  { host: 'v1.volleyball.api-sports.io', endpoint: '/games' },
  afl:         { host: 'v1.afl.api-sports.io', endpoint: '/games' }
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

function send(res, status, data, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers
  });

  res.end(JSON.stringify(data));
}

function serveFile(req, res, pathname) {
  const requested = pathname === '/' ? '/index.html' : pathname;
  const file = path.resolve(ROOT, '.' + requested);

  if (!file.startsWith(ROOT + path.sep)) {
    return send(res, 403, { message: 'Forbidden' });
  }

  fs.readFile(file, (err, bytes) => {
    if (err) {
      return send(res, 404, { message: 'Not found' });
    }

    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });

    res.end(bytes);
  });
}

async function handleEvents(res, url, sport) {
  const provider = PROVIDERS[sport];

  if (!provider) {
    return send(res, 404, {
      message: 'This sport is not configured.'
    });
  }

  if (!API_KEY) {
    return send(res, 503, {
      message: 'API key is not configured on the server. Set API_SPORTS_KEY in your environment, then restart the server.'
    });
  }

  const date = url.searchParams.get('date');

  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return send(res, 400, {
      message: 'A valid date=YYYY-MM-DD is required.'
    });
  }

  const key = `${sport}:${date}`;
  const force = url.searchParams.get('refresh') === '1';
  const cached = cache.get(key);

  if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return send(res, 200, cached.data, {
      'X-Data-Cache': 'HIT'
    });
  }

  const apiUrl = new URL(
    `https://${provider.host}${provider.endpoint}`
  );

  apiUrl.searchParams.set('date', date);
  apiUrl.searchParams.set('timezone', 'Africa/Nairobi');

  try {
    const upstream = await fetch(apiUrl, {
      headers: {
        'x-apisports-key': API_KEY,
        'Accept': 'application/json'
      },
      signal: AbortSignal.timeout(15000)
    });

    const raw = await upstream.json().catch(() => ({}));

    if (!upstream.ok) {
      const message = Array.isArray(raw.errors)
        ? raw.errors.join('; ')
        : (raw.message || `API-SPORTS returned HTTP ${upstream.status}`);

      return send(res, upstream.status, {
        message: message || 'The sports data provider rejected the request.',
        provider: sport
      });
    }

    if (
      raw.errors &&
      (Array.isArray(raw.errors)
        ? raw.errors.length
        : Object.keys(raw.errors).length)
    ) {
      const errors = Array.isArray(raw.errors)
        ? raw.errors.join('; ')
        : JSON.stringify(raw.errors);

      return send(res, 502, {
        message: `API-SPORTS error: ${errors}`
      });
    }

    cache.set(key, {
      at: Date.now(),
      data: raw
    });

    return send(res, 200, raw, {
      'X-Data-Cache': 'MISS'
    });

  } catch (error) {
    return send(res, 502, {
      message: error.name === 'TimeoutError'
        ? 'The API request timed out. Please try again.'
        : 'Could not connect to API-SPORTS. Check the server internet connection.'
    });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(
    req.url,
    `http://${req.headers.host || 'localhost'}`
  );

  if (req.method !== 'GET') {
    return send(res, 405, {
      message: 'Only GET requests are supported.'
    }, {
      'Allow': 'GET'
    });
  }

  if (url.pathname === '/api/health') {
    return send(res, 200, {
      ok: true,
      apiKeyConfigured: Boolean(API_KEY)
    });
  }

  const match = url.pathname.match(
    /^\/api\/sports\/([a-z0-9-]+)\/events$/
  );

  if (match) {
    return handleEvents(res, url, match[1]);
  }

  return serveFile(req, res, decodeURIComponent(url.pathname));
});

server.listen(PORT, () => {
  console.log(
    `JOSKEV SPORTS running at http://localhost:${PORT}`
  );

  if (!API_KEY) {
    console.warn(
      'API_SPORTS_KEY is not set. Add it to your environment before loading matches.'
    );
  }
});