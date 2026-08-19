import { nextTestSetup } from 'e2e-utils'
import { retry } from 'next-test-utils'
import type * as Playwright from 'playwright'

describe('history changes before hydration', () => {
  const { next } = nextTestSetup({ files: __dirname })

  async function stallScripts(page: Playwright.Page) {
    let stalling = true
    const stalled: Array<() => void> = []
    await page.route('**/_next/static/**', async (route) => {
      if (stalling && route.request().resourceType() === 'script') {
        await new Promise<void>((resolve) => stalled.push(resolve))
      }
      await route.continue()
    })
    return function releaseScripts() {
      stalling = false
      for (const release of stalled) release()
    }
  }

  function waitForSelector(
    browser: Awaited<ReturnType<typeof next.browser>>,
    selector: string
  ) {
    return browser.elementByCss(selector, {
      waitUntil: false,
      timeout: 10_000,
    })
  }

  function readRouterPathname(
    browser: Awaited<ReturnType<typeof next.browser>>
  ): Promise<string> {
    return browser.eval(
      'document.getElementById("router-pathname")?.textContent ?? ""'
    )
  }

  async function waitForHydration(
    browser: Awaited<ReturnType<typeof next.browser>>
  ) {
    await retry(async () => {
      expect(
        await browser.eval('document.documentElement.dataset.routerHydrated')
      ).toBe('true')
    })
  }
  async function loadWithHydrationBlocked(path: string, readySelector: string) {
    let page: Playwright.Page
    let releaseScripts: () => void
    const browser = await next.browser(path, {
      waitUntil: 'commit',
      waitHydration: false,
      async beforePageLoad(currentPage: Playwright.Page) {
        page = currentPage
        releaseScripts = await stallScripts(currentPage)
      },
    })
    await page.waitForSelector(readySelector)
    await page.evaluate('window.__documentMarker = Math.random()')
    const documentMarker = await page.evaluate('window.__documentMarker')
    return { browser, page, releaseScripts, documentMarker }
  }

  async function navigateThenReloadWithHydrationBlocked(
    startPath: string,
    linkId: string,
    destinationSelector: string
  ) {
    let page: Playwright.Page
    const browser = await next.browser(startPath, {
      beforePageLoad(currentPage: Playwright.Page) {
        page = currentPage
      },
    })
    await browser.elementById(linkId).click()
    await waitForSelector(browser, destinationSelector)
    const releaseScripts = await stallScripts(page)
    await browser.refresh({ waitUntil: 'commit' })
    await page.evaluate('window.__documentMarker = Math.random()')
    const documentMarker = await page.evaluate('window.__documentMarker')
    return { browser, page, releaseScripts, documentMarker }
  }

  it('restores the tree stored on an entry traversed to before hydration', async () => {
    const { browser, releaseScripts, documentMarker } =
      await navigateThenReloadWithHydrationBlocked('/', 'to-post', '#post')
    await browser.back({ waitUntil: 'commit' })
    expect(new URL(await browser.url()).pathname).toBe('/')
    releaseScripts()
    await waitForSelector(browser, '#home')
    await waitForHydration(browser)
    expect(await browser.eval('window.__documentMarker')).toBe(documentMarker)
  })

  it('restores rendered search state stored on the traversed entry', async () => {
    const { browser, releaseScripts } =
      await navigateThenReloadWithHydrationBlocked(
        '/search?page=1',
        'to-page-2',
        '#page-2'
      )
    await browser.back({ waitUntil: 'commit' })
    expect(new URL(await browser.url()).search).toBe('?page=1')
    releaseScripts()
    await waitForSelector(browser, '#page-1')
    await waitForHydration(browser)
    await browser.forward()
    await waitForSelector(browser, '#page-2')
  })

  it('hydrates the activation entry on an ordinary reload', async () => {
    const { browser, page, releaseScripts, documentMarker } =
      await navigateThenReloadWithHydrationBlocked('/', 'to-post', '#post')
    await page.evaluate(
      'document.getElementById("post").__serverElementMarker = Math.random()'
    )
    const serverElementMarker = await page.evaluate(
      'document.getElementById("post").__serverElementMarker'
    )
    releaseScripts()
    await waitForHydration(browser)
    await retry(async () => {
      expect(await readRouterPathname(browser)).toBe('/post')
    })
    expect(await browser.eval('window.__documentMarker')).toBe(documentMarker)
    expect(
      await browser.eval(
        'document.getElementById("post").__serverElementMarker'
      )
    ).toBe(serverElementMarker)
    await browser.elementById('to-home').click()
    await waitForSelector(browser, '#home')
    await browser.back()
    await waitForSelector(browser, '#post')
    expect(await browser.eval('window.__documentMarker')).toBe(documentMarker)
  })

  it('treats a fragment traversal as the same rendered route', async () => {
    const { browser, page, releaseScripts, documentMarker } =
      await loadWithHydrationBlocked('/post', '#post')
    await page.click('#hash-link')
    expect(new URL(page.url()).hash).toBe('#section')
    releaseScripts()
    await waitForHydration(browser)
    await retry(async () => {
      expect(new URL(await browser.url()).hash).toBe('#section')
      expect(await readRouterPathname(browser)).toBe('/post')
    })
    expect(await browser.eval('window.__documentMarker')).toBe(documentMarker)
    await browser.back()
    await retry(async () => {
      expect(new URL(await browser.url()).hash).toBe('')
      expect(await readRouterPathname(browser)).toBe('/post')
    })
    await browser.forward()
    await retry(async () => {
      expect(new URL(await browser.url()).hash).toBe('#section')
      expect(await readRouterPathname(browser)).toBe('/post')
    })
    expect(await browser.eval('window.__documentMarker')).toBe(documentMarker)
  })
})
