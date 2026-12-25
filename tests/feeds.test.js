import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isSafePublicHttpsUrl,
  parseFeedXml,
  scoreCandidate,
  fetchCandidates,
} from '../src/feeds.js'

test('isSafePublicHttpsUrl allows public https and blocks private/metadata/http URLs', () => {
  assert.equal(isSafePublicHttpsUrl('https://techcrunch.com/feed/'), true)
  assert.equal(isSafePublicHttpsUrl('http://techcrunch.com/feed/'), false)
  assert.equal(isSafePublicHttpsUrl('https://127.0.0.1/secret'), false)
  assert.equal(isSafePublicHttpsUrl('https://localhost:3000/test'), false)
  assert.equal(isSafePublicHttpsUrl('https://169.254.169.254/latest/meta-data/'), false)
  assert.equal(isSafePublicHttpsUrl('https://10.0.0.5/internal'), false)
  assert.equal(isSafePublicHttpsUrl('https://192.168.1.10/router'), false)
  assert.equal(isSafePublicHttpsUrl('https://172.16.0.1/admin'), false)
  assert.equal(isSafePublicHttpsUrl('not-a-url'), false)
})

test('parseFeedXml parses RSS items and strips HTML tags safely', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0"><channel><title>AI Feed</title>
    <item>
      <title><![CDATA[New Open AI Agent Framework Launches]]></title>
      <link>https://example.com/agent-launch</link>
      <pubDate>Fri, 25 Dec 2026 08:00:00 GMT</pubDate>
      <description><![CDATA[<p>Hands-on with <b>autonomous bots</b> &amp; tool calling.</p>]]></description>
    </item>
  </channel></rss>`

  const items = parseFeedXml(xml, { name: 'Example AI', category: 'agents', weight: 1.0 })
  assert.equal(items.length, 1)
  assert.equal(items[0].title, 'New Open AI Agent Framework Launches')
  assert.equal(items[0].url, 'https://example.com/agent-launch')
  assert.equal(items[0].summary, 'Hands-on with autonomous bots & tool calling.')
  assert.equal(items[0].source, 'Example AI')
})

test('parseFeedXml parses Atom entries', () => {
  const atom = `<?xml version="1.0" encoding="utf-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom">
    <title>Blender Dev</title>
    <entry>
      <title>Blender 5.1 Real-Time Node Update</title>
      <link rel="alternate" href="https://code.blender.org/2026/12/update/" />
      <updated>2026-12-25T07:00:00Z</updated>
      <summary>Faster GPU compositing and cleaner geometry nodes.</summary>
    </entry>
  </feed>`

  const items = parseFeedXml(atom, { name: 'Blender Dev', category: 'blender-3d', weight: 1.0 })
  assert.equal(items.length, 1)
  assert.equal(items[0].url, 'https://code.blender.org/2026/12/update/')
  assert.equal(items[0].category, 'blender-3d')
})

test('scoreCandidate favors fresh AI/agents/Blender stories over pure cybersecurity and repeated categories', () => {
  const now = new Date('2026-12-25T12:00:00Z')
  const freshAgent = {
    title: 'Claude agent runtime adds verifiable checkpoints for autonomous bots',
    summary: 'Developers report far fewer broken multi-step tool runs.',
    publishedAt: '2026-12-25T10:00:00Z',
    category: 'agents',
    weight: 1.1,
  }
  const pureCyber = {
    title: 'Patch Tuesday fixes enterprise VPN bug',
    summary: 'Routine vendor security advisory.',
    publishedAt: '2026-12-25T10:00:00Z',
    category: 'cybersecurity',
    weight: 0.7,
  }
  const agentScore = scoreCandidate(freshAgent, ['models'], now)
  const cyberScore = scoreCandidate(pureCyber, ['models'], now)
  assert.ok(agentScore > cyberScore, `expected ${agentScore} > ${cyberScore}`)

  const repeatedScore = scoreCandidate(freshAgent, ['agents', 'agents'], now)
  assert.ok(agentScore > repeatedScore, 'repeated category should be mildly penalized')

  const jobPost = {
    title: 'Blender Jobs for December 25, 2026',
    summary: 'Open 3D roles and hiring listings.',
    publishedAt: '2026-12-25T10:00:00Z',
    category: 'blender-3d',
    weight: 1.05,
  }
  assert.equal(scoreCandidate(jobPost, [], now), 1.0)
})

test('fetchCandidates isolates failing feeds, drops stale and already-posted URLs', async () => {
  const now = new Date('2026-12-25T12:00:00Z')
  const rssFresh = `<?xml version="1.0"?><rss version="2.0"><channel>
    <item><title>Fresh Model Release</title><link>https://news.example/fresh</link><pubDate>Fri, 25 Dec 2026 09:00:00 GMT</pubDate><description>Big jump in local ML speed.</description></item>
    <item><title>Already Posted</title><link>https://news.example/old-posted</link><pubDate>Fri, 25 Dec 2026 10:00:00 GMT</pubDate><description>Dup.</description></item>
    <item><title>Stale Story</title><link>https://news.example/stale</link><pubDate>Mon, 14 Dec 2026 10:00:00 GMT</pubDate><description>Too old.</description></item>
  </channel></rss>`

  const fakeFetch = async (url) => {
    if (url.includes('broken')) {
      throw new Error('timeout')
    }
    return new Response(rssFresh, { status: 200, headers: { 'content-type': 'application/xml' } })
  }

  const result = await fetchCandidates({
    feeds: [
      { name: 'Broken', url: 'https://broken.example/feed', category: 'models', weight: 1, type: 'rss' },
      { name: 'Good', url: 'https://good.example/feed', category: 'models', weight: 1, type: 'rss' },
    ],
    history: { postedUrls: ['https://news.example/old-posted'], posts: [] },
    maxAgeHours: 48,
    now,
    fetchImpl: fakeFetch,
  })

  assert.equal(result.errors.length, 1)
  assert.equal(result.candidates.length, 1)
  assert.equal(result.candidates[0].url, 'https://news.example/fresh')
  assert.ok(result.bestScore > 0)
})
