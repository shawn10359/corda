// Polyfills must be first
import './polyfills';
import './styles/tailwind.css';

import React from 'react';
import ReactDOM from 'react-dom/client';

import App from './App';

const app =
  import.meta.env.VITE_ENABLE_REACT_STRICT_MODE === 'true' ? (
    <React.StrictMode>
      <App />
    </React.StrictMode>
  ) : (
    <App />
  );

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(app);
