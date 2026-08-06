import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import FloatingBall from './components/FloatingBall.tsx';
import './index.css';

const isFloatingMode = new URLSearchParams(window.location.search).get('mode') === 'floating';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isFloatingMode ? <FloatingBall /> : <App />}
  </StrictMode>,
);
