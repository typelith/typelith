import { Path, ResizeObserver, Window, type Child, type ClassValue, type DOMRect, type Element } from '@lapisui/core';
import { computed, defer, signal } from '@lapisui/core/signals';
import { qrCode, type QrOptions } from './qr-code.js';

export { qrCode, type QrOptions };
export interface QrCodeProps extends QrOptions {
  text: string;
  class?: ClassValue;
  'aria-label': string;
}

function rows(code: ReturnType<typeof qrCode>): string {
  const runs: string[] = [];
  for (let y = 0; y < code.size; y++) {
    let x = 0;
    while (x < code.size) {
      if (!code.dark(x, y)) { x++; continue; }
      const left = x++;
      while (x < code.size && code.dark(x, y)) x++;
      runs.push('M' + left + ' ' + y + 'H' + x + 'v1H' + left + 'Z');
    }
  }
  return runs.join('');
}

/** Keep at least four modules clear on each edge. Only the transform changes on resize. */
function fit(n: number, box: DOMRect | undefined): string {
  if (!box) return 'scale(0)';
  const ratio = Window.devicePixelRatio;
  const width = Math.floor(box.right * ratio) - Math.ceil(box.left * ratio);
  const height = Math.floor(box.bottom * ratio) - Math.ceil(box.top * ratio);
  const pixels = Math.floor(Math.min(width, height) / (n + 8));
  const step = pixels > 0 ? pixels / ratio : Math.min(box.width, box.height) / (n + 8);
  const offset = (start: number, length: number, available: number): number => {
    if (pixels < 1) return (length - n * step) / 2;
    return (Math.ceil(start * ratio) + Math.floor((available - n * pixels) / 2)) / ratio - start;
  };
  return 'translate(' + offset(box.left, box.width, width) + ' ' + offset(box.top, box.height, height) + ') scale(' + step + ')';
}

export function QrCode(p: QrCodeProps): Child {
  const code = computed(() => qrCode(p.text, p));
  const box = signal<DOMRect | undefined>(undefined);
  const observe = (element: Element): void => {
    const observer = new ResizeObserver(entries => { box.value = entries[0]!.contentRect; });
    observer.observe(element);
    defer(() => observer.disconnect());
  };
  const side = (): number | undefined => p.class === undefined ? 4 * (code.value.size + 8) : undefined;
  return <Path role="img" aria-label={p['aria-label']} class={p.class} use={observe}
    style={{ width: side(), height: side(), backgroundColor: '#ffffff' }} fill="#000000"
    d={rows(code.value)} transform={fit(code.value.size, box.value)} />;
}
