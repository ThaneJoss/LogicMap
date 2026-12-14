import type { Reading } from './reading.ts'
import type { Edge } from './model.ts'

export const rowHeight = 78
const center = 64
const offset = 30

interface Point {
  x: number
  y: number
  row: number
}

export function layoutGraph(reading: Reading, focus: string | null) {
  const { incoming, outgoing, processedIds } = reading
  // A focused view shows exactly the edges touching the pinned sentence.
  // Neighbours can also be related to each other or to an off-screen source.
  const edges = focus
    ? [...incoming.get(focus) ?? [], ...outgoing.get(focus) ?? []]
    : [...incoming.values()].flat()
  const sources = Map.groupBy(edges, edge => edge.target)
  const branches = Map.groupBy(edges, edge => edge.source)
  const positions = new Map<string, number>()
  for (const links of branches.values()) {
    const children = links.filter(edge => edge.primary)
    if (children.length === 1) continue
    for (const [i, edge] of children.entries()) {
      positions.set(edge.target, center + (i % 2 ? offset : -offset))
    }
  }
  const points = new Map<string, Point>()
  for (const id of processedIds) {
    if (focus && id !== focus && !sources.has(id) && !branches.has(id)) continue
    const parents = sources.get(id) ?? []
    // Keep PDF order at forks. Bring converging paths back to the centre.
    const x = parents.length === 1 ? positions.get(id) ?? points.get(parents[0].source)?.x ?? center : center
    points.set(id, { x, y: (points.size + .5) * rowHeight, row: points.size })
  }
  return { points, sources, branches, paths: routeEdges(points, branches) }
}

function routeEdges(points: Map<string, Point>, branches: Map<string, Edge[]>) {
  const paths = new Map<Edge, { from: Point; to: Point; track?: number }>()
  // Edges spanning intervening sentences use tracks outside the numbered dots.
  // Reuse a track after its endpoint. Dense fan-outs may share a track, so keep
  // the source IDs beside the text and paint selected paths on top.
  const lanes = [9, 119, 4, 124, 14, 114].map(x => ({ x, end: -1 }))
  for (const [id, from] of points) {
    for (const edge of branches.get(id) ?? []) {
      const to = points.get(edge.target)!
      if (to.row === from.row + 1) {
        paths.set(edge, { from, to })
        continue
      }
      const right = from.x + to.x > 2 * center || (from.x + to.x === 2 * center && !edge.primary)
      const track = lanes.find(lane => lane.end <= from.row && (lane.x > center) === right)
        ?? lanes.find(lane => lane.end <= from.row)
        ?? lanes.reduce((first, lane) => first.end < lane.end ? first : lane)
      track.end = to.row
      paths.set(edge, { from, to, track: track.x })
    }
  }
  return paths
}

export function edgePath(from: Point, to: Point, track?: number) {
  const start = 'M' + from.x + ' ' + from.y
  if (track === undefined) {
    const mid = (from.y + to.y) / 2
    return start + ' C' + from.x + ' ' + mid + ' ' + to.x + ' ' + mid + ' ' + to.x + ' ' + (to.y - 21)
  }
  const side = track > center ? 1 : -1
  return start + ' C' + from.x + ' ' + (from.y + 36) + ' ' + track + ' ' + (from.y + 22) + ' ' + track + ' ' + (from.y + 52) +
    ' V' + (to.y - 51) + ' C' + track + ' ' + (to.y - 28) + ' ' + (to.x + side * 24) + ' ' + (to.y - 24) +
    ' ' + (to.x + side * 15) + ' ' + (to.y - 15)
}
