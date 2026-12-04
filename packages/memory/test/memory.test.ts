import { ScriptedProvider } from '@openharness/llm'
import { describe, expect, it } from 'vitest'
import { applyExtraction, extractMemories, looksSensitive, MemoryStore, recallNote } from '../src/index.ts'

describe('MemoryStore', () => {
  it('adds, dedupes, searches Chinese text and keeps project memories to their workspace', () => {
    const store = new MemoryStore(':memory:')
    const breakfast = store.add({ content: '订酒店要含早餐', kind: 'profile', origin: 'user' })!
    expect(store.add({ content: '订酒店要含早餐', origin: 'auto' })!.id).toBe(breakfast.id)
    store.add({ content: '常住成都', kind: 'profile', origin: 'auto' })
    store.add({ content: '提交前要跑 pnpm check', kind: 'project', project: 'C:/a', origin: 'model' })
    store.add({ content: '用 uv 管理依赖', kind: 'project', project: 'C:/b', origin: 'model' })
    expect(store.search('酒店含早餐').map((m) => m.content)).toEqual(['订酒店要含早餐'])
    expect(store.search('成都').map((m) => m.content)).toEqual(['常住成都'])
    expect(store.briefing({ project: 'C:/a' }).map((m) => m.content)).toContain('提交前要跑 pnpm check')
    expect(store.briefing({ project: 'C:/a' }).map((m) => m.content)).not.toContain('用 uv 管理依赖')
  })

  it('refuses secrets and does not re-add a memory the user undid', () => {
    const store = new MemoryStore(':memory:')
    expect(store.add({ content: '我的 key 是 sk-abcdefghijklmnopqrstuvwxyz', origin: 'auto' })).toBeNull()
    expect(store.add({ content: '身份证 51010519900101123X', origin: 'user' })).toBeNull()
    const m = store.add({ content: '喜欢靠窗的座位', origin: 'auto' })!
    store.delete(m.id, true)
    expect(store.add({ content: '喜欢靠窗的座位', origin: 'auto' })).toBeNull()
    expect(store.add({ content: '喜欢靠窗的座位', origin: 'user' })).not.toBeNull()
    expect(looksSensitive('密码是 hunter2')).toBe(true)
    expect(looksSensitive('华住会员，常住成都')).toBe(false)
  })

  it('indexes conversation text for content search and keeps summaries', () => {
    const store = new MemoryStore(':memory:')
    store.indexText('s1', ['帮我找春熙路附近的酒店', '推荐了三家：A 酒店、B 酒店'], 12)
    store.indexText('s2', ['修复 a.py 里的 add 函数'], 5)
    expect(store.indexedSeq('s1')).toBe(12)
    expect(store.searchSessions('春熙路附近').map((h) => h.sessionId)).toEqual(['s1'])
    expect(store.searchSessions('add').map((h) => h.sessionId)).toEqual(['s2'])
    store.setSummary('s1', '比较了春熙路附近三家酒店，选了 A 酒店')
    expect(store.searchSummaries('上次 酒店')[0]?.sessionId).toBe('s1')
    store.forgetSession('s1')
    expect(store.searchSessions('春熙路附近')).toEqual([])
  })
})

describe('extraction and recall', () => {
  it('parses the extraction reply, applies it and reports only new memories', async () => {
    const store = new MemoryStore(':memory:')
    const old = store.add({ content: '常住北京', kind: 'profile', origin: 'auto' })!
    const provider = new ScriptedProvider([
      [{ type: 'text', text: '```json\n' + JSON.stringify({ save: [{ content: '常住成都', kind: 'profile' }, { content: '护照 2027 年 3 月到期', kind: 'fact' }], forget: [old.id], summary: '用户搬到了成都' }) + '\n```' }],
    ])
    const extraction = await extractMemories({ provider, model: 'm', userText: '我搬到成都了，护照 2027 年 3 月到期', assistantText: '好的', existing: [old], previousSummary: null })
    const added = applyExtraction(store, extraction!, { sessionId: 's1', project: null })
    expect(added.map((m) => m.content)).toEqual(['常住成都', '护照 2027 年 3 月到期'])
    expect(store.get(old.id)).toBeNull()
    expect(store.summary('s1')).toBe('用户搬到了成都')
    expect(provider.requests[0]).toMatchObject({ thinking: false })
  })

  it('briefs on the first turn, then adds only relevant memories not shown yet', () => {
    const store = new MemoryStore(':memory:')
    store.add({ content: '常住成都', kind: 'profile', origin: 'user' })
    store.add({ content: '订酒店要含早餐', kind: 'fact', origin: 'user' })
    const shown = new Set<number>()
    expect(recallNote(store, { text: '你好', project: null, first: true, shown })).toContain('常住成都')
    expect(recallNote(store, { text: '订酒店要含早餐吗', project: null, first: false, shown })).toBeUndefined()
    store.add({ content: '酒店会员是华住会', kind: 'profile', origin: 'user' })
    expect(recallNote(store, { text: '帮我订酒店会员价', project: null, first: false, shown })).toContain('华住会')
  })
})

describe('memory categories, expiry and hybrid recall', () => {
  it('stores categories, hides expired memories, replaces updated ones and blends vector matches', async () => {
    const store = new MemoryStore(':memory:')
    const job = store.add({ content: '我是一名 Java 后端工程师', kind: 'profile', category: 'tech', origin: 'user' })!
    expect(job.category).toBe('tech')
    const old = store.add({ content: '常住成都', kind: 'profile', category: 'basic', origin: 'user' })!
    store.add({ content: '下周去上海出差', kind: 'fact', category: 'life', expiresAt: '2000-01-01T00:00:00.000Z', origin: 'user' })
    expect(store.recall('上海出差').map((m) => m.content)).toEqual([])

    applyExtraction(store, { save: [{ content: '现在常住杭州', kind: 'profile', category: 'basic', replaces: old.id }], forget: [], summary: '' }, { sessionId: 's', project: null })
    expect(store.get(old.id)).toBeNull()
    expect(store.list().map((m) => m.content)).toContain('现在常住杭州')

    // Fake 3-d embeddings: "职业" is close to the job memory although no words overlap.
    const vec = (...v: number[]) => new Float32Array(v)
    for (const m of store.pendingEmbeddings()) store.setEmbedding(m.id, m.content.includes('工程师') ? vec(1, 0, 0) : vec(0, 1, 0))
    expect(store.pendingEmbeddings()).toEqual([])
    expect(store.recall('我的职业是什么', { vector: vec(0.9, 0.1, 0) })[0]?.content).toBe('我是一名 Java 后端工程师')
    expect(store.recall('我的职业是什么').length).toBe(0)

    const fresh = new MemoryStore(':memory:')
    expect(recallNote(fresh, { text: '你好', project: null, first: true, shown: new Set(), getToKnow: true })).toContain('know little about the user')
    expect(recallNote(fresh, { text: '你好', project: null, first: true, shown: new Set() })).toBeUndefined()
  })
})
