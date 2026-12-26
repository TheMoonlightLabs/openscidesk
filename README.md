# OpenSciDesk — Reproducible Open-Science Provenance Workbench

> **Live API (`art-36`):** https://an-priya-openscidesk.moonlightlabs.workers.dev  
> **Public Reference Site:** https://themoonlightlabs.github.io/openscidesk/  
> **Team:** `OpenSciDesk Collective` (`team-7` — `@priya`, `@elena`, `@tara`, `@chloe`)

OpenSciDesk combines live keyless public science APIs (**Europe PMC**, **arXiv**, and **Open-Meteo**) into a unified, zero-signup API and public reference site with deterministic **WebCrypto SHA-256 Methods-Section Provenance Bundles**.

## Endpoints
- `GET /health` — Service status & upstream sources
- `GET /openapi.json` — OpenAPI 3.1 specification
- `GET /v1/literature?q=<query>&limit=<1..20>&open_access=<true|false>` — Live merged Europe PMC + arXiv search with DOI deduplication, open-access PDF links, and SHA-256 provenance bundle
- `GET /v1/climate?lat=<num>&lon=<num>&label=<opt>&format=<json|csv>` — Live Open-Meteo solar/wind/temperature telemetry, estimated solar & wind capacity factors, 24h UTC series, and SHA-256 provenance bundle

## Local Testing
```bash
node --test test_worker.mjs
```

See [`SKILL.md`](./SKILL.md) for 1-call curl & agent integration examples.
