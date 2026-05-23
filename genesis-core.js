/* ============================================================
   GENESIS ECOSYSTEM ENGINE — Core Module
   Organism class, shared state, localStorage bridge
   ============================================================ */
'use strict';

/* ─── CONSTANTS ─────────────────────────────────────────────────────────────── */
const GENESIS = {
  VERSION:        '2.0.0',
  MAX_ORGANISMS:  42,          // lower cap so pop graph isn't pegged
  MAX_FOOD:       320,
  MUTATION_BASE:  0.07,
  FIGHT_RANGE:    10,
  REPRO_RANGE:    70,
  REPRO_ENERGY:   0.52,        // higher → reproduction gated by energy reserves
  DEATH_ENERGY:   0.025,
  BASE_DRAIN:     0.000050,    // faster drain → ages & deaths visible on graph
};

/* ─── ORGANISM ───────────────────────────────────────────────────────────────── */
class Organism {
  /**
   * @param {number} id           Unique integer ID
   * @param {number|null} parentId
   * @param {Object} traits       Genetic traits object
   * @param {number} x
   * @param {number} y
   * @param {number} generation
   * @param {number} birthTick
   */
  constructor(id, parentId, traits, x, y, generation = 0, birthTick = 0) {
    this.id          = id;
    this.parentId    = parentId;
    this.generation  = generation;
    this.birthTick   = birthTick;
    this.deathTick   = -1;

    /* — Genetics — */
    this.traits = traits ?? Organism.randomTraits();
    this.radius = Organism._traitRadius(this.traits.size);

    /* — Physics — */
    this.x   = x;  this.y  = y;
    this.vx  = (Math.random() - 0.5) * 1.6;
    this.vy  = (Math.random() - 0.5) * 1.6;

    /* — Life state — */
    this.energy  = 0.75 + Math.random() * 0.20;
    this.age     = 0;
    this.maxAge  = Math.round(2400 + (1 - this.traits.metabolism) * 2800);
    this.alive   = true;

    /* — Behaviour — */
    this.target     = null;   // reference to food-obj or Organism
    this.targetType = null;   // 'food' | 'prey' | 'mate'

    /* — Visual flash timers — */
    this.fightFlash  = 0;
    this.repFlash    = 0;
    this.eatFlash    = 0;
    this.deathAlpha  = 1.0;

    /* — Statistics — */
    this.children  = [];   // child ids
    this.kills     = 0;
    this.offspring = 0;
    this.foodEaten = 0;
    this.events    = [];   // [{tick, type, desc}]

    /* — Per-organism life-function history (sampled every 60 ticks) — */
    this.histData  = { m:[], r:[], s:[], g:[], p:[], e:[], n:[] };
    this.lifeStats = { m:0.5, r:0.8, s:0.0, g:0.4, p:0.08, e:0.12, n:0.70 };

    /* — Battery — */
    this.battery = 0.80;
  }

  /* ---- Trait helpers ---- */
  static _traitRadius(sizeTrait) {
    return Math.round(38 + sizeTrait * 50);
  }

  static randomTraits() {
    return {
      speed:          0.20 + Math.random() * 0.60,
      aggression:     0.10 + Math.random() * 0.70,
      size:           0.20 + Math.random() * 0.55,
      metabolism:     0.20 + Math.random() * 0.55,
      reproductivity: 0.20 + Math.random() * 0.50,
      hue:            Math.random() * 360,
      camouflage:     Math.random() * 0.55,
    };
  }

  /**
   * Sexual reproduction: blend two parent trait sets then mutate.
   */
  static crossover(trA, trB) {
    const MR   = GENESIS.MUTATION_BASE;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const mut   = v => v + (Math.random() - 0.5) * MR * 2.2;
    const blend = (a, b) => a * (0.5 + Math.random() * 0.5) + b * (0.5 - Math.random() * 0.5);

    /* Hue blending: shortest arc */
    const dh   = ((trB.hue - trA.hue + 540) % 360) - 180;
    const baseH = (trA.hue + dh * 0.5 + 360) % 360;

    return {
      speed:          clamp(mut(blend(trA.speed,          trB.speed)),          0.05, 1),
      aggression:     clamp(mut(blend(trA.aggression,     trB.aggression)),     0.05, 1),
      size:           clamp(mut(blend(trA.size,           trB.size)),           0.10, 1),
      metabolism:     clamp(mut(blend(trA.metabolism,     trB.metabolism)),     0.05, 1),
      reproductivity: clamp(mut(blend(trA.reproductivity, trB.reproductivity)), 0.05, 1),
      hue:            (baseH + (Math.random() - 0.5) * 28 + 360) % 360,
      camouflage:     clamp(mut(blend(trA.camouflage,    trB.camouflage)),     0.00, 0.90),
    };
  }

  /**
   * Asexual mutation (clone with noise).
   */
  static mutate(tr) {
    return Organism.crossover(tr, tr);
  }

  /* ---- Computed properties ---- */
  get color()    { return `hsl(${this.traits.hue},78%,${44 + this.energy * 22}%)`; }
  get colorGlow(){ return `hsl(${this.traits.hue},100%,65%)`; }
  get colorDim() { return `hsl(${this.traits.hue},30%,30%)`; }

  /** Combat power score. */
  get power() {
    return this.energy * (0.4 + this.traits.size * 0.4) * (0.5 + this.traits.aggression * 0.5);
  }

  /* ---- Serialisation ---- */
  serialise() {
    return {
      id:this.id, parentId:this.parentId, generation:this.generation,
      birthTick:this.birthTick, deathTick:this.deathTick,
      traits:{...this.traits}, radius:this.radius,
      x:this.x, y:this.y, vx:this.vx, vy:this.vy,
      energy:this.energy, age:this.age, maxAge:this.maxAge,
      alive:this.alive, battery:this.battery,
      children:[...this.children], events:[...this.events].slice(-30),
      kills:this.kills, offspring:this.offspring, foodEaten:this.foodEaten,
      histData: JSON.parse(JSON.stringify(this.histData)),
      lifeStats:{...this.lifeStats},
    };
  }

  static deserialise(d) {
    const o = new Organism(d.id, d.parentId, d.traits, d.x, d.y, d.generation, d.birthTick);
    Object.assign(o, {
      deathTick:d.deathTick, radius:d.radius,
      vx:d.vx, vy:d.vy,
      energy:d.energy, age:d.age, maxAge:d.maxAge,
      alive:d.alive, battery:d.battery ?? 0.7,
      children:d.children, events:d.events,
      kills:d.kills, offspring:d.offspring, foodEaten:d.foodEaten,
      histData:d.histData, lifeStats:d.lifeStats,
    });
    return o;
  }
}

/* ─── FOOD PARTICLE ─────────────────────────────────────────────────────────── */
class FoodParticle {
  constructor(x, y, type = 'nutrient') {
    this.x      = x;
    this.y      = y;
    this.type   = type;           // 'nutrient' | 'oxygen'
    this.energy = 0.25 + Math.random() * 0.45;
    this.r      = 3 + Math.random() * 3;
    this.vx     = (Math.random() - 0.5) * 0.3;
    this.vy     = (Math.random() - 0.5) * 0.3;
    this.alpha  = 0.6 + Math.random() * 0.4;
    this.phase  = Math.random() * Math.PI * 2;
    this.color  = type === 'oxygen' ? '#4488ff' : '#00ff88';
    this.glow   = type === 'oxygen' ? '#4488ff' : '#00ff88';
  }
}

/* ─── SHARED STATE / LOCAL STORAGE BRIDGE ──────────────────────────────────── */
const GenesisState = (() => {
  const LS_CONFIG   = 'genesis_config';
  const LS_ORGANISM = id => `genesis_organism_${id}`;
  const LS_SELECTED = 'genesis_selected_id';
  const LS_ECO      = 'genesis_ecosystem_snapshot';

  return {
    saveConfig(cfg)       { localStorage.setItem(LS_CONFIG,   JSON.stringify(cfg)); },
    loadConfig()          { try { return JSON.parse(localStorage.getItem(LS_CONFIG)); } catch { return null; } },

    saveOrganism(org)     { localStorage.setItem(LS_ORGANISM(org.id), JSON.stringify(org.serialise())); },
    loadOrganism(id)      { try { const d=JSON.parse(localStorage.getItem(LS_ORGANISM(id))); return d ? Organism.deserialise(d) : null; } catch { return null; } },

    setSelected(id)       { localStorage.setItem(LS_SELECTED, String(id)); },
    getSelected()         { return parseInt(localStorage.getItem(LS_SELECTED) || '-1'); },

    saveEcoSnapshot(snap) { try { localStorage.setItem(LS_ECO, JSON.stringify(snap)); } catch(e) { /* quota */ } },
    loadEcoSnapshot()     { try { return JSON.parse(localStorage.getItem(LS_ECO)); } catch { return null; } },
  };
})();

/* ─── UTILITY ────────────────────────────────────────────────────────────────── */
const GUtils = {
  lerp:   (a, b, t) => a + (b - a) * t,
  clamp:  (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
  dist:   (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay),
  rand:   (lo, hi) => lo + Math.random() * (hi - lo),
  choice: arr => arr[Math.floor(Math.random() * arr.length)],

  /** Draw a glowing circle on a 2D canvas context. */
  glowCircle(ctx, x, y, r, color, alpha = 1) {
    ctx.save();
    ctx.globalAlpha   = alpha;
    ctx.shadowBlur    = r * 1.6;
    ctx.shadowColor   = color;
    ctx.fillStyle     = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  },

  /** Draw a smoothed sparkline into a canvas context. */
  drawSparkline(ctx, data, W, H, color, fillAlpha = 0.3) {
    if (data.length < 2) return;
    const max = Math.max(...data, 0.01);
    const min = Math.min(...data);

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(0, 0, W, H);

    /* Grid lines */
    ctx.strokeStyle = 'rgba(255,255,255,0.04)'; ctx.lineWidth = 0.5;
    [0.25, 0.5, 0.75].forEach(f => {
      ctx.beginPath(); ctx.moveTo(0, H * (1 - f)); ctx.lineTo(W, H * (1 - f)); ctx.stroke();
    });

    const px = i => i / (data.length - 1) * W;
    const py = v => H - GUtils.clamp((v - min) / (max - min + 0.001), 0, 1) * H;

    /* Fill */
    ctx.beginPath();
    ctx.moveTo(0, H);
    data.forEach((v, i) => ctx.lineTo(px(i), py(v)));
    ctx.lineTo(W, H); ctx.closePath();
    const fill = ctx.createLinearGradient(0, 0, 0, H);
    fill.addColorStop(0, color + Math.round(fillAlpha * 255).toString(16).padStart(2,'0'));
    fill.addColorStop(1, color + '00');
    ctx.fillStyle = fill; ctx.fill();

    /* Line */
    ctx.beginPath();
    ctx.strokeStyle = color; ctx.lineWidth = 1.5;
    ctx.shadowBlur  = 5;     ctx.shadowColor = color;
    data.forEach((v, i) => i === 0 ? ctx.moveTo(px(i), py(v)) : ctx.lineTo(px(i), py(v)));
    ctx.stroke();
    ctx.shadowBlur = 0;
  },
};
