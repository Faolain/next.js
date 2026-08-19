import assert from 'node:assert/strict'
import test from 'node:test'
import { ParentModel, route } from './model.mjs'

function publish(model, name, routes, options) {
  model.startScan(name, routes, options)
  return model.run(name)
}

function ready(model, routes) {
  model.setCompilerRoutes(routes.map((entry) => entry.pathname))
  publish(model, `scan:${model.actors.size}`, routes)
}

test('startup publishes App and Pages exact routes without announcements', () => {
  const model = new ParentModel()
  const routes = [route('/app'), route('/pages', { kind: 'page' })]
  ready(model, routes)
  assert.equal(model.request('/app').outcome, 'app')
  assert.equal(model.request('/pages').outcome, 'page')
  assert.deepEqual(model.announcements, [])
})

test('an exact App route can be added, removed, and renamed', () => {
  const model = new ParentModel()
  ready(model, [route('/existing')])
  ready(model, [route('/existing'), route('/added')])
  assert.equal(model.request('/added').outcome, 'app')
  ready(model, [route('/existing'), route('/renamed')])
  assert.equal(model.request('/added').status, 404)
  assert.equal(model.request('/renamed').status, 200)
  assert.deepEqual(model.announcements, [
    { type: 'added', pathname: '/added' },
    { type: 'added', pathname: '/renamed' },
    { type: 'removed', pathname: '/added' },
  ])
})

test('an exact Pages route can be added and removed', () => {
  const model = new ParentModel()
  ready(model, [])
  ready(model, [route('/page', { kind: 'page' })])
  assert.equal(model.request('/page').outcome, 'page')
  ready(model, [])
  assert.equal(model.request('/page').status, 404)
  assert.deepEqual(model.announcements, [
    { type: 'added', pathname: '/page' },
    { type: 'removed', pathname: '/page' },
  ])
})

test('dynamic App and Pages routes match concrete paths', () => {
  for (const kind of ['app', 'page']) {
    const model = new ParentModel()
    ready(model, [route('/posts/[id]', { kind })])
    assert.equal(model.request('/posts/123').outcome, kind)
    assert.equal(model.request('/posts').status, 404)
    assert.equal(model.request('/posts/123/more').status, 404)
  }
})

test('an exact route takes precedence over a dynamic route', () => {
  const model = new ParentModel()
  ready(model, [route('/posts/[id]'), route('/posts/123', { kind: 'page' })])
  assert.equal(model.request('/posts/123').outcome, 'page')
  assert.equal(model.request('/posts/456').outcome, 'app')
})

test('a grouped App file is represented and announced by its public route', () => {
  const model = new ParentModel()
  ready(model, [])
  ready(model, [route('/grouped', { definition: 'app:/(group)/grouped' })])
  assert.equal(model.request('/grouped').status, 200)
  assert.deepEqual(model.announcements, [
    { type: 'added', pathname: '/grouped' },
  ])
})

test('an unchanged route set sends no duplicate announcements', () => {
  const model = new ParentModel()
  ready(model, [route('/same')])
  ready(model, [route('/same')])
  ready(model, [route('/same')])
  assert.deepEqual(model.announcements, [])
})

test('Pages data requests follow live route definitions', () => {
  const model = new ParentModel()
  ready(model, [route('/page', { kind: 'page' })])
  assert.deepEqual(model.dataRequest('/_next/data/development/page.json'), {
    status: 200,
    outcome: 'page-data',
  })
  ready(model, [])
  assert.equal(
    model.dataRequest('/_next/data/development/page.json').status,
    404
  )
})

test('static metadata membership is replaced by each ordinary scan', () => {
  const model = new ParentModel()
  ready(model, [route('/favicon.ico', { metadata: true })])
  assert.equal(model.metadataRequest('/favicon.ico').status, 200)
  ready(model, [])
  assert.equal(model.metadataRequest('/favicon.ico').status, 404)
})

test('a public file is served when no route conflicts', () => {
  const model = new ParentModel({ publicFiles: ['/same'] })
  ready(model, [])
  assert.deepEqual(model.request('/same'), { status: 200, outcome: 'public' })
})

test('an App or Pages route conflicting with public returns an error', () => {
  for (const kind of ['app', 'page']) {
    const model = new ParentModel({ publicFiles: ['/same'] })
    ready(model, [route('/same', { kind })])
    assert.deepEqual(model.request('/same'), {
      status: 500,
      outcome: 'public-route-conflict',
    })
  }
})

test('an active generated interception rewrite resolves an RSC source request', () => {
  const model = new ParentModel()
  const intercepted = route('/(.)feed', {
    interception: { source: '/feed' },
  })
  ready(model, [intercepted])
  assert.equal(model.request('/feed', { rsc: true }).outcome, 'app')
})

test('a scan exposes the previous generation while deriving membership', () => {
  const model = new ParentModel()
  ready(model, [route('/old')])
  model.startScan('update', [route('/new')])
  model.step('update', 'entered')
  model.step('update', 'membership-cleared')
  assert.deepEqual(model.digest().appFiles, ['/old'])
  assert.equal(model.request('/old').outcome, 'app')
})

test('new membership remains private until its complete generation publishes', () => {
  const model = new ParentModel()
  ready(model, [route('/old')])
  model.setCompilerRoutes(['/old', '/new'])
  model.startScan('update', [route('/new')])
  model.step('update', 'entered')
  model.step('update', 'membership-cleared')
  model.step('update', 'membership-derived')
  assert.equal(model.fs.appFiles.has('/new'), false)
  assert.equal(model.request('/new').status, 404)
  model.run('update')
  assert.equal(model.request('/new').status, 200)
})

test('a dynamic definition and matcher publish together', () => {
  const model = new ParentModel()
  ready(model, [])
  model.setCompilerRoutes(['/blog/[slug]'])
  model.startScan('update', [route('/blog/[slug]')])
  model.step('update', 'entered')
  model.step('update', 'membership-cleared')
  model.step('update', 'membership-derived')
  model.step('update', 'definitions-replaced')
  assert.equal(model.request('/blog/a').status, 404)
  model.run('update')
  assert.equal(model.request('/blog/a').status, 200)
})

test('scans publish complete views in aggregation order', () => {
  const model = new ParentModel()
  ready(model, [route('/base')])
  model.startScan('older', [route('/base'), route('/first')])
  model.step('older', 'entered')
  model.step('older', 'membership-cleared')
  model.step('older', 'membership-derived')
  model.startScan('newer', [route('/base'), route('/first'), route('/second')])
  assert.throws(() => model.step('newer'), /waiting for an earlier scan/)
  model.run('older')
  model.run('newer')
  assert.deepEqual(model.digest().appFiles, ['/base', '/first', '/second'])
  assert.equal(model.fs.definitions.has('/second'), true)
})

test('a queued scan retains the view captured by its aggregation', () => {
  const model = new ParentModel()
  const queuedView = [route('/captured')]
  model.startScan('first', [route('/first')])
  model.step('first', 'entered')
  model.startScan('queued', queuedView)
  queuedView.push(route('/too-late'))
  model.run('first')
  model.run('queued')
  assert.deepEqual(model.digest().appFiles, ['/captured'])
})

test('a failed scan releases the next queued scan', () => {
  const model = new ParentModel()
  model.startScan('failing', [route('/rejected')], {
    failAt: 'definitions',
  })
  model.startScan('recovery', [route('/recovered')])
  assert.throws(() => model.run('failing'), /failed at definitions/)
  model.run('recovery')
  assert.deepEqual(model.digest().appFiles, ['/recovered'])
})

test('a failed scan leaves the previous generation intact', () => {
  const model = new ParentModel()
  ready(model, [route('/old')])
  model.startScan('failing', [route('/new')], { failAt: 'dynamic' })
  assert.throws(() => model.run('failing'), /failed at dynamic/)
  assert(model.fs.appFiles.has('/old'))
  assert.equal(model.fs.appFiles.has('/new'), false)
  assert(model.fs.definitions.has('/old'))
})

test('generated interception rewrites belong to one route generation', () => {
  const model = new ParentModel()
  const intercepted = route('/intercepted', {
    interception: { source: '/feed' },
  })
  ready(model, [intercepted])
  ready(model, [])
  assert.deepEqual(model.fs.beforeFiles, [])
})

test('Pages data membership belongs to one route generation', () => {
  const model = new ParentModel()
  ready(model, [route('/old', { kind: 'page' })])
  ready(model, [])
  assert.equal(model.fs.nextDataRoutes.has('/old'), false)
  assert.equal(
    model.dataRequest('/_next/data/development/old.json').status,
    404
  )
})

test('one request uses one route generation for every route-state decision', () => {
  const model = new ParentModel({ publicFiles: ['/same'] })
  ready(model, [])
  model.startRequest('request', '/same')
  model.step('request', 'started')
  model.step('request', 'rewrites-read')
  model.step('request', 'exact-state-read')
  model.step('request', 'dynamic-state-read')
  ready(model, [route('/same')])
  assert.deepEqual(model.run('request'), {
    status: 200,
    outcome: 'public',
  })
})

test('a request retains its generated rewrite when a newer scan removes it', () => {
  const model = new ParentModel()
  const intercepted = route('/intercepted', {
    interception: { source: '/feed' },
  })
  ready(model, [intercepted])
  model.startRequest('request', '/feed', { rsc: true })
  model.step('request', 'started')
  publish(model, 'remove-rewrite', [])
  assert.equal(model.run('request').outcome, 'app')
})

test('a request retains its dynamic matcher when a newer scan removes it', () => {
  const model = new ParentModel()
  const dynamic = route('/posts/[id]')
  ready(model, [dynamic])
  model.startRequest('request', '/posts/1')
  model.step('request', 'started')
  model.step('request', 'rewrites-read')
  model.step('request', 'exact-state-read')
  publish(model, 'remove-dynamic', [])
  assert.equal(model.run('request').outcome, 'app')
})

test('compiler readiness remains live and separate from route state', () => {
  const model = new ParentModel()
  ready(model, [route('/route')])
  model.startRequest('request', '/route')
  model.step('request', 'started')
  model.step('request', 'rewrites-read')
  model.step('request', 'exact-state-read')
  model.step('request', 'before-ensure')
  model.setCompilerRoutes([])
  assert.equal(model.run('request').status, 404)
})

for (const firstProducer of ['turbopack', 'watchpack']) {
  test(`Turbopack adds only after both producers (${firstProducer} first)`, () => {
    const model = new ParentModel({ bundler: 'turbo' })
    ready(model, [route('/base')])
    model.updateTurbopack(['/base'])

    if (firstProducer === 'turbopack') {
      model.updateTurbopack(['/base', '/new'])
      assert.deepEqual(model.announcements, [])
      publish(model, 'watchpack-add', [route('/base'), route('/new')])
    } else {
      publish(model, 'watchpack-add', [route('/base'), route('/new')])
      assert.deepEqual(model.announcements, [])
      model.updateTurbopack(['/base', '/new'])
    }

    assert.deepEqual(model.announcements, [{ type: 'added', pathname: '/new' }])
    assert.equal(model.request('/new').status, 200)
  })
}

for (const firstProducer of ['turbopack', 'watchpack']) {
  test(`Turbopack removes only after both producers (${firstProducer} first)`, () => {
    const model = new ParentModel({ bundler: 'turbo' })
    ready(model, [route('/base'), route('/old')])
    model.updateTurbopack(['/base', '/old'])

    if (firstProducer === 'turbopack') {
      model.updateTurbopack(['/base'])
      assert.deepEqual(model.announcements, [])
      publish(model, 'watchpack-remove', [route('/base')])
    } else {
      publish(model, 'watchpack-remove', [route('/base')])
      assert.deepEqual(model.announcements, [])
      model.updateTurbopack(['/base'])
    }

    assert.deepEqual(model.announcements, [
      { type: 'removed', pathname: '/old' },
    ])
  })
}

test('Turbopack startup is silent regardless of producer order', () => {
  const turbopackFirst = new ParentModel({ bundler: 'turbo' })
  turbopackFirst.updateTurbopack(['/base', '/compiler-only'])
  publish(turbopackFirst, 'startup', [route('/base')])

  const watchpackFirst = new ParentModel({ bundler: 'turbo' })
  publish(watchpackFirst, 'startup', [route('/base')])
  watchpackFirst.updateTurbopack(['/base', '/compiler-only'])

  assert.deepEqual(turbopackFirst.announcements, [])
  assert.deepEqual(watchpackFirst.announcements, [])
})

for (const producer of ['turbopack', 'watchpack']) {
  test(`a transient ${producer}-only route is never announced`, () => {
    const model = new ParentModel({ bundler: 'turbo' })
    ready(model, [route('/base')])
    model.updateTurbopack(['/base'])
    if (producer === 'turbopack') {
      model.updateTurbopack(['/base', '/transient'])
      model.updateTurbopack(['/base'])
    } else {
      publish(model, 'add', [route('/base'), route('/transient')])
      publish(model, 'remove', [route('/base')])
    }
    assert.deepEqual(model.announcements, [])
  })
}
