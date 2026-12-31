import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.js';
import { ErrorBoundary } from './core/ErrorBoundary.js';
import './core/styles.css';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Không tìm thấy phần tử #root');
}

createRoot(rootEl).render(
  <StrictMode>
    <ErrorBoundary asPageHeading fallbackTitle="Ứng dụng gặp sự cố ngoài ý muốn">
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
