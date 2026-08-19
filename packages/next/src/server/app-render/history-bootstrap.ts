// This must remain self-contained plain JavaScript. It is emitted inline so it
// can observe history changes before the external client bootstrap runs.
// Keep it readable: this bridge is small enough that maintaining a
// separate generated/minified artifact would cost more than it saves.
export const historyBootstrapScript = String.raw`
(function () {
  var currentHistory = history
  var originalPushState = currentHistory.pushState
  var originalReplaceState = currentHistory.replaceState
  var activationMarker = '__PRIVATE_NEXTJS_INTERNALS_HISTORY_ACTIVATION'
  var earlyHistory = {
    activationHref: location.href,
    originalPushState: originalPushState,
    originalReplaceState: originalReplaceState,
    onPopState: recordHistory,
    revision: 0,
    observedHref: location.href,
    reconciliation: { kind: 'pending' },
  }

  function recordHistory() {
    earlyHistory.revision++
    earlyHistory.observedHref = location.href
  }

  // The browser-created entry has no App Router state yet. Mark it as belonging
  // to this document so a traversal back to it can be associated with the
  // initial router tree once hydration creates that tree.
  var currentState = currentHistory.state
  var activationState
  if (Array.isArray(currentState)) {
    activationState = currentState.slice()
  } else if (currentState != null && typeof currentState === 'object') {
    activationState = Object.assign({}, currentState)
  } else {
    activationState = {}
  }
  delete activationState.__NA
  delete activationState.__PRIVATE_NEXTJS_INTERNALS_TREE
  activationState[activationMarker] = true
  originalReplaceState.call(
    currentHistory,
    activationState,
    '',
    location.href
  )

  function copyNextJsInternalHistoryState(data) {
    var copiedData
    if (Array.isArray(data)) {
      copiedData = data.slice()
    } else if (data != null && typeof data === 'object') {
      copiedData = Object.assign({}, data)
    } else {
      copiedData = {}
    }
    var currentState = currentHistory.state
    if (currentState && currentState.__NA) {
      copiedData.__NA = currentState.__NA
      copiedData.__PRIVATE_NEXTJS_INTERNALS_TREE =
        currentState.__PRIVATE_NEXTJS_INTERNALS_TREE
    } else if (currentState && currentState[activationMarker]) {
      copiedData[activationMarker] = true
    }
    return copiedData
  }

  currentHistory.pushState = function (data) {
    arguments[0] = copyNextJsInternalHistoryState(data)
    originalPushState.apply(currentHistory, arguments)
    recordHistory()
  }
  currentHistory.replaceState = function (data) {
    arguments[0] = copyNextJsInternalHistoryState(data)
    originalReplaceState.apply(currentHistory, arguments)
    recordHistory()
  }
  addEventListener('popstate', recordHistory)
  self.__next_h = earlyHistory
})()
`

export function prependHistoryBootstrapScript(
  bootstrapScriptContent: string | undefined
) {
  return bootstrapScriptContent
    ? `${historyBootstrapScript};${bootstrapScriptContent}`
    : historyBootstrapScript
}
