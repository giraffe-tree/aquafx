import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import './index.css'
import App from './App.tsx'

// 注：不使用 StrictMode——其开发期双挂载会在同一 <canvas> 上
// 重复创建/销毁 WebGLRenderer，可能中止渲染循环。
createRoot(document.getElementById('root')!).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>,
)
