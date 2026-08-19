import {
  clearRequestInsightsForTest,
  getRequestInsightsSnapshot,
} from './request-insights'
import {
  createLocalSpanBatch,
  isLocalSpanRecordingEnabled,
  isRequestInsightsEnabled,
  recordSpan,
  runWithLocalSpanSink,
  setSpanRecorderForTest,
  type SpanStoreRecord,
} from './span-store'

const originalRequestInsights = process.env.__NEXT_REQUEST_INSIGHTS
const originalDevServer = process.env.__NEXT_DEV_SERVER

function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[name]
  } else {
    process.env[name] = value
  }
}

describe('span recording', () => {
  beforeEach(() => {
    process.env.__NEXT_DEV_SERVER = '1'
    delete process.env.__NEXT_REQUEST_INSIGHTS
  })

  afterEach(() => {
    restoreEnv('__NEXT_REQUEST_INSIGHTS', originalRequestInsights)
    restoreEnv('__NEXT_DEV_SERVER', originalDevServer)
    setSpanRecorderForTest(undefined)
    clearRequestInsightsForTest()
  })

  it('records completed spans only when there is a consumer', () => {
    const records: SpanStoreRecord[] = []

    expect(isLocalSpanRecordingEnabled()).toBe(false)
    recordSpan({ name: 'test.unconsumed' })
    expect(records).toEqual([])

    setSpanRecorderForTest((span) => records.push(span))
    expect(isLocalSpanRecordingEnabled()).toBe(true)
    recordSpan({
      name: 'test.consumed',
      attributes: {
        'next.phase': 'render',
      },
    })

    expect(records).toEqual([
      expect.objectContaining({
        name: 'test.consumed',
        timestamp: expect.any(Number),
        attributes: {
          'next.phase': 'render',
        },
      }),
    ])
  })

  it('forwards request spans directly to request insights', () => {
    process.env.__NEXT_REQUEST_INSIGHTS = 'true'

    recordSpan({
      name: 'render route (app) /dashboard',
      startTime: 100,
      durationMs: 25,
      status: 'ok',
      requestId: 'req_1',
      route: '/dashboard',
    })

    expect(getRequestInsightsSnapshot()).toEqual({
      requests: [
        expect.objectContaining({
          requestId: 'req_1',
          route: '/dashboard',
          spans: [
            expect.objectContaining({
              name: 'render route (app) /dashboard',
              startTime: 100,
              durationMs: 25,
            }),
          ],
        }),
      ],
    })
  })

  it('scopes forwarded span recording without retaining it locally', () => {
    process.env.__NEXT_REQUEST_INSIGHTS = 'true'
    const records: SpanStoreRecord[] = []

    runWithLocalSpanSink(
      (span) => records.push(span),
      () => {
        recordSpan({ name: 'worker span', requestId: 'req_worker' })
      }
    )

    expect(records).toEqual([
      expect.objectContaining({
        name: 'worker span',
        requestId: 'req_worker',
      }),
    ])
    expect(getRequestInsightsSnapshot()).toEqual({ requests: [] })
  })

  it('builds a bounded batch under the propagated parent', () => {
    const batch = createLocalSpanBatch(
      { traceId: 'main-trace', spanId: 'main-parent' },
      { maxSpans: 3, maxBytes: 10_000 }
    )

    batch.record({
      name: 'worker root',
      timestamp: 1,
      traceId: 'worker-trace',
      spanId: 'worker-root',
    })
    batch.record({
      name: 'worker child',
      timestamp: 2,
      traceId: 'worker-trace',
      spanId: 'worker-child',
      parentSpanId: 'worker-root',
      links: [{ traceId: 'worker-trace', spanId: 'worker-root' }],
    })
    batch.record({
      name: 'orphaned worker child',
      timestamp: 3,
      spanId: 'worker-orphan',
      parentSpanId: 'missing-worker-parent',
    })
    batch.record({ name: 'over the count limit', timestamp: 4 })

    expect(batch.finish()).toEqual({
      spans: [
        expect.objectContaining({
          name: 'worker root',
          traceId: 'main-trace',
          parentSpanId: 'main-parent',
        }),
        expect.objectContaining({
          name: 'worker child',
          traceId: 'main-trace',
          parentSpanId: 'worker-root',
          links: [{ traceId: 'main-trace', spanId: 'worker-root' }],
        }),
        expect.objectContaining({
          name: 'orphaned worker child',
          traceId: 'main-trace',
          parentSpanId: 'main-parent',
        }),
      ],
      droppedSpanCount: 1,
    })
  })

  it('bounds a local span batch by serialized bytes', () => {
    const batch = createLocalSpanBatch(
      { traceId: 'main-trace', spanId: 'main-parent' },
      { maxSpans: 10, maxBytes: 1 }
    )
    batch.record({ name: 'too large', timestamp: 1 })

    expect(batch.finish()).toEqual({ spans: [], droppedSpanCount: 1 })
  })

  it('does not serialize spans after reaching the count limit', () => {
    const batch = createLocalSpanBatch(
      { traceId: 'main-trace', spanId: 'main-parent' },
      { maxSpans: 1, maxBytes: 10_000 }
    )
    batch.record({ name: 'included', timestamp: 1 })

    const spanThatMustNotBeSerialized = {
      name: 'over the count limit',
      timestamp: 2,
      toJSON() {
        throw new Error('unexpected serialization')
      },
    } as SpanStoreRecord

    expect(() => batch.record(spanThatMustNotBeSerialized)).not.toThrow()
    expect(batch.finish()).toEqual({
      spans: [expect.objectContaining({ name: 'included' })],
      droppedSpanCount: 1,
    })
  })

  it('does not record spans outside the dev server', () => {
    const recorder = jest.fn()
    delete process.env.__NEXT_DEV_SERVER
    process.env.__NEXT_REQUEST_INSIGHTS = 'true'
    setSpanRecorderForTest(recorder)

    expect(isRequestInsightsEnabled()).toBe(false)
    expect(isLocalSpanRecordingEnabled()).toBe(false)

    recordSpan({ name: 'test.production', requestId: 'req_2' })
    expect(recorder).not.toHaveBeenCalled()
    expect(getRequestInsightsSnapshot()).toEqual({ requests: [] })
  })

  it('treats boolean define-env request insights values as enabled', () => {
    ;(process.env.__NEXT_REQUEST_INSIGHTS as unknown) = true

    expect(isRequestInsightsEnabled()).toBe(true)
  })
})
