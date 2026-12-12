import { desktopBridge } from './electronBridge';

/**
 * Copy text in every surface, and report only a write that actually happened.
 *
 * A packaged desktop page is served from `app://omnihilbras`, where `navigator.clipboard` is not
 * dependable — the buttons looked alive but nothing reached the OS clipboard. The Electron bridge owns
 * the clipboard there; a browser or a paired Android WebView keeps the standard API. A browser that
 * refuses the async API (permission policy, an unfocused window) falls back to the selection copy, so
 * a model id still reaches the clipboard instead of the button silently doing nothing.
 */
export async function copyText(text: string): Promise<boolean> {
  if (typeof text !== 'string' || !text) return false;
  const bridge = desktopBridge();
  if (bridge?.clipboard) {
    try {
      return (await bridge.clipboard.writeText(text)) === true;
    } catch {
      return false;
    }
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the selection copy.
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, text.length);
    const copied = document.execCommand('copy');
    area.remove();
    return copied;
  } catch {
    return false;
  }
}
