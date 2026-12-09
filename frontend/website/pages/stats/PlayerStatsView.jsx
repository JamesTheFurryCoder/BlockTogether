import React, { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { loadPlayerInsights } from '../../../api/gateway.mjs'

const INSIGHT_WEATHER_LOCATION = { city: 'Tacoma', state: 'Washington', country: 'US' }

function formatPlaytime(minutes) {
  const hours = Math.floor(minutes / 60)
  const remainingMinutes = minutes % 60
  return hours ? `${hours}h ${remainingMinutes}m` : `${remainingMinutes}m`
}

function Stat({ label, value }) {
  return (
    <div className="player-stat">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}

export function InsightResult({ result }) {
  return (
    <div className="ai-insight-result">
      <p className="stats-message">{result.mode === 'mock' ? 'Demo insight (mock mode)' : 'AI-generated insight'} · Check suggestions against your own experience.</p>
      <p>{result.summary}</p>
      <div className="ai-insight-grid">
        <section className="ai-insight-card"><h3>Gameplay highlights</h3>
          <ul>{result.highlights.map((text, i) => <li key={i}>{text}</li>)}</ul>
        </section>
        <section className="ai-insight-card"><h3>Next steps</h3>
          <ul>{result.recommendations.map((text, i) => <li key={i}>{text}</li>)}</ul>
        </section>
        <section className="ai-insight-card"><h3>Recent sessions</h3><p>{result.sessionNote}</p></section>
        <section className="ai-insight-card"><h3>Weather context</h3><p>{result.weatherNote}</p></section>
      </div>
      {result.warnings.map((warning, i) => <p className="stats-message" role="status" key={i}>{warning}</p>)}
      <details className="ai-insight-sources"><summary>How this answer was made</summary>
        <ul>{result.toolsUsed.map((tool, i) => <li key={i}>
          {tool.name === 'getPlayerStats' ? 'Player statistics service' : tool.name === 'getSessions' ? 'Session history service' : 'Weather service'} — {tool.status === 'success' ? 'Retrieved' : 'Unavailable'}
        </li>)}</ul>
        <p>Completed in {result.steps} of at most 5 steps.</p>
      </details>
    </div>
  )
}

function AIInsight({ stats }) {
  const [insight, setInsight] = useState({ loading: true, result: null, error: '' })

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    setInsight({ loading: true, result: null, error: '' })

    loadPlayerInsights({ userId: stats.userId, ...INSIGHT_WEATHER_LOCATION, signal: controller.signal })
      .then(result => {
        if (active) setInsight({ loading: false, result, error: '' })
      })
      .catch(error => {
        if (active) {
          setInsight({
            loading: false,
            result: null,
            error: error instanceof Error ? error.message : 'Could not load insights',
          })
        }
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [stats])

  return (
    <section aria-labelledby="ai-insight-title">
      <h2 id="ai-insight-title">AI insight</h2>
      <p>Weather location: {INSIGHT_WEATHER_LOCATION.city}, {INSIGHT_WEATHER_LOCATION.state}</p>
      {insight.loading && <p className="stats-message" role="status">Loading AI insight...</p>}
      {insight.error && <p className="stats-error" role="alert">{insight.error}</p>}
      {insight.result && <InsightResult result={insight.result} />}
    </section>
  )
}

export default function PlayerStatsView({ stats, error, loading, onRefresh }) {
  return (
    <>
      <header className="site-header">
        <a className="logo" href="/">BlockTogether</a>
        <nav aria-label="Main navigation">
          <a href="#stats">Player stats</a>
        </nav>
      </header>
      <main className="stats-shell" id="stats">
        <section className="stats-card" aria-labelledby="player-stats-title">
          <div className="section-heading">
            <div>
              <p className="eyebrow">YOUR PLAY INSIGHTS</p>
              <h1 id="player-stats-title">Player statistics</h1>
            </div>
            <button
              className="stats-refresh"
              type="button"
              onClick={onRefresh}
              disabled={loading}
            >
              {loading ? 'Updating…' : 'Refresh'}
            </button>
          </div>

          {loading && <p className="stats-message" role="status">Loading your statistics…</p>}
          {error && (
            <div className="stats-error" role="alert">
              <p>{error}</p>
              <button type="button" onClick={onRefresh}>Try again</button>
            </div>
          )}
          {!loading && !error && stats && (
            <>
              {stats.breakReminder && stats.breakReminderMessage && (
                <p className="break-reminder" role="status">{stats.breakReminderMessage}</p>
              )}
              <dl className="player-stats-grid" aria-live="polite">
                <Stat label="Total playtime" value={formatPlaytime(stats.totalPlaytimeMinutes)} />
                <Stat label="Completed sessions" value={stats.totalSessions} />
                <Stat label="Average session" value={formatPlaytime(stats.averageSessionMinutes)} />
                <Stat label="Playtime in last 24 hours" value={formatPlaytime(stats.playtimeLast24hMinutes)} />
                {Number.isFinite(stats.blocksInWorld) && <Stat label="Saved blocks in world" value={stats.blocksInWorld} />}
                <Stat label="Blocks placed" value={stats.blocksPlaced} />
                <Stat label="Blocks broken" value={stats.blocksBroken} />
                <Stat label="Entities defeated" value={stats.entityKills} />
                <Stat label="Movement samples" value={stats.positionSamples} />
                <Stat label="Maze wins" value={stats.mazeWins} />
                <Stat label="Game deaths" value={stats.gameDeaths} />
                <Stat label="Mob-arena waves won" value={stats.mobArenaWavesWon} />
                <Stat label="Platform-runner landings" value={stats.platformRunnerLands} />
              </dl>
              <p className="stats-message">Playtime includes completed sessions. Block totals include AI edits.</p>
              <AIInsight stats={stats} />
            </>
          )}
        </section>
        <Link to="/">Back to Home</Link>
      </main>
    </>
  )
}
