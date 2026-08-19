import type { AttributeValue } from 'next/dist/compiled/@opentelemetry/api'
import type { RequestInsightKind } from '../../../next-devtools/shared/request-insights'
import type {
  RequestInsightProxyStatus,
  RequestInsightSource,
} from '../../../shared/lib/request-insights'
import { getOrCreateGlobalAsyncLocalStorage } from '../../app-render/async-local-storage'

export type SpanStoreAttributes = Record<string, AttributeValue>

export type SpanStoreLink = {
  traceId: string
  spanId: string
  attributes?: SpanStoreAttributes
}

export type SpanStoreEvent = {
  name: string
  timestamp: number
  attributes?: SpanStoreAttributes
}

export type SpanStoreRecord = {
  name: string
  timestamp: number
  startTime?: number
  durationMs?: number
  status?: 'ok' | 'error'
  traceId?: string
  spanId?: string
  parentSpanId?: string
  requestId?: string
  requestInsightKind?: RequestInsightKind
  requestInsightSource?: RequestInsightSource
  requestInsightProxyStatus?: RequestInsightProxyStatus
  htmlRequestId?: string
  route?: string
  url?: string
  attributes?: SpanStoreAttributes
  links?: SpanStoreLink[]
  events?: SpanStoreEvent[]
  error?: {
    type?: string
    message?: string
  }
}

export type LocalSpanParent = {
  traceId: string
  spanId: string
}

export type LocalSpanBatch = {
  spans: SpanStoreRecord[]
  droppedSpanCount: number
}

export function createLocalSpanBatch(
  parent: LocalSpanParent,
  {
    maxSpans,
    maxBytes,
  }: {
    maxSpans: number
    maxBytes: number
  }
) {
  const spans: SpanStoreRecord[] = []
  let byteLength = 0
  let droppedSpanCount = 0

  return {
    record(span: SpanStoreRecord): void {
      if (spans.length >= maxSpans) {
        droppedSpanCount++
        return
      }

      const spanByteLength = Buffer.byteLength(JSON.stringify(span), 'utf8')
      if (byteLength + spanByteLength > maxBytes) {
        droppedSpanCount++
        return
      }

      spans.push(span)
      byteLength += spanByteLength
    },

    finish(): LocalSpanBatch {
      const spanIds = new Set<string>()
      for (const span of spans) {
        if (span.spanId) {
          spanIds.add(span.spanId)
        }
      }

      return {
        spans: spans.map((span) => ({
          ...span,
          traceId: parent.traceId,
          parentSpanId:
            span.parentSpanId && spanIds.has(span.parentSpanId)
              ? span.parentSpanId
              : parent.spanId,
          links: span.links?.map((link) =>
            spanIds.has(link.spanId)
              ? {
                  ...link,
                  traceId: parent.traceId,
                }
              : link
          ),
        })),
        droppedSpanCount,
      }
    },
  }
}

type SpanRecorderForTest = (span: SpanStoreRecord) => void
type LocalSpanSink = (span: SpanStoreRecord) => void

let spanRecorderForTest: SpanRecorderForTest | undefined

function getLocalSpanSinkStorage() {
  return getOrCreateGlobalAsyncLocalStorage<LocalSpanSink>('local-span-sink')
}

export function runWithLocalSpanSink<T>(sink: LocalSpanSink, fn: () => T): T {
  return getLocalSpanSinkStorage().run(sink, fn)
}

export function isLocalSpanSinkActive(): boolean {
  return getLocalSpanSinkStorage().getStore() !== undefined
}

export function recordSpan(record: Omit<SpanStoreRecord, 'timestamp'>): void {
  if (!isLocalSpanRecordingEnabled()) {
    return
  }

  const spanRecord: SpanStoreRecord = {
    timestamp: getCurrentTimestamp(),
    ...record,
  }

  const localSpanSink = getLocalSpanSinkStorage().getStore()
  localSpanSink?.(spanRecord)
  spanRecorderForTest?.(spanRecord)

  if (!localSpanSink && isRequestInsightsEnabled() && spanRecord.requestId) {
    const { recordRequestInsightSpan } =
      require('./request-insights') as typeof import('./request-insights')
    recordRequestInsightSpan(spanRecord)
  }
}

export function setSpanRecorderForTest(
  recorder: SpanRecorderForTest | undefined
): void {
  spanRecorderForTest = recorder
}

export function isLocalSpanRecordingEnabled(): boolean {
  if (!process.env.__NEXT_DEV_SERVER) {
    return false
  }

  return (
    isLocalSpanSinkActive() ||
    spanRecorderForTest !== undefined ||
    isRequestInsightsEnabled()
  )
}

export function isRequestInsightsEnabled(): boolean {
  if (!process.env.__NEXT_DEV_SERVER) {
    return false
  }

  const value = process.env.__NEXT_REQUEST_INSIGHTS
  return isEnabledEnvValue(value)
}

function isEnabledEnvValue(value: string | undefined): boolean {
  return value === '1' || value === 'true' || (value as unknown) === true
}

function getCurrentTimestamp(): number {
  return performance.timeOrigin + performance.now()
}
