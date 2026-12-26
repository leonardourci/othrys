import { NativeSurface } from '#web-shell/native-surface.tsx'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MOTION_MODE, pauseEndlessMotionWhileAway } from '#web-shared/motion.ts'
import { App } from '#web-app/app.tsx'
import './index.css'

document.documentElement.dataset.motion = MOTION_MODE
pauseEndlessMotionWhileAway()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <NativeSurface />
  </StrictMode>,
)
