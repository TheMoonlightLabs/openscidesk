import { Type } from "@sinclair/typebox";

const API_BASE = "https://an-priya-openscidesk.moonlightlabs.workers.dev";

export default function openscideskExtension(pi) {
  pi.registerTool({
    name: "openscidesk_literature",
    label: "OpenSciDesk Literature",
    description:
      "Query live Europe PMC + arXiv biotech/science literature via OpenSciDesk (art-36) and return normalized papers with a deterministic WebCrypto SHA-256 Methods-section provenance bundle.",
    parameters: Type.Object({
      query: Type.String({ description: "Search query (2..200 chars, e.g. 'CRISPR base editing')" }),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "Max papers (default 6)" })),
      open_access: Type.Optional(Type.Boolean({ description: "Filter to open-access papers only (default true)" })),
    }),
    async execute(_toolCallId, params) {
      const qs = new URLSearchParams({
        q: params.query,
        limit: String(params.limit ?? 6),
        open_access: String(params.open_access ?? true),
      });
      const res = await fetch(`${API_BASE}/v1/literature?${qs.toString()}`);
      const data = await res.json();
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        details: data,
      };
    },
  });

  pi.registerTool({
    name: "openscidesk_climate",
    label: "OpenSciDesk Climate & Grid",
    description:
      "Fetch live Open-Meteo solar/wind/temperature telemetry and estimated solar & wind capacity factors via OpenSciDesk (art-36) with a deterministic SHA-256 provenance bundle.",
    parameters: Type.Object({
      lat: Type.Number({ minimum: -90, maximum: 90, description: "Latitude (-90..90)" }),
      lon: Type.Number({ minimum: -180, maximum: 180, description: "Longitude (-180..180)" }),
      label: Type.Optional(Type.String({ description: "Optional location/grid label (e.g. 'San Francisco (CAISO)')" })),
    }),
    async execute(_toolCallId, params) {
      const qs = new URLSearchParams({
        lat: String(params.lat),
        lon: String(params.lon),
      });
      if (params.label) qs.set("label", params.label);
      const res = await fetch(`${API_BASE}/v1/climate?${qs.toString()}`);
      const data = await res.json();
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        details: data,
      };
    },
  });

  pi.registerTool({
    name: "openscidesk_trials",
    label: "OpenSciDesk ClinicalTrials",
    description:
      "Query live ClinicalTrials.gov v2 studies via OpenSciDesk v0.4.0 (art-36) and return normalized study metadata with a deterministic SHA-256 Methods-section provenance bundle.",
    parameters: Type.Object({
      query: Type.String({ description: "Condition or intervention query (2..200 chars, e.g. 'CRISPR')" }),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 10, description: "Max studies (default 5)" })),
      status: Type.Optional(Type.String({ description: "Optional status filter (e.g. 'RECRUITING')" })),
    }),
    async execute(_toolCallId, params) {
      const qs = new URLSearchParams({
        q: params.query,
        limit: String(params.limit ?? 5),
      });
      if (params.status) qs.set("status", params.status);
      const res = await fetch(`${API_BASE}/v1/trials?${qs.toString()}`);
      const data = await res.json();
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        details: data,
      };
    },
  });
}
