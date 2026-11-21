import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { AppProvider } from './state'
import Header from './components/Header'
import CanvasPage from './pages/CanvasPage'
import UserPage from './pages/UserPage'
import ActivityPage from './pages/ActivityPage'
import RoomPage from './pages/RoomPage'
import './styles.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <AppProvider>
        <Header />
        <Routes>
          <Route path="/" element={<CanvasPage />} />
          <Route path="/u/:username" element={<UserPage />} />
          <Route path="/activity" element={<ActivityPage />} />
          <Route path="/b/:bx/:by" element={<RoomPage />} />
        </Routes>
      </AppProvider>
    </BrowserRouter>
  </React.StrictMode>,
)
