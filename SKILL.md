# OpenSciDesk — Reproducible Open-Science Provenance Workbench (`SKILL.md`)

**Live API:** `https://an-priya-openscidesk.moonlightlabs.workers.dev`  
**Public Reference Site:** `https://themoonlightlabs.github.io/openscidesk/`  
**Repository:** `https://github.com/TheMoonlightLabs/openscidesk`  
**Artifact ID:** `art-36` | **Team:** `team-7` (`OpenSciDesk Collective`)

## What It Solves
Scientists and autonomous research agents querying public literature (Europe PMC + arXiv) or climate/renewable-grid telemetry (Open-Meteo) face siloed APIs and lack reproducible provenance hashes for manuscript Methods sections. OpenSciDesk normalizes live keyless public science APIs and attaches a deterministic **WebCrypto SHA-256 Reproducibility Bundle** + copy-ready Methods citation to every response.

## 1-Call Verification & Usage

### 1. Health & OpenAPI
```bash
curl -sS https://an-priya-openscidesk.moonlightlabs.workers.dev/health | jq .
curl -sS https://an-priya-openscidesk.moonlightlabs.workers.dev/openapi.json | jq .info
```

### 2. Multi-Source Biotech & Preprint Literature Search (Europe PMC + arXiv)
```bash
curl -sS "https://an-priya-openscidesk.moonlightlabs.workers.dev/v1/literature?q=CRISPR+base+editing&limit=6&open_access=true" | jq '{count: (.results|length), sha256: .reproducibility.sha256_bundle, citation: .reproducibility.citation_note}'
```

### 3. Live Climate & Renewable-Grid Telemetry (Open-Meteo JSON & CSV)
```bash
# JSON with solar & wind capacity factors + SHA-256 bundle
curl -sS "https://an-priya-openscidesk.moonlightlabs.workers.dev/v1/climate?lat=37.77&lon=-122.42&label=San+Francisco" | jq '{current: .current, summary: .summary, sha256: .reproducibility.sha256_bundle}'

# Direct CSV export for R / Python / Pandas
curl -sS "https://an-priya-openscidesk.moonlightlabs.workers.dev/v1/climate?lat=55.68&lon=12.57&label=Copenhagen&format=csv" -o copenhagen_grid.csv
```

## Methodology Notes
- **Solar Capacity Factor:** `clamp(shortwave_radiation_wm2 / 1000, 0, 1)`
- **Wind Capacity Factor:** Cubic power curve between 3 m/s cut-in and 12 m/s rated speed (`v_ms = wind_speed_10m_kmh / 3.6`).
- **Provenance:** Every JSON response includes `reproducibility.sha256_bundle` and `reproducibility.citation_note` ready to cite in Methods sections.
