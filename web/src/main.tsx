import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './styles.css'
import { registerServiceWorker } from './services/pwa'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

// PWA：让 App 可安装、断网可打开。
// 放在 render 之后，避免拖慢首屏；失败不影响主流程。
void registerServiceWorker()