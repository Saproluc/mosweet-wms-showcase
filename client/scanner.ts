import { BrowserMultiFormatReader } from '@zxing/browser';

let controls: { stop: () => void } | null = null;

export async function startCamera(video: HTMLVideoElement, onText: (text: string) => void): Promise<void> {
  stopCamera();
  const reader = new BrowserMultiFormatReader();
  let last = '';
  let lastAt = 0;
  controls = await reader.decodeFromConstraints(
    { audio: false, video: { facingMode: { ideal: 'environment' } } },
    video,
    (result) => {
      if (!result) return;
      const text = result.getText().trim();
      if (!text) return;
      const now = Date.now();
      if (text === last && now - lastAt < 2000) return;
      last = text;
      lastAt = now;
      onText(text);
    },
  );
}

export function stopCamera(): void {
  try {
    controls?.stop();
  } catch {
    /* The camera may already be stopped. */
  }
  controls = null;
}

export function cameraMessage(err: unknown): string {
  const name = err instanceof DOMException ? err.name : err instanceof Error ? err.name : '';
  const message = err instanceof Error ? err.message : String(err);
  const both = `${name} ${message}`;
  if (/NotAllowed|Permission|Security/i.test(both)) {
    return 'The browser blocked the camera. Choose Allow when it asks, then try again. On a phone, open the https address from the README and trust the certificate first.';
  }
  if (/NotFound|Overconstrained|DevicesNotFound/i.test(both)) {
    return 'No camera was found on this device. A USB scanner still works in the search box.';
  }
  if (/secure|https|insecure|Only secure/i.test(both)) {
    return 'This browser only opens the camera on a secure page. On this computer, use http://localhost:8080. On a phone, use the https address in the README.';
  }
  return 'Could not start the camera. On a phone, use the https address from the README. A USB or Bluetooth scanner works without it.';
}
