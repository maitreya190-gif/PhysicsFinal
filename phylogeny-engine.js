/* ============================================================
   GENESIS ECOSYSTEM ENGINE — Phylogeny Engine
   Evolutionary tree layout and interactive rendering
   Depends on: genesis-core.js, ecosystem-sim.js
   ============================================================ */
'use strict';

const PhyloEngine = (() => {
  let canvas, ctx;
  let W = 0, H = 0;
  let offsetX = 0, offsetY = 0;
  let scale   = 1.0;
  let dragging = false, dragStartX = 0, dragStartY = 0;
  let hoveredId = -1;
  let clickCb   = null;

  /* ── layout cache ── */
  const layout = new Map(); // id → {x, y}

  function init(canvasEl, onNodeClick) {
    canvas  = canvasEl;
    ctx     = canvasEl.getContext('2d');
    clickCb = onNodeClick ?? null;

    canvas.addEventListener('mousedown',  _onDown);
    canvas.addEventListener('mousemove',  _onMove);
    canvas.addEventListener('mouseup',    () => { dragging = false; });
    canvas.addEventListener('mouseleave', () => { dragging = false; hoveredId = -1; });
    canvas.addEventListener('click',      _onClick);
    canvas.addEventListener('wheel',      _onWheel, { passive: true });
  }

  /* ─────────────────── LAYOUT COMPUTATION ─────────────────────────────────── */
  /* Tidy-tree layout: leaves get even Y spacing across the canvas;
     internal nodes are positioned at the centroid of their children's Y.
     X grows linearly with generation and shrinks to fit the canvas. */
  function _computeLayout() {
    const phylo = EcoSim.getPhylo();
    if (!phylo.nodes.size) return;

    const maxGen = phylo.maxGen || 0;
    const xPad   = 50;
    const yPad   = 0.06;

    /* X step shrinks to fit all generations into the canvas (no min — auto-fit) */
    const availW = W - 2 * xPad;
    const xStep  = availW / Math.max(1, maxGen + 1);

    /* parentId → [child node, ...] */
    const childrenMap = new Map();
    for (const node of phylo.nodes.values()) {
      if (node.parentId == null) continue;
      if (!childrenMap.has(node.parentId)) childrenMap.set(node.parentId, []);
      childrenMap.get(node.parentId).push(node);
    }
    /* sort siblings deterministically by id so layout is stable across frames */
    for (const arr of childrenMap.values()) arr.sort((a, b) => a.id - b.id);

    /* founders (gen 0) — roots of each lineage tree */
    const founders = [];
    for (const node of phylo.nodes.values()) {
      if (node.parentId == null) founders.push(node);
    }
    founders.sort((a, b) => a.id - b.id);

    /* Count leaves under each subtree to allocate Y space proportionally */
    function leafCount(node) {
      const kids = childrenMap.get(node.id) || [];
      if (kids.length === 0) return 1;
      return kids.reduce((s, c) => s + leafCount(c), 0);
    }

    const totalLeaves = founders.reduce((s, f) => s + leafCount(f), 0) || 1;
    const yStep = (1 - 2 * yPad) / totalLeaves;
    let leafCursor = yPad;

    layout.clear();

    function placeSubtree(node) {
      const kids = childrenMap.get(node.id) || [];
      let yFrac;
      if (kids.length === 0) {
        /* leaf — assigned next available slot */
        yFrac = leafCursor + yStep * 0.5;
        leafCursor += yStep;
      } else {
        /* internal node — centroid of children's Y positions */
        const childYs = kids.map(c => placeSubtree(c));
        yFrac = (Math.min(...childYs) + Math.max(...childYs)) / 2;
      }
      layout.set(node.id, { x: xPad + node.gen * xStep, y: H * yFrac });
      return yFrac;
    }

    for (const founder of founders) placeSubtree(founder);
  }

  /* ─────────────────── RENDER ─────────────────────────────────────────────── */
  function render() {
    W = canvas.width; H = canvas.height;
    _computeLayout();

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(0,0,0,0.98)';
    ctx.fillRect(0, 0, W, H);

    /* grid */
    ctx.strokeStyle = 'rgba(0,245,255,0.025)'; ctx.lineWidth = 0.5;
    const gs = 40;
    for (let x = 0; x < W; x += gs) { ctx.beginPath(); ctx.moveTo(x,0); ctx.lineTo(x,H); ctx.stroke(); }
    for (let y = 0; y < H; y += gs) { ctx.beginPath(); ctx.moveTo(0,y); ctx.lineTo(W,y); ctx.stroke(); }

    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    const phylo = EcoSim.getPhylo();

    /* edges — every child connects to its parent */
    for (const node of phylo.nodes.values()) {
      if (node.parentId == null || !layout.has(node.parentId) || !layout.has(node.id)) continue;
      const p = layout.get(node.parentId);
      const c = layout.get(node.id);

      const alive  = node.alive;
      /* pink tint when the child is alive (matching node color), white otherwise */
      const stroke = alive ? 'rgba(255, 102, 187, 0.90)'
                           : 'rgba(255, 255, 255, 0.60)';
      ctx.save();
      ctx.strokeStyle = stroke;
      ctx.lineWidth   = alive ? 2.0 : 1.3;
      ctx.setLineDash([]);   // solid lines for both, brighter
      /* subtle glow on alive edges */
      if (alive) { ctx.shadowBlur = 8; ctx.shadowColor = '#ff3399'; }
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.bezierCurveTo(
        (p.x + c.x)/2, p.y,
        (p.x + c.x)/2, c.y,
        c.x, c.y
      );
      ctx.stroke();
      ctx.restore();
    }

    /* nodes */
    for (const node of phylo.nodes.values()) {
      if (!layout.has(node.id)) continue;
      const { x, y } = layout.get(node.id);
      _drawNode(node, x, y);
    }

    /* generation axis labels */
    const maxGen = EcoSim.getPhylo().maxGen || 0;
    const xPad   = 50;
    const xStep  = Math.max(60, Math.min(120, (W - 80) / (maxGen + 1)));
    ctx.font = 'bold 13px Share Tech Mono, Courier New';
    ctx.textAlign = 'center';
    for (let g = 0; g <= Math.min(maxGen, 40); g++) {
      const lx = xPad + g * xStep;
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.fillText(`GEN ${g}`, lx, H / scale - 18);
      ctx.strokeStyle = 'rgba(255,255,255,0.05)'; ctx.lineWidth = 0.5;
      ctx.setLineDash([3,6]);
      ctx.beginPath(); ctx.moveTo(lx, 0); ctx.lineTo(lx, H / scale - 20); ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();

    /* legend */
    _drawLegend();
    /* stats */
    _drawStats();
  }

  function _drawNode(node, x, y) {
    const alive   = node.alive;
    const isHover = node.id === hoveredId;
    const r       = alive ? (isHover ? 22 : 17) : (isHover ? 16 : 12);

    /* glow */
    if (alive) {
      /* bright pink for alive nodes */
      ctx.save();
      ctx.shadowBlur  = isHover ? 30 : 18;
      ctx.shadowColor = '#ff3399';
      const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0,   '#ffaad5');
      grad.addColorStop(0.5, '#ff3399');
      grad.addColorStop(1,   '#aa1166');
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI*2); ctx.fill();
      /* highlight core */
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(255,220,235,0.9)';
      ctx.beginPath(); ctx.arc(x-r*0.25, y-r*0.25, r*0.30, 0, Math.PI*2); ctx.fill();
      ctx.restore();

      /* node ID label */
      ctx.save();
      ctx.font = 'bold 11px Share Tech Mono, Courier New';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffaad5';
      ctx.fillText(`#${node.id}`, x, y + r + 14);
      ctx.restore();
    } else {
      /* white for dead nodes */
      ctx.save();
      ctx.globalAlpha = 0.75;
      const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0,   'rgba(255,255,255,0.9)');
      grad.addColorStop(0.7, 'rgba(200,200,200,0.5)');
      grad.addColorStop(1,   'rgba(120,120,120,0.2)');
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI*2); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.4)'; ctx.lineWidth = 1;
      ctx.stroke();
      /* dim X mark */
      ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x-r*0.45, y-r*0.45); ctx.lineTo(x+r*0.45, y+r*0.45);
      ctx.moveTo(x+r*0.45, y-r*0.45); ctx.lineTo(x-r*0.45, y+r*0.45);
      ctx.stroke();
      ctx.restore();
    }

    /* outer ring for hovered */
    if (isHover) {
      ctx.save();
      ctx.strokeStyle = alive ? '#ff66bb' : 'rgba(255,255,255,0.9)';
      ctx.lineWidth   = 2.2; ctx.globalAlpha = 0.9;
      ctx.beginPath(); ctx.arc(x, y, r + 10, 0, Math.PI*2); ctx.stroke();
      ctx.restore();
      _drawNodeTooltip(node, x, y);
    }
  }

  function _drawNodeTooltip(node, x, y) {
    const lines = [
      `Organism #${node.id}`,
      `Generation ${node.gen}`,
      node.alive ? '● ALIVE' : `✕ DIED at ${(node.deathTick/60).toFixed(0)}s`,
      `Aggression: ${(node.traits.aggression*100).toFixed(0)}%`,
      `Speed: ${(node.traits.speed*100).toFixed(0)}%`,
      node.parentId ? `Parent: #${node.parentId}` : 'Founder',
      '[Click to open simulation]',
    ];
    const tw = 270, lh = 20, pad = 12;
    const th = lines.length * lh + pad * 2;

    /* world-to-screen coords */
    let sx = x * scale + offsetX + 22;
    let sy = y * scale + offsetY - th / 2;
    if (sx + tw > W) sx = x * scale + offsetX - tw - 22;
    sy = Math.max(4, Math.min(sy, H - th - 4));

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0); /* reset transform for screen-space tooltip */
    ctx.fillStyle   = 'rgba(0,0,0,0.95)';
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth   = 1.5;
    _roundRect2(ctx, sx, sy, tw, th, 4);
    ctx.fill(); ctx.stroke();
    ctx.font = '13px Share Tech Mono, Courier New'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    lines.forEach((l, i) => {
      ctx.fillStyle = i===0 ? '#ffffff' :
                     i===2 ? (node.alive ? '#b8d8b8' : '#d8a8a8') :
                     '#ffffff';
      if (i===0) { ctx.font='bold 15px Share Tech Mono, Courier New'; } else ctx.font='13px Share Tech Mono, Courier New';
      ctx.fillText(l, sx+pad, sy+pad+i*lh);
    });
    ctx.restore();
  }

  function _roundRect2(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x+r,y);
    ctx.lineTo(x+w-r,y); ctx.arcTo(x+w,y,x+w,y+r,r);
    ctx.lineTo(x+w,y+h-r); ctx.arcTo(x+w,y+h,x+w-r,y+h,r);
    ctx.lineTo(x+r,y+h); ctx.arcTo(x,y+h,x,y+h-r,r);
    ctx.lineTo(x,y+r); ctx.arcTo(x,y,x+r,y,r);
    ctx.closePath();
  }

  function _drawLegend() {
    ctx.save();
    ctx.font = 'bold 13px Share Tech Mono, Courier New'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    const items = [
      { col:'#ff3399', label:'ALIVE' },
      { col:'#ffffff', label:'EXTINCT' },
    ];
    let lx = 18, ly = H - 28;
    items.forEach(({ col, label }) => {
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(lx, ly, 9, 0, Math.PI*2); ctx.fill();
      ctx.fillStyle='#ffffff';
      ctx.fillText(label, lx+16, ly);
      lx += 110;
    });
    ctx.restore();
  }

  function _drawStats() {
    const phylo = EcoSim.getPhylo();
    const total  = phylo.nodes.size;
    const alive  = [...phylo.nodes.values()].filter(n=>n.alive).length;
    ctx.save();
    ctx.font='bold 14px Share Tech Mono, Courier New'; ctx.textAlign='right'; ctx.textBaseline='top';
    ctx.fillStyle='#ffffff';
    ctx.fillText(`${total} TOTAL · ${alive} ALIVE · GEN ${phylo.maxGen}`, W-16, 14);
    ctx.font='12px Share Tech Mono, Courier New';
    ctx.fillStyle='rgba(255,255,255,0.5)';
    ctx.fillText(`Scroll = zoom · Drag = pan · Click node = open organism`, W-16, 36);
    ctx.restore();
  }

  /* ─────────────────── INPUT ──────────────────────────────────────────────── */
  function _toWorld(sx, sy) {
    return { x:(sx-offsetX)/scale, y:(sy-offsetY)/scale };
  }

  function _onDown(e) {
    dragging = true;
    dragStartX = e.clientX - offsetX;
    dragStartY = e.clientY - offsetY;
  }

  function _onMove(e) {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (dragging) {
      offsetX = e.clientX - dragStartX;
      offsetY = e.clientY - dragStartY;
    }

    /* hover hit-test */
    const w = _toWorld(sx, sy);
    let found = -1;
    for (const [id, {x,y}] of layout) {
      if (Math.hypot(w.x-x, w.y-y) < 26/scale) { found = id; break; }
    }
    hoveredId = found;
    canvas.style.cursor = found !== -1 ? 'pointer' : 'grab';
  }

  function _onClick(e) {
    if (!clickCb) return;
    const rect = canvas.getBoundingClientRect();
    const w = _toWorld(e.clientX-rect.left, e.clientY-rect.top);
    for (const [id, {x,y}] of layout) {
      if (Math.hypot(w.x-x, w.y-y) < 26/scale) {
        clickCb(id); return;
      }
    }
  }

  function _onWheel(e) {
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    scale = Math.max(0.2, Math.min(5, scale * factor));
  }

  function resetView() {
    offsetX = 0; offsetY = 0; scale = 1;
  }

  /* ─────────────────── PUBLIC API ─────────────────────────────────────────── */
  return { init, render, resetView };
})();
