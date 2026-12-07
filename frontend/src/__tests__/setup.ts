import * as MantineCore from '@mantine/core';
import * as MantineNotifications from '@mantine/notifications';
import * as React from 'react';
import * as ReactDOM from 'react-dom';

/**
 * Vitest test setup shimming InvenTree runtime window globals and jsdom browser APIs.
 */
const globalWindow = globalThis as unknown as Record<string, unknown>;

globalWindow.React = React;
globalWindow.ReactDOM = ReactDOM;
globalWindow.MantineCore = MantineCore;
globalWindow.MantineNotifications = MantineNotifications;

if (!globalWindow.LinguiCore) {
  globalWindow.LinguiCore = {
    i18n: {
      _: (message: string | { id?: string; message?: string }) =>
        typeof message === 'string'
          ? message
          : (message?.message ?? message?.id ?? '')
    }
  };
}

if (!globalWindow.LinguiReact) {
  globalWindow.LinguiReact = {
    I18nProvider: ({ children }: { children?: React.ReactNode }) => children,
    Trans: ({ children }: { children?: React.ReactNode }) => children,
    useLingui: () => ({ i18n: globalWindow.LinguiCore })
  };
}

if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false
    })
  });
}

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}
