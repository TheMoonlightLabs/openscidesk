import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.js';

function makeMockFetch() {
  return async (url) => {
    const s = String(url);
    if (s.includes('ebi.ac.uk/europepmc')) {
      return new Response(JSON.stringify({
        resultList: {
          result: [{
            id: 'PMC9999999',
            pmcid: 'PMC9999999',
            title: 'CRISPR Base Editing in Plant Genomes',
            authorString: 'Doe J, Smith A.',
            firstPublicationDate: '2026-05-01',
            journalTitle: 'Nature Biotech',
            doi: '10.1038/s41587-026-00001',
            isOpenAccess: 'Y',
            citedByCount: 42
          }]
        }
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (s.includes('export.arxiv.org/api/query')) {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
        <feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
          <entry>
            <id>http://arxiv.org/abs/2605.12345v1</id>
            <title>Deep Learning for CRISPR Guide Design</title>
            <published>2026-05-02T00:00:00Z</published>
            <author><name>Ada Lovelace</name></author>
            <arxiv:primary_category term="q-bio.GN"/>
            <link href="https://arxiv.org/pdf/2605.12345v1" title="pdf"/>
          </entry>
        </feed>`;
      return new Response(xml, { status: 200, headers: { 'Content-Type': 'application/atom+xml' } });
    }
    if (s.includes('api.open-meteo.com')) {
      return new Response(JSON.stringify({
        latitude: 37.77,
        longitude: -122.42,
        elevation: 14,
        timezone: 'GMT',
        current: {
          time: '2026-12-26T23:00',
          temperature_2m: 14.5,
          relative_humidity_2m: 72,
          shortwave_radiation: 500,
          wind_speed_10m: 21.6
        },
        hourly: {
          time: ['2026-12-26T00:00', '2026-12-26T01:00'],
          temperature_2m: [12.0, 13.0],
          shortwave_radiation: [0, 500],
          wind_speed_10m: [10.8, 21.6]
        }
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('Not Found', { status: 404 });
  };
}

test('GET /health returns 200 with sources', async () => {
  const res = await worker.fetch(new Request('https://example.test/health'));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.service, 'openscidesk');
  assert.deepEqual(data.sources, ['europepmc', 'arxiv', 'open-meteo']);
});

test('OPTIONS returns CORS headers', async () => {
  const res = await worker.fetch(new Request('https://example.test/v1/literature', { method: 'OPTIONS' }));
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
});

test('GET /v1/literature validates q parameter (400 on short query)', async () => {
  const res = await worker.fetch(new Request('https://example.test/v1/literature?q=a'));
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.ok, false);
});

test('GET /v1/literature merges Europe PMC + arXiv with SHA-256 bundle', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = makeMockFetch();
  try {
    const res = await worker.fetch(new Request('https://example.test/v1/literature?q=CRISPR&limit=4&open_access=true'));
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.results.length, 2);
    assert.match(data.reproducibility.sha256_bundle, /^[0-9a-f]{64}$/);
    assert.ok(data.reproducibility.citation_note.includes('OpenSciDesk'));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('GET /v1/climate validates lat/lon and returns JSON + CSV with capacity factors', async () => {
  const bad = await worker.fetch(new Request('https://example.test/v1/climate?lat=999&lon=0'));
  assert.equal(bad.status, 400);

  const origFetch = globalThis.fetch;
  globalThis.fetch = makeMockFetch();
  try {
    const res = await worker.fetch(new Request('https://example.test/v1/climate?lat=37.77&lon=-122.42&label=SF'));
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.current.solar_capacity_factor, 0.5);
    assert.ok(data.current.wind_capacity_factor > 0);
    assert.match(data.reproducibility.sha256_bundle, /^[0-9a-f]{64}$/);

    const csvRes = await worker.fetch(new Request('https://example.test/v1/climate?lat=37.77&lon=-122.42&format=csv'));
    assert.equal(csvRes.status, 200);
    assert.ok(csvRes.headers.get('Content-Type').includes('text/csv'));
    const csvText = await csvRes.text();
    assert.ok(csvText.startsWith('time_utc,latitude,longitude'));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('GET /.well-known/x402 returns discovery manifest', async () => {
  const res = await worker.fetch(new Request('https://example.test/.well-known/x402'));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.protocol, 'x402');
  assert.equal(data.paid_endpoints[0].path, '/v1/provenance/batch');
});

test('POST /v1/provenance/batch rejects missing & forged X-PAYMENT with 402 (prop-1/prop-2)', async () => {
  const r1 = await worker.fetch(new Request('https://example.test/v1/provenance/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: [{ id: 'ds-1' }] }),
  }));
  assert.equal(r1.status, 402);

  const r2 = await worker.fetch(new Request('https://example.test/v1/provenance/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-PAYMENT': 'a'.repeat(128) },
    body: JSON.stringify({ items: [{ id: 'ds-1' }] }),
  }));
  assert.equal(r2.status, 402);

  const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const pubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const pubHex = [...pubRaw].map((b) => b.toString(16).padStart(2, '0')).join('');
  const payload = 'openscidesk:batch:nonce-12345678';
  const sigRaw = new Uint8Array(await crypto.subtle.sign('Ed25519', kp.privateKey, new TextEncoder().encode(payload)));
  const sigHex = [...sigRaw].map((b) => b.toString(16).padStart(2, '0')).join('');

  // Forged signature (flip last char) must return 402
  const badSigHex = sigHex.slice(0, -1) + (sigHex.endsWith('0') ? '1' : '0');
  const r3 = await worker.fetch(new Request('https://example.test/v1/provenance/batch', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-PAYMENT': JSON.stringify({ pubkey_hex: pubHex, signature_hex: badSigHex, payload, amount_usdc: '0.003', nonce: 'nonce-12345678' }),
    },
    body: JSON.stringify({ items: [{ id: 'ds-1' }] }),
  }));
  assert.equal(r3.status, 402);

  // Valid Ed25519 receipt must return 200 with batch_sha256
  const r4 = await worker.fetch(new Request('https://example.test/v1/provenance/batch', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-PAYMENT': JSON.stringify({ pubkey_hex: pubHex, signature_hex: sigHex, payload, amount_usdc: '0.003', nonce: 'nonce-12345678' }),
    },
    body: JSON.stringify({ items: [{ id: 'ds-1', source: 'europepmc' }] }),
  }));
  assert.equal(r4.status, 200);
  const cert = await r4.json();
  assert.equal(cert.ok, true);
  assert.match(cert.certificate.batch_sha256, /^[0-9a-f]{64}$/);
});

test('GET /rss.xml returns valid RSS 2.0 XML feed', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = makeMockFetch();
  try {
    const res = await worker.fetch(new Request('https://example.test/rss.xml'));
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('Content-Type').includes('application/rss+xml'));
    const xml = await res.text();
    assert.ok(xml.includes('<rss version="2.0">'));
    assert.ok(xml.includes('OpenSciDesk'));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('GET /v1/trials validates q and returns normalized ClinicalTrials.gov v2 JSON + SHA-256', async () => {
  const bad = await worker.fetch(new Request('https://example.test/v1/trials?q=a'));
  assert.equal(bad.status, 400);

  const origFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        studies: [
          {
            protocolSection: {
              identificationModule: { nctId: 'NCT06025032', briefTitle: 'CRISPR RNA Base-Editing Trial' },
              statusModule: { overallStatus: 'RECRUITING', lastUpdateSubmitDate: '2026-11-19' },
              sponsorCollaboratorsModule: { leadSponsor: { name: 'Open Bio Lab' } },
              conditionsModule: { conditions: ['Hearing Loss'] },
              designModule: { studyType: 'INTERVENTIONAL', phases: ['PHASE1'], enrollmentInfo: { count: 24 } },
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  try {
    const res = await worker.fetch(new Request('https://example.test/v1/trials?q=CRISPR&limit=2'));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.count, 1);
    assert.equal(body.studies[0].nct_id, 'NCT06025032');
    assert.match(body.provenance.sha256, /^[0-9a-f]{64}$/);
  } finally {
    globalThis.fetch = origFetch;
  }
});
