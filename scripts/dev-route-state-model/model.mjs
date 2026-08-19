import assert from 'node:assert/strict'

const sorted = (values) => [...values].sort()
const objectFromMap = (map) =>
  Object.fromEntries([...map].sort(([a], [b]) => a.localeCompare(b)))

export function route(pathname, options = {}) {
  return {
    pathname,
    kind: options.kind ?? 'app',
    dynamic: options.dynamic ?? pathname.includes('['),
    metadata: options.metadata ?? false,
    content: options.content ?? (pathname.slice(1) || 'home'),
    interception: options.interception,
    definition: options.definition ?? `${options.kind ?? 'app'}:${pathname}`,
  }
}

export class ParentModel {
  constructor({ bundler = 'webpack', publicFiles = [] } = {}) {
    assert.match(bundler, /^(webpack|turbo)$/)
    this.bundler = bundler
    this.publicFiles = new Set(publicFiles)
    this.routeState = {
      appFiles: new Set(),
      pageFiles: new Set(),
      metadata: new Map(),
      definitions: new Map(),
      dynamicRoutes: [],
      nextDataRoutes: new Set(),
      beforeFiles: [],
    }
    this.compilerRoutes = new Set()
    this.previousWatchpackRoutes = undefined
    this.watchpackRoutes = undefined
    this.turbopackRoutes = undefined
    this.announcedTurbopackRoutes = undefined
    this.observedWatchpackRoutes = new Set()
    this.announcements = []
    this.actors = new Map()
    this.scanQueue = []
    this.activeScan = undefined
  }

  get fs() {
    return this.routeState
  }

  digest() {
    return {
      appFiles: sorted(this.fs.appFiles),
      pageFiles: sorted(this.fs.pageFiles),
      metadata: objectFromMap(this.fs.metadata),
      definitions: objectFromMap(this.fs.definitions),
      dynamicRoutes: this.fs.dynamicRoutes.map((entry) => entry.pathname),
      nextDataRoutes: sorted(this.fs.nextDataRoutes),
      beforeFiles: this.fs.beforeFiles.map((entry) => ({ ...entry })),
      compilerRoutes: sorted(this.compilerRoutes),
      announcements: this.announcements.map((entry) => ({ ...entry })),
    }
  }

  startScan(name, view, options = {}) {
    this.#addActor(name, this.#scan([...view], options), { kind: 'scan' })
    this.scanQueue.push(name)
    this.#startNextScan()
  }

  *#scan(view, { failAt } = {}) {
    const fail = (checkpoint) => {
      if (failAt === checkpoint) throw new Error(`scan failed at ${checkpoint}`)
    }
    const routes = [...view]
    yield 'entered'

    const candidate = {
      appFiles: new Set(),
      pageFiles: new Set(),
      metadata: new Map(),
      definitions: new Map(),
      dynamicRoutes: [],
      nextDataRoutes: new Set(),
      beforeFiles: [],
    }
    fail('clear')
    yield 'membership-cleared'

    for (const entry of routes) {
      if (entry.metadata) {
        candidate.metadata.set(entry.pathname, entry.definition)
      }
      if (entry.kind === 'app' && !entry.metadata) {
        candidate.appFiles.add(entry.pathname)
      } else {
        if (entry.kind === 'page') {
          candidate.pageFiles.add(entry.pathname)
          candidate.nextDataRoutes.add(entry.pathname)
        }
      }
    }
    fail('membership')
    yield 'membership-derived'

    for (const entry of routes) {
      candidate.definitions.set(entry.pathname, entry)
    }
    fail('definitions')
    yield 'definitions-replaced'

    for (const entry of routes) {
      if (entry.interception) {
        candidate.beforeFiles.push({
          source: entry.interception.source,
          destination: entry.pathname,
        })
      }
    }
    fail('interception')
    yield 'interception-rewrites-appended'

    candidate.dynamicRoutes = [...routes, ...routes]
    fail('dynamic')
    yield 'dynamic-routes-replaced'

    this.routeState = candidate
    const currentRoutes = new Set(routes.map((entry) => entry.pathname))
    if (this.bundler === 'webpack') {
      if (this.previousWatchpackRoutes) {
        this.#announceDiff(this.previousWatchpackRoutes, currentRoutes)
      }
      this.previousWatchpackRoutes = currentRoutes
    } else {
      this.#updateWatchpack(currentRoutes)
    }
    yield 'announcements-sent'
    return 'completed'
  }

  updateTurbopack(routes) {
    const current = new Set(routes)
    this.turbopackRoutes = current
    this.compilerRoutes = current
    this.#reconcileTurbopackAnnouncements()
  }

  setCompilerRoutes(routes) {
    this.compilerRoutes = new Set(routes)
  }

  startRequest(name, pathname, options = {}) {
    this.#addActor(name, this.#request(pathname, options))
  }

  *#request(pathname, { rsc = false } = {}) {
    const routeState = this.routeState
    yield 'started'
    const rewrite = rsc
      ? routeState.beforeFiles.find((entry) => entry.source === pathname)
      : undefined
    const resolvedPathname = rewrite?.destination ?? pathname
    yield 'rewrites-read'

    const publicMatch = this.publicFiles.has(resolvedPathname)
    let routeMatch = this.#exactMatch(routeState, resolvedPathname)
    yield 'exact-state-read'

    if (!routeMatch) {
      const dynamic = routeState.dynamicRoutes.find((entry) =>
        this.#matches(entry.pathname, resolvedPathname)
      )
      yield 'dynamic-state-read'
      if (dynamic) routeMatch = this.#exactMatch(routeState, dynamic.pathname)
    }

    if (routeMatch) {
      const compilerRoute = routeMatch.dynamicPattern ?? resolvedPathname
      yield 'before-ensure'
      if (!this.compilerRoutes.has(compilerRoute)) routeMatch = undefined
      yield 'after-ensure'
    }

    const conflict =
      publicMatch &&
      (routeState.appFiles.has(resolvedPathname) ||
        routeState.pageFiles.has(resolvedPathname))
    yield 'conflict-state-read'

    return conflict
      ? { status: 500, outcome: 'public-route-conflict' }
      : publicMatch
        ? { status: 200, outcome: 'public' }
        : routeMatch
          ? {
              status: 200,
              outcome: routeMatch.kind,
              content: routeMatch.content,
            }
          : { status: 404, outcome: 'not-found' }
  }

  request(pathname, options) {
    const name = `request:${this.actors.size}`
    this.startRequest(name, pathname, options)
    return this.run(name)
  }

  dataRequest(pathname) {
    const prefix = '/_next/data/development'
    assert(pathname.startsWith(prefix) && pathname.endsWith('.json'))
    const page = pathname.slice(prefix.length, -'.json'.length) || '/'
    if (!this.fs.nextDataRoutes.has(page)) {
      return { status: 404, outcome: 'not-found' }
    }
    const match = this.#exactMatch(this.routeState, page)
    return match && match.kind === 'page' && this.compilerRoutes.has(page)
      ? { status: 200, outcome: 'page-data' }
      : { status: 404, outcome: 'not-found' }
  }

  metadataRequest(pathname) {
    return this.fs.metadata.has(pathname)
      ? { status: 200, outcome: 'metadata' }
      : { status: 404, outcome: 'not-found' }
  }

  step(name, expected) {
    const actor = this.actors.get(name)
    assert(actor && !actor.done, `actor ${name} is not runnable`)
    assert(!actor.blocked, `actor ${name} is waiting for an earlier scan`)
    let result
    try {
      result = actor.iterator.next()
    } catch (error) {
      actor.done = true
      if (actor.kind === 'scan') {
        assert.equal(this.activeScan, name)
        this.activeScan = undefined
        this.#startNextScan()
      }
      throw error
    }
    actor.done = result.done
    actor.value = result.value
    if (result.done && actor.kind === 'scan') {
      assert.equal(this.activeScan, name)
      this.activeScan = undefined
      this.#startNextScan()
    }
    if (expected) assert.equal(result.value, expected)
    return result
  }

  run(name) {
    let result
    do result = this.step(name)
    while (!result.done)
    return result.value
  }

  #exactMatch(routeState, pathname) {
    const definition = routeState.definitions.get(pathname)
    if (!definition) return undefined
    return {
      kind: definition.kind,
      content: definition.content,
      dynamicPattern: pathname.includes('[') ? pathname : undefined,
    }
  }

  #announceDiff(previous, current) {
    for (const pathname of sorted(
      [...current].filter((x) => !previous.has(x))
    )) {
      this.announcements.push({ type: 'added', pathname })
    }
    for (const pathname of sorted(
      [...previous].filter((x) => !current.has(x))
    )) {
      this.announcements.push({ type: 'removed', pathname })
    }
  }

  #updateWatchpack(routes) {
    this.watchpackRoutes = new Set(routes)
    for (const pathname of this.watchpackRoutes) {
      this.observedWatchpackRoutes.add(pathname)
    }
    this.#reconcileTurbopackAnnouncements()
  }

  #reconcileTurbopackAnnouncements() {
    if (!this.watchpackRoutes || !this.turbopackRoutes) return
    if (!this.announcedTurbopackRoutes) {
      this.announcedTurbopackRoutes = new Set([
        ...this.watchpackRoutes,
        ...this.turbopackRoutes,
      ])
      return
    }

    const previous = this.announcedTurbopackRoutes
    const ready = new Set()
    for (const pathname of new Set([
      ...this.watchpackRoutes,
      ...this.turbopackRoutes,
    ])) {
      const watchpackHasRoute = this.watchpackRoutes.has(pathname)
      const turbopackHasRoute = this.turbopackRoutes.has(pathname)
      if (
        (watchpackHasRoute && turbopackHasRoute) ||
        (watchpackHasRoute !== turbopackHasRoute && previous.has(pathname))
      ) {
        ready.add(pathname)
      }
    }

    for (const pathname of sorted([...ready].filter((x) => !previous.has(x)))) {
      this.announcements.push({ type: 'added', pathname })
    }
    for (const pathname of sorted(
      [...previous].filter(
        (x) => !ready.has(x) && this.observedWatchpackRoutes.has(x)
      )
    )) {
      this.announcements.push({ type: 'removed', pathname })
    }
    this.announcedTurbopackRoutes = ready
    for (const pathname of this.observedWatchpackRoutes) {
      if (
        !this.watchpackRoutes.has(pathname) &&
        !this.turbopackRoutes.has(pathname)
      ) {
        this.observedWatchpackRoutes.delete(pathname)
      }
    }
  }

  #matches(pattern, pathname) {
    const patternParts = pattern.split('/')
    const pathnameParts = pathname.split('/')
    return (
      patternParts.length === pathnameParts.length &&
      patternParts.every((part, index) =>
        part.startsWith('[')
          ? pathnameParts[index].length > 0
          : part === pathnameParts[index]
      )
    )
  }

  #startNextScan() {
    if (this.activeScan !== undefined || this.scanQueue.length === 0) return
    const name = this.scanQueue.shift()
    this.activeScan = name
    this.actors.get(name).blocked = false
  }

  #addActor(name, iterator, { kind = 'request' } = {}) {
    assert(!this.actors.has(name), `duplicate actor ${name}`)
    this.actors.set(name, {
      iterator,
      kind,
      blocked: kind === 'scan',
      done: false,
      value: undefined,
    })
  }
}
