import type { AppHistoryState } from './router-reducer/router-reducer-types'
import { restore, traverse } from './navigator'

const ACTIVATION_MARKER = '__PRIVATE_NEXTJS_INTERNALS_HISTORY_ACTIVATION'

type HistoryBootstrapBridge = {
  activationHref: string
  originalPushState: typeof window.history.pushState
  originalReplaceState: typeof window.history.replaceState
  onPopState: () => void
  revision: number
  observedHref: string
  reconciliation: { kind: 'pending' } | { kind: 'reconciled'; revision: number }
}

type AppRouterHistoryState = {
  __NA: true
  __PRIVATE_NEXTJS_INTERNALS_TREE: AppHistoryState
  [key: string]: unknown
}

declare global {
  interface Window {
    __next_h?: HistoryBootstrapBridge
  }
}

// Entries pushed before hydration can only refer to the initial router tree by
// the activation marker installed by the bootstrap script. Keep that mapping
// after the bridge is removed so those entries remain traversable.
let activationHistoryState: AppHistoryState
let ownsHistory = false
let preserveCurrentStateOnNextWrite = false

type HistoryEntry =
  | { kind: 'app'; historyState: AppHistoryState }
  | { kind: 'activation' }
  | { kind: 'unknown' }

export function getHistoryActivationUrl(): URL {
  const activationUrl = new URL(
    window.__next_h?.activationHref ?? window.location.href
  )
  if (isActivationRoute(activationUrl)) {
    activationUrl.hash = window.location.hash
  }
  return activationUrl
}

function readHistoryEntry(state: unknown): HistoryEntry {
  if (state === null || typeof state !== 'object') {
    return { kind: 'unknown' }
  }

  const historyState = state as Record<string, unknown>
  if (
    historyState.__NA === true &&
    historyState.__PRIVATE_NEXTJS_INTERNALS_TREE !== undefined
  ) {
    return {
      kind: 'app',
      historyState:
        historyState.__PRIVATE_NEXTJS_INTERNALS_TREE as AppHistoryState,
    }
  }
  if (historyState[ACTIVATION_MARKER] === true) {
    return { kind: 'activation' }
  }
  return { kind: 'unknown' }
}

function isActivationRoute(activationUrl: URL): boolean {
  const currentUrl = new URL(window.location.href)
  return (
    activationUrl.origin === currentUrl.origin &&
    activationUrl.pathname === currentUrl.pathname &&
    activationUrl.search === currentUrl.search
  )
}

function markHistoryReconciled(bridge: HistoryBootstrapBridge): void {
  bridge.reconciliation = {
    kind: 'reconciled',
    revision: bridge.revision,
  }
  bridge.observedHref = window.location.href
}

export function initializeHistoryBridge(
  initialHistoryState: AppHistoryState
): 'hydrate' | 'reload' {
  const bridge = window.__next_h
  if (bridge === undefined) {
    return 'hydrate'
  }

  activationHistoryState = initialHistoryState
  const historyEntry = readHistoryEntry(window.history.state)
  if (historyEntry.kind === 'activation') {
    if (isActivationRoute(new URL(bridge.activationHref))) {
      markHistoryReconciled(bridge)
    }
    return 'hydrate'
  }

  if (historyEntry.kind === 'unknown') {
    if (isActivationRoute(new URL(bridge.activationHref))) {
      markHistoryReconciled(bridge)
      return 'hydrate'
    }
    return 'reload'
  }

  return 'hydrate'
}

function copyNextJsInternalHistoryState(
  data: unknown
): Record<string, unknown> {
  let copiedData: Record<string, unknown>
  if (Array.isArray(data)) {
    // Arrays are objects and can carry Next.js' string-keyed metadata, but
    // TypeScript does not model those extra properties on `unknown[]`.
    copiedData = [...data] as unknown as Record<string, unknown>
  } else if (data !== null && typeof data === 'object') {
    copiedData = { ...data }
  } else {
    copiedData = {}
  }
  const currentState = window.history.state
  if (currentState?.__NA) {
    copiedData.__NA = currentState.__NA
    copiedData.__PRIVATE_NEXTJS_INTERNALS_TREE =
      currentState.__PRIVATE_NEXTJS_INTERNALS_TREE
  }
  return copiedData
}

function hasUnobservedHistoryChange(): boolean {
  const bridge = window.__next_h
  if (bridge === undefined) {
    return false
  }
  if (bridge.reconciliation.kind === 'pending') {
    return true
  }
  return (
    bridge.reconciliation.revision !== bridge.revision ||
    bridge.observedHref !== window.location.href
  )
}

export function writeHistory(
  method: 'pushState' | 'replaceState',
  data: AppRouterHistoryState,
  url: string | URL | null
): void {
  const bridge = window.__next_h
  // The initial insertion effect must not overwrite an entry that startup did
  // not observe. The Router effect will restore that entry when it takes over.
  if (hasUnobservedHistoryChange()) {
    return
  }
  const historyState = {
    ...(preserveCurrentStateOnNextWrite ? window.history.state : {}),
    ...data,
  }
  delete historyState[ACTIVATION_MARKER]
  let write: typeof window.history.pushState
  if (bridge === undefined) {
    write = window.history[method]
  } else if (method === 'pushState') {
    write = bridge.originalPushState
  } else {
    write = bridge.originalReplaceState
  }
  write.call(window.history, historyState, '', url)
  preserveCurrentStateOnNextWrite = false
  if (bridge !== undefined) {
    bridge.revision++
    markHistoryReconciled(bridge)
  }
}

type HistoryHandoff =
  | { kind: 'unchanged' }
  | { kind: 'restore'; historyState: AppHistoryState }
  | { kind: 'reload' }

export function takeHistoryOwnership(): HistoryHandoff {
  if (ownsHistory) {
    return { kind: 'unchanged' }
  }
  ownsHistory = true

  const bridge = window.__next_h
  let handoff: HistoryHandoff = { kind: 'unchanged' }
  if (hasUnobservedHistoryChange()) {
    const historyEntry = readHistoryEntry(window.history.state)
    if (historyEntry.kind === 'app') {
      handoff = {
        kind: 'restore',
        historyState: historyEntry.historyState,
      }
    } else if (historyEntry.kind === 'activation') {
      handoff = {
        kind: 'restore',
        historyState: activationHistoryState,
      }
    } else {
      handoff = { kind: 'reload' }
    }
  }
  const originalPushState = (
    bridge?.originalPushState ?? window.history.pushState
  ).bind(window.history)
  const originalReplaceState = (
    bridge?.originalReplaceState ?? window.history.replaceState
  ).bind(window.history)

  if (handoff.kind === 'restore') {
    const currentState = { ...window.history.state }
    delete currentState[ACTIVATION_MARKER]
    originalReplaceState(
      {
        ...currentState,
        __NA: true,
        __PRIVATE_NEXTJS_INTERNALS_TREE: handoff.historyState,
      },
      '',
      window.location.href
    )
    preserveCurrentStateOnNextWrite = true
  }

  if (bridge !== undefined) {
    window.removeEventListener('popstate', bridge.onPopState)
  }
  delete window.__next_h

  const applyUrlFromHistoryPushReplace = (
    url: string | URL | null | undefined
  ) => {
    const href = window.location.href
    restore(
      new URL(url ?? href, href),
      window.history.state?.__PRIVATE_NEXTJS_INTERNALS_TREE
    )
  }

  window.history.pushState = function pushState(
    data: Parameters<History['pushState']>[0],
    _unused: Parameters<History['pushState']>[1],
    url?: Parameters<History['pushState']>[2]
  ): void {
    if (data?.__NA || data?._N) {
      return originalPushState(data, _unused, url)
    }

    data = copyNextJsInternalHistoryState(data)
    if (url) {
      applyUrlFromHistoryPushReplace(url)
    }
    return originalPushState(data, _unused, url)
  }

  window.history.replaceState = function replaceState(
    data: Parameters<History['replaceState']>[0],
    _unused: Parameters<History['replaceState']>[1],
    url?: Parameters<History['replaceState']>[2]
  ): void {
    if (data?.__NA || data?._N) {
      return originalReplaceState(data, _unused, url)
    }

    data = copyNextJsInternalHistoryState(data)
    if (url) {
      applyUrlFromHistoryPushReplace(url)
    }
    return originalReplaceState(data, _unused, url)
  }

  const onPopState = (event: PopStateEvent) => {
    if (!event.state) {
      return
    }

    const historyEntry = readHistoryEntry(event.state)
    if (historyEntry.kind === 'unknown') {
      window.location.reload()
      return
    }
    if (historyEntry.kind === 'activation') {
      traverse(window.location.href, activationHistoryState)
      return
    }
    traverse(window.location.href, historyEntry.historyState)
  }
  window.addEventListener('popstate', onPopState)

  return handoff
}
