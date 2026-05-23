/* ============================================================
   GENESIS ECOSYSTEM ENGINE — Renderer Module
   Organism, food, environment, graph rendering
   Depends on: genesis-core.js, ecosystem-sim.js
   ============================================================ */
'use strict';

const EcoRender = (() => {
  let ctx, canvas;
  let T = 0;   // local frame counter (synced to EcoSim tick)
  let hoverId = -1;   // organism id being hovered
  let clickCb = null; // (org) => void

  /* particle trails: Map<orgId, [{x,y}]> */
  const trails = new Map();

  function init(canvasEl, onOrganismClick) {
    canvas  = canvasEl;
    ctx     = canvasEl.getContext('2d');
    clickCb = onOrganismClick ?? null;

    canvas.addEventListener('click',     _onClick);
    canvas.addEventListener('mousemove', _onHover);
  }

  /* ─────────────────── FRAME ─────────────────────────────────────────────── */
  function render(tick) {
    T = tick;
    const W = canvas.width, H = canvas.height;
    EcoSim.setDims(W, H);

    _drawBackground(W, H);
    _drawFood(EcoSim.getFood(), W, H);

    const orgs = EcoSim.getAll();
    /* update + draw trails first */
    for (const org of orgs) {
      if (!org.alive) continue;
      let trail = trails.get(org.id);
      if (!trail) { trail = []; trails.set(org.id, trail); }
      trail.push({ x: org.x, y: org.y });
      if (trail.length > 22) trail.shift();
    }
    /* purge trails of dead organisms */
    for (const [id] of trails) {
      const org = orgs.find(o => o.id === id);
      if (!org || !org.alive) trails.delete(id);
    }

    _drawTrails();
    _drawOrganisms(orgs);
    _drawScanLine(W, H);
  }

  /* ─────────────────── BACKGROUND ────────────────────────────────────────── */
  function _drawBackground(W, H) {
    /* motion-blur trail */
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillRect(0, 0, W, H);

    /* grid */
    ctx.strokeStyle = 'rgba(0,245,255,0.025)';
    ctx.lineWidth   = 0.5;
    const gs = 44;
    for (let x = 0; x < W; x += gs) { ctx.beginPath(); ctx.moveTo(x,0); ctx.lineTo(x,H); ctx.stroke(); }
    for (let y = 0; y < H; y += gs) { ctx.beginPath(); ctx.moveTo(0,y); ctx.lineTo(W,y); ctx.stroke(); }
  }

  function _drawScanLine(W, H) {
    const sy = (T * 1.6) % H;
    const sg = ctx.createLinearGradient(0, sy-28, 0, sy+28);
    sg.addColorStop(0,   'rgba(0,245,255,0)');
    sg.addColorStop(0.5, 'rgba(0,245,255,0.022)');
    sg.addColorStop(1,   'rgba(0,245,255,0)');
    ctx.fillStyle = sg;
    ctx.fillRect(0, sy-28, W, 56);
  }

  /* ─────────────────── FOOD ───────────────────────────────────────────────── */
  function _drawFood(food, W, H) {
    for (const f of food) {
      const pulse = 0.6 + Math.sin(T * 0.06 + f.phase) * 0.25;
      ctx.save();
      ctx.globalAlpha = f.alpha * pulse;
      ctx.shadowBlur  = 8; ctx.shadowColor = f.glow;
      ctx.fillStyle   = f.color;
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r * pulse, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  /* ─────────────────── TRAILS ─────────────────────────────────────────────── */
  function _drawTrails() {
    for (const [id, trail] of trails) {
      if (trail.length < 2) continue;
      const org = EcoSim.getAll().find(o => o.id === id);
      if (!org) continue;
      ctx.save();
      ctx.strokeStyle = org.colorGlow;
      ctx.lineWidth   = 1.2;
      for (let i = 1; i < trail.length; i++) {
        const t = i / trail.length;
        ctx.globalAlpha = t * t * 0.35;
        ctx.beginPath();
        ctx.moveTo(trail[i-1].x, trail[i-1].y);
        ctx.lineTo(trail[i].x,   trail[i].y);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  /* ─────────────────── ORGANISMS ─────────────────────────────────────────── */
  function _drawOrganisms(orgs) {
    for (const org of orgs) {
      if (org.alive) _drawOrganism(org);
      else           _drawDeath(org);
    }
    /* hover tooltip on top */
    if (hoverId !== -1) {
      const org = orgs.find(o => o.id === hoverId && o.alive);
      if (org) _drawTooltip(org);
    }
  }

  function _drawOrganism(org) {
    const R = org.radius;
    const breathe   = Math.sin(T * 0.052 + org.id * 0.3) * 3.5;
    const stressPulse = org.fightFlash > 0 ? Math.sin(T * 0.4) * 5 : 0;
    const CR        = R + breathe + stressPulse;
    const isHover   = org.id === hoverId;

    /* aura */
    const aura = ctx.createRadialGradient(org.x, org.y, CR*0.5, org.x, org.y, CR*2.4);
    aura.addColorStop(0,   org.colorGlow + '18');
    aura.addColorStop(0.6, org.colorGlow + '06');
    aura.addColorStop(1,   org.colorGlow + '00');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(org.x, org.y, CR*2.4, 0, Math.PI*2);
    ctx.fill();

    /* wobbly membrane (fewer points for perf — 12 pts) */
    const N  = 12;
    const pts = [];
    for (let i = 0; i < N; i++) {
      const a = (i/N)*Math.PI*2;
      const w = CR
              + Math.sin(T*0.034 + i*0.72 + org.id)*4
              + Math.sin(T*0.081 + i*1.35 + org.id)*3
              + (org.traits.aggression > 0.6 ? Math.sin(T*0.12 + i*2.1)*4 : 0); /* spiky if aggressive */
      pts.push({ x: org.x + Math.cos(a)*w, y: org.y + Math.sin(a)*w });
    }
    ctx.beginPath();
    for (let i = 0; i < N; i++) {
      const p1 = pts[i], p2 = pts[(i+1)%N];
      const pp = pts[(i-1+N)%N], pn = pts[(i+2)%N];
      const cx1 = p1.x + (p2.x-pp.x)*0.25, cy1 = p1.y + (p2.y-pp.y)*0.25;
      const cx2 = p2.x - (pn.x-p1.x)*0.25, cy2 = p2.y - (pn.y-p1.y)*0.25;
      i===0 ? ctx.moveTo(p1.x,p1.y) : void 0;
      ctx.bezierCurveTo(cx1,cy1,cx2,cy2,p2.x,p2.y);
    }
    ctx.closePath();

    /* body fill */
    const bf   = 0.55 + org.battery * 0.45;
    const bg   = ctx.createRadialGradient(org.x-CR*0.22, org.y-CR*0.22, 0, org.x, org.y, CR);
    bg.addColorStop(0, `hsla(${org.traits.hue},100%,72%,${0.92*bf})`);
    bg.addColorStop(0.55, `hsla(${org.traits.hue},85%,42%,${0.78*bf})`);
    bg.addColorStop(1, `hsla(${org.traits.hue},60%,18%,0.12)`);
    ctx.fillStyle   = bg;
    ctx.shadowBlur  = isHover ? 28 : 16;
    ctx.shadowColor = org.colorGlow;
    ctx.fill();

    /* membrane stroke */
    const fightColor = `rgba(255,51,85,${org.fightFlash/18})`;
    ctx.strokeStyle = org.fightFlash > 0 ? fightColor : `${org.colorGlow}cc`;
    ctx.lineWidth   = isHover ? 3.0 : 2.0;
    ctx.stroke();
    ctx.shadowBlur  = 0;

    /* nucleus */
    const nr  = Math.max(1.5, CR * 0.26 + Math.sin(T*0.09+org.id)*1.5);
    const ng  = ctx.createRadialGradient(org.x, org.y, 0, org.x, org.y, nr);
    ng.addColorStop(0, `hsla(${(org.traits.hue+180)%360},100%,70%,0.92)`);
    ng.addColorStop(1, `hsla(${(org.traits.hue+180)%360},80%,30%,0.2)`);
    ctx.save();
    ctx.shadowBlur = 14; ctx.shadowColor = `hsl(${(org.traits.hue+180)%360},100%,65%)`;
    ctx.fillStyle  = ng;
    ctx.beginPath();
    ctx.arc(org.x + Math.sin(T*0.022+org.id)*2, org.y + Math.cos(T*0.022+org.id)*2, nr, 0, Math.PI*2);
    ctx.fill();
    ctx.restore();

    /* ribosomes — small white dots */
    const numRibo = 12;
    for (let i = 0; i < numRibo; i++) {
      const a  = (i/numRibo)*Math.PI*2 + Math.sin(T*0.012+i)*0.25;
      const rr = CR*(0.18+(i%3)*0.13) + Math.sin(T*0.065+i*2)*5;
      ctx.save();
      ctx.shadowBlur = 3; ctx.shadowColor = '#ffffff';
      ctx.fillStyle = `rgba(255,255,255,${0.30+Math.sin(T*0.11+i)*0.15})`;
      ctx.beginPath();
      ctx.arc(org.x+Math.cos(a)*rr, org.y+Math.sin(a)*rr, 2.4, 0, Math.PI*2);
      ctx.fill();
      ctx.restore();
    }

    /* vacuole — single floating green sphere */
    {
      const va = T*0.006 + org.id*0.4, vr = CR*0.38;
      const vx = org.x+Math.cos(va)*vr, vy = org.y+Math.sin(va)*vr;
      const vRad = Math.max(6, CR*0.16);
      ctx.save();
      ctx.shadowBlur = 7; ctx.shadowColor = '#00ffaa';
      const vg = ctx.createRadialGradient(vx,vy,0,vx,vy,vRad);
      vg.addColorStop(0,'rgba(0,210,160,0.42)');
      vg.addColorStop(1,'rgba(0,80,100,0.08)');
      ctx.fillStyle = vg;
      ctx.beginPath(); ctx.arc(vx, vy, vRad, 0, Math.PI*2); ctx.fill();
      ctx.strokeStyle='rgba(0,210,160,0.45)'; ctx.lineWidth=1.2; ctx.stroke();
      ctx.restore();
    }

    /* mitochondria count based on metabolism trait */
    const numMito = Math.round(2 + org.traits.metabolism * 4);
    for (let i = 0; i < numMito; i++) {
      const ma = (i/numMito)*Math.PI*2 + T*0.009 + org.id;
      const mr = CR * 0.48 + Math.sin(T*0.04+i+org.id)*4;
      const mx = org.x + Math.cos(ma)*mr, my = org.y + Math.sin(ma)*mr;
      ctx.save();
      ctx.translate(mx,my); ctx.rotate(ma+Math.PI/2);
      ctx.shadowBlur = 5; ctx.shadowColor = '#ffaa00';
      const mg = ctx.createRadialGradient(0,0,0,0,0,7);
      mg.addColorStop(0, `rgba(255,180,0,${0.8*bf})`); mg.addColorStop(1,'rgba(255,80,0,0.05)');
      ctx.fillStyle = mg;
      ctx.beginPath(); ctx.ellipse(0,0,8,4.5,0,0,Math.PI*2); ctx.fill();
      ctx.restore();
    }

    /* flagella (count based on speed trait) */
    const numFlag = Math.round(3 + org.traits.speed * 7);
    for (let i = 0; i < numFlag; i++) {
      const fa = (i/numFlag)*Math.PI*2 + T*0.008;
      const fx = org.x + Math.cos(fa)*CR, fy = org.y + Math.sin(fa)*CR;
      ctx.save();
      ctx.strokeStyle = `${org.colorGlow}55`;
      ctx.lineWidth   = 0.9;
      ctx.beginPath(); ctx.moveTo(fx,fy);
      const fl = 22 + org.traits.speed*14 + Math.sin(T*0.07+i)*7;
      for (let j=1;j<=5;j++) {
        const t2=j/5;
        ctx.lineTo(
          fx+Math.cos(fa)*fl*t2+Math.sin(fa+T*0.20+i)*11*t2,
          fy+Math.sin(fa)*fl*t2-Math.cos(fa+T*0.20+i)*11*t2
        );
      }
      ctx.stroke(); ctx.restore();
    }

    /* energy ring */
    _drawEnergyRing(org, CR);

    /* reproduce flash */
    if (org.repFlash > 0) {
      const a = org.repFlash / 22;
      ctx.save();
      ctx.globalAlpha = a * 0.55;
      ctx.shadowBlur  = 30; ctx.shadowColor = '#ffff00';
      ctx.strokeStyle = '#ffff00'; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(org.x, org.y, CR + (22-org.repFlash)*2, 0, Math.PI*2);
      ctx.stroke(); ctx.restore();
    }

    /* organism ID label (always visible for small orgs, only on hover for large) */
    if (R > 18 || isHover) {
      ctx.save();
      ctx.font = `${isHover?10:8}px 'Courier New'`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.shadowBlur = 4; ctx.shadowColor = org.colorGlow;
      ctx.fillText(`#${org.id}`, org.x, org.y + CR + 10);
      if (org.generation > 0) ctx.fillText(`G${org.generation}`, org.x, org.y + CR + 20);
      ctx.restore();
    }
  }

  function _drawEnergyRing(org, CR) {
    const startA = -Math.PI/2;
    const endA   = startA + Math.PI*2*org.energy;
    const col    = org.energy > 0.5 ? '#00ff88' : org.energy > 0.25 ? '#ffaa00' : '#ff3355';
    ctx.save();
    ctx.strokeStyle = col; ctx.lineWidth = 2.5;
    ctx.shadowBlur  = 6; ctx.shadowColor = col;
    ctx.globalAlpha = 0.7;
    ctx.beginPath(); ctx.arc(org.x, org.y, CR + 5, startA, endA);
    ctx.stroke(); ctx.restore();
  }

  function _drawDeath(org) {
    const a = org.deathAlpha;
    if (a <= 0) return;
    ctx.save();
    ctx.globalAlpha = a * 0.5;
    ctx.fillStyle   = `hsla(${org.traits.hue},20%,40%,0.5)`;
    ctx.shadowBlur  = 6; ctx.shadowColor = '#333';
    ctx.beginPath(); ctx.arc(org.x, org.y, org.radius * a, 0, Math.PI*2); ctx.fill();
    ctx.restore();
  }

  /* ─────────────────── TOOLTIP ─────────────────────────────────────────────── */
  function _drawTooltip(org) {
    const lines = [
      `Organism #${org.id}  ·  Gen ${org.generation}`,
      `Energy: ${(org.energy*100).toFixed(0)}%  Battery: ${(org.battery*100).toFixed(0)}%`,
      `Kills: ${org.kills}  ·  Offspring: ${org.offspring}`,
      `Speed: ${(org.traits.speed*100).toFixed(0)}%  Aggression: ${(org.traits.aggression*100).toFixed(0)}%`,
      `Size: ${(org.traits.size*100).toFixed(0)}%  Metabolism: ${(org.traits.metabolism*100).toFixed(0)}%`,
      `[Click to open full simulation]`,
    ];
    const tw = 210, lh = 14, pad = 8;
    const th = lines.length * lh + pad * 2;
    let tx = org.x + org.radius + 12;
    let ty = org.y - th / 2;
    if (tx + tw > canvas.width)  tx = org.x - org.radius - tw - 12;
    if (ty < 0) ty = 4;
    if (ty + th > canvas.height) ty = canvas.height - th - 4;

    ctx.save();
    ctx.fillStyle   = 'rgba(2,13,26,0.92)';
    ctx.strokeStyle = org.colorGlow;
    ctx.lineWidth   = 1;
    _roundRect(ctx, tx, ty, tw, th, 3);
    ctx.fill(); ctx.stroke();

    ctx.font = '9px Courier New';
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    lines.forEach((l, i) => {
      ctx.fillStyle = i === 0 ? org.colorGlow : i === lines.length-1 ? '#ffaa00' : 'rgba(224,248,255,0.75)';
      if (i === 0) { ctx.font = 'bold 9px Courier New'; ctx.shadowBlur=6; ctx.shadowColor=org.colorGlow; }
      else         { ctx.font = '9px Courier New'; ctx.shadowBlur=0; }
      ctx.fillText(l, tx + pad, ty + pad + i * lh);
    });
    ctx.restore();
  }

  function _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x+r, y);
    ctx.lineTo(x+w-r, y); ctx.arcTo(x+w, y,   x+w, y+r,   r);
    ctx.lineTo(x+w, y+h-r); ctx.arcTo(x+w, y+h, x+w-r, y+h, r);
    ctx.lineTo(x+r, y+h); ctx.arcTo(x, y+h, x, y+h-r, r);
    ctx.lineTo(x, y+r); ctx.arcTo(x, y, x+r, y, r);
    ctx.closePath();
  }

  /* ─────────────────── EVENTS ─────────────────────────────────────────────── */
  function _onClick(e) {
    if (!clickCb) return;
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const org = EcoSim.getAlive().find(o =>
      GUtils.dist(cx, cy, o.x, o.y) < o.radius + 8
    );
    if (org) clickCb(org);
    else     EcoSim.injectNutrients(cx, cy, 12);   // click on empty space → feed
  }

  function _onHover(e) {
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const org = EcoSim.getAlive().find(o =>
      GUtils.dist(cx, cy, o.x, o.y) < o.radius + 10
    );
    hoverId = org ? org.id : -1;
    canvas.style.cursor = org ? 'pointer' : 'crosshair';
  }

  /* ─────────────────── GRAPHS ─────────────────────────────────────────────── */
  function renderGraphs(graphCanvases) {
    const hist = EcoSim.getHistory();
    const cfg = [
      { id:'g-pop',  data:hist.population,  label:'POPULATION', col:'#ffffff' },
      { id:'g-gen',  data:hist.avgGen,       label:'AVG GEN',    col:'#d8c8a0' },
      { id:'g-en',   data:hist.avgEnergy,    label:'AVG ENERGY', col:'#d0d0d0' },
      { id:'g-div',  data:hist.diversity,    label:'DIVERSITY',  col:'#d8b8cc' },
      { id:'g-birth',data:hist.births,       label:'BIRTHS/s',   col:'#b8d8b8' },
      { id:'g-death',data:hist.deaths,       label:'DEATHS/s',   col:'#d8a8a8' },
    ];

    cfg.forEach(({ id, data, label, col }) => {
      const c = graphCanvases[id];
      if (!c) return;
      const gctx = c.getContext('2d');
      GUtils.drawSparkline(gctx, data, c.width, c.height, col);

      /* current value label */
      const cur = data.length ? data[data.length-1] : 0;
      const valEl = document.getElementById('gv-' + id.replace('g-',''));
      if (valEl) {
        const fmt = id === 'g-gen' ? cur.toFixed(1) :
                    id === 'g-en'  ? (cur*100).toFixed(0)+'%' :
                    id === 'g-div' ? (cur*100).toFixed(0)+'%' :
                    Math.round(cur).toString();
        valEl.textContent = fmt;
      }
    });
  }

  /* ─────────────────── PUBLIC API ─────────────────────────────────────────── */
  return { init, render, renderGraphs };
})();
