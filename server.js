"use strict";

const http = require("http");
const https = require("https");

const PORT = process.env.PORT || 10000;
const ALLOWED_ORIGIN = "https://joskevbets.github.io";
const SPORTScore_CACHE_DURATION = 60 * 1000;
const SPORTScore_CACHE = new Map();

const SPORTScore_ALLOWED_SPORTS = new Set([
    "football",
    "basketball",
    "cricket",
    "tennis"
]);

const SPORTScore_ENDPOINTS = new Set([
    "matches",
    "fixtures",
    "match",
    "team",
    "standings",
    "topscorers",
    "player",
    "leaders",
    "team-leaders",
    "bracket",
    "tracker"
]);

// ======================================================
// RESPONSE HELPER
// ======================================================

function send(res, status, data) {
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Accept"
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
            method: "GET",
            headers: {
                Accept: "application/json",
                "User-Agent": "JOSKEV-SPORTS/1.0",
                ...headers
            }
        }, response => {
            let body = "";

            response.setEncoding("utf8");

            response.on("data", chunk => {
                body += chunk;
            });

            response.on("end", () => {
                let data;

                try {
                    data = JSON.parse(body);
                } catch {
                    const error = new Error(
                        `SportScore returned a non-JSON response (HTTP ${response.statusCode}).`
                    );

                    error.statusCode = response.statusCode;
                    reject(error);
                    return;
                }

                if (
                    response.statusCode < 200 ||
                    response.statusCode >= 300
                ) {
                    const error = new Error(
                        data.message ||
                        data.error ||
                        `SportScore HTTP ${response.statusCode}`
                    );

                    error.statusCode = response.statusCode;
                    reject(error);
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
                new Error("SportScore request timed out.")
            );
        });

        request.on("error", reject);
        request.end();
    });
}

// ======================================================
// SPORTScore REQUEST
// ======================================================

function fetchSportScore(path) {
    return fetchJsonHttps("sportscore.com", path);
}

// ======================================================
// SPORTScore HANDLER
// ======================================================

async function handleSportScore(url, res, endpoint) {

    if (!SPORTScore_ENDPOINTS.has(endpoint)) {
        send(res, 404, {
            success: false,
            error: "Unsupported SportScore endpoint."
        });
        return;
    }

    const sport = String(
        url.searchParams.get("sport") || "football"
    ).toLowerCase();

    if (!SPORTScore_ALLOWED_SPORTS.has(sport)) {
        send(res, 400, {
            success: false,
            error: "Supported sports are football, basketball, cricket and tennis.",
            supportedSports: [...SPORTScore_ALLOWED_SPORTS]
        });
        return;
    }

    const params = new URLSearchParams({ sport });

    if (endpoint !== "fixtures") {
        params.set("src", "joskevbets.github.io");
    }

    const allowedParams = [
        "id",
        "slug",
        "limit",
        "stat",
        "date",
        "status",
        "competition",
        "team"
    ];

    for (const name of allowedParams) {
        const value = url.searchParams.get(name);

        if (value !== null && value !== "") {
            params.set(name, value);
        }
    }

    // Validate fixture date and status.
    if (endpoint === "fixtures") {

        if (!params.has("date")) {
            params.set(
                "date",
                new Date().toISOString().slice(0, 10)
            );
        }

        if (!/^\d{4}-\d{2}-\d{2}$/.test(params.get("date"))) {
            send(res, 400, {
                success: false,
                error: "date must use YYYY-MM-DD format."
            });
            return;
        }

        const status = params.get("status");

        if (
            status &&
            !["live", "finished", "upcoming"].includes(status)
        ) {
            send(res, 400, {
                success: false,
                error: "status must be live, finished or upcoming."
            });
            return;
        }
    }

    // Validate result limits.
    if (endpoint === "matches" && !params.has("limit")) {
        params.set("limit", "50");
    }

    if (params.has("limit")) {
        const limit = Number(params.get("limit"));
        const maximum = endpoint === "fixtures" ? 500 : 50;

        if (
            !Number.isInteger(limit) ||
            limit < 1 ||
            limit > maximum
        ) {
            send(res, 400, {
                success: false,
                error: `limit must be an integer from 1 to ${maximum}.`
            });
            return;
        }
    }

    // Validate match endpoint.
    if (
        endpoint === "match" &&
        !params.has("id") &&
        !params.has("slug")
    ) {
        send(res, 400, {
            success: false,
            error: "The match endpoint requires id or slug."
        });
        return;
    }

    // Validate endpoints requiring a slug.
    if (
        [
            "team",
            "standings",
            "topscorers",
            "player",
            "leaders",
            "team-leaders",
            "bracket"
        ].includes(endpoint) &&
        !params.has("slug")
    ) {
        send(res, 400, {
            success: false,
            error: `${endpoint} requires a slug.`
        });
        return;
    }

    if (
        endpoint === "tracker" &&
        !params.has("id")
    ) {
        send(res, 400, {
            success: false,
            error: "tracker requires a match id."
        });
        return;
    }

    // ==================================================
    // CACHE
    // ==================================================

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
                provider: "SportScore",
                cached: true
            }
        });

        return;
    }

    // ==================================================
    // FETCH DATA
    // ==================================================

    try {
        const providerPath = endpoint === "fixtures"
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
                provider: "SportScore",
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
            provider: "SportScore",
            error: "Unable to retrieve sports data from SportScore.",
            details: error.message
        });
    }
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
            error: "Origin not allowed."
        });
        return;
    }

    // Handle browser preflight requests.
    if (req.method === "OPTIONS") {

        res.writeHead(204, {
            "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
            "Access-Control-Allow-Methods": "GET, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, Accept",
            "Access-Control-Max-Age": "86400"
        });

        res.end();
        return;
    }

    if (req.method !== "GET") {
        send(res, 405, {
            error: "Method not allowed."
        });
        return;
    }

    const url = new URL(
        req.url,
        `http://${req.headers.host}`
    );

    // ==================================================
    // SERVER HOME PAGE
    // ==================================================

    if (
        url.pathname === "/" ||
        url.pathname === "/index.html"
    ) {
        res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8"
        });

        res.end(
            "<h2>JOSKEV SPORTS API is running.</h2>" +
            "<p>Fixtures and scores are provided by SportScore.</p>" +
            "<p>Bookmaker odds integration is disabled.</p>"
        );

        return;
    }

    // ==================================================
    // HEALTH CHECK
    // ==================================================

    if (url.pathname === "/api/health") {

        send(res, 200, {
            ok: true,
            provider: "SportScore",
            supportedSports: [...SPORTScore_ALLOWED_SPORTS],
            bookmakerOddsEnabled: false
        });

        return;
    }

    // ==================================================
    // SPORTScore ROUTES
    // ==================================================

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

    send(res, 404, {
        error: "Route not found."
    });
}

// ======================================================
// CREATE SERVER
// ======================================================

const server = http.createServer((req, res) => {

    handleRequest(req, res).catch(error => {

        console.error("Server error:", error);

        if (!res.headersSent) {
            send(res, 500, {
                error: "Internal server error.",
                details: error.message
            });
        }
    });
});

// ======================================================
// START SERVER
// ======================================================

server.listen(PORT, "0.0.0.0", () => {

    console.log(
        `JOSKEV SPORTS API running on port ${PORT}`
    );

    console.log("Fixtures and scores provider: SportScore");
    console.log("Bookmaker odds integration: DISABLED");
});