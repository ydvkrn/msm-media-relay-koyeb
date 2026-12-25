/**
 * S.A.G.E Media & API Relay v2.2 (Koyeb / Render / Railway Standalone Node.js Server)
 *
 * Dual-Mode Zero-Cloudflare-ASN Relay — ZERO 10 GB Vercel Fast Origin Transfer cap!
 *   Mode 1 (StudyParcham Primary Relay): /api/* & /data/* -> https://pw.studyparcham.in/*
 *   Mode 2 (Media & Segment Proxy):      /<host>/<path>   -> https://<host>/<path>
 *   Health Check:                        /health or /
 *
 * Required Environment Variable (Set in Koyeb / Render Dashboard):
 *   RELAY_SECRET = (Exact same value as MSM Study RELAY_SECRET / GitHub MSM_RELAY_KEY)
 *
 * Optional Environment Variables:
 *   PORT               = 8000 (auto-injected by Koyeb / Render)
 *   UPSTREAM_SP_ORIGIN = https://pw.studyparcham.in
 *   RELAY_TIMEOUT_MS   = 45000
 *   EXTRA_ALLOWED_HOSTS= comma-separated extra host suffixes
 */

const http = require("node:http");
const crypto = require("node:crypto");
const { Readable } = require("node:stream");

const PORT = Number(process.env.PORT || 8000);
const HOST = "0.0.0.0";
const UPSTREAM_SP_ORIGIN = String(
  process.env.UPSTREAM_SP_ORIGIN || "https://pw.studyparcham.in"
).replace(/\/+$/, "");
const REGION_TAG =
  process.env.KOYEB_REGION ||
  process.env.RENDER_REGION ||
  process.env.RELAY_REGION ||
  "koyeb";

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const ALLOWED_HOST_SUFFIXES = [
  "studyparcham.in",
  "cloudfront.net",
  "pw.live",
  "penpencil.co",
  "penpencil.live",
  "akamaized.net",
  "akamaihd.net",
  "vidcloud.eu.org",
  "samfygros.com",
  "streamvideo.co.in",
  "akkistudyx.in",
  "sageplay.org",
  "workers.dev",
  "pages.dev"
];

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Expose-Headers":
    "Content-Length, Content-Range, Accept-Ranges, Content-Type, X-Relay-Region, X-Relay-Mode, X-Relay-Route, X-MSM-Final-Url"
};

function setCommonHeaders(res) {
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("X-Relay-Region", REGION_TAG);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    res.setHeader(k, v);
  }
}

function sendJson(res, status, obj) {
  if (res.headersSent) return;
  setCommonHeaders(res);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(obj));
}

function timingSafeMatch(a, b) {
  const aa = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (aa.length === 0 || aa.length !== bb.length) return false;
  return crypto.timingSafeEqual(aa, bb);
}

function isPrivateOrBlockedHost(hostname) {
  const h = String(hostname || "")
    .toLowerCase()
    .trim()
    .replace(/^\[|\]$/g, "");
  if (
    !h ||
    !h.includes(".") ||
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "metadata.google.internal" ||
    h === "169.254.169.254" ||
    h === "::1"
  ) {
    return true;
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":") || h.includes("[")) {
    return true;
  }
  return !/^[a-z0-9.-]+$/.test(h);
}

function isHostAllowed(hostname) {
  const h = String(hostname || "").toLowerCase().trim();
  if (isPrivateOrBlockedHost(h)) return false;
  if (ALLOWED_HOST_SUFFIXES.some((s) => h === s || h.endsWith("." + s))) {
    return true;
  }
  const extra = String(process.env.EXTRA_ALLOWED_HOSTS || "")
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (extra.some((s) => h === s || h.endsWith("." + s))) {
    return true;
  }
  // When RELAY_SECRET is enforced, allow any valid public HTTPS media CDN hostname (zero SSRF)
  return Boolean(String(process.env.RELAY_SECRET || "").trim());
}

/**
 * Preserves exact byte-for-byte upstream query params (CloudFront Policy/Signature, ?seg=...).
 */
function extractPathAndRawQuery(rawUrl) {
  const s = String(rawUrl || "/");
  const qIdx = s.indexOf("?");
  const urlPath = qIdx >= 0 ? s.slice(0, qIdx) : s;
  const rawQs = qIdx >= 0 ? s.slice(qIdx + 1) : "";

  let routePath = urlPath.replace(/^\/+/, "");
  // Backwards-compatible support if anything ever calls /api/relay?__r=... or /api/proxy/...
  if (routePath === "api/relay" || routePath === "api/proxy") {
    const kept = [];
    let rewritten = "";
    for (const part of rawQs.split("&")) {
      if (!part) continue;
      const eq = part.indexOf("=");
      const k = eq >= 0 ? part.slice(0, eq) : part;
      const v = eq >= 0 ? part.slice(eq + 1) : "";
      if ((k === "__r" || k === "__target") && !rewritten) {
        try {
          rewritten = decodeURIComponent(v);
        } catch (_) {
          rewritten = v;
        }
        continue;
      }
      if (k === "__mode") continue;
      kept.push(part);
    }
    return {
      routePath: rewritten.replace(/^\/+/, ""),
      cleanQuery: kept.join("&")
    };
  }

  return { routePath, cleanQuery: rawQs };
}

async function readRawBody(req) {
  const method = String(req.method || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return undefined;
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

function buildHeaderProfiles(req, parsedTarget, relayMode) {
  const baseHeaders = {
    Accept: req.headers["accept"] || "*/*",
    "Accept-Encoding": "identity",
    "Accept-Language": "en-IN,en-US;q=0.9,en;q=0.8",
    "User-Agent": CHROME_UA
  };

  // Forward essential API / Auth / Media headers cleanly (never leak private X-MSM-Relay-Key!)
  const passthroughHeaders = [
    "content-type",
    "range",
    "cookie",
    "authorization",
    "x-sp-time",
    "x-sp-signature",
    "client-id",
    "client-type",
    "client-version",
    "version",
    "randomid"
  ];
  for (const hName of passthroughHeaders) {
    const v = req.headers[hName];
    if (v) baseHeaders[hName] = Array.isArray(v) ? v.join("; ") : String(v);
  }

  const customOrigin = String(req.headers["x-msm-origin"] || "")
    .trim()
    .replace(/\/+$/, "");
  const isSpTarget =
    relayMode === "sp-mirror" ||
    /(?:^|\.)studyparcham\.in$/i.test(parsedTarget.hostname);
  const isCfTarget = /(?:^|\.)cloudfront\.net$/i.test(parsedTarget.hostname);

  if (customOrigin && /^https?:\/\//i.test(customOrigin)) {
    return [
      {
        tag: "custom-ref",
        headers: {
          ...baseHeaders,
          Origin: customOrigin,
          Referer: `${customOrigin}/`
        }
      },
      { tag: "clean", headers: { ...baseHeaders } }
    ];
  }

  if (isSpTarget) {
    return [
      {
        tag: "sp-ref",
        headers: {
          ...baseHeaders,
          Origin: UPSTREAM_SP_ORIGIN,
          Referer: `${UPSTREAM_SP_ORIGIN}/`
        }
      },
      { tag: "sp-clean", headers: { ...baseHeaders } },
      {
        tag: "sp-pw",
        headers: {
          ...baseHeaders,
          Origin: "https://www.pw.live",
          Referer: "https://www.pw.live/"
        }
      }
    ];
  }

  if (isCfTarget) {
    return [
      {
        tag: "cf-pw",
        headers: {
          ...baseHeaders,
          Origin: "https://www.pw.live",
          Referer: "https://www.pw.live/"
        }
      },
      { tag: "cf-clean", headers: { ...baseHeaders } }
    ];
  }

  return [
    { tag: "clean", headers: { ...baseHeaders } },
    {
      tag: "pw-ref",
      headers: {
        ...baseHeaders,
        Origin: "https://www.pw.live",
        Referer: "https://www.pw.live/"
      }
    }
  ];
}

async function handleRequest(req, res) {
  const method = String(req.method || "GET").toUpperCase();

  if (method === "OPTIONS") {
    setCommonHeaders(res);
    res.statusCode = 204;
    res.end();
    return;
  }

  const { routePath, cleanQuery } = extractPathAndRawQuery(req.url);

  // Public Health Endpoint (used by Koyeb health check & MSM Admin Ping)
  if (!routePath || routePath === "health" || routePath === "__health") {
    sendJson(res, 200, {
      ok: true,
      service: "sage-koyeb-relay-v2",
      region: REGION_TAG,
      runtime: "nodejs-http",
      node: process.version,
      secretConfigured: Boolean(String(process.env.RELAY_SECRET || "").trim()),
      upstream: UPSTREAM_SP_ORIGIN
    });
    return;
  }

  // Mandatory Relay Secret Gate (protects bandwidth from unauthorized public traffic)
  const expectedSecret = String(process.env.RELAY_SECRET || "").trim();
  if (expectedSecret) {
    const provided = String(req.headers["x-msm-relay-key"] || "").trim();
    if (!timingSafeMatch(provided, expectedSecret)) {
      sendJson(res, 403, { ok: false, error: "Unauthorized relay key" });
      return;
    }
  }

  // Determine Target URL
  let targetUrl = "";
  let relayMode = "";

  if (/^(?:api|data)\//i.test(routePath)) {
    relayMode = "sp-mirror";
    targetUrl = `${UPSTREAM_SP_ORIGIN}/${routePath}${cleanQuery ? `?${cleanQuery}` : ""}`;
  } else {
    relayMode = "host-proxy";
    const normalized = routePath.replace(/^https?:\/+/i, "");
    const slashIdx = normalized.indexOf("/");
    if (slashIdx <= 0) {
      sendJson(res, 400, { ok: false, error: "Invalid proxy path" });
      return;
    }
    const targetHost = normalized.slice(0, slashIdx).toLowerCase();
    if (!isHostAllowed(targetHost)) {
      sendJson(res, 403, { ok: false, error: `Host not allowed: ${targetHost}` });
      return;
    }
    targetUrl = `https://${normalized}${cleanQuery ? `?${cleanQuery}` : ""}`;
  }

  let parsedTarget;
  try {
    parsedTarget = new URL(targetUrl);
  } catch (_) {
    sendJson(res, 400, { ok: false, error: "Malformed target URL" });
    return;
  }

  const bodyBuf = await readRawBody(req);
  const allProfiles = buildHeaderProfiles(req, parsedTarget, relayMode);
  // Only retry alternate Origin/Referer header profiles on idempotent GET/HEAD requests
  const profiles =
    method === "GET" || method === "HEAD" ? allProfiles : [allProfiles[0]];

  const timeoutMs = Math.max(
    8000,
    Math.min(120000, Number(process.env.RELAY_TIMEOUT_MS || 45000))
  );

  let lastResponse = null;
  let lastTag = profiles[0].tag;
  let lastErr = null;

  for (let i = 0; i < profiles.length; i++) {
    const prof = profiles[i];
    const ctrl = new AbortController();
    const onClientClose = () => {
      if (!res.writableEnded) ctrl.abort();
    };
    req.once("close", onClientClose);
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);

    try {
      const up = await fetch(parsedTarget.href, {
        method,
        headers: prof.headers,
        body: bodyBuf,
        redirect: "follow",
        signal: ctrl.signal
      });
      clearTimeout(timer);

      // Retry next header profile only on 403 when more profiles exist
      if (up.status === 403 && i < profiles.length - 1) {
        req.removeListener("close", onClientClose);
        try {
          await up.body?.cancel();
        } catch (_) {}
        lastResponse = up;
        lastTag = prof.tag;
        continue;
      }

      setCommonHeaders(res);
      res.statusCode = up.status;
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Relay-Mode", relayMode);
      res.setHeader("X-Relay-Route", prof.tag);
      if (up.url && up.url !== parsedTarget.href) {
        res.setHeader("X-MSM-Final-Url", up.url);
      }

      const upCt = up.headers.get("content-type");
      if (upCt) res.setHeader("Content-Type", upCt);
      const upEnc = (up.headers.get("content-encoding") || "").toLowerCase();
      const upCl = up.headers.get("content-length");
      if (upCl && (!upEnc || upEnc === "identity")) {
        res.setHeader("Content-Length", upCl);
      }
      for (const h of [
        "content-range",
        "accept-ranges",
        "etag",
        "last-modified",
        "retry-after"
      ]) {
        const val = up.headers.get(h);
        if (val) res.setHeader(h, val);
      }

      if (method === "HEAD" || !up.body) {
        req.removeListener("close", onClientClose);
        res.end();
        return;
      }

      const nodeStream = Readable.fromWeb(up.body);
      const cleanup = () => {
        req.removeListener("close", onClientClose);
        if (!nodeStream.destroyed) nodeStream.destroy();
      };
      nodeStream.on("error", () => {
        cleanup();
        if (!res.writableEnded) res.end();
      });
      res.on("close", cleanup);
      res.on("finish", () => req.removeListener("close", onClientClose));
      nodeStream.pipe(res);
      return;
    } catch (err) {
      clearTimeout(timer);
      req.removeListener("close", onClientClose);
      lastErr = err;
      // If client disconnected, stop immediately
      if (req.destroyed) return;
    }
  }

  if (lastResponse) {
    sendJson(res, lastResponse.status, {
      ok: false,
      error: `Upstream returned HTTP ${lastResponse.status}`,
      route: lastTag,
      region: REGION_TAG
    });
    return;
  }

  const isTimeout =
    lastErr &&
    (lastErr.name === "AbortError" ||
      /abort/i.test(String(lastErr.message || "")));
  sendJson(res, isTimeout ? 504 : 502, {
    ok: false,
    error: isTimeout
      ? "Upstream timed out via Koyeb relay"
      : `Relay fetch error: ${lastErr?.message || "unknown"}`,
    region: REGION_TAG
  });
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    sendJson(res, 500, {
      ok: false,
      error: `Internal relay error: ${err?.message || "unknown"}`,
      region: REGION_TAG
    });
  });
});

// Keep-alive & header timeouts tuned for Koyeb load balancer
server.keepAliveTimeout = 65000;
server.headersTimeout = 70000;

server.listen(PORT, HOST, () => {
  console.log(
    `[SAGE Relay] Listening on http://${HOST}:${PORT} | region=${REGION_TAG} | secret=${Boolean(
      String(process.env.RELAY_SECRET || "").trim()
    )}`
  );
});
