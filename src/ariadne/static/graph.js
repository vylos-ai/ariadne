// Raw property-graph view (task 0027).
//
// CLAUDE.md: the graph is the source of truth and every diagram is a
// projection. `to_mermaid` is one such projection -- a process flow -- and it
// deliberately drops Policy/Evidence nodes, depends_on/escalates_to edges and
// renders Role as a container. This view draws what /api/graph actually
// returns: every node, every edge, labelled and directional, so extraction
// quality can be inspected rather than guessed at.
//
// Hand-rolled SVG + Fruchterman-Reingold layout: no dependency, no CDN, no
// build step. Layout is seeded from node ids, never from a random source, so
// the same graph always produces the same picture -- two extraction runs are
// only comparable by eye if the picture is stable.

(() => {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";

  const NODE_HEIGHT = 34;
  const MIN_NODE_WIDTH = 76;
  const MAX_NODE_WIDTH = 190;
  const MAX_LABEL_CHARS = 26;
  const ITERATIONS = 400;

  // Deterministic 32-bit string hash (FNV-1a) -- seeds initial positions from
  // the node id, so layout depends only on the graph's content.
  function hashString(value) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < value.length; i += 1) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
  }

  function seededUnit(seed) {
    // mulberry32, one draw -- enough jitter to break symmetry reproducibly.
    let t = (seed + 0x6d2b79f5) >>> 0;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function truncate(text) {
    const value = String(text ?? "");
    return value.length > MAX_LABEL_CHARS
      ? `${value.slice(0, MAX_LABEL_CHARS - 1)}…`
      : value;
  }

  function nodeWidth(label) {
    const estimate = 20 + truncate(label).length * 7.2;
    return Math.max(MIN_NODE_WIDTH, Math.min(MAX_NODE_WIDTH, estimate));
  }

  function svgEl(name, attrs) {
    const el = document.createElementNS(SVG_NS, name);
    for (const [key, value] of Object.entries(attrs || {})) {
      el.setAttribute(key, String(value));
    }
    return el;
  }

  // Shapes mirror the conventions in ariadne/export.py::_node_shape where it
  // has one (ProcessStep rect, Decision diamond, Exception stadium, System
  // double-walled box, DataObject parallelogram); Role/Policy/Evidence have no
  // mermaid shape because that projection never draws them as nodes.
  function shapeFor(type, w, h) {
    const hw = w / 2;
    const hh = h / 2;
    switch (type) {
      case "Decision":
        return [svgEl("polygon", { points: `0,${-hh} ${hw},0 0,${hh} ${-hw},0` })];
      case "Exception":
        return [
          svgEl("rect", { x: -hw, y: -hh, width: w, height: h, rx: hh, ry: hh }),
        ];
      case "System":
        return [
          svgEl("rect", { x: -hw, y: -hh, width: w, height: h, rx: 3, ry: 3 }),
          svgEl("rect", {
            x: -hw + 4,
            y: -hh + 4,
            width: w - 8,
            height: h - 8,
            rx: 2,
            ry: 2,
            class: "rg-inner",
          }),
        ];
      case "DataObject":
        return [
          svgEl("polygon", {
            points: `${-hw + 9},${-hh} ${hw},${-hh} ${hw - 9},${hh} ${-hw},${hh}`,
          }),
        ];
      case "Role":
        return [svgEl("rect", { x: -hw, y: -hh, width: w, height: h, rx: 14, ry: 14 })];
      // A Process is the container its steps hang off, so it gets the
      // double-walled "this holds other things" treatment, squared off to
      // stay distinct from System's rounded double box.
      case "Process":
        return [
          svgEl("rect", { x: -hw, y: -hh, width: w, height: h }),
          svgEl("rect", {
            x: -hw + 4,
            y: -hh + 4,
            width: w - 8,
            height: h - 8,
            class: "rg-inner",
          }),
        ];
      case "Policy":
        return [
          svgEl("polygon", {
            points: `${-hw + 10},${-hh} ${hw - 10},${-hh} ${hw},0 ${hw - 10},${hh} ${-hw + 10},${hh} ${-hw},0`,
          }),
        ];
      case "Evidence":
        return [
          svgEl("polygon", {
            points: `${-hw},${-hh} ${hw - 10},${-hh} ${hw},${-hh + 10} ${hw},${hh} ${-hw},${hh}`,
          }),
        ];
      default:
        return [svgEl("rect", { x: -hw, y: -hh, width: w, height: h, rx: 3, ry: 3 })];
    }
  }

  function isUnverified(node) {
    return (
      node.type !== "Evidence" && (!node.evidence_ids || node.evidence_ids.length === 0)
    );
  }

  function create(options) {
    const container = options.container;
    const legendEl = options.legend;
    const onSelect = options.onSelect || (() => {});

    const state = {
      nodes: [],
      edges: [],
      hiddenNodeTypes: new Set(["Evidence"]),
      hiddenEdgeTypes: new Set(),
      // Positions survive re-layouts (a type toggle) so a node the user
      // dragged somewhere meaningful stays put.
      pinned: new Map(),
      layout: new Map(),
      selectedId: null,
      transform: { x: 0, y: 0, k: 1 },
      rendered: false,
      svg: null,
      root: null,
      nodeEls: new Map(),
      edgeEls: [],
    };

    // --- visibility ------------------------------------------------------

    function visibleNodes() {
      return state.nodes.filter((n) => !state.hiddenNodeTypes.has(n.type));
    }

    function visibleEdges(nodeIds) {
      return state.edges.filter(
        (e) =>
          !state.hiddenEdgeTypes.has(e.type) &&
          nodeIds.has(e.source) &&
          nodeIds.has(e.target),
      );
    }

    // --- layout ----------------------------------------------------------

    function layout(nodes, edges) {
      const n = nodes.length;
      const positions = new Map();
      if (n === 0) return positions;

      const width = Math.max(600, container.clientWidth || 900);
      const height = Math.max(420, container.clientHeight || 600);
      const k = Math.sqrt((width * height) / n);

      // Seeded ring placement: deterministic, and spread enough that the
      // first repulsion pass has something to work with.
      const points = nodes.map((node, index) => {
        const seed = hashString(node.id);
        const angle = 2 * Math.PI * (index / n) + seededUnit(seed) * 0.9;
        const radius = (0.25 + 0.7 * seededUnit(seed ^ 0x9e3779b9)) * Math.min(width, height) * 0.45;
        return {
          id: node.id,
          x: width / 2 + Math.cos(angle) * radius,
          y: height / 2 + Math.sin(angle) * radius,
          dx: 0,
          dy: 0,
        };
      });
      const byId = new Map(points.map((p) => [p.id, p]));

      let temperature = Math.min(width, height) / 8;
      const cooling = temperature / (ITERATIONS + 1);

      for (let step = 0; step < ITERATIONS; step += 1) {
        for (const p of points) {
          p.dx = 0;
          p.dy = 0;
        }

        for (let i = 0; i < points.length; i += 1) {
          for (let j = i + 1; j < points.length; j += 1) {
            const a = points[i];
            const b = points[j];
            let dx = a.x - b.x;
            let dy = a.y - b.y;
            let dist = Math.hypot(dx, dy);
            if (dist < 0.01) {
              // Exactly-coincident nodes: nudge deterministically, not randomly.
              dx = ((hashString(a.id) % 100) - 50) / 100 || 0.5;
              dy = ((hashString(b.id) % 100) - 50) / 100 || 0.5;
              dist = Math.hypot(dx, dy);
            }
            const force = (k * k) / dist;
            const ux = (dx / dist) * force;
            const uy = (dy / dist) * force;
            a.dx += ux;
            a.dy += uy;
            b.dx -= ux;
            b.dy -= uy;
          }
        }

        for (const edge of edges) {
          const a = byId.get(edge.source);
          const b = byId.get(edge.target);
          if (!a || !b || a === b) continue;
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const dist = Math.max(0.01, Math.hypot(dx, dy));
          const force = (dist * dist) / k;
          const ux = (dx / dist) * force;
          const uy = (dy / dist) * force;
          a.dx -= ux;
          a.dy -= uy;
          b.dx += ux;
          b.dy += uy;
        }

        for (const p of points) {
          // Weak pull to the centre keeps disconnected components on screen.
          p.dx += (width / 2 - p.x) * 0.012;
          p.dy += (height / 2 - p.y) * 0.012;

          const disp = Math.max(0.01, Math.hypot(p.dx, p.dy));
          const limit = Math.min(disp, temperature);
          p.x += (p.dx / disp) * limit;
          p.y += (p.dy / disp) * limit;
        }
        temperature -= cooling;
      }

      for (const p of points) {
        positions.set(p.id, state.pinned.get(p.id) || { x: p.x, y: p.y });
      }
      return positions;
    }

    // --- rendering -------------------------------------------------------

    function edgeGeometry(edge, index, parallelCount) {
      const a = state.layout.get(edge.source);
      const b = state.layout.get(edge.target);
      if (!a || !b) return null;

      if (edge.source === edge.target) {
        const loop = 36;
        return {
          d: `M ${a.x - 12} ${a.y - 18} C ${a.x - loop} ${a.y - loop * 2}, ${a.x + loop} ${a.y - loop * 2}, ${a.x + 12} ${a.y - 18}`,
          lx: a.x,
          ly: a.y - loop * 1.4,
        };
      }

      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.max(1, Math.hypot(dx, dy));
      const ux = dx / dist;
      const uy = dy / dist;

      // Stop short of the target so the arrowhead sits outside the shape.
      const pad = 26;
      const sx = a.x + ux * pad;
      const sy = a.y + uy * pad;
      const tx = b.x - ux * pad;
      const ty = b.y - uy * pad;

      // Parallel edges (same pair, different type) fan out deterministically.
      const offset = parallelCount > 1 ? (index - (parallelCount - 1) / 2) * 26 : 0;
      const mx = (sx + tx) / 2 - uy * offset;
      const my = (sy + ty) / 2 + ux * offset;

      return { d: `M ${sx} ${sy} Q ${mx} ${my} ${tx} ${ty}`, lx: mx, ly: my };
    }

    function applyTransform() {
      const { x, y, k } = state.transform;
      state.root.setAttribute("transform", `translate(${x} ${y}) scale(${k})`);
    }

    function updateEdgePositions() {
      for (const entry of state.edgeEls) {
        const geo = edgeGeometry(entry.edge, entry.index, entry.parallelCount);
        if (!geo) continue;
        entry.path.setAttribute("d", geo.d);
        entry.label.setAttribute("x", geo.lx);
        entry.label.setAttribute("y", geo.ly);
      }
    }

    function updateNodePosition(nodeId) {
      const el = state.nodeEls.get(nodeId);
      const pos = state.layout.get(nodeId);
      if (el && pos) el.setAttribute("transform", `translate(${pos.x} ${pos.y})`);
    }

    function applySelection() {
      const incident = new Set();
      for (const entry of state.edgeEls) {
        const on =
          state.selectedId !== null &&
          (entry.edge.source === state.selectedId || entry.edge.target === state.selectedId);
        entry.group.classList.toggle("rg-incident", on);
        if (on) {
          incident.add(entry.edge.source);
          incident.add(entry.edge.target);
        }
      }
      for (const [nodeId, el] of state.nodeEls) {
        el.classList.toggle("rg-selected", nodeId === state.selectedId);
        el.classList.toggle(
          "rg-neighbor",
          nodeId !== state.selectedId && incident.has(nodeId),
        );
      }
      if (state.svg) {
        state.svg.classList.toggle("rg-has-selection", state.selectedId !== null);
      }
    }

    function fitToContainer() {
      const positions = Array.from(state.layout.values());
      if (positions.length === 0) {
        state.transform = { x: 0, y: 0, k: 1 };
        applyTransform();
        return;
      }
      const pad = 60;
      const xs = positions.map((p) => p.x);
      const ys = positions.map((p) => p.y);
      const minX = Math.min(...xs) - pad;
      const maxX = Math.max(...xs) + pad;
      const minY = Math.min(...ys) - pad;
      const maxY = Math.max(...ys) + pad;
      const cw = container.clientWidth || 900;
      const ch = container.clientHeight || 600;
      const k = Math.min(1.2, cw / (maxX - minX), ch / (maxY - minY));
      state.transform = {
        k,
        x: (cw - (maxX - minX) * k) / 2 - minX * k,
        y: (ch - (maxY - minY) * k) / 2 - minY * k,
      };
      applyTransform();
    }

    function draw() {
      const nodes = visibleNodes();
      const nodeIds = new Set(nodes.map((n) => n.id));
      const edges = visibleEdges(nodeIds);

      state.layout = layout(nodes, edges);
      state.nodeEls = new Map();
      state.edgeEls = [];

      container.innerHTML = "";
      if (nodes.length === 0) {
        const empty = document.createElement("p");
        empty.className = "empty-state";
        empty.textContent = "No nodes visible — enable a type below.";
        container.appendChild(empty);
        state.svg = null;
        return;
      }

      const svg = svgEl("svg", { class: "rg-svg", "aria-label": "Raw process graph" });
      const defs = svgEl("defs", {});
      for (const [id, cls] of [
        ["rg-arrow", "rg-arrow"],
        ["rg-arrow-on", "rg-arrow rg-arrow-on"],
      ]) {
        const marker = svgEl("marker", {
          id,
          viewBox: "0 0 10 10",
          refX: 9,
          refY: 5,
          markerWidth: 7,
          markerHeight: 7,
          orient: "auto-start-reverse",
        });
        marker.appendChild(svgEl("path", { d: "M 0 0 L 10 5 L 0 10 z", class: cls }));
        defs.appendChild(marker);
      }
      svg.appendChild(defs);

      const root = svgEl("g", {});
      svg.appendChild(root);
      const edgeLayer = svgEl("g", { class: "rg-edges" });
      const nodeLayer = svgEl("g", { class: "rg-nodes" });
      root.appendChild(edgeLayer);
      root.appendChild(nodeLayer);
      state.svg = svg;
      state.root = root;

      // Group parallel edges so they can fan out instead of overlapping.
      const buckets = new Map();
      for (const edge of edges) {
        const key = [edge.source, edge.target].sort().join(" ");
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(edge);
      }

      for (const bucket of buckets.values()) {
        bucket.forEach((edge, index) => {
          const group = svgEl("g", { class: `rg-edge rg-edge-${edge.type}` });
          const path = svgEl("path", {
            class: "rg-edge-path",
            "marker-end": "url(#rg-arrow)",
            fill: "none",
          });
          const label = svgEl("text", { class: "rg-edge-label", "text-anchor": "middle" });
          label.textContent = edge.type;
          group.appendChild(path);
          group.appendChild(label);
          edgeLayer.appendChild(group);
          state.edgeEls.push({
            edge,
            group,
            path,
            label,
            index,
            parallelCount: bucket.length,
          });
        });
      }
      updateEdgePositions();

      for (const node of nodes) {
        const classes = ["rg-node", `rg-type-${node.type}`];
        if (node.type === "Exception") classes.push("rg-exception");
        if (isUnverified(node)) classes.push("rg-unverified");

        const group = svgEl("g", {
          class: classes.join(" "),
          tabindex: "0",
          role: "button",
        });
        const width = nodeWidth(node.label);
        for (const shape of shapeFor(node.type, width, NODE_HEIGHT)) {
          group.appendChild(shape);
        }
        const text = svgEl("text", {
          class: "rg-node-label",
          "text-anchor": "middle",
          dy: "0.35em",
        });
        text.textContent = truncate(node.label);
        group.appendChild(text);

        const title = svgEl("title", {});
        title.textContent = `${node.label} (${node.type})`;
        group.appendChild(title);

        nodeLayer.appendChild(group);
        state.nodeEls.set(node.id, group);
        updateNodePosition(node.id);
        bindNodeDrag(node, group);
      }

      container.appendChild(svg);
      bindPanZoom(svg);
      fitToContainer();
      applySelection();
    }

    // --- interaction -----------------------------------------------------

    function toGraphCoords(event) {
      const rect = container.getBoundingClientRect();
      const { x, y, k } = state.transform;
      return {
        x: (event.clientX - rect.left - x) / k,
        y: (event.clientY - rect.top - y) / k,
      };
    }

    function bindNodeDrag(node, group) {
      let dragging = null;

      group.addEventListener("pointerdown", (event) => {
        event.stopPropagation();
        const start = toGraphCoords(event);
        const pos = state.layout.get(node.id);
        dragging = { dx: start.x - pos.x, dy: start.y - pos.y, moved: 0 };
        group.setPointerCapture(event.pointerId);
      });

      group.addEventListener("pointermove", (event) => {
        if (!dragging) return;
        const point = toGraphCoords(event);
        const next = { x: point.x - dragging.dx, y: point.y - dragging.dy };
        const previous = state.layout.get(node.id);
        dragging.moved += Math.hypot(next.x - previous.x, next.y - previous.y);
        state.layout.set(node.id, next);
        state.pinned.set(node.id, next);
        updateNodePosition(node.id);
        updateEdgePositions();
      });

      const end = (event) => {
        if (!dragging) return;
        const wasClick = dragging.moved < 3;
        dragging = null;
        if (group.hasPointerCapture(event.pointerId)) {
          group.releasePointerCapture(event.pointerId);
        }
        if (wasClick) onSelect(node.id);
      };
      group.addEventListener("pointerup", end);
      group.addEventListener("pointercancel", end);

      group.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect(node.id);
        }
      });
    }

    function bindPanZoom(svg) {
      let panning = null;

      svg.addEventListener("pointerdown", (event) => {
        panning = {
          x: event.clientX - state.transform.x,
          y: event.clientY - state.transform.y,
        };
        svg.setPointerCapture(event.pointerId);
        svg.classList.add("rg-panning");
      });
      svg.addEventListener("pointermove", (event) => {
        if (!panning) return;
        state.transform.x = event.clientX - panning.x;
        state.transform.y = event.clientY - panning.y;
        applyTransform();
      });
      const stop = (event) => {
        panning = null;
        if (svg.hasPointerCapture(event.pointerId)) {
          svg.releasePointerCapture(event.pointerId);
        }
        svg.classList.remove("rg-panning");
      };
      svg.addEventListener("pointerup", stop);
      svg.addEventListener("pointercancel", stop);

      // Zoom stays inside this container -- the page itself never scrolls
      // sideways (task 0027 acceptance criteria).
      svg.addEventListener(
        "wheel",
        (event) => {
          event.preventDefault();
          const rect = container.getBoundingClientRect();
          const px = event.clientX - rect.left;
          const py = event.clientY - rect.top;
          const factor = Math.exp(-event.deltaY * 0.002);
          const k = Math.max(0.15, Math.min(4, state.transform.k * factor));
          const ratio = k / state.transform.k;
          state.transform.x = px - (px - state.transform.x) * ratio;
          state.transform.y = py - (py - state.transform.y) * ratio;
          state.transform.k = k;
          applyTransform();
        },
        { passive: false },
      );
    }

    // --- legend / type toggles -------------------------------------------

    function countBy(items, key) {
      const counts = new Map();
      for (const item of items) {
        counts.set(item[key], (counts.get(item[key]) || 0) + 1);
      }
      return counts;
    }

    function renderLegend() {
      if (!legendEl) return;
      legendEl.innerHTML = "";

      const sections = [
        {
          title: "Node types",
          counts: countBy(state.nodes, "type"),
          hidden: state.hiddenNodeTypes,
          className: (type) => `rg-swatch rg-type-${type}`,
        },
        {
          title: "Edge types",
          counts: countBy(state.edges, "type"),
          hidden: state.hiddenEdgeTypes,
          className: () => "rg-swatch rg-swatch-edge",
        },
      ];

      for (const section of sections) {
        const wrapper = document.createElement("div");
        wrapper.className = "rg-legend-section";

        const heading = document.createElement("h3");
        heading.textContent = section.title;
        wrapper.appendChild(heading);

        for (const type of Array.from(section.counts.keys()).sort()) {
          const label = document.createElement("label");
          label.className = "rg-toggle";

          const box = document.createElement("input");
          box.type = "checkbox";
          box.checked = !section.hidden.has(type);
          box.addEventListener("change", () => {
            if (box.checked) section.hidden.delete(type);
            else section.hidden.add(type);
            draw();
          });
          label.appendChild(box);

          const swatch = document.createElement("span");
          swatch.className = section.className(type);
          label.appendChild(swatch);

          const text = document.createElement("span");
          text.className = "rg-toggle-label";
          text.textContent = `${type} (${section.counts.get(type)})`;
          label.appendChild(text);

          wrapper.appendChild(label);
        }
        legendEl.appendChild(wrapper);
      }
    }

    // --- public API -------------------------------------------------------

    return {
      setGraph(graph) {
        state.nodes = graph.nodes || [];
        state.edges = graph.edges || [];
        state.pinned = new Map();
        renderLegend();
        state.rendered = false;
      },
      show() {
        if (!state.rendered) {
          draw();
          state.rendered = true;
        }
      },
      setSelected(nodeId) {
        state.selectedId = nodeId;
        applySelection();
      },
      fit() {
        fitToContainer();
      },
    };
  }

  window.AriadneRawGraph = { create };
})();
