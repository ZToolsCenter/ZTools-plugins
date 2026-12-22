import { useCallback, useEffect, useRef, useState } from 'react'
import type { RequestEvent, RequestInfo, RequestStartPayload } from './types'

export interface ResponseState {
  phase: 'idle' | 'sending' | 'done' | 'error' | 'cancelled'
  status?: number
  statusText?: string
  headers?: Array<[string, string]>
  finalUrl?: string
  body: string
  error?: string
  durationMs?: number
  firstByteMs?: number
  totalBytes?: number
  isStreaming: boolean
  contentType?: string
  httpVersion?: string
  startedAt?: number
}

export interface FinishedInfo {
  status?: number
  durationMs?: number
}

const EMPTY: ResponseState = { phase: 'idle', body: '', isStreaming: false }

function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return Date.now().toString(36) + Math.random().toString(36).slice(2)
}

export function useRequest(onFinished?: (info: FinishedInfo) => void) {
  const [response, setResponse] = useState<ResponseState>(EMPTY)
  const [requestInfo, setRequestInfo] = useState<RequestInfo | undefined>(undefined)

  const idRef = useRef<string | null>(null)
  const startedRef = useRef(0)
  const statusRef = useRef<number | undefined>(undefined)
  const pendingRef = useRef('')
  const flushTimerRef = useRef<number | null>(null)
  const onFinishedRef = useRef(onFinished)
  onFinishedRef.current = onFinished

  const flushNow = useCallback(() => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current)
      flushTimerRef.current = null
    }
    const text = pendingRef.current
    if (!text) return
    pendingRef.current = ''
    setResponse((prev) => ({ ...prev, body: prev.body + text }))
  }, [])

  const scheduleFlush = useCallback(() => {
    if (flushTimerRef.current !== null) return
    flushTimerRef.current = window.setTimeout(() => {
      flushTimerRef.current = null
      flushNow()
    }, 16)
  }, [flushNow])

  const handleEvent = useCallback(
    (event: RequestEvent) => {
      if (!idRef.current || event.id !== idRef.current) return
      if (event.type === 'request') {
        setRequestInfo({
          method: event.method,
          url: event.url,
          httpVersion: event.httpVersion,
          headers: event.headers,
          bodyText: event.bodyText,
          bodySize: event.bodySize,
          binary: event.binary
        })
        return
      }
      if (event.type === 'headers') {
        statusRef.current = event.status
        const ctEntry = event.headers.find(([k]) => k.toLowerCase() === 'content-type')
        const contentType = ctEntry ? ctEntry[1] : ''
        setResponse((prev) => ({
          ...prev,
          status: event.status,
          statusText: event.statusText,
          headers: event.headers,
          finalUrl: event.finalUrl,
          contentType,
          httpVersion: event.httpVersion,
          isStreaming: /text\/event-stream/i.test(contentType),
          firstByteMs: Date.now() - startedRef.current
        }))
        return
      }
      if (event.type === 'data') {
        pendingRef.current += event.text
        scheduleFlush()
        return
      }
      if (event.type === 'end') {
        flushNow()
        const durationMs = Date.now() - startedRef.current
        setResponse((prev) => ({
          ...prev,
          phase: 'done',
          durationMs,
          totalBytes: event.totalBytes
        }))
        onFinishedRef.current?.({ status: statusRef.current, durationMs })
        return
      }
      if (event.type === 'error') {
        flushNow()
        const durationMs = Date.now() - startedRef.current
        setResponse((prev) => ({
          ...prev,
          phase: 'error',
          error: event.message,
          durationMs
        }))
        onFinishedRef.current?.({ status: statusRef.current, durationMs })
      }
    },
    [flushNow, scheduleFlush]
  )

  const cancel = useCallback(() => {
    const id = idRef.current
    if (!id) return
    const wasActive = true
    idRef.current = null
    window.services.cancelRequest(id)
    flushNow()
    const durationMs = Date.now() - startedRef.current
    if (wasActive) {
      setResponse((prev) => ({
        ...prev,
        phase: 'cancelled',
        durationMs
      }))
    }
    onFinishedRef.current?.({ status: statusRef.current, durationMs })
  }, [flushNow])

  const send = useCallback(
    (payload: Omit<RequestStartPayload, 'id'>) => {
      if (idRef.current) {
        window.services.cancelRequest(idRef.current)
      }
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current)
        flushTimerRef.current = null
      }
      pendingRef.current = ''
      const id = newId()
      idRef.current = id
      startedRef.current = Date.now()
      statusRef.current = undefined
      setResponse({ phase: 'sending', body: '', isStreaming: false, startedAt: startedRef.current })
      setRequestInfo(undefined)
      window.services.eventHandler = handleEvent
      window.services.startRequest({ ...payload, id })
    },
    [handleEvent]
  )

  useEffect(() => {
    return () => {
      if (idRef.current) {
        window.services.cancelRequest(idRef.current)
        idRef.current = null
      }
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current)
      }
    }
  }, [])

  return { response, requestInfo, send, cancel }
}
