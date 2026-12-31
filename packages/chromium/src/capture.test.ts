import { describe, expect, it, vi } from 'vitest';
import { captureWithRetry } from './capture.ts';

const failed = new Error(
  'page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot',
);

describe('captureWithRetry', () => {
  it('takes it again, once, when Chromium could not capture', async () => {
    const take = vi.fn().mockRejectedValueOnce(failed).mockResolvedValueOnce('png');
    await expect(captureWithRetry(take)).resolves.toBe('png');
    expect(take).toHaveBeenCalledTimes(2);

    const never = vi.fn().mockRejectedValue(failed);
    await expect(captureWithRetry(never)).rejects.toBe(failed);
    expect(never).toHaveBeenCalledTimes(2);
  });

  it('throws any other error at once', async () => {
    const take = vi.fn().mockRejectedValue(new Error('Target closed'));
    await expect(captureWithRetry(take)).rejects.toThrow('Target closed');
    expect(take).toHaveBeenCalledTimes(1);
  });
});
