import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/website.css'
import LandingPageView from './pages/home/LandingPageView'
import PlayerStatsView from './pages/stats/PlayerStatsView'
import MinigamesPage from './pages/minigames/MinigamesPage'
import Login from './pages/login/Login'
import { loadPlayerStats } from '../api/gateway.mjs'

function showPlayerStats() {
  reactRoot.render(<PlayerStats />)
}

function showLandingPage() {
  reactRoot.render(<LandingPage />)
}

function showMinigamesPage() {
  reactRoot.render(<MinigamesPage onHomePage={showLandingPage} />)
}

function showLoginPage() {
  reactRoot.render(<Login showLandingPage={showLandingPage} />)
}

function LandingPage() {
  return (
    <LandingPageView onViewStats={showPlayerStats} onViewMinigames={showMinigamesPage} />
  )
}

function PlayerStats() {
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
      onHomePage={showLandingPage}
      stats={stats}
      error={error}
      loading={loading}
      onRefresh={() => setAttempt(value => value + 1)}
    />
  )
}

const root = document.getElementById('stats-root')
if (!root) throw new Error('Could not find the player statistics mount point.')

const reactRoot = createRoot(root)

if (sessionStorage.getItem('blocktogether:demoLoggedIn') === 'true'
    && sessionStorage.getItem('blocktogether:username')) {
  showLandingPage()
} else {
  showLoginPage()
}
