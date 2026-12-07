import { useEffect, useRef } from 'react';

const KANBAN_BARCODE_PATTERN = /^KANBAN:\d+$/i;
const MAX_INTER_KEY_MS = 100;

function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

/** Play a brief non-intrusive Web Audio chime for kiosk barcode scan confirmation. */
export function playScanTone(kind: 'ok' | 'duplicate' | 'error'): void {
  if (typeof window === 'undefined') {
    return;
  }
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) {
    return;
  }
  try {
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value =
      kind === 'ok' ? 880 : kind === 'duplicate' ? 520 : 240;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (kind === 'error' ? 0.22 : 0.12));
    osc.onended = () => {
      void ctx.close();
    };
  } catch {
    // Ignore audio context restrictions in headless or muted kiosks
  }
}

/**
 * Listen for USB/Bluetooth HID keyboard-wedge barcode scans matching KANBAN:<pk>
 * when Kiosk Scan Mode is enabled.
 */
export function useBarcodeScanner(
  enabled: boolean,
  onScan: (barcode: string) => void
): void {
  const bufferRef = useRef<string>('');
  const lastKeyTimeRef = useRef<number>(0);

  useEffect(() => {
    if (!enabled) {
      bufferRef.current = '';
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (isTextEntryTarget(event.target)) {
        return;
      }

      const now = Date.now();
      if (now - lastKeyTimeRef.current > MAX_INTER_KEY_MS) {
        bufferRef.current = '';
      }
      lastKeyTimeRef.current = now;

      if (event.key === 'Enter') {
        const payload = bufferRef.current.trim();
        bufferRef.current = '';
        if (KANBAN_BARCODE_PATTERN.test(payload)) {
          event.preventDefault();
          onScan(payload.toUpperCase());
        }
        return;
      }

      if (
        event.key.length === 1 &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        bufferRef.current += event.key;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enabled, onScan]);
}
