import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  loadJsonState,
  saveJsonState,
  recordPublishedPost,
  buildLearningContext,
} from '../src/learning.js'

test('loadJsonState falls back cleanly on missing or corrupt JSON', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pulse-test-'))
  const missing = await loadJsonState(path.join(dir, 'nope.json'), { ok: true })
  assert.deepEqual(missing, { ok: true })

  const corruptPath = path.join(dir, 'bad.json')
  await fs.writeFile(corruptPath, '{not valid json', 'utf8')
  const corrupt = await loadJsonState(corruptPath, { recovered: true })
  assert.deepEqual(corrupt, { recovered: true })

  await fs.rm(dir, { recursive: true, force: true })
})

test('recordPublishedPost tracks history, trims old entries, and updates running averages', () => {
  const history = {
    lastPostedDate: null,
    lastTokenWarningDate: null,
    recentSlotHours: [11],
    postedUrls: ['https://old.example/1'],
    posts: [
      {
        date: '2026-08-01',
        url: 'https://old.example/1',
        title: 'Very old post',
        category: 'models',
        hookStyle: 'question',
        score: 7.0,
      },
    ],
  }
  const learnings = {
    updatedAt: null,
    categories: {},
    hookStyles: {},
    providers: {},
    lessons: ['Keep it natural.'],
    topExamples: [],
  }

  const next = recordPublishedPost(
    history,
    learnings,
    {
      date: '2026-12-25',
      slotHour: 16,
      url: 'https://new.example/agent',
      title: 'New Agent Checkpoints',
      category: 'agents',
      hookStyle: 'sharp-observation',
      provider: 'gemini',
      score: 8.6,
      linkedinPost: 'Wait — checkpoints change everything for agents...',
      engagement: { likes: 42, comments: 9 },
    },
    new Date('2026-12-25T12:00:00Z'),
  )

  assert.equal(next.history.lastPostedDate, '2026-12-25')
  assert.deepEqual(next.history.recentSlotHours, [11, 16])
  assert.ok(next.history.postedUrls.includes('https://new.example/agent'))
  assert.ok(!next.history.postedUrls.includes('https://old.example/1'))
  assert.equal(next.learnings.categories.agents.count, 1)
  assert.equal(next.learnings.categories.agents.avgScore, 8.6)
  assert.equal(next.learnings.hookStyles['sharp-observation'].count, 1)
  assert.equal(next.learnings.providers.gemini.count, 1)
  assert.equal(next.learnings.topExamples.length, 1)
})

test('buildLearningContext summarizes recent topics, top hook styles, and reference voice notes', () => {
  const ctx = buildLearningContext(
    { posts: [{ date: '2026-12-24', title: 'Old Blender Node Release', category: 'blender-3d' }] },
    {
      categories: { agents: { count: 3, avgScore: 8.8 }, models: { count: 2, avgScore: 7.4 } },
      hookStyles: { 'sharp-observation': { count: 2, avgScore: 8.9 } },
      lessons: ['Lead with one concrete surprise.'],
      topExamples: [{ title: 'Agent Loop Win', hookStyle: 'sharp-observation', score: 8.9, snippet: 'Most demos hide step 7...' }],
    },
    'Example tone blueprint text',
  )

  assert.match(ctx, /Old Blender Node Release/)
  assert.match(ctx, /sharp-observation/)
  assert.match(ctx, /Lead with one concrete surprise/)
  assert.match(ctx, /Example tone blueprint text/)
})

test('saveJsonState writes formatted JSON creating parent directories', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pulse-save-'))
  const filePath = path.join(dir, 'nested', 'state.json')
  await saveJsonState(filePath, { hello: 'world' })
  const raw = await fs.readFile(filePath, 'utf8')
  assert.deepEqual(JSON.parse(raw), { hello: 'world' })
  await fs.rm(dir, { recursive: true, force: true })
})
