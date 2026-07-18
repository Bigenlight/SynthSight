import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

// The single CSS entry: global.css pulls in the fontsource faces, theme.css
// (Tailwind v4 @theme tokens) and the base layer. Imported before App so the
// token layer is registered before any component's utility classes resolve.
import './styles/global.css';

import App from './App';

const container = document.getElementById('root');

if (!container) {
  throw new Error('SYNTH·SIGHT: #root is missing from index.html — cannot mount.');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
