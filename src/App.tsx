import { Routes, Route } from 'react-router'
import Home from './pages/Home'
import DemoPage from './pages/DemoPage'

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/demo/:id" element={<DemoPage />} />
    </Routes>
  )
}
