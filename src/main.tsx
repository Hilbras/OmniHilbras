import { createRoot } from 'react-dom/client';
import App from './App';
import { ToastProvider } from './components/Toast';
import './index.css';

const root = document.getElementById('root');
if (!root) throw new Error('#root element missing');

// The toast provider wraps the whole app: every page reports the outcome of an action the same way,
// rather than each one growing its own banner above the fold.
//
// There is deliberately no i18n provider here. A catalogue and an RTL switch existed, wrapped only
// this (marketing) entry, and no component ever called `useI18n()`: two languages were declared and
// none was shipped. Translating the product is a feature; deleting the claim is the repair.
createRoot(root).render(
  <ToastProvider>
    <App />
  </ToastProvider>,
);

// The shell is installable and answers a navigation offline; it never caches `/v1`.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}
