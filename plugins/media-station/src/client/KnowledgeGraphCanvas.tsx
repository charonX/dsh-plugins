import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
} from 'react'
import type { MeGraphData, WikiGraphData } from '../shared/api.ts'
import {
  buildGraphModel,
  communityHueColor,
  toVaultDocPath,
  type CombinedGraphEdge,
  type CombinedGraphNode,
  type GraphEdgeFilter,
} from '../shared/vaultViewHelpers.ts'
import { IconGraph, IconLink, IconPen, IconRefresh, IconSearch, IconTarget } from './Icons.tsx'

export interface KnowledgeGraphCanvasProps {
  readonly graph: WikiGraphData
  readonly meGraph?: MeGraphData
  readonly onOpenDoc: (vaultPath: string) => void
  readonly onDraftFromDoc: (vaultPath: string, title?: string) => void
  readonly onTopicFromDoc?: (vaultPath: string, title?: string) => void
}

interface SimNode extends CombinedGraphNode {
  x: number
  y: number
  vx: number
  vy: number
  radius: number
}

interface ThemePalette {
  brand: string
  success: string
  warn: string
  error: string
  labelPrimary: string
  labelSecondary: string
  labelTertiary: string
  borderL2: string
  bgLayer1: string
  bgLayer2: string
}

function readCanvasPalette(canvas: HTMLCanvasElement): ThemePalette {
  const styles = getComputedStyle(canvas)
  const pick = (name: string, fallback: string): string => {
    const val = styles.getPropertyValue(name).trim()
    return val || fallback
  }
  return {
    brand: pick('--dsw-alias-brand-primary', 'rgb(59, 130, 246)'),
    success: pick('--dsw-alias-state-success-primary', 'rgb(16, 185, 129)'),
    warn: pick('--dsw-alias-state-warn-primary', 'rgb(245, 158, 11)'),
    error: pick('--dsw-alias-state-error-primary', 'rgb(239, 68, 68)'),
    labelPrimary: pick('--dsw-alias-label-primary', 'rgb(24, 24, 27)'),
    labelSecondary: pick('--dsw-alias-label-secondary', 'rgb(113, 113, 122)'),
    labelTertiary: pick('--dsw-alias-label-tertiary', 'rgb(161, 161, 170)'),
    borderL2: pick('--dsw-alias-border-l2', 'rgb(212, 212, 216)'),
    bgLayer1: pick('--dsw-alias-bg-layer-1', 'rgb(255, 255, 255)'),
    bgLayer2: pick('--dsw-alias-bg-layer-2', 'rgb(244, 244, 245)'),
  }
}

function seedSimNodes(nodes: readonly CombinedGraphNode[], prevMap?: Map<string, SimNode>): SimNode[] {
  const count = Math.max(1, nodes.length)
  return nodes.map((node, index) => {
    const prev = prevMap?.get(node.id)
    const radius = Math.max(5.5, Math.min(16, 5.5 + Math.sqrt(Math.max(0, node.degree)) * 2.1))
    if (prev) {
      return {
        ...node,
        x: prev.x,
        y: prev.y,
        vx: prev.vx,
        vy: prev.vy,
        radius,
      }
    }
    const clusterAngle = node.isMe
      ? (index * 2.39996)
      : ((Math.max(0, node.community) * 1.15) + (index / count) * Math.PI * 2)
    const ring = node.isMe
      ? 230 + (index % 4) * 28
      : 70 + ((index * 37) % 180)
    return {
      ...node,
      x: Math.cos(clusterAngle) * ring,
      y: Math.sin(clusterAngle) * ring,
      vx: 0,
      vy: 0,
      radius,
    }
  })
}

export function KnowledgeGraphCanvas(props: KnowledgeGraphCanvasProps): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)

  const [includeMe, setIncludeMe] = useState(true)
  const [edgeFilter, setEdgeFilter] = useState<GraphEdgeFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)
  const [selectedCommunityId, setSelectedCommunityId] = useState<number | null>(null)
  const [layoutSeed, setLayoutSeed] = useState(0)

  const hasMeNodes = (props.meGraph?.nodes.length ?? 0) > 0

  const model = useMemo(
    () =>
      buildGraphModel(props.graph, props.meGraph, {
        includeMe: includeMe && hasMeNodes,
        edgeFilter,
        searchQuery,
      }),
    [props.graph, props.meGraph, includeMe, hasMeNodes, edgeFilter, searchQuery],
  )

  const simNodesRef = useRef<SimNode[]>([])
  const nodeByIdRef = useRef<Map<string, SimNode>>(new Map())
  const edgesRef = useRef<CombinedGraphEdge[]>([])
  const alphaRef = useRef(1)
  const rafIdRef = useRef(0)
  const transformRef = useRef({ zoom: 1, panX: 0, panY: 0 })
  const sizeRef = useRef({ width: 640, height: 480 })

  const dragRef = useRef<{
    kind: 'none' | 'node' | 'pan'
    nodeId: string | null
    startX: number
    startY: number
    lastX: number
    lastY: number
    moved: boolean
  }>({
    kind: 'none',
    nodeId: null,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    moved: false,
  })

  const stateRef = useRef({
    selectedNodeId,
    hoveredNodeId,
    selectedCommunityId,
    searchQuery,
    matchedNodeIds: model.matchedNodeIds,
    neighborMap: model.neighborMap,
  })
  stateRef.current = {
    selectedNodeId,
    hoveredNodeId,
    selectedCommunityId,
    searchQuery,
    matchedNodeIds: model.matchedNodeIds,
    neighborMap: model.neighborMap,
  }

  useEffect(() => {
    const prevMap = layoutSeed === 0 ? nodeByIdRef.current : undefined
    const seeded = seedSimNodes(model.nodes, prevMap)
    simNodesRef.current = seeded
    const nextMap = new Map<string, SimNode>()
    for (const n of seeded) nextMap.set(n.id, n)
    nodeByIdRef.current = nextMap
    edgesRef.current = model.edges
    alphaRef.current = 1
  }, [model.nodes, model.edges, layoutSeed])

  useEffect(() => {
    if (selectedNodeId && !model.nodes.some((n) => n.id === selectedNodeId)) {
      setSelectedNodeId(null)
    }
  }, [model.nodes, selectedNodeId])

  const drawFrame = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const { width, height } = sizeRef.current
    if (width <= 0 || height <= 0) return

    const dpr = window.devicePixelRatio || 1
    const targetW = Math.round(width * dpr)
    const targetH = Math.round(height * dpr)
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW
      canvas.height = targetH
    }

    const palette = readCanvasPalette(canvas)
    const { zoom, panX, panY } = transformRef.current
    const {
      selectedNodeId: activeSelectedId,
      hoveredNodeId: activeHoveredId,
      selectedCommunityId: activeCommId,
      searchQuery: queryText,
      matchedNodeIds,
      neighborMap,
    } = stateRef.current

    const focusId = activeHoveredId ?? activeSelectedId
    const focusNeighbors = focusId ? (neighborMap.get(focusId) ?? new Set<string>()) : null
    const hasSearch = queryText.trim().length > 0

    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)

    ctx.fillStyle = palette.bgLayer2
    ctx.fillRect(0, 0, width, height)

    ctx.translate(width / 2 + panX, height / 2 + panY)
    ctx.scale(zoom, zoom)

    const nodeMap = nodeByIdRef.current

    for (const edge of edgesRef.current) {
      const s = nodeMap.get(edge.source)
      const t = nodeMap.get(edge.target)
      if (!s || !t) continue

      const touchesFocus = focusId !== null && (edge.source === focusId || edge.target === focusId)
      const touchesComm =
        activeCommId !== null && (s.community === activeCommId || t.community === activeCommId)
      const touchesSearch =
        hasSearch && (matchedNodeIds.has(edge.source) || matchedNodeIds.has(edge.target))

      let edgeAlpha = edge.direct ? 0.42 : 0.18
      if (focusId !== null) {
        edgeAlpha = touchesFocus ? 0.9 : 0.05
      } else if (activeCommId !== null) {
        edgeAlpha = touchesComm ? 0.55 : 0.06
      } else if (hasSearch) {
        edgeAlpha = touchesSearch ? 0.55 : 0.06
      }

      ctx.save()
      ctx.globalAlpha = edgeAlpha
      ctx.beginPath()
      ctx.moveTo(s.x, s.y)
      ctx.lineTo(t.x, t.y)
      if (edge.crossLayer) {
        ctx.strokeStyle = palette.warn
        ctx.setLineDash([4, 3])
      } else if (touchesFocus) {
        ctx.strokeStyle = palette.brand
      } else {
        ctx.strokeStyle = edge.direct ? palette.labelSecondary : palette.borderL2
      }
      ctx.lineWidth = Math.max(0.75, Math.min(3.2, (edge.direct ? 1.3 : 0.8) + edge.weight * 0.25)) / Math.sqrt(zoom)
      ctx.stroke()
      ctx.restore()
    }

    for (const node of simNodesRef.current) {
      const isFocused = focusId === node.id
      const isNeighbor = focusNeighbors?.has(node.id) ?? false
      const isCommMatch = activeCommId !== null && node.community === activeCommId
      const isSearchMatch = hasSearch && matchedNodeIds.has(node.id)

      let nodeAlpha = 1
      if (focusId !== null) {
        nodeAlpha = isFocused || isNeighbor ? 1 : 0.18
      } else if (activeCommId !== null) {
        nodeAlpha = isCommMatch ? 1 : 0.18
      } else if (hasSearch) {
        nodeAlpha = isSearchMatch ? 1 : 0.16
      }

      const fillColor = node.isMe
        ? palette.warn
        : communityHueColor(node.community)

      ctx.save()
      ctx.globalAlpha = nodeAlpha

      if (isFocused || isSearchMatch) {
        ctx.beginPath()
        ctx.arc(node.x, node.y, node.radius + 4 / zoom, 0, Math.PI * 2)
        ctx.strokeStyle = isFocused ? palette.brand : palette.success
        ctx.lineWidth = 2.2 / zoom
        ctx.stroke()
      }

      ctx.beginPath()
      if (node.isMe) {
        const r = node.radius * 1.15
        ctx.moveTo(node.x, node.y - r)
        ctx.lineTo(node.x + r, node.y)
        ctx.lineTo(node.x, node.y + r)
        ctx.lineTo(node.x - r, node.y)
        ctx.closePath()
      } else {
        ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2)
      }
      ctx.fillStyle = fillColor
      ctx.fill()

      ctx.lineWidth = (isFocused ? 2 : 1.1) / zoom
      ctx.strokeStyle = isFocused ? palette.labelPrimary : palette.bgLayer1
      ctx.stroke()

      const showLabel =
        zoom >= 1.15
        || isFocused
        || isNeighbor
        || isSearchMatch
        || isCommMatch
        || node.degree >= 4

      if (showLabel) {
        const fontSize = Math.max(10, Math.min(13, 11.5 / Math.pow(zoom, 0.25)))
        ctx.font = `${isFocused ? '600 ' : ''}${fontSize}px -apple-system, BlinkMacSystemFont, sans-serif`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'top'
        const label = node.title.length > 18 ? `${node.title.slice(0, 17)}...` : node.title
        const labelY = node.y + node.radius + 4 / zoom

        const metrics = ctx.measureText(label)
        const padX = 4 / zoom
        const boxW = metrics.width + padX * 2
        const boxH = fontSize + 3 / zoom
        ctx.globalAlpha = Math.min(0.86, nodeAlpha)
        ctx.fillStyle = palette.bgLayer1
        ctx.fillRect(node.x - boxW / 2, labelY - 1 / zoom, boxW, boxH)

        ctx.globalAlpha = nodeAlpha
        ctx.fillStyle = isFocused ? palette.brand : palette.labelPrimary
        ctx.fillText(label, node.x, labelY)
      }

      ctx.restore()
    }

    ctx.restore()
  }, [])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const syncSize = (): void => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        sizeRef.current = { width: rect.width, height: rect.height }
        drawFrame()
      }
    }
    syncSize()
    const observer = new ResizeObserver(syncSize)
    observer.observe(el)
    return () => observer.disconnect()
  }, [drawFrame])

  const runSimulationTick = useCallback((): boolean => {
    const nodes = simNodesRef.current
    const edges = edgesRef.current
    const nodeMap = nodeByIdRef.current
    const alpha = alphaRef.current
    const nCount = nodes.length

    if (nCount === 0 || alpha <= 0.008) {
      return false
    }

    const repulsion = 2600
    for (let i = 0; i < nCount; i += 1) {
      const a = nodes[i]!
      for (let j = i + 1; j < nCount; j += 1) {
        const b = nodes[j]!
        let dx = b.x - a.x
        let dy = b.y - a.y
        let distSq = dx * dx + dy * dy
        if (distSq < 1) {
          dx = 0.5
          dy = 0.5
          distSq = 0.5
        }
        if (distSq > 160_000) continue
        const force = (repulsion * alpha) / distSq
        const dist = Math.sqrt(distSq)
        const fx = (dx / dist) * force
        const fy = (dy / dist) * force
        a.vx -= fx
        a.vy -= fy
        b.vx += fx
        b.vy += fy
      }
    }

    for (const edge of edges) {
      const s = nodeMap.get(edge.source)
      const t = nodeMap.get(edge.target)
      if (!s || !t) continue
      const dx = t.x - s.x
      const dy = t.y - s.y
      const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy))
      const ideal = edge.direct ? 82 : 128
      const strength = (edge.direct ? 0.045 : 0.018) * alpha
      const pull = (dist - ideal) * strength
      const fx = (dx / dist) * pull
      const fy = (dy / dist) * pull
      s.vx += fx
      s.vy += fy
      t.vx -= fx
      t.vy -= fy
    }

    const draggingId = dragRef.current.kind === 'node' ? dragRef.current.nodeId : null
    for (const node of nodes) {
      if (node.id === draggingId) {
        node.vx = 0
        node.vy = 0
        continue
      }
      node.vx += -node.x * 0.014 * alpha
      node.vy += -node.y * 0.014 * alpha
      node.vx *= 0.84
      node.vy *= 0.84
      node.x += Math.max(-18, Math.min(18, node.vx))
      node.y += Math.max(-18, Math.min(18, node.vy))
    }

    alphaRef.current = alpha * 0.982
    return alphaRef.current > 0.008
  }, [])

  const startSimLoop = useCallback((nextAlpha?: number) => {
    if (nextAlpha !== undefined) {
      alphaRef.current = Math.max(alphaRef.current, nextAlpha)
    }
    if (rafIdRef.current !== 0) {
      window.cancelAnimationFrame(rafIdRef.current)
      rafIdRef.current = 0
    }
    const step = (): void => {
      const shouldContinue = runSimulationTick()
      drawFrame()
      if (shouldContinue) {
        rafIdRef.current = window.requestAnimationFrame(step)
      } else {
        rafIdRef.current = 0
      }
    }
    rafIdRef.current = window.requestAnimationFrame(step)
  }, [drawFrame, runSimulationTick])

  useEffect(() => {
    startSimLoop(1)
    return () => {
      if (rafIdRef.current !== 0) {
        window.cancelAnimationFrame(rafIdRef.current)
        rafIdRef.current = 0
      }
    }
  }, [startSimLoop, model.nodes, model.edges, layoutSeed])

  useEffect(() => {
    drawFrame()
  }, [drawFrame, selectedNodeId, hoveredNodeId, selectedCommunityId, searchQuery, includeMe, edgeFilter])

  const screenToWorld = (clientX: number, clientY: number): { x: number; y: number } => {
    const canvas = canvasRef.current
    if (!canvas) return { x: 0, y: 0 }
    const rect = canvas.getBoundingClientRect()
    const { width, height } = sizeRef.current
    const { zoom, panX, panY } = transformRef.current
    const sx = clientX - rect.left
    const sy = clientY - rect.top
    return {
      x: (sx - width / 2 - panX) / zoom,
      y: (sy - height / 2 - panY) / zoom,
    }
  }

  const hitTestNode = (worldX: number, worldY: number): SimNode | null => {
    const { zoom } = transformRef.current
    const pad = 6 / zoom
    for (let i = simNodesRef.current.length - 1; i >= 0; i -= 1) {
      const node = simNodesRef.current[i]!
      const dx = worldX - node.x
      const dy = worldY - node.y
      const hitRadius = node.radius + pad
      if (dx * dx + dy * dy <= hitRadius * hitRadius) {
        return node
      }
    }
    return null
  }

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const handleWheel = (e: WheelEvent): void => {
      e.preventDefault()
      const rect = canvas.getBoundingClientRect()
      const { width, height } = sizeRef.current
      const t = transformRef.current
      const mx = e.clientX - rect.left
      const my = e.clientY - rect.top
      const worldX = (mx - width / 2 - t.panX) / t.zoom
      const worldY = (my - height / 2 - t.panY) / t.zoom

      const factor = e.deltaY < 0 ? 1.12 : 0.89
      const nextZoom = Math.max(0.25, Math.min(3.5, t.zoom * factor))
      transformRef.current = {
        zoom: nextZoom,
        panX: mx - width / 2 - worldX * nextZoom,
        panY: my - height / 2 - worldY * nextZoom,
      }
      drawFrame()
    }
    canvas.addEventListener('wheel', handleWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', handleWheel)
  }, [drawFrame])

  const focusNodeById = useCallback((nodeId: string) => {
    setSelectedNodeId(nodeId)
    setSelectedCommunityId(null)
    const node = nodeByIdRef.current.get(nodeId)
    if (node) {
      const targetZoom = Math.max(1.15, transformRef.current.zoom)
      transformRef.current = {
        zoom: targetZoom,
        panX: -node.x * targetZoom,
        panY: -node.y * targetZoom,
      }
      drawFrame()
    }
  }, [drawFrame])

  const focusCommunity = useCallback((commId: number) => {
    setSelectedCommunityId((prev) => {
      const next = prev === commId ? null : commId
      if (next !== null) {
        const members = simNodesRef.current.filter((n) => n.community === next)
        if (members.length > 0) {
          const avgX = members.reduce((acc, m) => acc + m.x, 0) / members.length
          const avgY = members.reduce((acc, m) => acc + m.y, 0) / members.length
          transformRef.current = {
            zoom: 1.05,
            panX: -avgX * 1.05,
            panY: -avgY * 1.05,
          }
        }
      }
      return next
    })
  }, [])

  const resetView = (): void => {
    transformRef.current = { zoom: 1, panX: 0, panY: 0 }
    setSelectedCommunityId(null)
    setSelectedNodeId(null)
    drawFrame()
  }

  const relayout = (): void => {
    transformRef.current = { zoom: 1, panX: 0, panY: 0 }
    setLayoutSeed((s) => s + 1)
  }

  const selectedNode = useMemo(
    () => model.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [model.nodes, selectedNodeId],
  )

  const selectedNeighbors = useMemo(() => {
    if (!selectedNodeId) return []
    const neighborIds = model.neighborMap.get(selectedNodeId)
    if (!neighborIds) return []
    return model.nodes.filter((n) => neighborIds.has(n.id)).slice(0, 12)
  }, [model.nodes, model.neighborMap, selectedNodeId])

  const hoveredNode = useMemo(
    () => model.nodes.find((n) => n.id === hoveredNodeId) ?? null,
    [model.nodes, hoveredNodeId],
  )

  return (
    <div style={wrapperStyle}>
      <div style={canvasAreaStyle}>
        <div style={toolbarStyle}>
          <div style={searchInputWrapStyle}>
            <span style={{ color: 'var(--dsw-alias-label-tertiary)', display: 'inline-flex' }}>
              <IconSearch size={12} />
            </span>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const firstId = Array.from(model.matchedNodeIds)[0]
                  if (firstId) focusNodeById(firstId)
                }
              }}
              placeholder="搜索高亮节点标题 / 标签..."
              style={searchInputStyle}
            />
            {searchQuery.trim() && (
              <span style={matchCountBadgeStyle}>
                {model.matchedNodeIds.size}
              </span>
            )}
          </div>

          <div style={edgeFilterWrapStyle}>
            {([
              { id: 'all', label: '全部边' },
              { id: 'direct', label: '仅直接引用' },
              { id: 'strong', label: '强关联' },
            ] as const).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setEdgeFilter(item.id)}
                style={{
                  ...filterPillStyle,
                  ...(edgeFilter === item.id ? filterPillActiveStyle : {}),
                }}
              >
                {item.label}
              </button>
            ))}
          </div>

          {hasMeNodes && (
            <label style={meToggleLabelStyle}>
              <input
                type="checkbox"
                checked={includeMe}
                onChange={(e) => setIncludeMe(e.target.checked)}
              />
              <span>包含个人观察</span>
            </label>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
            <button type="button" onClick={resetView} style={toolBtnStyle} title="重置视角">
              <IconTarget size={12} />
              <span>重置视角</span>
            </button>
            <button type="button" onClick={relayout} style={toolBtnStyle} title="重算布局">
              <IconRefresh size={12} />
              <span>重算布局</span>
            </button>
          </div>
        </div>

        <div ref={containerRef} style={canvasContainerStyle}>
          {model.nodes.length === 0 ? (
            <div style={emptyCanvasStyle}>当前知识库暂无可绘制的图谱节点。</div>
          ) : (
            <canvas
              ref={canvasRef}
              style={{
                width: '100%',
                height: '100%',
                display: 'block',
                cursor: hoveredNodeId ? 'pointer' : 'grab',
              }}
              onPointerDown={(e) => {
                const world = screenToWorld(e.clientX, e.clientY)
                const hit = hitTestNode(world.x, world.y)
                e.currentTarget.setPointerCapture(e.pointerId)
                dragRef.current = {
                  kind: hit ? 'node' : 'pan',
                  nodeId: hit?.id ?? null,
                  startX: e.clientX,
                  startY: e.clientY,
                  lastX: e.clientX,
                  lastY: e.clientY,
                  moved: false,
                }
                if (hit) {
                  startSimLoop(0.28)
                }
              }}
              onPointerMove={(e) => {
                const drag = dragRef.current
                if (drag.kind === 'node' && drag.nodeId) {
                  const dxTotal = Math.abs(e.clientX - drag.startX)
                  const dyTotal = Math.abs(e.clientY - drag.startY)
                  if (dxTotal > 4 || dyTotal > 4) drag.moved = true
                  const world = screenToWorld(e.clientX, e.clientY)
                  const node = nodeByIdRef.current.get(drag.nodeId)
                  if (node) {
                    node.x = world.x
                    node.y = world.y
                    node.vx = 0
                    node.vy = 0
                    alphaRef.current = Math.max(alphaRef.current, 0.25)
                    drawFrame()
                  }
                  return
                }
                if (drag.kind === 'pan') {
                  const dx = e.clientX - drag.lastX
                  const dy = e.clientY - drag.lastY
                  if (Math.abs(e.clientX - drag.startX) > 4 || Math.abs(e.clientY - drag.startY) > 4) {
                    drag.moved = true
                  }
                  drag.lastX = e.clientX
                  drag.lastY = e.clientY
                  transformRef.current = {
                    ...transformRef.current,
                    panX: transformRef.current.panX + dx,
                    panY: transformRef.current.panY + dy,
                  }
                  drawFrame()
                  return
                }
                const world = screenToWorld(e.clientX, e.clientY)
                const hit = hitTestNode(world.x, world.y)
                setHoveredNodeId((prev) => (prev === (hit?.id ?? null) ? prev : (hit?.id ?? null)))
              }}
              onPointerUp={(e) => {
                const drag = dragRef.current
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId)
                }
                if (!drag.moved) {
                  if (drag.kind === 'node' && drag.nodeId) {
                    setSelectedNodeId(drag.nodeId)
                    setSelectedCommunityId(null)
                  } else if (drag.kind === 'pan') {
                    setSelectedNodeId(null)
                  }
                }
                dragRef.current = {
                  kind: 'none',
                  nodeId: null,
                  startX: 0,
                  startY: 0,
                  lastX: 0,
                  lastY: 0,
                  moved: false,
                }
              }}
              onPointerLeave={() => {
                if (dragRef.current.kind === 'none') {
                  setHoveredNodeId(null)
                }
              }}
              onDoubleClick={(e) => {
                const world = screenToWorld(e.clientX, e.clientY)
                const hit = hitTestNode(world.x, world.y)
                if (hit) {
                  props.onOpenDoc(hit.vaultPath)
                }
              }}
            />
          )}

          <div style={canvasLegendStyle}>
            <span style={legendItemStyle}>
              <span style={{ ...legendCircleStyle, backgroundColor: 'var(--dsw-alias-brand-primary)' }} />
              <span>概念节点 ({props.graph.nodes.length})</span>
            </span>
            {hasMeNodes && includeMe && (
              <span style={legendItemStyle}>
                <span style={legendDiamondStyle} />
                <span>个人观察 ({props.meGraph?.nodes.length ?? 0})</span>
              </span>
            )}
            <span style={legendMetaStyle}>
              {model.edges.length} 条连边 · 滚轮缩放 · 拖拽平移/移点
            </span>
          </div>

          {hoveredNode && (
            <div style={hoverHudStyle}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
                {hoveredNode.title}
              </div>
              <div style={monoSmallStyle}>
                {hoveredNode.vaultPath} · 度 {hoveredNode.degree}
              </div>
            </div>
          )}
        </div>
      </div>

      <aside style={insightsSidebarStyle}>
        <div style={insightsHeaderStyle}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600 }}>
            <IconGraph size={14} />
            <span>图谱洞察</span>
          </span>
          <span style={monoSmallStyle}>
            {props.graph.communities.length} 社区
          </span>
        </div>

        <div style={insightsScrollStyle}>
          <section style={insightSectionStyle}>
            {selectedNode ? (
              <div style={selectedCardStyle}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span style={nodeTypeBadgeStyle(selectedNode.isMe)}>
                    {selectedNode.isMe ? selectedNode.type : `wiki:${selectedNode.type}`}
                  </span>
                  <span style={monoSmallStyle}>
                    入 {selectedNode.inDegree} / 出 {selectedNode.outDegree}
                  </span>
                </div>
                <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--dsw-alias-label-primary)' }}>
                  {selectedNode.title}
                </div>
                <div style={monoSmallStyle}>{selectedNode.vaultPath}</div>

                {selectedNode.tags.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {selectedNode.tags.slice(0, 6).map((tag) => (
                      <span key={tag} style={tagPillStyle}>
                        {tag}
                      </span>
                    ))}
                  </div>
                )}

                <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                  <button
                    type="button"
                    onClick={() => props.onOpenDoc(selectedNode.vaultPath)}
                    style={primaryActionBtnStyle}
                  >
                    <IconLink size={12} />
                    <span>在文档中打开</span>
                  </button>
                  {props.onTopicFromDoc && (
                    <button
                      type="button"
                      onClick={() => props.onTopicFromDoc?.(selectedNode.vaultPath, selectedNode.title)}
                      style={secondaryActionBtnStyle}
                    >
                      <IconTarget size={12} />
                      <span>转为选题</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => props.onDraftFromDoc(selectedNode.vaultPath, selectedNode.title)}
                    style={secondaryActionBtnStyle}
                  >
                    <IconPen size={12} />
                    <span>以此起草</span>
                  </button>
                </div>

                {selectedNeighbors.length > 0 && (
                  <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ fontSize: 11, color: 'var(--dsw-alias-label-secondary)', fontWeight: 600 }}>
                      邻接节点 ({selectedNeighbors.length})
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                      {selectedNeighbors.map((nb) => (
                        <button
                          key={nb.id}
                          type="button"
                          onClick={() => focusNodeById(nb.id)}
                          style={neighborChipBtnStyle}
                          title={nb.vaultPath}
                        >
                          {nb.title}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div style={emptyHintCardStyle}>
                点击画布节点查看详情、邻接关系与社区归属，双击节点可直接打开文档。
              </div>
            )}
          </section>

          <section style={insightSectionStyle}>
            <div style={sectionTitleStyle}>主题社区 ({props.graph.communities.length})</div>
            {props.graph.communities.length === 0 ? (
              <div style={mutedTextStyle}>暂无社区聚类数据</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {props.graph.communities.map((comm) => {
                  const active = selectedCommunityId === comm.id
                  return (
                    <button
                      key={comm.id}
                      type="button"
                      onClick={() => focusCommunity(comm.id)}
                      style={{
                        ...listItemBtnStyle,
                        ...(active ? listItemBtnActiveStyle : {}),
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                          <span
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: '50%',
                              backgroundColor: communityHueColor(comm.id),
                              flexShrink: 0,
                            }}
                          />
                          <span>社区 {comm.id + 1}</span>
                        </span>
                        <span style={monoSmallStyle}>
                          {comm.size} 节点 · 内聚 {comm.cohesion}
                        </span>
                      </div>
                      {comm.topNodes.length > 0 && (
                        <div style={sublineStyle}>
                          核心：{comm.topNodes.slice(0, 3).join(' / ')}
                        </div>
                      )}
                    </button>
                  )
                })}
              </div>
            )}
          </section>

          <section style={insightSectionStyle}>
            <div style={sectionTitleStyle}>桥接枢纽节点 ({props.graph.bridgeNodes.length})</div>
            {props.graph.bridgeNodes.length === 0 ? (
              <div style={mutedTextStyle}>暂无跨社区桥接节点</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {props.graph.bridgeNodes.slice(0, 10).map((b) => (
                  <button
                    key={b.relPath}
                    type="button"
                    onClick={() => focusNodeById(b.relPath)}
                    style={listItemBtnStyle}
                    title={toVaultDocPath(b.relPath)}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>{b.title}</span>
                      <span style={monoSmallStyle}>
                        跨 {b.communities} 社区 · 度 {b.degree}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>

          <section style={insightSectionStyle}>
            <div style={sectionTitleStyle}>跨界连接 ({props.graph.surprisingConnections.length})</div>
            {props.graph.surprisingConnections.length === 0 ? (
              <div style={mutedTextStyle}>暂无高分跨界连接发现</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {props.graph.surprisingConnections.slice(0, 10).map((sc, idx) => (
                  <div key={`${sc.source}-${sc.target}-${idx}`} style={surprisingCardStyle}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', fontSize: 12 }}>
                      <button
                        type="button"
                        onClick={() => focusNodeById(sc.source)}
                        style={inlineFocusLinkStyle}
                      >
                        {sc.sourceTitle}
                      </button>
                      <span style={{ color: 'var(--dsw-alias-label-tertiary)' }}>-&gt;</span>
                      <button
                        type="button"
                        onClick={() => focusNodeById(sc.target)}
                        style={inlineFocusLinkStyle}
                      >
                        {sc.targetTitle}
                      </button>
                    </div>
                    <div style={monoSmallStyle}>
                      权重 {sc.score} · {sc.reasons.join(' / ')}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </aside>
    </div>
  )
}

function nodeTypeBadgeStyle(isMe: boolean): CSSProperties {
  return {
    padding: '2px 7px',
    borderRadius: 'var(--dsw-radius-sm)',
    fontSize: 11,
    fontWeight: 600,
    backgroundColor: isMe
      ? 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 15%, transparent)'
      : 'color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent)',
    color: isMe ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-brand-primary)',
  }
}

const wrapperStyle: CSSProperties = {
  display: 'flex',
  flex: 1,
  minHeight: 440,
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  overflow: 'hidden',
}

const canvasAreaStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
}

const toolbarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 8,
  padding: '8px 12px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
}

const searchInputWrapStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: '4px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  minWidth: 180,
}

const searchInputStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  border: 'none',
  outline: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
}

const matchCountBadgeStyle: CSSProperties = {
  padding: '0 5px',
  borderRadius: 999,
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 18%, transparent)',
  color: 'var(--dsw-alias-state-success-primary)',
  fontSize: 11,
  fontWeight: 600,
}

const edgeFilterWrapStyle: CSSProperties = {
  display: 'inline-flex',
  padding: 2,
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  gap: 2,
}

const filterPillStyle: CSSProperties = {
  padding: '3px 8px',
  border: 'none',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 11,
  cursor: 'pointer',
}

const filterPillActiveStyle: CSSProperties = {
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontWeight: 600,
}

const meToggleLabelStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary)',
  cursor: 'pointer',
}

const toolBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '4px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 11,
  cursor: 'pointer',
}

const canvasContainerStyle: CSSProperties = {
  position: 'relative',
  flex: 1,
  minHeight: 380,
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  overflow: 'hidden',
}

const emptyCanvasStyle: CSSProperties = {
  height: '100%',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 13,
}

const canvasLegendStyle: CSSProperties = {
  position: 'absolute',
  left: 12,
  bottom: 10,
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 10,
  padding: '5px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-bg-layer-1) 88%, transparent)',
  fontSize: 11,
  color: 'var(--dsw-alias-label-secondary)',
  pointerEvents: 'none',
}

const legendItemStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
}

const legendCircleStyle: CSSProperties = {
  width: 8,
  height: 8,
  borderRadius: '50%',
  display: 'inline-block',
}

const legendDiamondStyle: CSSProperties = {
  width: 8,
  height: 8,
  backgroundColor: 'var(--dsw-alias-state-warn-primary)',
  transform: 'rotate(45deg)',
  display: 'inline-block',
}

const legendMetaStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
}

const hoverHudStyle: CSSProperties = {
  position: 'absolute',
  top: 10,
  left: 12,
  padding: '6px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-bg-layer-1) 92%, transparent)',
  boxShadow: 'var(--dsw-elevation-panel)',
  pointerEvents: 'none',
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
}

const insightsSidebarStyle: CSSProperties = {
  width: 310,
  flexShrink: 0,
  display: 'flex',
  flexDirection: 'column',
  borderLeft: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  minHeight: 0,
}

const insightsHeaderStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  padding: '10px 12px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  color: 'var(--dsw-alias-label-primary)',
}

const insightsScrollStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: 12,
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
}

const insightSectionStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

const sectionTitleStyle: CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-secondary)',
}

const selectedCardStyle: CSSProperties = {
  padding: 10,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

const emptyHintCardStyle: CSSProperties = {
  padding: 10,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px dashed var(--dsw-alias-border-l2)',
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 12,
  lineHeight: 1.5,
}

const monoSmallStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  wordBreak: 'break-all',
}

const tagPillStyle: CSSProperties = {
  padding: '1px 6px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 11,
}

const primaryActionBtnStyle: CSSProperties = {
  flex: 1,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 5,
  padding: '5px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
}

const secondaryActionBtnStyle: CSSProperties = {
  flex: 1,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 5,
  padding: '5px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-state-success-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
}

const neighborChipBtnStyle: CSSProperties = {
  padding: '2px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-brand-primary)',
  fontSize: 11,
  cursor: 'pointer',
}

const listItemBtnStyle: CSSProperties = {
  width: '100%',
  textAlign: 'left',
  padding: '7px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  cursor: 'pointer',
  display: 'flex',
  flexDirection: 'column',
  gap: 3,
}

const listItemBtnActiveStyle: CSSProperties = {
  borderColor: 'var(--dsw-alias-brand-primary)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, var(--dsw-alias-bg-layer-2))',
}

const sublineStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-secondary)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const surprisingCardStyle: CSSProperties = {
  padding: '7px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  display: 'flex',
  flexDirection: 'column',
  gap: 3,
}

const inlineFocusLinkStyle: CSSProperties = {
  padding: 0,
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-brand-primary)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  textAlign: 'left',
}

const mutedTextStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
}
