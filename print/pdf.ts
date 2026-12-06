/** Node only: HTML → PDF / PNG via Playwright Chromium. */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';

async function withPage<T>(html: string, deviceScaleFactor: number, fn: (page: Page) => Promise<T>): Promise<T> {
  const browser: Browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ deviceScaleFactor, viewport: { width: 900, height: 1200 } });
    const page = await ctx.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    return await fn(page);
  } finally {
    await browser.close();
  }
}

/** Render the HTML document to a Letter PDF at `outPath` (directories created as needed). */
export async function htmlToPdf(html: string, outPath: string): Promise<void> {
  const pdf = await withPage(html, 1, async (page) => {
    await page.emulateMedia({ media: 'print' });
    return page.pdf({ format: 'Letter', printBackground: true, preferCSSPageSize: true, margin: { top: '0', right: '0', bottom: '0', left: '0' } });
  });
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, pdf);
}

/** PNG screenshot of page `pageIndex` (0-based `.page` element) at `dpi` dots per inch. */
export async function htmlToPng(html: string, pageIndex: number, dpi: number): Promise<Buffer> {
  return withPage(html, dpi / 96, async (page) => {
    await page.emulateMedia({ media: 'print' });
    const el = page.locator('section.page').nth(pageIndex);
    if ((await el.count()) === 0) throw new RangeError(`no page ${pageIndex}`);
    return el.screenshot({ type: 'png', animations: 'disabled' });
  });
}
