import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { ParentModel, route } from './model.mjs'

const parentObservations = JSON.parse(
  await readFile(new URL('./parent-observations.json', import.meta.url), 'utf8')
)

const scenarios = [
  {
    name: 'app-exact-lifecycle',
    routes: [[route('/existing', { content: 'existing' })]],
    probes: ['/existing', '/added', '/renamed'],
    mutations: [
      [
        route('/added', { content: 'added' }),
        route('/existing', { content: 'existing' }),
      ],
      [
        route('/existing', { content: 'existing' }),
        route('/renamed', { content: 'renamed' }),
      ],
    ],
  },
  {
    name: 'pages-exact-lifecycle',
    routes: [[route('/existing', { kind: 'page', content: 'existing' })]],
    probes: ['/existing', '/added'],
    mutations: [
      [
        route('/added', { kind: 'page', content: 'added' }),
        route('/existing', { kind: 'page', content: 'existing' }),
      ],
      [route('/existing', { kind: 'page', content: 'existing' })],
    ],
  },
  {
    name: 'app-dynamic-lifecycle',
    routes: [[route('/posts/[id]', { content: 'dynamic-app' })]],
    probes: ['/posts/123', '/posts', '/posts/123/more'],
    mutations: [[]],
  },
  {
    name: 'pages-dynamic-lifecycle',
    routes: [[route('/posts/[id]', { kind: 'page', content: 'dynamic-pages' })]],
    probes: ['/posts/123', '/posts'],
    mutations: [[]],
  },
  {
    name: 'static-over-dynamic',
    routes: [
      [
        route('/posts/123', { kind: 'page', content: 'static-pages' }),
        route('/posts/[id]', { content: 'dynamic-app' }),
      ],
    ],
    probes: ['/posts/123', '/posts/456'],
    mutations: [],
  },
  {
    name: 'route-group-normalization',
    routes: [[route('/grouped', { content: 'other' })]],
    probes: ['/grouped', '/(group)/grouped'],
    mutations: [],
  },
  {
    name: 'unchanged-route-set',
    routes: [[route('/same', { content: 'other' })]],
    probes: ['/same'],
    mutations: [
      [route('/same', { content: 'other' })],
      [route('/same', { content: 'other' })],
    ],
  },
  {
    name: 'pages-data-lifecycle',
    routes: [[route('/page', { kind: 'page' })]],
    probes: ['/_next/data/development/page.json'],
    mutations: [[]],
  },
  {
    name: 'static-metadata-lifecycle',
    routes: [[route('/favicon.ico', { metadata: true })]],
    probes: ['/favicon.ico'],
    mutations: [[]],
  },
  {
    name: 'public-without-route',
    routes: [[route('/')]],
    publicFiles: ['/same.txt'],
    probes: ['/same.txt'],
    mutations: [],
  },
  {
    name: 'public-app-conflict',
    routes: [[route('/same')]],
    publicFiles: ['/same'],
    probes: ['/same'],
    mutations: [],
  },
  {
    name: 'public-pages-conflict',
    routes: [[route('/same', { kind: 'page' })]],
    publicFiles: ['/same'],
    probes: ['/same'],
    mutations: [],
  },
  {
    name: 'interception-rewrite-lifecycle',
    routes: [
      [
        route('/(.)feed', {
          content: 'intercepted-feed',
          interception: { source: '/feed' },
        }),
        route('/feed', { content: 'direct-feed' }),
      ],
    ],
    probes: [{ pathname: '/feed', rsc: true }],
    mutations: [[route('/feed', { content: 'direct-feed' })]],
  },
]

function publish(model, name, routes) {
  model.setCompilerRoutes(routes.map((entry) => entry.pathname))
  model.startScan(name, routes)
  model.run(name)
}

function requestObservation(model, probe) {
  const { pathname, rsc } =
    typeof probe === 'string' ? { pathname: probe } : probe
  let result
  if (pathname.startsWith('/_next/data/')) {
    result = model.dataRequest(pathname)
  } else if (pathname === '/favicon.ico') {
    result = model.metadataRequest(pathname)
  } else {
    result = model.request(pathname, { rsc })
  }
  return {
    pathname,
    status: result.status,
    bodyClass:
      result.status === 404
        ? 'not-found'
        : result.status >= 500
          ? 'error'
          : result.outcome === 'public'
            ? 'public-value'
            : result.content ?? 'other',
  }
}

function stateObservation(model, routes) {
  const pageDefinitions = routes
    .filter((entry) => entry.kind === 'page')
    .map((entry) => entry.pathname)
    .sort()
  const appDefinitions = routes
    .filter((entry) => entry.kind === 'app')
    .map((entry) => entry.pathname)
    .sort()
  const generatedInterceptionRewrites = routes
    .filter((entry) => entry.interception)
    .map((entry) => ({
      source: entry.interception.source,
      destination: entry.pathname,
    }))
  const sortedRoutes = routes.map((entry) => entry.pathname).sort()
  return {
    appFiles: [...model.fs.appFiles].sort(),
    pageFiles: [...model.fs.pageFiles].sort(),
    staticMetadataFiles: [...model.fs.metadata.keys()].sort(),
    nextDataRoutes: [...model.fs.nextDataRoutes].sort(),
    pageDefinitions,
    appDefinitions,
    dynamicRoutes: [...sortedRoutes, ...sortedRoutes],
    generatedInterceptionRewrites,
    allBeforeFilesRewrites: model.fs.beforeFiles.map((entry) => ({ ...entry })),
    sortedRoutes,
  }
}

function runScenario(scenario) {
  const model = new ParentModel({ publicFiles: scenario.publicFiles })
  const generations = []
  for (const [index, routes] of [
    ...scenario.routes,
    ...scenario.mutations,
  ].entries()) {
    publish(model, `scan:${index}`, routes)
    generations.push({
      state: stateObservation(model, routes),
      announcements: model.announcements.map((entry) => ({ ...entry })),
      requests: scenario.probes.map((probe) =>
        requestObservation(model, probe)
      ),
    })
  }
  return { name: scenario.name, generations }
}

function atomicPublicationExpectations() {
  const expected = structuredClone(parentObservations)
  for (const scenario of expected) {
    for (const generation of scenario.generations) {
      generation.state.nextDataRoutes = [...generation.state.pageFiles]
      generation.state.allBeforeFilesRewrites = structuredClone(
        generation.state.generatedInterceptionRewrites
      )
    }
  }
  const interception = expected.find(
    (scenario) => scenario.name === 'interception-rewrite-lifecycle'
  )
  interception.generations[1].requests = [
    { pathname: '/feed', status: 200, bodyClass: 'direct-feed' },
  ]
  return expected
}

test('atomic model changes only its declared parent observations', () => {
  assert.deepEqual(scenarios.map(runScenario), atomicPublicationExpectations())
})
