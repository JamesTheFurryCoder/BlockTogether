import React from 'react'
import { Link } from 'react-router'
import './MinigamesPage.css'

export default function MinigamesPage() {
    return (
        <div>
            <h1>Minigames</h1>
            <p>Welcome to the Minigames page!</p>
            <Link to="/">Back to Home</Link>
            <div className="minigames-links">
                <a href="/game/mazegame.html" data-action="enter-mazegame">Maze Game</a>
                <a href="/game/arenashooter.html" data-action="enter-arenashooter">Arena Shooter</a>
                <a href="/game/platformrunner.html" data-action="enter-platformrunner">Platform RUN!</a>
            </div>
        </div>
    )
}
