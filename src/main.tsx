import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/global.css'
import './styles/animations.css'
import App from './App'
import ParticleBackground from './components/common/ParticleBackground'

// A deployment can leave an older HTML shell in the browser cache while the
// hashed route chunk has already changed. Refresh once when Vite reports that
// a dynamic chunk cannot be loaded.
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault()
  window.location.reload()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ParticleBackground />
    <App />
  </StrictMode>,
)
