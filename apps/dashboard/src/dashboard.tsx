import { createRoot } from 'react-dom/client';
import { ToastProvider } from './components/Toast';
import './index.css';

// Apply the reduced-motion preference before the first paint of the dashboard.
try {
  if (localStorage.getItem('omnihilbras-reduce-motion') === 'true') {
    document.documentElement.classList.add('reduce-motion');
  }
} catch {
  // Storage unavailable; the CSS media query still applies.
}

const root = document.getElementById('root');
if (!root) throw new Error('#root element missing');

const reactRoot = createRoot(root);

// The dashboard is a browser/desktop surface in v5. The Capacitor pairing screen v4 carried is not
// part of this build: there is no Android shell here, and rendering a setup page for a platform the
// bundle cannot run on would be a promise the build cannot keep.
void import('./dashboardApp').then(({ default: DashboardApp }) => {
  reactRoot.render(
    <ToastProvider>
      <DashboardApp />
    </ToastProvider>,
  );
});
