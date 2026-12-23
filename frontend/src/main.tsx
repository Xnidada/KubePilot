import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import App from './App'
import './index.css'

// Clients that bookmarked a deep link may still hold a fresh copy of the
// old root HTML from before revalidation was enabled. Replace just that
// entry once, without clearing any application data or reloading a form.
async function refreshLegacyEntry() {
  try {
    const key = 'kp-root-revalidated-v1'
    if (localStorage.getItem(key)) return
    if (location.pathname !== '/') {
      const entry = await fetch('/', { cache: 'reload', credentials: 'same-origin', redirect: 'error' })
      if (!entry.ok || !entry.headers.get('cache-control')?.includes('must-revalidate')) return
      await entry.text()
    }
    localStorage.setItem(key, '1')
  } catch {
    // The page works even if browser storage or cache writes are disabled.
  }
}
void refreshLegacyEntry()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <ConfigProvider locale={zhCN}>
        <App />
      </ConfigProvider>
    </BrowserRouter>
  </React.StrictMode>,
)
