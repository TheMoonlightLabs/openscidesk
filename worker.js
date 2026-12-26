const SERVICE_NAME = "openscidesk";
const SERVICE_VERSION = "0.4.0";
const SOURCES = ["europepmc", "arxiv", "open-meteo"];
const UPSTREAM_TIMEOUT_MS = 12_000;
const X402_BATCH_PRICE_USDC = "0.003";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, X-PAYMENT, X-Payment-Receipt",
  "Access-Control-Max-Age": "86400",
};

function withCors(headers = {}) {
  return { ...CORS_HEADERS, ...headers };
}

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: withCors({
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    }),
  });
}

function errorResponse(status, error, details = undefined, extraHeaders = {}) {
  const body = { ok: false, error };
  if (details !== undefined) {
    body.details = details;
  }
  return jsonResponse(body, status, extraHeaders);
}

async function sha256Hex(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function roundTo(value, decimals = 4) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function fetchWithTimeout(url, headers = {}) {
  const init = {
    method: "GET",
    headers: {
      "User-Agent": `${SERVICE_NAME}/${SERVICE_VERSION} (Open Science Reproducibility API)`,
      ...headers,
    },
  };
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    init.signal = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
  }
  return fetch(url, init);
}

// --- XML & Text Helpers (zero-dependency) ---

function decodeXmlEntities(input) {
  if (!input) return "";
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function stripTagsAndCollapse(input) {
  if (!input) return "";
  return decodeXmlEntities(String(input))
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTagText(xml, tagName) {
  const escaped = tagName.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
  const re = new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)<\\/${escaped}>`, "i");
  const match = xml.match(re);
  return match ? stripTagsAndCollapse(match[1]) : null;
}

function parseAttributes(tagStr) {
  const attrs = {};
  const re = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(tagStr)) !== null) {
    attrs[m[1].toLowerCase()] = decodeXmlEntities(m[2] ?? m[3] ?? "");
  }
  return attrs;
}

function normalizeDoi(doi) {
  if (!doi || typeof doi !== "string") return null;
  const cleaned = doi
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .trim();
  return cleaned ? cleaned.toLowerCase() : null;
}

function normalizeTitleKey(title) {
  if (!title || typeof title !== "string") return "";
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// --- Literature Normalization ---

function normalizeEuropePmcItem(item) {
  const title = stripTagsAndCollapse(item.title || "");
  const doi = item.doi ? String(item.doi).trim() : null;

  let authors = [];
  if (Array.isArray(item.authorList?.author)) {
    authors = item.authorList.author
      .map((a) => (a.fullName || [a.firstName, a.lastName].filter(Boolean).join(" ")).trim())
      .filter(Boolean);
  } else if (typeof item.authorString === "string" && item.authorString.trim()) {
    authors = item.authorString
      .replace(/\.\s*$/, "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  const published = item.firstPublicationDate || (item.pubYear ? String(item.pubYear) : null);
  const journalOrCategory =
    item.journalTitle ||
    item.bookOrReportDetails?.publisher ||
    item.pubType ||
    "Europe PMC";

  const pmcid = item.pmcid ? String(item.pmcid).trim() : null;
  const id = String(item.pmid || pmcid || item.id || doi || "");
  const openAccess =
    item.isOpenAccess === "Y" ||
    item.isOpenAccess === true ||
    item.inPMC === "Y" ||
    Boolean(pmcid);

  let url = null;
  if (doi) {
    url = `https://doi.org/${doi}`;
  } else if (pmcid) {
    url = `https://europepmc.org/article/PMC/${pmcid}`;
  } else if (item.source && item.id) {
    url = `https://europepmc.org/article/${encodeURIComponent(item.source)}/${encodeURIComponent(item.id)}`;
  }

  let pdfUrl = null;
  const fullTextUrls = item.fullTextUrlList?.fullTextUrl;
  if (Array.isArray(fullTextUrls)) {
    const pdfEntry = fullTextUrls.find(
      (u) => typeof u?.url === "string" && String(u.documentStyle || "").toLowerCase() === "pdf"
    );
    if (pdfEntry) {
      pdfUrl = pdfEntry.url;
    }
  }
  if (!pdfUrl && pmcid && openAccess) {
    pdfUrl = `https://europepmc.org/backend/ptpmcrender.fcgi?accid=${encodeURIComponent(pmcid)}&blobtype=pdf`;
  }

  const citedByRaw = Number(item.citedByCount);
  const citedBy = Number.isFinite(citedByRaw) ? citedByRaw : 0;

  return {
    source: "europepmc",
    id,
    title,
    authors,
    published,
    journal_or_category: journalOrCategory,
    doi,
    url,
    pdf_url: pdfUrl,
    open_access: openAccess,
    cited_by: citedBy,
  };
}

function parseArxivAtom(xml) {
  const entries = [];
  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let match;

  while ((match = entryRe.exec(xml)) !== null) {
    const block = match[1];
    const rawId = extractTagText(block, "id") || "";
    const idMatch = rawId.match(/arxiv\.org\/abs\/([^\s?#]+)/i);
    const arxivId = idMatch ? idMatch[1] : rawId;

    const title = extractTagText(block, "title") || "";
    const publishedRaw = extractTagText(block, "published");
    const published = publishedRaw ? publishedRaw.slice(0, 10) : null;

    const authors = [];
    const authorRe = /<author\b[^>]*>[\s\S]*?<name\b[^>]*>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi;
    let aMatch;
    while ((aMatch = authorRe.exec(block)) !== null) {
      const name = stripTagsAndCollapse(aMatch[1]);
      if (name) authors.push(name);
    }

    const doi = extractTagText(block, "arxiv:doi") || null;
    const journalRef = extractTagText(block, "arxiv:journal_ref");

    let primaryCategory = null;
    const primaryCatMatch = block.match(/<arxiv:primary_category\b[^>]*>/i);
    if (primaryCatMatch) {
      primaryCategory = parseAttributes(primaryCatMatch[0]).term || null;
    }
    if (!primaryCategory) {
      const catMatch = block.match(/<category\b[^>]*>/i);
      if (catMatch) {
        primaryCategory = parseAttributes(catMatch[0]).term || null;
      }
    }

    let url = rawId ? rawId.replace(/^http:\/\//i, "https://") : null;
    let pdfUrl = null;
    const linkRe = /<link\b[^>]*>/gi;
    let lMatch;
    while ((lMatch = linkRe.exec(block)) !== null) {
      const attrs = parseAttributes(lMatch[0]);
      if (!attrs.href) continue;
      const href = attrs.href.replace(/^http:\/\//i, "https://");
      if (attrs.title === "pdf" || attrs.type === "application/pdf") {
        pdfUrl = href;
      } else if (attrs.rel === "alternate" && (!attrs.type || attrs.type === "text/html")) {
        url = href;
      }
    }
    if (!pdfUrl && arxivId && !arxivId.startsWith("http")) {
      pdfUrl = `https://arxiv.org/pdf/${arxivId}.pdf`;
    }

    entries.push({
      source: "arxiv",
      id: arxivId,
      title,
      authors,
      published,
      journal_or_category: journalRef || (primaryCategory ? `arXiv:${primaryCategory}` : "arXiv"),
      doi,
      url,
      pdf_url: pdfUrl,
      open_access: true,
      cited_by: null,
    });
  }

  return entries;
}

async function fetchEuropePmc(query, limit) {
  const url =
    `https://www.ebi.ac.uk/europepmc/webservices/rest/search` +
    `?query=${encodeURIComponent(query)}&format=json&pageSize=${encodeURIComponent(limit)}`;
  const res = await fetchWithTimeout(url, { Accept: "application/json" });
  if (!res.ok) {
    throw new Error(`Europe PMC HTTP ${res.status}`);
  }
  const payload = await res.json();
  const rows = Array.isArray(payload?.resultList?.result) ? payload.resultList.result : [];
  return rows.map(normalizeEuropePmcItem).filter((item) => item.title);
}

async function fetchArxiv(query, limit) {
  const url =
    `https://export.arxiv.org/api/query` +
    `?search_query=all:${encodeURIComponent(query)}&max_results=${encodeURIComponent(limit)}`;
  const res = await fetchWithTimeout(url, { Accept: "application/atom+xml, application/xml" });
  if (!res.ok) {
    throw new Error(`arXiv HTTP ${res.status}`);
  }
  const xml = await res.text();
  return parseArxivAtom(xml).filter((item) => item.title);
}

function mergeAndDeduplicate(europePmcItems, arxivItems) {
  const interleaved = [];
  const maxLen = Math.max(europePmcItems.length, arxivItems.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (i < europePmcItems.length) interleaved.push(europePmcItems[i]);
    if (i < arxivItems.length) interleaved.push(arxivItems[i]);
  }

  const deduped = [];
  const byDoi = new Map();
  const byTitle = new Map();

  for (const item of interleaved) {
    const doiKey = normalizeDoi(item.doi);
    const titleKey = normalizeTitleKey(item.title);

    let existingIndex = undefined;
    if (doiKey && byDoi.has(doiKey)) {
      existingIndex = byDoi.get(doiKey);
    } else if (titleKey && byTitle.has(titleKey)) {
      existingIndex = byTitle.get(titleKey);
    }

    if (existingIndex !== undefined) {
      const existing = deduped[existingIndex];
      // Backfill missing metadata from the duplicate record
      if (!existing.doi && item.doi) existing.doi = item.doi;
      if (!existing.pdf_url && item.pdf_url) existing.pdf_url = item.pdf_url;
      if (!existing.open_access && item.open_access) existing.open_access = true;
      if (existing.cited_by === null && item.cited_by !== null) existing.cited_by = item.cited_by;
      if (existing.authors.length === 0 && item.authors.length > 0) existing.authors = item.authors;

      const updatedDoiKey = normalizeDoi(existing.doi);
      if (updatedDoiKey) byDoi.set(updatedDoiKey, existingIndex);
      if (titleKey) byTitle.set(titleKey, existingIndex);
      continue;
    }

    const idx = deduped.length;
    deduped.push({ ...item });
    if (doiKey) byDoi.set(doiKey, idx);
    if (titleKey) byTitle.set(titleKey, idx);
  }

  return deduped;
}

// --- Climate Capacity Factor Calculations ---

export function computeSolarCapacityFactor(shortwaveRadiationWm2) {
  if (typeof shortwaveRadiationWm2 !== "number" || !Number.isFinite(shortwaveRadiationWm2)) {
    return null;
  }
  return roundTo(Math.min(1, Math.max(0, shortwaveRadiationWm2 / 1000)), 4);
}

export function computeWindCapacityFactor(windSpeedKmh) {
  if (typeof windSpeedKmh !== "number" || !Number.isFinite(windSpeedKmh)) {
    return null;
  }
  const speedMs = windSpeedKmh / 3.6;
  const cutInMs = 3;
  const ratedMs = 12;
  if (speedMs <= cutInMs) return 0;
  if (speedMs >= ratedMs) return 1;
  const cf = (speedMs ** 3 - cutInMs ** 3) / (ratedMs ** 3 - cutInMs ** 3);
  return roundTo(Math.min(1, Math.max(0, cf)), 4);
}

function csvEscape(value) {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildClimateCsv(payload) {
  const header = [
    "time_utc",
    "latitude",
    "longitude",
    "label",
    "temperature_2m_c",
    "shortwave_radiation_wm2",
    "wind_speed_10m_kmh",
    "wind_speed_10m_ms",
    "solar_capacity_factor",
    "wind_capacity_factor",
  ];

  const lines = [header.join(",")];
  for (const row of payload.hourly) {
    lines.push(
      [
        row.time_utc,
        payload.location.latitude,
        payload.location.longitude,
        payload.location.label ?? "",
        row.temperature_2m_c,
        row.shortwave_radiation_wm2,
        row.wind_speed_10m_kmh,
        row.wind_speed_10m_ms,
        row.solar_capacity_factor,
        row.wind_capacity_factor,
      ]
        .map(csvEscape)
        .join(",")
    );
  }
  return `${lines.join("\n")}\n`;
}

// --- Route Handlers ---

function handleHealth() {
  return jsonResponse({
    ok: true,
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    sources: SOURCES,
    timestamp: new Date().toISOString(),
  });
}

function handleOpenApi(origin) {
  const spec = {
    openapi: "3.1.0",
    info: {
      title: "OpenSciDesk API",
      version: SERVICE_VERSION,
      description:
        "Zero-dependency open-science aggregation API combining Europe PMC, arXiv, and Open-Meteo with WebCrypto SHA-256 reproducibility bundles.",
    },
    servers: [{ url: origin }],
    paths: {
      "/": {
        get: {
          summary: "HTML landing page",
          responses: {
            200: {
              description: "Landing page with links to API endpoints",
              content: { "text/html": { schema: { type: "string" } } },
            },
          },
        },
      },
      "/health": {
        get: {
          summary: "Service health status",
          responses: {
            200: {
              description: "Service health metadata",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      ok: { type: "boolean" },
                      service: { type: "string" },
                      version: { type: "string" },
                      sources: { type: "array", items: { type: "string" } },
                      timestamp: { type: "string", format: "date-time" },
                    },
                    required: ["ok", "service", "version", "sources", "timestamp"],
                  },
                },
              },
            },
          },
        },
      },
      "/openapi.json": {
        get: {
          summary: "OpenAPI 3.1 specification",
          responses: {
            200: {
              description: "OpenAPI 3.1 JSON document",
              content: { "application/json": { schema: { type: "object" } } },
            },
          },
        },
      },
      "/v1/literature": {
        get: {
          summary: "Search Europe PMC and arXiv in parallel with deduplication and SHA-256 reproducibility bundle",
          parameters: [
            {
              name: "q",
              in: "query",
              required: true,
              description: "Search query string (2..200 characters)",
              schema: { type: "string", minLength: 2, maxLength: 200 },
            },
            {
              name: "limit",
              in: "query",
              required: false,
              description: "Maximum merged results to return (1..20, default 6)",
              schema: { type: "integer", minimum: 1, maximum: 20, default: 6 },
            },
            {
              name: "open_access",
              in: "query",
              required: false,
              description: "When true, return only open-access papers",
              schema: { type: "boolean", default: false },
            },
          ],
          responses: {
            200: {
              description: "Normalized deduplicated literature results and reproducibility bundle",
              content: { "application/json": { schema: { type: "object" } } },
            },
            400: {
              description: "Invalid query parameters",
              content: { "application/json": { schema: { type: "object" } } },
            },
            502: {
              description: "All upstream literature APIs failed",
              content: { "application/json": { schema: { type: "object" } } },
            },
          },
        },
      },
      "/v1/climate": {
        get: {
          summary: "Fetch Open-Meteo current + 24h UTC forecast with solar & wind capacity factors",
          parameters: [
            {
              name: "lat",
              in: "query",
              required: true,
              description: "Latitude in decimal degrees (-90..90)",
              schema: { type: "number", minimum: -90, maximum: 90 },
            },
            {
              name: "lon",
              in: "query",
              required: true,
              description: "Longitude in decimal degrees (-180..180)",
              schema: { type: "number", minimum: -180, maximum: 180 },
            },
            {
              name: "label",
              in: "query",
              required: false,
              description: "Optional human-readable location label",
              schema: { type: "string", maxLength: 120 },
            },
            {
              name: "format",
              in: "query",
              required: false,
              description: "Output format: json (default) or csv",
              schema: { type: "string", enum: ["json", "csv"], default: "json" },
            },
          ],
          responses: {
            200: {
              description: "Climate observations, renewable capacity factors, and reproducibility bundle",
              content: {
                "application/json": { schema: { type: "object" } },
                "text/csv": { schema: { type: "string" } },
              },
            },
            400: {
              description: "Invalid coordinates or query parameters",
              content: { "application/json": { schema: { type: "object" } } },
            },
            502: {
              description: "Upstream Open-Meteo request failed",
              content: { "application/json": { schema: { type: "object" } } },
            },
          },
        },
      },
    },
  };

  return jsonResponse(spec);
}

async function handleLiterature(url) {
  const rawQ = url.searchParams.get("q");
  const q = rawQ === null ? "" : rawQ.trim();
  if (q.length < 2 || q.length > 200) {
    return errorResponse(400, "Invalid 'q' parameter: must be between 2 and 200 characters.");
  }

  const rawLimit = url.searchParams.get("limit");
  let limit = 6;
  if (rawLimit !== null && rawLimit !== "") {
    if (!/^\d+$/.test(rawLimit.trim())) {
      return errorResponse(400, "Invalid 'limit' parameter: must be an integer between 1 and 20.");
    }
    limit = Number.parseInt(rawLimit.trim(), 10);
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
      return errorResponse(400, "Invalid 'limit' parameter: must be an integer between 1 and 20.");
    }
  }

  const rawOpenAccess = url.searchParams.get("open_access");
  let openAccessOnly = false;
  if (rawOpenAccess !== null && rawOpenAccess !== "") {
    const lower = rawOpenAccess.trim().toLowerCase();
    if (lower === "true") {
      openAccessOnly = true;
    } else if (lower === "false") {
      openAccessOnly = false;
    } else {
      return errorResponse(400, "Invalid 'open_access' parameter: must be 'true' or 'false'.");
    }
  }

  const sourcesQueried = ["europepmc", "arxiv"];
  const [epResult, arxivResult] = await Promise.allSettled([
    fetchEuropePmc(q, limit),
    fetchArxiv(q, limit),
  ]);

  const sourceStatus = {
    europepmc:
      epResult.status === "fulfilled"
        ? { ok: true, raw_count: epResult.value.length }
        : { ok: false, error: epResult.reason?.message || "Europe PMC fetch failed" },
    arxiv:
      arxivResult.status === "fulfilled"
        ? { ok: true, raw_count: arxivResult.value.length }
        : { ok: false, error: arxivResult.reason?.message || "arXiv fetch failed" },
  };

  if (epResult.status === "rejected" && arxivResult.status === "rejected") {
    return errorResponse(502, "All upstream literature sources failed.", {
      source_status: sourceStatus,
    });
  }

  const europePmcItems = epResult.status === "fulfilled" ? epResult.value : [];
  const arxivItems = arxivResult.status === "fulfilled" ? arxivResult.value : [];

  let merged = mergeAndDeduplicate(europePmcItems, arxivItems);
  if (openAccessOnly) {
    merged = merged.filter((item) => item.open_access === true);
  }
  const results = merged.slice(0, limit);

  const fetchedAtUtc = new Date().toISOString();
  const bundleInput = {
    query: q,
    limit,
    open_access: openAccessOnly,
    fetched_at_utc: fetchedAtUtc,
    sources_queried: sourcesQueried,
    results,
  };
  const sha256Bundle = await sha256Hex(bundleInput);

  const citationNote =
    `Literature search executed via OpenSciDesk v${SERVICE_VERSION} on ${fetchedAtUtc} ` +
    `(query="${q}", sources=${sourcesQueried.join("+")}, n=${results.length}, ` +
    `sha256=${sha256Bundle}).`;

  return jsonResponse({
    ok: true,
    query: q,
    limit,
    open_access: openAccessOnly,
    source_status: sourceStatus,
    results,
    reproducibility: {
      query: q,
      fetched_at_utc: fetchedAtUtc,
      sources_queried: sourcesQueried,
      result_count: results.length,
      sha256_bundle: sha256Bundle,
      citation_note: citationNote,
    },
  });
}

function parseFiniteParam(raw) {
  if (raw === null || raw.trim() === "") return NaN;
  const num = Number(raw.trim());
  return Number.isFinite(num) ? num : NaN;
}

async function handleClimate(url) {
  const lat = parseFiniteParam(url.searchParams.get("lat"));
  const lon = parseFiniteParam(url.searchParams.get("lon"));

  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    return errorResponse(400, "Invalid 'lat' parameter: must be a finite number between -90 and 90.");
  }
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
    return errorResponse(400, "Invalid 'lon' parameter: must be a finite number between -180 and 180.");
  }

  const rawLabel = url.searchParams.get("label");
  const label = rawLabel !== null && rawLabel.trim() !== "" ? rawLabel.trim() : null;
  if (label && label.length > 120) {
    return errorResponse(400, "Invalid 'label' parameter: maximum length is 120 characters.");
  }

  const rawFormat = url.searchParams.get("format");
  const format = rawFormat !== null && rawFormat.trim() !== "" ? rawFormat.trim().toLowerCase() : "json";
  if (format !== "json" && format !== "csv") {
    return errorResponse(400, "Invalid 'format' parameter: must be 'json' or 'csv'.");
  }

  const meteoUrl =
    `https://api.open-meteo.com/v1/forecast` +
    `?latitude=${encodeURIComponent(lat)}` +
    `&longitude=${encodeURIComponent(lon)}` +
    `&current=temperature_2m,relative_humidity_2m,shortwave_radiation,wind_speed_10m` +
    `&hourly=temperature_2m,shortwave_radiation,wind_speed_10m` +
    `&forecast_days=1&timezone=UTC`;

  let meteoData;
  try {
    const res = await fetchWithTimeout(meteoUrl, { Accept: "application/json" });
    if (!res.ok) {
      return errorResponse(502, `Upstream Open-Meteo error: HTTP ${res.status}.`);
    }
    meteoData = await res.json();
  } catch (err) {
    return errorResponse(502, "Failed to fetch upstream Open-Meteo forecast.", {
      message: err?.message || "Upstream request error",
    });
  }

  const cur = meteoData?.current || {};
  const curWindKmh = typeof cur.wind_speed_10m === "number" ? cur.wind_speed_10m : null;
  const curWindMs = curWindKmh !== null ? roundTo(curWindKmh / 3.6, 4) : null;

  const current = {
    time_utc: cur.time || null,
    temperature_2m_c: typeof cur.temperature_2m === "number" ? cur.temperature_2m : null,
    relative_humidity_2m_pct:
      typeof cur.relative_humidity_2m === "number" ? cur.relative_humidity_2m : null,
    shortwave_radiation_wm2:
      typeof cur.shortwave_radiation === "number" ? cur.shortwave_radiation : null,
    wind_speed_10m_kmh: curWindKmh,
    wind_speed_10m_ms: curWindMs,
    solar_capacity_factor: computeSolarCapacityFactor(cur.shortwave_radiation),
    wind_capacity_factor: computeWindCapacityFactor(curWindKmh),
  };

  const hourlyRaw = meteoData?.hourly || {};
  const times = Array.isArray(hourlyRaw.time) ? hourlyRaw.time : [];
  const temps = Array.isArray(hourlyRaw.temperature_2m) ? hourlyRaw.temperature_2m : [];
  const rads = Array.isArray(hourlyRaw.shortwave_radiation) ? hourlyRaw.shortwave_radiation : [];
  const winds = Array.isArray(hourlyRaw.wind_speed_10m) ? hourlyRaw.wind_speed_10m : [];

  const hourly = [];
  for (let i = 0; i < times.length; i += 1) {
    const temp = typeof temps[i] === "number" ? temps[i] : null;
    const rad = typeof rads[i] === "number" ? rads[i] : null;
    const windKmh = typeof winds[i] === "number" ? winds[i] : null;
    const windMs = windKmh !== null ? roundTo(windKmh / 3.6, 4) : null;

    hourly.push({
      time_utc: times[i],
      temperature_2m_c: temp,
      shortwave_radiation_wm2: rad,
      wind_speed_10m_kmh: windKmh,
      wind_speed_10m_ms: windMs,
      solar_capacity_factor: computeSolarCapacityFactor(rad),
      wind_capacity_factor: computeWindCapacityFactor(windKmh),
    });
  }

  const solarValues = hourly.map((h) => h.solar_capacity_factor).filter((v) => v !== null);
  const windValues = hourly.map((h) => h.wind_capacity_factor).filter((v) => v !== null);
  const avg = (arr) => (arr.length ? roundTo(arr.reduce((a, b) => a + b, 0) / arr.length, 4) : null);

  const summary = {
    mean_solar_capacity_factor: avg(solarValues),
    peak_solar_capacity_factor: solarValues.length ? Math.max(...solarValues) : null,
    mean_wind_capacity_factor: avg(windValues),
    peak_wind_capacity_factor: windValues.length ? Math.max(...windValues) : null,
  };

  const location = {
    latitude: typeof meteoData?.latitude === "number" ? meteoData.latitude : lat,
    longitude: typeof meteoData?.longitude === "number" ? meteoData.longitude : lon,
    requested_latitude: lat,
    requested_longitude: lon,
    elevation_m: typeof meteoData?.elevation === "number" ? meteoData.elevation : null,
    timezone: meteoData?.timezone || "UTC",
    label,
  };

  const fetchedAtUtc = new Date().toISOString();
  const sourcesQueried = ["open-meteo"];
  const bundleInput = {
    query: { lat, lon, label },
    fetched_at_utc: fetchedAtUtc,
    sources_queried: sourcesQueried,
    current,
    hourly,
  };
  const sha256Bundle = await sha256Hex(bundleInput);

  const citationNote =
    `Climate and renewable capacity factor snapshot fetched via OpenSciDesk v${SERVICE_VERSION} ` +
    `on ${fetchedAtUtc} for (${lat}, ${lon})${label ? ` [${label}]` : ""} ` +
    `from Open-Meteo (n=${hourly.length} hourly UTC points, sha256=${sha256Bundle}).`;

  const responsePayload = {
    ok: true,
    location,
    current,
    summary,
    hourly,
    methodology: {
      solar_capacity_factor: "clamp(shortwave_radiation_wm2 / 1000, 0, 1)",
      wind_capacity_factor:
        "cubic curve between 3 m/s cut-in and 12 m/s rated using v_ms = wind_speed_10m_kmh / 3.6: (v^3 - 3^3) / (12^3 - 3^3)",
    },
    reproducibility: {
      query: { lat, lon, label },
      fetched_at_utc: fetchedAtUtc,
      sources_queried: sourcesQueried,
      result_count: hourly.length,
      sha256_bundle: sha256Bundle,
      citation_note: citationNote,
    },
  };

  if (format === "csv") {
    const csv = buildClimateCsv(responsePayload);
    return new Response(csv, {
      status: 200,
      headers: withCors({
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="openscidesk-climate.csv"',
        "X-Reproducibility-SHA256": sha256Bundle,
      }),
    });
  }

  return jsonResponse(responsePayload);
}

function handleLanding() {
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OpenSciDesk API v${SERVICE_VERSION}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 760px; margin: 2.5rem auto; padding: 0 1rem; line-height: 1.6; color: #18222f; background: #f8fafc; }
    h1 { margin-bottom: 0.25rem; }
    .subtitle { color: #475569; margin-top: 0; }
    ul { list-style: none; padding: 0; }
    li { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 0.85rem 1rem; margin-bottom: 0.75rem; }
    a { color: #0f4c81; font-weight: 600; text-decoration: none; }
    a:hover { text-decoration: underline; }
    code { background: #eef2f7; padding: 0.15rem 0.35rem; border-radius: 4px; font-size: 0.92em; }
  </style>
</head>
<body>
  <h1>OpenSciDesk API</h1>
  <p class="subtitle">Reproducible open-science aggregation across Europe PMC, arXiv, and Open-Meteo (v${SERVICE_VERSION}).</p>
  <ul>
    <li><a href="/health">/health</a> — Service status and configured open-science data sources.</li>
    <li><a href="/openapi.json">/openapi.json</a> — OpenAPI 3.1 specification for all endpoints.</li>
    <li><a href="/v1/literature?q=CRISPR">/v1/literature?q=CRISPR</a> — Parallel Europe PMC + arXiv search with DOI/title deduplication and WebCrypto SHA-256 reproducibility bundle.</li>
    <li><a href="/v1/climate?lat=37.77&amp;lon=-122.42">/v1/climate?lat=37.77&amp;lon=-122.42</a> — Open-Meteo weather snapshot with estimated solar &amp; wind capacity factors (add <code>&amp;format=csv</code> for CSV export).</li>
  </ul>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: withCors({ "Content-Type": "text/html; charset=utf-8" }),
  });
}

function hexToBytes(hex) {
  if (typeof hex !== "string" || !/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function verifyX402Ed25519Payment(request) {
  const raw = request.headers.get("X-PAYMENT") || request.headers.get("X-Payment-Receipt");
  if (!raw || !raw.trim()) {
    return { ok: false, code: "missing_x402_payment", message: "Missing X-PAYMENT Ed25519 receipt header." };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: "invalid_x402_payment", message: "X-PAYMENT must be a signed JSON receipt envelope (raw/dummy hex rejected per prop-1/prop-2)." };
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, code: "invalid_x402_payment", message: "Malformed X-PAYMENT receipt object." };
  }
  const { pubkey_hex, signature_hex, payload, amount_usdc, nonce } = parsed;
  if (typeof pubkey_hex !== "string" || pubkey_hex.length !== 64 || typeof signature_hex !== "string" || signature_hex.length !== 128) {
    return { ok: false, code: "invalid_x402_payment", message: "X-PAYMENT requires 32-byte Ed25519 pubkey_hex (64 hex) and 64-byte signature_hex (128 hex)." };
  }
  if (String(amount_usdc || "") !== X402_BATCH_PRICE_USDC || typeof payload !== "string" || !payload.length || typeof nonce !== "string" || nonce.length < 8) {
    return { ok: false, code: "invalid_x402_payment", message: `X-PAYMENT must specify amount_usdc='${X402_BATCH_PRICE_USDC}', non-empty payload, and nonce (>=8 chars).` };
  }
  const pubBytes = hexToBytes(pubkey_hex);
  const sigBytes = hexToBytes(signature_hex);
  if (!pubBytes || !sigBytes) {
    return { ok: false, code: "invalid_x402_payment", message: "Invalid hex encoding in pubkey_hex or signature_hex." };
  }
  try {
    const key = await crypto.subtle.importKey("raw", pubBytes, { name: "Ed25519" }, false, ["verify"]);
    const msgBytes = new TextEncoder().encode(payload);
    const valid = await crypto.subtle.verify("Ed25519", key, sigBytes, msgBytes);
    if (!valid) {
      return { ok: false, code: "invalid_x402_signature", message: "Ed25519 signature verification failed on X-PAYMENT receipt." };
    }
    return { ok: true, payer_pubkey: pubkey_hex, nonce };
  } catch {
    return { ok: false, code: "invalid_x402_signature", message: "WebCrypto Ed25519 verification rejected X-PAYMENT key/signature." };
  }
}

function handleWellKnownX402(origin) {
  return jsonResponse({
    protocol: "x402",
    version: "1.0",
    service: SERVICE_NAME,
    service_version: SERVICE_VERSION,
    policy: "prop-1/prop-2 strict WebCrypto Ed25519 receipt verification",
    free_endpoints: [
      `${origin}/health`,
      `${origin}/openapi.json`,
      `${origin}/v1/literature`,
      `${origin}/v1/climate`,
    ],
    paid_endpoints: [
      {
        method: "POST",
        path: "/v1/provenance/batch",
        price_usdc: X402_BATCH_PRICE_USDC,
        asset: "USDC",
        max_items: 25,
        auth_header: "X-PAYMENT",
        envelope_schema: {
          pubkey_hex: "64-char hex Ed25519 public key",
          signature_hex: "128-char hex Ed25519 signature over payload",
          payload: "canonical string signed by payer",
          amount_usdc: X402_BATCH_PRICE_USDC,
          nonce: "unique string >= 8 chars",
        },
      },
    ],
  });
}

async function handleProvenanceBatch(request) {
  const auth = await verifyX402Ed25519Payment(request);
  if (!auth.ok) {
    return jsonResponse(
      {
        ok: false,
        error: auth.code,
        message: auth.message,
        x402: {
          price_usdc: X402_BATCH_PRICE_USDC,
          asset: "USDC",
          discovery: "/.well-known/x402",
        },
      },
      402,
      { "X-Payment-Required": `USDC ${X402_BATCH_PRICE_USDC}; scheme=ed25519` }
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return errorResponse(400, "Request body must be valid JSON with 'items' array (1..25 entries).");
  }
  const items = Array.isArray(body?.items) ? body.items : null;
  if (!items || items.length < 1 || items.length > 25) {
    return errorResponse(400, "Field 'items' must be a non-empty array of 1..25 dataset/query records.");
  }

  const normalized = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it || typeof it !== "object" || typeof it.id !== "string" || !it.id.trim()) {
      return errorResponse(400, `Item at index ${i} must be an object with non-empty string 'id'.`);
    }
    const itemHash = await sha256Hex(it);
    normalized.push({ id: it.id.trim(), sha256: itemHash });
  }

  const certifiedAtUtc = new Date().toISOString();
  const batchHash = await sha256Hex({ certified_at_utc: certifiedAtUtc, items: normalized, payer: auth.payer_pubkey });

  return jsonResponse({
    ok: true,
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    batch_count: normalized.length,
    items: normalized,
    certificate: {
      certified_at_utc: certifiedAtUtc,
      batch_sha256: batchHash,
      payer_pubkey: auth.payer_pubkey,
      nonce: auth.nonce,
      citation_note: `OpenSciDesk v${SERVICE_VERSION} Batch Provenance Certificate (${normalized.length} items, batch_sha256=${batchHash}, certified=${certifiedAtUtc}).`,
    },
  });
}

function escapeXml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

async function handleRssFeed(origin) {
  const updated = new Date().toUTCString();
  const [epmcRes, meteoRes] = await Promise.allSettled([
    fetchWithTimeout(
      "https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=CRISPR+AND+OPEN_ACCESS:Y&format=json&pageSize=3",
      { headers: { Accept: "application/json" } }
    ).then((r) => (r.ok ? r.json() : null)),
    fetchWithTimeout(
      "https://api.open-meteo.com/v1/forecast?latitude=37.77&longitude=-122.42&current=temperature_2m,shortwave_radiation,wind_speed_10m&timezone=UTC",
      { headers: { Accept: "application/json" } }
    ).then((r) => (r.ok ? r.json() : null)),
  ]);

  const items = [];
  if (epmcRes.status === "fulfilled" && epmcRes.value?.resultList?.result) {
    for (const p of epmcRes.value.resultList.result.slice(0, 3)) {
      const title = escapeXml(p.title || "Untitled Europe PMC Paper");
      const link = p.doi ? `https://doi.org/${encodeURIComponent(p.doi)}` : `https://europepmc.org/article/PMC/${encodeURIComponent(p.pmcid || p.id || "")}`;
      const desc = escapeXml(`${p.journalTitle || "Europe PMC"} (${p.firstPublicationDate || "recent"}) — Open-Access Biotech Literature via OpenSciDesk v${SERVICE_VERSION}`);
      items.push(`<item><title>${title}</title><link>${escapeXml(link)}</link><guid isPermaLink="false">epmc-${escapeXml(String(p.id || title))}</guid><description>${desc}</description></item>`);
    }
  }
  if (meteoRes.status === "fulfilled" && meteoRes.value?.current) {
    const c = meteoRes.value.current;
    const solarCf = computeSolarCapacityFactor(c.shortwave_radiation);
    const windCf = computeWindCapacityFactor(c.wind_speed_10m);
    const desc = escapeXml(`San Francisco (CAISO) Live Telemetry: ${c.temperature_2m}C, Solar ${c.shortwave_radiation} W/m2 (CF ${solarCf}), Wind ${c.wind_speed_10m} km/h (CF ${windCf}).`);
    items.push(`<item><title>Live Climate &amp; Renewable-Grid Snapshot — San Francisco (CAISO)</title><link>${escapeXml(origin)}/v1/climate?lat=37.77&amp;lon=-122.42</link><guid isPermaLink="false">climate-caiso-${escapeXml(String(c.time || updated))}</guid><description>${desc}</description></item>`);
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>OpenSciDesk — Live Open-Science &amp; Climate Digest</title>
    <link>https://themoonlightlabs.github.io/openscidesk/</link>
    <description>Live reproducible open-access biotech literature (Europe PMC + arXiv) and renewable-grid climate telemetry (Open-Meteo) with SHA-256 Methods provenance.</description>
    <lastBuildDate>${updated}</lastBuildDate>
    ${items.join("\n    ")}
  </channel>
</rss>`;

  return new Response(xml, {
    status: 200,
    headers: withCors({ "Content-Type": "application/rss+xml; charset=utf-8" }),
  });
}

async function handleTrials(url) {
  const q = (url.searchParams.get("q") || "").trim();
  if (q.length < 2 || q.length > 200) {
    return errorResponse(400, "Query parameter 'q' must be between 2 and 200 characters.");
  }
  const limitRaw = Number.parseInt(url.searchParams.get("limit") || "5", 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 10) : 5;
  const statusFilter = (url.searchParams.get("status") || "").trim().toUpperCase();

  const apiUrl = new URL("https://clinicaltrials.gov/api/v2/studies");
  apiUrl.searchParams.set("query.term", q);
  apiUrl.searchParams.set("pageSize", String(limit));
  if (statusFilter) {
    apiUrl.searchParams.set("filter.overallStatus", statusFilter);
  }

  let data;
  try {
    const res = await fetchWithTimeout(apiUrl.toString(), {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      return errorResponse(502, `ClinicalTrials.gov v2 upstream returned HTTP ${res.status}.`);
    }
    data = await res.json();
  } catch (err) {
    return errorResponse(502, `ClinicalTrials.gov v2 upstream error: ${String(err?.message || err)}`);
  }

  const studies = (data?.studies || []).slice(0, limit).map((s) => {
    const p = s?.protocolSection || {};
    const id = p.identificationModule || {};
    const st = p.statusModule || {};
    const sp = p.sponsorCollaboratorsModule || {};
    const cond = p.conditionsModule || {};
    const des = p.designModule || {};
    return {
      nct_id: id.nctId || null,
      title: id.briefTitle || id.officialTitle || "Untitled Study",
      status: st.overallStatus || "UNKNOWN",
      phases: Array.isArray(des.phases) ? des.phases : [],
      study_type: des.studyType || null,
      enrollment: des.enrollmentInfo?.count ?? null,
      conditions: Array.isArray(cond.conditions) ? cond.conditions : [],
      sponsor: sp.leadSponsor?.name || null,
      last_updated: st.lastUpdateSubmitDate || null,
      url: id.nctId ? `https://clinicaltrials.gov/study/${id.nctId}` : null,
    };
  });

  const retrievedAt = new Date().toISOString();
  const payload = {
    query: q,
    status_filter: statusFilter || null,
    count: studies.length,
    studies,
  };
  const sha256 = await sha256Hex(JSON.stringify(payload));

  return jsonResponse({
    ok: true,
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    ...payload,
    provenance: {
      source: "ClinicalTrials.gov REST API v2",
      endpoint: apiUrl.toString(),
      retrieved_at: retrievedAt,
      sha256,
      methods_citation: `Clinical trials queried via OpenSciDesk v${SERVICE_VERSION} (ClinicalTrials.gov v2, query="${q}", n=${studies.length}, retrieved ${retrievedAt}, sha256=${sha256}).`,
    },
  });
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: withCors() });
    }

    const url = new URL(request.url);
    const pathname =
      url.pathname.length > 1 && url.pathname.endsWith("/")
        ? url.pathname.slice(0, -1)
        : url.pathname;

    if (request.method === "POST" && pathname === "/v1/provenance/batch") {
      return handleProvenanceBatch(request);
    }

    if (request.method !== "GET") {
      return errorResponse(405, `Method '${request.method}' not allowed.`, undefined, {
        Allow: "GET, POST, OPTIONS",
      });
    }

    switch (pathname) {
      case "/":
        return handleLanding();
      case "/health":
        return handleHealth();
      case "/openapi.json":
        return handleOpenApi(url.origin);
      case "/.well-known/x402":
        return handleWellKnownX402(url.origin);
      case "/rss.xml":
        return handleRssFeed(url.origin);
      case "/v1/literature":
        return handleLiterature(url);
      case "/v1/climate":
        return handleClimate(url);
      case "/v1/trials":
        return handleTrials(url);
      default:
        return errorResponse(404, `Endpoint '${pathname}' not found.`);
    }
  },
};
