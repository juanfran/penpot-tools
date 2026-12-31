/** Chromium's own failure to take a screenshot (CDP `Page.captureScreenshot`), seen when the machine is busy. */
const CAPTURE_FAILED = /Unable to capture screenshot/;
const PAUSE_MS = 200;

/**
 * Take a screenshot, once more when Chromium could not capture it: under load
 * it fails now and then and works right after. Any other error is thrown.
 * `take` runs again whole, so a timeout it reads from a deadline is current.
 */
export async function captureWithRetry<T>(take: () => Promise<T>): Promise<T> {
  try {
    return await take();
  } catch (err) {
    if (!CAPTURE_FAILED.test(String(err))) throw err;
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    return take();
  }
}
