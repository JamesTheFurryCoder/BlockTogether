const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const vm = require('node:vm')
const { installGameplayApi } = require('./helpers/gameplayApi.cjs')

const source = fs.readFileSync(path.join(__dirname, '../frontend/game/mazegame.js'), 'utf8')
  .replace("import { Engine } from 'noa-engine'", '')
  .replace("import { createGameplayApi } from './gameplayApi.mjs'", '')
  .replace('export function generateMaze', 'function generateMaze')
  .replace('export const maze', 'const maze')
  .replace('export default noa', 'globalThis.game = { noa, maze, restartButton, exitToHome }')

function startGame() {
  const handlers = new Map()
  const deliveries = new Map()
  const blocks = new Map()
  const materials = new Map()
  const tickHandlers = []
  const windowHandlers = new Map()
  const elements = []
  class Engine {
    constructor(options) {
      this.options = options
      this.playerEntity = 1
      this.position = [...options.playerStart]
      this.entities = { getMovement: () => ({}), getPosition: () => this.position }
      this.on = (name, handler) => { if (name === 'tick') tickHandlers.push(handler) }
      this.registry = {
        registerMaterial: (name, options) => materials.set(name, options),
        registerBlock: (id, options) => blocks.set(id, options),
      }
      this.world = {
        on: (event, listener) => handlers.set(event, listener),
        setChunkData: (id, data) => deliveries.set(id, data),
      }
    }
  }
  const context = vm.createContext({
    Engine,
    document: {
      createElement: () => {
        const handlers = new Map()
        return { style: {}, handlers, addEventListener: (name, handler) => handlers.set(name, handler),
          setAttribute() {}, appendChild() {}, focus() {} }
      },
      addEventListener() {},
      body: { appendChild: element => elements.push(element) },
    },
    window: { location: { reload() {} }, addEventListener: (name, handler) => windowHandlers.set(name, handler) },
  })
  const recording = installGameplayApi(context)
  vm.runInContext(source, context)
  function chunk(origin, shape = [24, 24, 24]) {
    // Nonzero initial values also verify that empty space is cleared.
    const values = new Uint16Array(shape[0] * shape[1] * shape[2]).fill(99)
    const index = (x, y, z) => (x * shape[1] + y) * shape[2] + z
    const data = {
      shape,
      set: (x, y, z, value) => { values[index(x, y, z)] = value },
      get: (x, y, z) => values[index(x, y, z)],
      values,
    }
    const id = origin.join(',')
    handlers.get('worldDataNeeded')(id, data, ...origin)
    assert.equal(deliveries.get(id), data)
    return data
  }
  return { ...context.game, chunk, blocks, materials, ...recording, elements, windowHandlers,
    tick: () => tickHandlers.forEach(handler => handler()) }
}

test('player spawns over the start floor with room for their body', () => {
  const { noa, maze, chunk } = startGame()
  const [x, y, z] = noa.options.playerStart
  assert.equal(maze[Math.floor(z / 3)][Math.floor(x / 3)], 2)
  assert.equal(x, 4.5)
  assert.equal(z, 4.5)
  assert.ok(y > 1 && y < 1.1)
  const data = chunk([0, 0, 0])
  assert.equal(data.get(4, 0, 4), 2)
  for (let height = 1; height <= 3; height++) assert.equal(data.get(4, height, 4), 0)
})

test('chunk generation follows maze cells across chunk boundaries', () => {
  const { maze, chunk, blocks, materials } = startGame()
  for (const id of [1, 2, 3, 4]) {
    assert.equal(blocks.get(id).solid, true)
    assert.ok(materials.has(blocks.get(id).material))
  }
  for (const chunkX of [0, 24, 48]) {
    for (const chunkZ of [0, 24, 48]) {
      const data = chunk([chunkX, 0, chunkZ])
      for (let x = 0; x < 24; x++) {
        for (let z = 0; z < 24; z++) {
          const cell = maze[Math.floor((chunkZ + z) / 3)]?.[Math.floor((chunkX + x) / 3)]
          const floor = cell === undefined ? 0 : cell === 2 || cell === 3 ? cell : 4
          assert.equal(data.get(x, 0, z), floor)
          for (let y = 1; y <= 8; y++) assert.equal(data.get(x, y, z), cell === 1 ? 1 : 0)
          assert.equal(data.get(x, 9, z), 0)
        }
      }
    }
  }
  const endX = (maze[0].length - 2) * 3 + 1
  const endZ = (maze.length - 2) * 3 + 1
  const origin = [Math.floor(endX / 24) * 24, 0, Math.floor(endZ / 24) * 24]
  const end = chunk(origin)
  assert.equal(end.get(endX - origin[0], 0, endZ - origin[2]), 3)
  assert.equal(end.get(endX - origin[0], 1, endZ - origin[2]), 0)
})

test('chunks outside the maze or above and below it are empty', () => {
  const { chunk, maze } = startGame()
  const beyond = Math.ceil(maze.length * 3 / 24) * 24
  for (const origin of [[-24, 0, 0], [0, 0, -24], [beyond, 0, 0], [0, 0, beyond], [0, -24, 0], [0, 24, 0]]) {
    assert.ok(chunk(origin).values.every(value => value === 0))
  }
})

test('requesting a chunk again preserves the generated maze', () => {
  const { chunk } = startGame()
  const first = chunk([24, 0, 24]).values
  assert.deepEqual(chunk([24, 0, 24]).values, first)
})

test('maze records movement and one win, ends playtime, and saves before exit', async () => {
  const game = startGame()
  await game.flushGameplay()
  assert.deepEqual(game.requests[0].body, { userId: 9, game: 'maze' })
  game.sampleGameplay()
  await game.flushGameplay()
  assert.equal(game.gameplayEvents().filter(event => event.type === 'position').length, 1)
  game.noa.position = [6, 1, 6]
  game.sampleGameplay()
  await game.flushGameplay()
  assert.equal(game.gameplayEvents().filter(event => event.type === 'position').length, 2)
  game.noa.position = [(game.maze[0].length - 1.5) * 3, 1, (game.maze.length - 1.5) * 3]
  game.tick()
  game.tick()
  await game.finishGameplay()
  const wins = game.gameplayEvents().filter(event => event.type === 'maze_win')
  assert.equal(wins.length, 1)
  assert.equal(wins[0].x, game.noa.position[0])
  assert.ok(wins[0].eventId)
  const ended = game.requests.filter(request => request.method === 'PATCH')
  assert.equal(ended.length, 1)
  assert.equal(ended[0].keepalive, true)
  assert.ok(!Number.isNaN(Date.parse(ended[0].body.endedAt)))
  assert.equal(game.intervals.size, 0)
  await game.exitToHome()
  assert.equal(game.requests.filter(request => request.method === 'PATCH').length, 1)
})
