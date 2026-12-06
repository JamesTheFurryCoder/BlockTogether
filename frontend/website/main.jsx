import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/website.css'
import LandingPageView from './pages/home/LandingPageView'
import PlayerStatsView from './pages/stats/PlayerStatsView'
import MinigamesPage from './pages/minigames/MinigamesPage'
import Login from './pages/login/Login'
import { BrowserRouter, Routes, Route, Navigate, useNavigate, useLocation } from 'react-router'
import { loadPlayerStats } from '../api/gateway.mjs'

function LandingPage({ showPlayerStats, showMinigamesPage }) {
  return (
    <LandingPageView onViewStats={showPlayerStats} onViewMinigames={showMinigamesPage} />
  )
}

function PlayerStats({ onHomePage }) {
  const [stats, setStats] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    const controller = new AbortController()

    async function loadStats() {
      setLoading(true)
      setError('')

      try {
        const result = await loadPlayerStats({ signal: controller.signal })
        if (active) setStats(result)
      } catch (loadError) {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'An unexpected error occurred.')
        }
      } finally {
        if (active) setLoading(false)
      }
    }

    loadStats()
    return () => {
      active = false
      controller.abort()
    }
  }, [attempt])

  return (
    <PlayerStatsView
      onHomePage={onHomePage}
      stats={stats}
      error={error}
      loading={loading}
      onRefresh={() => setAttempt(value => value + 1)}
    />
  )
}

// Router hooks need to run in a component inside BrowserRouter.
function AppRoutes() {
  const navigate = useNavigate()
  const location = useLocation()
  const loggedIn = sessionStorage.getItem('blocktogether:demoLoggedIn') === 'true'
    && sessionStorage.getItem('blocktogether:username')

  function showPlayerStats(event) {
    event?.preventDefault()
    navigate('/stats')
  }

  function showLandingPage() {
    navigate('/')
  }

  function showMinigamesPage(event) {
    event?.preventDefault()
    navigate('/minigames')
  }

  if (!loggedIn && location.pathname !== '/login') {
    return <Navigate to="/login" replace />
  }

  return (
    <Routes>
      <Route path="/" element={<LandingPage showPlayerStats={showPlayerStats} showMinigamesPage={showMinigamesPage} />} />
      <Route path="/stats" element={<PlayerStats onHomePage={showLandingPage} />} />
      <Route path="/minigames" element={<MinigamesPage onHomePage={showLandingPage} />} />
      <Route path="/login" element={<Login showLandingPage={showLandingPage} />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  )
}

const root = document.getElementById('stats-root')
if (!root) throw new Error('Could not find the player statistics mount point.')

const reactRoot = createRoot(root)

reactRoot.render(<App />)
