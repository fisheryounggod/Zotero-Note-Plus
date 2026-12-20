/**
 * Lightweight, 100% offline, DOM-free Mermaid-to-SVG renderer.
 * Works cleanly inside Zotero XUL windows, PDF.js / EPUB iframes, and static HTML exports
 * without external CDN requests or getBBox/DOMPurify crashes.
 *
 * Supported diagram families:
 * - flowchart / graph (TD, TB, BT, LR, RL) with rect, rounded, stadium, diamond, circle, cylinder nodes & labeled edges
 * - sequenceDiagram (participants, actors, messages, lifelines)
 * - pie (with optional title & showData)
 * - stateDiagram / stateDiagram-v2
 * - mindmap (indented tree)
 */

function esc(text: string): string {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function measureTextWidth(text: string, fontSize = 13): number {
  let width = 0;
  for (const ch of text) {
    // CJK characters are roughly 1.0em; Latin/digits ~0.58em
    width += ch.charCodeAt(0) > 0x2e80 ? fontSize * 1.02 : fontSize * 0.6;
  }
  return Math.max(36, Math.ceil(width));
}

const PALETTE = [
  "#4f46e5",
  "#0ea5e9",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#8b5cf6",
  "#ec4899",
  "#14b8a6",
];

// ============================================================================
// 1. Flowchart / Graph / StateDiagram
// ============================================================================

type NodeShape = "rect" | "round" | "stadium" | "diamond" | "circle" | "cylinder" | "start";

interface FlowNode {
  id: string;
  label: string;
  shape: NodeShape;
  width: number;
  height: number;
  rank: number;
  order: number;
  x: number;
  y: number;
}

interface FlowEdge {
  from: string;
  to: string;
  label: string;
  style: "solid" | "dashed" | "thick" | "line";
}

function parseNodeToken(raw: string): { id: string; label?: string; shape?: NodeShape } {
  const token = raw.trim();
  if (token === "[*]") {
    return { id: "__start__", label: "", shape: "start" };
  }
  const patterns: Array<{ re: RegExp; shape: NodeShape }> = [
    { re: /^([A-Za-z0-9_\u4e00-\u9fff-]+)\s*\(\[([^\]]*)\]\)$/, shape: "stadium" },
    { re: /^([A-Za-z0-9_\u4e00-\u9fff-]+)\s*\(\(([^)]*)\)\)$/, shape: "circle" },
    { re: /^([A-Za-z0-9_\u4e00-\u9fff-]+)\s*\[\(([^)]*)\)\]$/, shape: "cylinder" },
    { re: /^([A-Za-z0-9_\u4e00-\u9fff-]+)\s*\{([^}]*)\}$/, shape: "diamond" },
    { re: /^([A-Za-z0-9_\u4e00-\u9fff-]+)\s*\(([^)]*)\)$/, shape: "round" },
    { re: /^([A-Za-z0-9_\u4e00-\u9fff-]+)\s*\[([^\]]*)\]$/, shape: "rect" },
  ];
  for (const { re, shape } of patterns) {
    const m = token.match(re);
    if (m) {
      const cleanLabel = m[2].trim().replace(/^["']|["']$/g, "");
      return { id: m[1], label: cleanLabel || m[1], shape };
    }
  }
  return { id: token.replace(/^["']|["']$/g, "") };
}

function renderFlowOrState(lines: string[], isState: boolean): string | null {
  let direction: "TD" | "BT" | "LR" | "RL" = "TD";
  const header = lines[0].trim();
  const dirMatch = header.match(/^(?:graph|flowchart)\s+(TD|TB|BT|LR|RL)\b/i);
  if (dirMatch) {
    const d = dirMatch[1].toUpperCase();
    direction = d === "TB" ? "TD" : (d as "TD" | "BT" | "LR" | "RL");
  }

  const nodeMap = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];
  let startCount = 0;

  const ensureNode = (raw: string, isTarget = false): string => {
    const parsed = parseNodeToken(raw);
    let id = parsed.id;
    if (id === "__start__") {
      id = isTarget ? "__end__" : `__start_${startCount++}`;
    }
    const existing = nodeMap.get(id);
    if (existing) {
      if (parsed.label && existing.label === existing.id) {
        existing.label = parsed.label;
      }
      if (parsed.shape) existing.shape = parsed.shape;
      return id;
    }
    const label = parsed.label ?? (parsed.shape === "start" ? "" : id);
    const shape: NodeShape = parsed.shape ?? (isState ? "round" : "rect");
    nodeMap.set(id, {
      id,
      label,
      shape,
      width: 0,
      height: 0,
      rank: 0,
      order: 0,
      x: 0,
      y: 0,
    });
    return id;
  };

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (
      !line ||
      line.startsWith("%%") ||
      /^(?:subgraph|end|classDef|class|style|linkStyle|click|direction)\b/i.test(line)
    ) {
      const subDir = line.match(/^direction\s+(TD|TB|BT|LR|RL)\b/i);
      if (subDir) {
        const d = subDir[1].toUpperCase();
        direction = d === "TB" ? "TD" : (d as "TD" | "BT" | "LR" | "RL");
      }
      continue;
    }

    // State transition: A --> B : label
    if (isState) {
      const sm = line.match(/^(.+?)\s*(-->|->)\s*([^:]+?)(?:\s*:\s*(.+))?$/);
      if (sm) {
        const fromId = ensureNode(sm[1], false);
        const toId = ensureNode(sm[3], true);
        edges.push({ from: fromId, to: toId, label: (sm[4] || "").trim(), style: "solid" });
        continue;
      }
    }

    // Flowchart edge patterns:
    // 1) A -->|label| B   2) A -- label --> B   3) A -.-> B   4) A ==> B   5) A --- B
    const edgeRe =
      /^(.+?)\s*(?:(-->|-\.->|==>|---)\s*(?:\|([^|]+)\|)?|--\s+([^-\n]+?)\s+(-->))\s*(.+)$/;
    const m = line.match(edgeRe);
    if (m) {
      const leftRaw = m[1];
      const arrow = m[2] || m[5] || "-->";
      const label = (m[3] || m[4] || "").trim();
      const rightRaw = m[6];

      // Support chained edges like A --> B --> C
      const fromId = ensureNode(leftRaw, false);
      const rightParts = rightRaw.split(/\s*-->\s*/);
      let prevId = fromId;
      for (let k = 0; k < rightParts.length; k += 1) {
        const nextId = ensureNode(rightParts[k], true);
        const style: FlowEdge["style"] =
          arrow === "-.->"
            ? "dashed"
            : arrow === "==>"
              ? "thick"
              : arrow === "---"
                ? "line"
                : "solid";
        edges.push({ from: prevId, to: nextId, label: k === 0 ? label : "", style });
        prevId = nextId;
      }
      continue;
    }

    // Standalone node declaration
    if (/^[A-Za-z0-9_\u4e00-\u9fff-]+\s*[\[\(\{]/.test(line)) {
      ensureNode(line);
    }
  }

  if (nodeMap.size === 0) return null;

  const nodes = [...nodeMap.values()];
  for (const n of nodes) {
    if (n.shape === "start") {
      n.width = 22;
      n.height = 22;
    } else if (n.shape === "circle") {
      const d = Math.max(46, Math.min(110, measureTextWidth(n.label, 12) + 20));
      n.width = d;
      n.height = d;
    } else if (n.shape === "diamond") {
      const w = Math.max(76, measureTextWidth(n.label, 12.5) + 34);
      n.width = w;
      n.height = Math.max(46, Math.min(72, Math.round(w * 0.56)));
    } else {
      n.width = Math.max(68, measureTextWidth(n.label, 13) + 28);
      n.height = 38;
    }
  }

  // Assign ranks via longest-path BFS (cycle-safe)
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
  }
  for (const e of edges) {
    if (e.from === e.to) continue;
    adj.get(e.from)?.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) || 0) + 1);
  }

  const queue: string[] = [];
  for (const n of nodes) {
    if ((inDegree.get(n.id) || 0) === 0) queue.push(n.id);
  }
  if (!queue.length && nodes.length) queue.push(nodes[0].id);

  const visited = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    visited.add(id);
    const curRank = nodeMap.get(id)!.rank;
    for (const nextId of adj.get(id) || []) {
      const target = nodeMap.get(nextId)!;
      if (target.rank <= curRank && target.rank < nodes.length) {
        target.rank = curRank + 1;
      }
      const deg = (inDegree.get(nextId) || 1) - 1;
      inDegree.set(nextId, deg);
      if (deg <= 0 && !visited.has(nextId)) {
        queue.push(nextId);
      }
    }
  }

  // Group by rank
  const layers = new Map<number, FlowNode[]>();
  for (const n of nodes) {
    const list = layers.get(n.rank) || [];
    list.push(n);
    layers.set(n.rank, list);
  }
  const rankKeys = [...layers.keys()].sort((a, b) => a - b);
  if (direction === "BT" || direction === "RL") rankKeys.reverse();

  const horizontal = direction === "LR" || direction === "RL";
  const PAD = 24;
  const RANK_GAP = horizontal ? 64 : 52;
  const NODE_GAP = horizontal ? 24 : 28;

  // Compute coordinates
  let primaryCursor = PAD;
  let maxCross = 0;

  const layerSpans = rankKeys.map((rk) => {
    const list = layers.get(rk)!;
    const primaryMax = Math.max(...list.map((n) => (horizontal ? n.width : n.height)));
    const crossSum =
      list.reduce((sum, n) => sum + (horizontal ? n.height : n.width), 0) +
      Math.max(0, list.length - 1) * NODE_GAP;
    maxCross = Math.max(maxCross, crossSum);
    return { rk, list, primaryMax, crossSum };
  });

  for (const layer of layerSpans) {
    let crossCursor = PAD + (maxCross - layer.crossSum) / 2;
    for (const n of layer.list) {
      if (horizontal) {
        n.x = primaryCursor + (layer.primaryMax - n.width) / 2;
        n.y = crossCursor;
        crossCursor += n.height + NODE_GAP;
      } else {
        n.x = crossCursor;
        n.y = primaryCursor + (layer.primaryMax - n.height) / 2;
        crossCursor += n.width + NODE_GAP;
      }
    }
    primaryCursor += layer.primaryMax + RANK_GAP;
  }

  const totalW = Math.ceil(horizontal ? primaryCursor - RANK_GAP + PAD : maxCross + PAD * 2);
  const totalH = Math.ceil(horizontal ? maxCross + PAD * 2 : primaryCursor - RANK_GAP + PAD);

  const markerId = `np-mmd-arrow-${Math.abs(hashStr(lines.join("\n")))}`;
  const edgeSvgs: string[] = [];

  for (const e of edges) {
    const from = nodeMap.get(e.from);
    const to = nodeMap.get(e.to);
    if (!from || !to) continue;

    let x1 = from.x + from.width / 2;
    let y1 = from.y + from.height / 2;
    let x2 = to.x + to.width / 2;
    let y2 = to.y + to.height / 2;

    if (horizontal) {
      if (x2 >= x1) {
        x1 = from.x + from.width;
        x2 = to.x;
      } else {
        x1 = from.x;
        x2 = to.x + to.width;
      }
    } else {
      if (y2 >= y1) {
        y1 = from.y + from.height;
        y2 = to.y;
      } else {
        y1 = from.y;
        y2 = to.y + to.height;
      }
    }

    const midX = (x1 + x2) / 2;
    const midY = (y1 + y2) / 2;
    const d = horizontal
      ? `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`
      : `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;

    const dash = e.style === "dashed" ? ' stroke-dasharray="5 4"' : "";
    const sw = e.style === "thick" ? "2.4" : "1.5";
    const marker = e.style === "line" ? "" : ` marker-end="url(#${markerId})"`;

    edgeSvgs.push(
      `<path d="${d}" fill="none" stroke="currentColor" stroke-opacity="0.65" stroke-width="${sw}"${dash}${marker}/>`,
    );

    if (e.label) {
      const lw = measureTextWidth(e.label, 11.5) + 10;
      edgeSvgs.push(
        `<rect x="${midX - lw / 2}" y="${midY - 10}" width="${lw}" height="20" rx="4" fill="var(--np-card, #fff)" fill-opacity="0.92"/>` +
          `<text x="${midX}" y="${midY + 4}" text-anchor="middle" font-size="11.5" fill="currentColor" opacity="0.85">${esc(e.label)}</text>`,
      );
    }
  }

  const nodeSvgs: string[] = [];
  for (const n of nodes) {
    const cx = n.x + n.width / 2;
    const cy = n.y + n.height / 2;
    const fill = "rgba(79, 70, 229, 0.08)";
    const stroke = "#4f46e5";

    if (n.shape === "start") {
      nodeSvgs.push(
        `<circle cx="${cx}" cy="${cy}" r="8" fill="${stroke}"/>`,
      );
    } else if (n.shape === "diamond") {
      const pts = `${cx},${n.y} ${n.x + n.width},${cy} ${cx},${n.y + n.height} ${n.x},${cy}`;
      nodeSvgs.push(
        `<polygon points="${pts}" fill="rgba(245, 158, 11, 0.1)" stroke="#d97706" stroke-width="1.5"/>` +
          `<text x="${cx}" y="${cy + 4.5}" text-anchor="middle" font-size="12.5" fill="currentColor">${esc(n.label)}</text>`,
      );
    } else if (n.shape === "circle") {
      nodeSvgs.push(
        `<circle cx="${cx}" cy="${cy}" r="${n.width / 2}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>` +
          `<text x="${cx}" y="${cy + 4.5}" text-anchor="middle" font-size="12.5" fill="currentColor">${esc(n.label)}</text>`,
      );
    } else {
      const rx = n.shape === "stadium" ? n.height / 2 : n.shape === "round" ? 9 : 4;
      nodeSvgs.push(
        `<rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>` +
          `<text x="${cx}" y="${cy + 4.5}" text-anchor="middle" font-size="13" fill="currentColor">${esc(n.label)}</text>`,
      );
    }
  }

  return `<svg class="np-mermaid-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}">
  <defs>
    <marker id="${markerId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
      <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="currentColor" opacity="0.72"/>
    </marker>
  </defs>
  ${edgeSvgs.join("\n  ")}
  ${nodeSvgs.join("\n  ")}
</svg>`;
}

// ============================================================================
// 2. Sequence Diagram
// ============================================================================

function renderSequenceDiagram(lines: string[]): string | null {
  const participants: Array<{ id: string; label: string }> = [];
  const pIndex = new Map<string, number>();
  const ensureP = (id: string, alias?: string) => {
    const clean = id.trim();
    if (!pIndex.has(clean)) {
      pIndex.set(clean, participants.length);
      participants.push({ id: clean, label: (alias || clean).trim() });
    } else if (alias) {
      participants[pIndex.get(clean)!].label = alias.trim();
    }
    return pIndex.get(clean)!;
  };

  const messages: Array<{ from: number; to: number; text: string; dashed: boolean }> = [];

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith("%%")) continue;
    const pMatch = line.match(/^(?:participant|actor)\s+([^\s]+)(?:\s+as\s+(.+))?$/i);
    if (pMatch) {
      ensureP(pMatch[1], pMatch[2]);
      continue;
    }
    const mMatch = line.match(/^([^:-]+?)\s*(-->>|->>|-->|->)\s*([^:]+?)\s*:\s*(.*)$/);
    if (mMatch) {
      const from = ensureP(mMatch[1]);
      const to = ensureP(mMatch[3]);
      messages.push({
        from,
        to,
        text: mMatch[4].trim(),
        dashed: mMatch[2].startsWith("--"),
      });
    }
  }

  if (!participants.length) return null;

  const colW = 148;
  const padX = 24;
  const topY = 20;
  const boxH = 34;
  const stepY = 44;
  const totalW = Math.max(260, padX * 2 + participants.length * colW);
  const lifelineStart = topY + boxH;
  const lifelineEnd = lifelineStart + Math.max(1, messages.length) * stepY + 24;
  const totalH = lifelineEnd + 24;
  const markerId = `np-seq-arrow-${Math.abs(hashStr(lines.join("\n")))}`;

  const parts: string[] = [];
  participants.forEach((p, idx) => {
    const cx = padX + idx * colW + colW / 2;
    const bw = Math.min(colW - 16, Math.max(76, measureTextWidth(p.label, 12.5) + 22));
    parts.push(
      `<line x1="${cx}" y1="${lifelineStart}" x2="${cx}" y2="${lifelineEnd}" stroke="currentColor" stroke-opacity="0.28" stroke-dasharray="4 4"/>` +
        `<rect x="${cx - bw / 2}" y="${topY}" width="${bw}" height="${boxH}" rx="6" fill="rgba(79,70,229,0.09)" stroke="#4f46e5" stroke-width="1.4"/>` +
        `<text x="${cx}" y="${topY + 21}" text-anchor="middle" font-size="12.5" font-weight="600" fill="currentColor">${esc(p.label)}</text>`,
    );
  });

  messages.forEach((msg, idx) => {
    const y = lifelineStart + 28 + idx * stepY;
    const x1 = padX + msg.from * colW + colW / 2;
    const x2 = padX + msg.to * colW + colW / 2;
    const dash = msg.dashed ? ' stroke-dasharray="5 3"' : "";
    if (msg.from === msg.to) {
      parts.push(
        `<path d="M ${x1} ${y} H ${x1 + 36} V ${y + 18} H ${x1}" fill="none" stroke="currentColor" stroke-opacity="0.78" stroke-width="1.5"${dash} marker-end="url(#${markerId})"/>` +
          `<text x="${x1 + 42}" y="${y + 12}" font-size="12" fill="currentColor">${esc(msg.text)}</text>`,
      );
    } else {
      parts.push(
        `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="currentColor" stroke-opacity="0.78" stroke-width="1.5"${dash} marker-end="url(#${markerId})"/>` +
          `<text x="${(x1 + x2) / 2}" y="${y - 6}" text-anchor="middle" font-size="12" fill="currentColor">${esc(msg.text)}</text>`,
      );
    }
  });

  return `<svg class="np-mermaid-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}">
  <defs>
    <marker id="${markerId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
      <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="currentColor" opacity="0.8"/>
    </marker>
  </defs>
  ${parts.join("\n  ")}
</svg>`;
}

// ============================================================================
// 3. Pie Chart
// ============================================================================

function renderPieChart(lines: string[]): string | null {
  let title = "";
  const slices: Array<{ label: string; value: number }> = [];

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith("%%")) continue;
    const tMatch = line.match(/^title\s+(.+)$/i);
    if (tMatch) {
      title = tMatch[1].trim();
      continue;
    }
    const sMatch = line.match(/^"([^"]+)"\s*:\s*([0-9]+(?:\.[0-9]+)?)$/);
    if (sMatch) {
      const val = Number(sMatch[2]);
      if (val > 0) slices.push({ label: sMatch[1], value: val });
    }
  }
  if (!slices.length) return null;

  const total = slices.reduce((s, item) => s + item.value, 0);
  const r = 74;
  const cx = 104;
  const cy = title ? 116 : 96;
  const legendX = 204;
  const totalW = 410;
  const totalH = Math.max(cy + r + 24, (title ? 46 : 24) + slices.length * 24 + 16);

  const svgParts: string[] = [];
  if (title) {
    svgParts.push(
      `<text x="${totalW / 2}" y="24" text-anchor="middle" font-size="14" font-weight="650" fill="currentColor">${esc(title)}</text>`,
    );
  }

  let angle = -Math.PI / 2;
  slices.forEach((slice, idx) => {
    const frac = slice.value / total;
    const color = PALETTE[idx % PALETTE.length];
    const sweep = frac * Math.PI * 2;
    const x1 = cx + Math.cos(angle) * r;
    const y1 = cy + Math.sin(angle) * r;
    const x2 = cx + Math.cos(angle + sweep) * r;
    const y2 = cy + Math.sin(angle + sweep) * r;
    const largeArc = sweep > Math.PI ? 1 : 0;

    if (slices.length === 1) {
      svgParts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}"/>`);
    } else {
      svgParts.push(
        `<path d="M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z" fill="${color}" stroke="var(--np-card, #fff)" stroke-width="1.5"/>`,
      );
    }

    const ly = (title ? 52 : 30) + idx * 24;
    const pct = `${Math.round(frac * 1000) / 10}%`;
    svgParts.push(
      `<rect x="${legendX}" y="${ly - 10}" width="12" height="12" rx="3" fill="${color}"/>` +
        `<text x="${legendX + 18}" y="${ly}" font-size="12" fill="currentColor">${esc(slice.label)} (${pct})</text>`,
    );
    angle += sweep;
  });

  return `<svg class="np-mermaid-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}">
  ${svgParts.join("\n  ")}
</svg>`;
}

// ============================================================================
// 4. Mindmap (Indented Tree)
// ============================================================================

interface MindNode {
  label: string;
  depth: number;
  children: MindNode[];
  x: number;
  y: number;
  w: number;
  h: number;
}

function renderMindmap(lines: string[]): string | null {
  const entries: Array<{ indent: number; label: string }> = [];
  for (let i = 1; i < lines.length; i += 1) {
    const raw = lines[i];
    if (!raw.trim() || raw.trim().startsWith("%%")) continue;
    const indent = raw.search(/\S/);
    const clean = raw
      .trim()
      .replace(/^(?:root)?\(\((.+)\)\)$/, "$1")
      .replace(/^\((.+)\)$/, "$1")
      .replace(/^\[(.+)\]$/, "$1");
    entries.push({ indent, label: clean });
  }
  if (!entries.length) return null;

  const root: MindNode = {
    label: entries[0].label,
    depth: 0,
    children: [],
    x: 0,
    y: 0,
    w: measureTextWidth(entries[0].label, 13) + 28,
    h: 34,
  };
  const stack: Array<{ indent: number; node: MindNode }> = [{ indent: entries[0].indent, node: root }];

  for (let i = 1; i < entries.length; i += 1) {
    const e = entries[i];
    while (stack.length > 1 && stack[stack.length - 1].indent >= e.indent) {
      stack.pop();
    }
    const parent = stack[stack.length - 1].node;
    const node: MindNode = {
      label: e.label,
      depth: parent.depth + 1,
      children: [],
      x: 0,
      y: 0,
      w: measureTextWidth(e.label, 12.5) + 24,
      h: 30,
    };
    parent.children.push(node);
    stack.push({ indent: e.indent, node });
  }

  let leafCursorY = 20;
  const colGap = 44;
  const rowGap = 14;
  let maxX = 0;

  const layout = (node: MindNode, x: number): number => {
    node.x = x;
    maxX = Math.max(maxX, x + node.w);
    if (!node.children.length) {
      node.y = leafCursorY;
      leafCursorY += node.h + rowGap;
      return node.y + node.h / 2;
    }
    const ys = node.children.map((c) => layout(c, x + node.w + colGap));
    const midY = (ys[0] + ys[ys.length - 1]) / 2;
    node.y = midY - node.h / 2;
    return midY;
  };

  layout(root, 20);
  const totalW = Math.ceil(maxX + 24);
  const totalH = Math.ceil(leafCursorY + 14);
  const parts: string[] = [];

  const draw = (node: MindNode, branchColor: string) => {
    node.children.forEach((child, idx) => {
      const color = node.depth === 0 ? PALETTE[idx % PALETTE.length] : branchColor;
      const x1 = node.x + node.w;
      const y1 = node.y + node.h / 2;
      const x2 = child.x;
      const y2 = child.y + child.h / 2;
      const mx = (x1 + x2) / 2;
      parts.push(
        `<path d="M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}" fill="none" stroke="${color}" stroke-width="1.6" stroke-opacity="0.75"/>`,
      );
      draw(child, color);
    });
    const stroke = node.depth === 0 ? "#4f46e5" : branchColor;
    parts.push(
      `<rect x="${node.x}" y="${node.y}" width="${node.w}" height="${node.h}" rx="${node.depth === 0 ? 17 : 7}" fill="${stroke}" fill-opacity="${node.depth === 0 ? "0.14" : "0.08"}" stroke="${stroke}" stroke-width="1.5"/>` +
        `<text x="${node.x + node.w / 2}" y="${node.y + node.h / 2 + 4.5}" text-anchor="middle" font-size="${node.depth === 0 ? 13 : 12.5}" font-weight="${node.depth === 0 ? "650" : "450"}" fill="currentColor">${esc(node.label)}</text>`,
    );
  };
  draw(root, "#4f46e5");

  return `<svg class="np-mermaid-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}">
  ${parts.join("\n  ")}
</svg>`;
}

function hashStr(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  return h;
}

/**
 * Renders Mermaid diagram syntax to a self-contained SVG string.
 * Returns null if the diagram syntax is unsupported or empty.
 */
export function renderMermaidToSvg(source: string): string | null {
  const lines = String(source ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((l, idx, arr) => !(idx === 0 && !l.trim()) && !(idx === arr.length - 1 && !l.trim()));

  while (lines.length && (!lines[0].trim() || lines[0].trim().startsWith("%%"))) {
    lines.shift();
  }
  if (!lines.length) return null;

  const first = lines[0].trim();
  if (/^(?:graph|flowchart)\b/i.test(first)) {
    return renderFlowOrState(lines, false);
  }
  if (/^stateDiagram(?:-v2)?\b/i.test(first)) {
    return renderFlowOrState(lines, true);
  }
  if (/^sequenceDiagram\b/i.test(first)) {
    return renderSequenceDiagram(lines);
  }
  if (/^pie\b/i.test(first)) {
    return renderPieChart(lines);
  }
  if (/^mindmap\b/i.test(first)) {
    return renderMindmap(lines);
  }
  return null;
}
