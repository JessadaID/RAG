import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MotionConfig } from 'motion/react'
import './index.css'
import App from './App'
import { ModalProvider } from './context/ModalProvider'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <ModalProvider>
        <App />
      </ModalProvider>
    </MotionConfig>
  </StrictMode>,
)
