import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import './styles/global.css';

window.addEventListener('error', (event) => {
  try {
    const err = event.error as Error | undefined;
    window.dramacut?.reportRendererError?.({
      source: 'window.error',
      message: err?.message || event.message || 'Uncaught window error',
      stack: err?.stack || `${event.filename}:${event.lineno}:${event.colno}`
    });
  } catch {
    // ignore
  }
});

window.addEventListener('unhandledrejection', (event) => {
  try {
    const reason = event.reason;
    const msg = reason instanceof Error ? reason.message : String(reason);
    const stack = reason instanceof Error ? reason.stack : undefined;
    window.dramacut?.reportRendererError?.({
      source: 'window.unhandledrejection',
      message: msg,
      stack
    });
  } catch {
    // ignore
  }
});

const container = document.getElementById('root');
if (!container) {
  throw new Error('Root container #root not found');
}

createRoot(container).render(
  <React.StrictMode>
    <ErrorBoundary scope="app" scopeLabel="主应用">
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
