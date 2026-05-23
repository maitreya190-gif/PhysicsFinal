/* ============================================================
   GENESIS ECOSYSTEM ENGINE — Simulation Module
   Physics, AI behaviour, reproduction, death, random events
   Depends on: genesis-core.js
   ============================================================ */
'use strict';

const EcoSim = (() => {
  /* ── internal state ── */
  let organisms   = [];
  let food        = [];
  let nextId      = 1;
  let tick        = 0;
  let worldW      = 1000;
  let worldH      = 600;
  let mutMult     = 1.0;   // multiplied onto mutation rate by events
  let paused      = false;

  let birthsPeriod = 0, deathsPeriod = 0;
  let toastCb      = null;   // external callback for toast messages

  /* ── history buffers (one sample per 60 ticks) ── */
  const history = {
    population:  [],
    avgGen:      [],
    avgEnergy:   [],
    births:      [],
    deaths:      [],
    diversity:   [],   // hue entropy as proxy for genetic diversity
  };

  /* ── phylogeny registry ── */
  const phylo = {
    nodes: new Map(),   // id → PhyloNode
    maxGen: 0,
  };

  /* ── event log ── */
  const eventLog = [];

  /* ─────────────────── INIT ─────────────────────────────────────────────── */
  function init(count, w, h, onToast) {
    worldW = w; worldH = h;
    toastCb = onToast ?? null;

    /* respect user's chosen count — cap is 1.6× seed so population has room to
       grow and oscillate rather than pegging immediately at the starting value  */
    GENESIS.MAX_ORGANISMS = Math.round(count * 1.6);
    GENESIS.MAX_FOOD      = Math.max(200, count * 7);

    organisms = []; food = [];
    nextId = 1; tick = 0;
    birthsPeriod = 0; deathsPeriod = 0;
    Object.keys(history).forEach(k => history[k] = []);
    phylo.nodes.clear(); phylo.maxGen = 0;
    eventLog.length = 0;

    for (let i = 0; i < count; i++)
      _spawnOrganism(null, null,
        GUtils.rand(60, w - 60),
        GUtils.rand(60, h - 60),
        0
      );

    const initFood = Math.max(90, count * 4);
    for (let i = 0; i < initFood; i++) _spawnFood();
    _log('SYSTEM', 'system', `Ecosystem online — ${count} primary organisms seeded`);
  }

  /* ─────────────────── MAIN TICK ─────────────────────────────────────────── */
  function tickSim() {
    if (paused) return;
    tick++;

    /* regen food */
    if (food.length < GENESIS.MAX_FOOD && Math.random() < 0.32) _spawnFood();
    if (food.length < GENESIS.MAX_FOOD && Math.random() < 0.08)  _spawnFood('oxygen');

    /* drift food */
    for (const f of food) {
      f.x += f.vx; f.y += f.vy;
      f.x = ((f.x % worldW) + worldW) % worldW;
      f.y = ((f.y % worldH) + worldH) % worldH;
    }

    /* random global events */
    _checkGlobalEvents();

    const alive = organisms.filter(o => o.alive);

    for (const org of alive) {
      if (!org.alive) continue;

      org.age++;

      /* energy drain */
      const spd     = Math.hypot(org.vx, org.vy);
      const drain   = GENESIS.BASE_DRAIN * (1 + org.traits.metabolism * 0.8)
                    + 0.000028 * org.traits.size
                    + spd * 0.000012;
      org.energy    = Math.max(0, org.energy - drain);
      org.battery   = Math.max(0, org.battery - drain * 0.9);

      /* starvation */
      if (org.energy <= GENESIS.DEATH_ENERGY) { _kill(org, 'starvation'); continue; }
      /* senescence */
      if (org.age > org.maxAge)               { _kill(org, 'age');         continue; }

      /* AI: choose target */
      _chooseBehaviour(org, alive);

      /* move */
      _move(org);

      /* eat food */
      _eatFood(org);

      /* fight / reproduce with neighbours */
      _interact(org, alive);

      /* update per-organism life stats */
      _updateLifeStats(org, spd);

      /* flash decay */
      if (org.fightFlash > 0) org.fightFlash--;
      if (org.repFlash   > 0) org.repFlash--;
      if (org.eatFlash   > 0) org.eatFlash--;
    }

    /* fade out dead organisms, then purge */
    for (const org of organisms) {
      if (!org.alive) org.deathAlpha = Math.max(0, org.deathAlpha - 0.018);
    }
    organisms = organisms.filter(o => o.alive || o.deathAlpha > 0);

    /* re-seed if extinction */
    if (alive.length === 0) {
      _log('SYSTEM', 'event', 'TOTAL EXTINCTION — Reseeding ecosystem...');
      for (let i = 0; i < 6; i++)
        _spawnOrganism(null, null, GUtils.rand(60, worldW-60), GUtils.rand(60, worldH-60), 0);
    }

    /* history sample */
    if (tick % 60 === 0) _sampleHistory();
  }

  /* ─────────────────── BEHAVIOUR AI ──────────────────────────────────────── */
  function _chooseBehaviour(org, alive) {
    if (org.energy < 0.38) {
      org.target = _nearestFood(org);
      org.targetType = 'food';
      return;
    }

    if (org.traits.aggression > 0.52 && org.energy > 0.48) {
      /* hunt: find weakest prey within detection radius */
      const detect = 160 + org.traits.size * 80;
      let best = null, bestScore = Infinity;
      for (const o of alive) {
        if (o === org) continue;
        const d = GUtils.dist(org.x, org.y, o.x, o.y);
        if (d > detect) continue;
        /* prefer weaker and closer targets */
        const score = o.power * 2 + d * 0.005;
        if (score < bestScore && o.power < org.power * 1.18) {
          bestScore = score; best = o;
        }
      }
      if (best) { org.target = best; org.targetType = 'prey'; return; }
    }

    if (org.energy > GENESIS.REPRO_ENERGY && org.traits.reproductivity > 0.46) {
      /* seek mate: genetically similar, nearby, also high energy */
      let best = null, bestD = Infinity;
      for (const o of alive) {
        if (o === org || o.energy < GENESIS.REPRO_ENERGY) continue;
        const d = GUtils.dist(org.x, org.y, o.x, o.y);
        if (d > 220 || d >= bestD) continue;
        const hueDiff = Math.abs(((o.traits.hue - org.traits.hue + 540) % 360) - 180);
        if (hueDiff < 55) { bestD = d; best = o; }
      }
      if (best) { org.target = best; org.targetType = 'mate'; return; }
    }

    /* default: seek food */
    org.target = _nearestFood(org);
    org.targetType = 'food';
  }

  function _nearestFood(org) {
    let best = null, bestD = Infinity;
    for (const f of food) {
      const d = GUtils.dist(org.x, org.y, f.x, f.y);
      if (d < bestD) { bestD = d; best = f; }
    }
    return best;
  }

  /* ─────────────────── MOVEMENT ──────────────────────────────────────────── */
  function _move(org) {
    const batFactor = 0.25 + org.battery * 0.75;
    const maxSpd    = (0.55 + org.traits.speed * 2.0) * batFactor;

    if (org.target) {
      const tx = org.target.x, ty = org.target.y;
      const dx = tx - org.x, dy = ty - org.y;
      const d  = Math.hypot(dx, dy) || 1;
      org.vx  += (dx / d) * 0.28;
      org.vy  += (dy / d) * 0.28;
    } else {
      org.vx += (Math.random() - 0.5) * 0.18;
      org.vy += (Math.random() - 0.5) * 0.18;
    }

    const spd = Math.hypot(org.vx, org.vy);
    if (spd > maxSpd) { org.vx *= maxSpd / spd; org.vy *= maxSpd / spd; }

    org.x += org.vx; org.y += org.vy;

    /* bounce walls */
    const m = org.radius + 8;
    if (org.x < m)        { org.vx +=  0.6; org.x = m; }
    if (org.x > worldW-m) { org.vx -=  0.6; org.x = worldW - m; }
    if (org.y < m)        { org.vy +=  0.6; org.y = m; }
    if (org.y > worldH-m) { org.vy -=  0.6; org.y = worldH - m; }
  }

  /* ─────────────────── EAT FOOD ───────────────────────────────────────────── */
  function _eatFood(org) {
    for (let i = food.length - 1; i >= 0; i--) {
      const f = food[i];
      if (GUtils.dist(org.x, org.y, f.x, f.y) < org.radius + f.r + 4) {
        const gain = f.energy * (0.35 + org.traits.metabolism * 0.25);
        org.energy  = Math.min(1, org.energy + gain);
        org.battery = Math.min(1, org.battery + gain * 0.9);
        org.foodEaten++;
        org.eatFlash = 10;
        org.lifeStats.n = Math.min(1, org.lifeStats.n + 0.06);
        food.splice(i, 1);
        break;
      }
    }
  }

  /* ─────────────────── ORGANISM INTERACTIONS ─────────────────────────────── */
  function _interact(org, alive) {
    for (const other of alive) {
      if (other === org || !other.alive) continue;
      const d = GUtils.dist(org.x, org.y, other.x, other.y);
      if (d > org.radius + other.radius + GENESIS.FIGHT_RANGE) continue;

      /* FIGHT */
      if (org.power > other.power * 1.25 &&
          org.traits.aggression > 0.62 &&
          org.energy > GENESIS.DEATH_ENERGY * 8 &&
          tick % 5 === 0) {

        const dmg = 0.010 * org.traits.aggression * (0.5 + org.traits.size * 0.5);
        other.energy   = Math.max(0, other.energy - dmg);
        org.energy     = Math.min(1, org.energy + dmg * 0.35);
        org.fightFlash = 18; other.fightFlash = 18;
        other.lifeStats.s = 1.0;
        org.lifeStats.s   = 0.8;

        if (other.energy <= GENESIS.DEATH_ENERGY) {
          _kill(other, 'predation');
          org.kills++;
          org.energy   = Math.min(1, org.energy + 0.18);
          org.battery  = Math.min(1, org.battery + 0.14);
          if (org.kills === 1 || org.kills % 10 === 0)
            _log('PREDATION', 'pred', `Organism #${org.id} (Gen ${org.generation}) — ${org.kills} kills`);
        }
        return;
      }

      /* REPRODUCE — density-dependent logistic with stochastic noise so the
         population overshoots, crashes, and recovers rather than flat-lining. */
      const aliveCount = organisms.filter(o=>o.alive).length;
      const fillRatio  = aliveCount / GENESIS.MAX_ORGANISMS;
      /* sharp drop-off near cap + random jitter forces boom-bust oscillation */
      const densityFactor = fillRatio >= 1 ? 0
        : Math.pow(1 - fillRatio, 1.6) * (0.35 + Math.random() * 0.95);
      if (d < GENESIS.REPRO_RANGE &&
          org.energy   > GENESIS.REPRO_ENERGY &&
          other.energy > GENESIS.REPRO_ENERGY &&
          org.traits.reproductivity   > 0.20 &&
          other.traits.reproductivity > 0.20 &&
          aliveCount < GENESIS.MAX_ORGANISMS &&
          Math.random() < 0.10 * org.traits.reproductivity * densityFactor * mutMult) {

        _reproduce(org, other);
        return;
      }
    }
  }

  /* ─────────────────── REPRODUCTION ──────────────────────────────────────── */
  function _reproduce(a, b) {
    const childTraits = Organism.crossover(a.traits, b.traits);
    const child = _spawnOrganism(
      a.id, childTraits,
      a.x + (Math.random() - 0.5) * 50,
      a.y + (Math.random() - 0.5) * 50,
      Math.max(a.generation, b.generation) + 1
    );

    a.energy -= 0.13; b.energy -= 0.13;
    a.battery -= 0.10; b.battery -= 0.10;
    a.offspring++; b.offspring++;
    a.children.push(child.id); b.children.push(child.id);
    a.repFlash = 22; b.repFlash = 22;
    birthsPeriod++;

    a.events.push({ tick, type:'BIRTH', desc:`Reproduced → offspring #${child.id}` });

    const gen = child.generation;
    _log(`BIRTH`, 'birth', `#${child.id} born Gen ${gen} (parents #${a.id}+#${b.id})`);
    /* no birth toast — event log already shows it */
  }

  /* ─────────────────── SPAWN HELPERS ────────────────────────────────────── */
  function _spawnOrganism(parentId, traits, x, y, gen) {
    const org = new Organism(nextId++, parentId, traits, x, y, gen, tick);
    organisms.push(org);

    /* phylogeny node */
    phylo.nodes.set(org.id, {
      id: org.id, parentId, gen,
      traits: {...org.traits},
      alive: true, birthTick: tick, deathTick: -1,
      x: 0, y: 0,   // layout positions calculated in phylogeny-engine
    });
    if (gen > phylo.maxGen) phylo.maxGen = gen;

    return org;
  }

  function _spawnFood(type = 'nutrient') {
    food.push(new FoodParticle(
      GUtils.rand(10, worldW - 10),
      GUtils.rand(10, worldH - 10),
      type
    ));
  }

  /* ─────────────────── DEATH ──────────────────────────────────────────────── */
  function _kill(org, cause) {
    org.alive     = false;
    org.deathTick = tick;
    deathsPeriod++;

    const node = phylo.nodes.get(org.id);
    if (node) { node.alive = false; node.deathTick = tick; }

    org.events.push({ tick, type:'DEATH', desc:`Died (${cause})` });
    _log('DEATH', 'death', `#${org.id} died — ${cause} | age ${(org.age/60).toFixed(0)}s | ${org.kills} kills`);
    /* no death toast — event log already shows it */
  }

  /* ─────────────────── LIFE STAT UPDATE ──────────────────────────────────── */
  function _updateLifeStats(org, spd) {
    const LS = org.lifeStats;
    const bf = 0.25 + org.battery * 0.75;

    LS.m = GUtils.clamp(0.15 + spd * 0.35 * bf, 0, 1);
    LS.r = GUtils.clamp(0.4 + Math.sin(tick * 0.042 + org.id) * 0.3 + org.energy * 0.3, 0, 1);
    LS.g = GUtils.clamp(0.2 + (org.age / org.maxAge) * 0.8, 0, 1);
    LS.p = GUtils.clamp(LS.p + 0.0002 * bf, 0, 1);
    LS.e = GUtils.clamp(0.1 + (1 - org.energy) * 0.6, 0, 1);
    LS.s = GUtils.clamp(LS.s * 0.96 + (org.fightFlash > 0 ? 0.18 : 0), 0, 1);
    LS.n = GUtils.clamp(LS.n * 0.997, 0, 1);

    if (tick % 60 === 0) {
      for (const k of Object.keys(org.histData)) {
        org.histData[k].push(+(LS[k] || 0).toFixed(3));
        if (org.histData[k].length > 130) org.histData[k].shift();
      }
    }
  }

  /* ─────────────────── HISTORY SAMPLE ────────────────────────────────────── */
  function _sampleHistory() {
    const alive = organisms.filter(o => o.alive);
    const n     = alive.length;
    const avgGen   = n ? alive.reduce((a, o) => a + o.generation, 0) / n : 0;
    const avgEn    = n ? alive.reduce((a, o) => a + o.energy,     0) / n : 0;

    /* genetic diversity: entropy of hue distribution */
    const hueBins = new Array(12).fill(0);
    alive.forEach(o => hueBins[Math.floor(o.traits.hue / 30)]++);
    const entropy = hueBins.reduce((H, c) => {
      const p = c / (n || 1);
      return p > 0 ? H - p * Math.log2(p) : H;
    }, 0);

    history.population.push(n);
    history.avgGen.push(avgGen);
    history.avgEnergy.push(avgEn);
    history.births.push(birthsPeriod);
    history.deaths.push(deathsPeriod);
    history.diversity.push(entropy / Math.log2(12 + 1));   // normalised 0-1

    birthsPeriod = 0; deathsPeriod = 0;

    /* cap buffers */
    const MAX = 200;
    for (const k of Object.keys(history))
      if (history[k].length > MAX) history[k].splice(0, history[k].length - MAX);
  }

  /* ─────────────────── GLOBAL RANDOM EVENTS ──────────────────────────────── */
  const EVENTS = [
    {
      w: 22, name:'🌱 NUTRIENT BLOOM',
      fn() {
        for (let i = 0; i < 40; i++) _spawnFood();
        _log('EVENT', 'event', '🌱 NUTRIENT BLOOM — Nutrient levels surge across ecosystem');
        if (toastCb) toastCb('event', '🌱 NUTRIENT BLOOM');
      }
    },
    {
      w: 18, name:'☀ DROUGHT',
      fn() {
        const cut = Math.floor(food.length * 0.45);
        food.splice(0, cut);
        _log('EVENT', 'event', `☀ DROUGHT — ${cut} food sources destroyed`);
        if (toastCb) toastCb('event', '☀ DROUGHT — Food critically reduced');
      }
    },
    {
      w: 15, name:'🦠 EPIDEMIC',
      fn() {
        const alive = organisms.filter(o => o.alive);
        const n     = Math.ceil(alive.length * 0.35);
        GUtils.choice(alive.slice().sort(() => Math.random()-0.5).slice(0, n));
        alive.slice().sort(() => Math.random()-0.5).slice(0, n)
             .forEach(o => { o.energy = Math.max(0.08, o.energy - 0.28); });
        _log('EVENT', 'event', `🦠 EPIDEMIC — Pathogen strikes ${n} organisms`);
        if (toastCb) toastCb('event', '🦠 EPIDEMIC sweeping population');
      }
    },
    {
      w: 10, name:'☢ GAMMA RAY BURST',
      fn() {
        mutMult = 4.5;
        setTimeout(() => { mutMult = 1.0; }, 6000);
        _log('EVENT', 'event', '☢ GAMMA RAY BURST — Mutation rate ×4.5 for 6 s');
        if (toastCb) toastCb('event', '☢ GAMMA RAY BURST — High mutation!');
      }
    },
    {
      w: 14, name:'💨 OXYGEN SURGE',
      fn() {
        organisms.filter(o => o.alive)
                 .forEach(o => { o.energy  = Math.min(1, o.energy  + 0.16);
                                 o.battery = Math.min(1, o.battery + 0.12); });
        _log('EVENT', 'event', '💨 OXYGEN SURGE — All organisms gain energy');
        if (toastCb) toastCb('event', '💨 OXYGEN SURGE');
      }
    },
    {
      w: 5, name:'⚡ MASS EXTINCTION',
      fn() {
        const alive = organisms.filter(o => o.alive);
        const kill  = Math.floor(alive.length * 0.45);
        alive.slice().sort(() => Math.random()-0.5).slice(0, kill)
             .forEach(o => _kill(o, 'mass extinction'));
        _log('EVENT', 'event', `⚡ MASS EXTINCTION — ${kill} organisms perished`);
        if (toastCb) toastCb('event', `⚡ MASS EXTINCTION — ${kill} dead`);
      }
    },
  ];

  /* weighted random event selection */
  function _checkGlobalEvents() {
    if (tick % 480 !== 0 || Math.random() > 0.45) return;
    const total = EVENTS.reduce((s, e) => s + e.w, 0);
    let r = Math.random() * total;
    for (const ev of EVENTS) { r -= ev.w; if (r <= 0) { ev.fn(); return; } }
  }

  /* ─────────────────── LOGGING ────────────────────────────────────────────── */
  function _log(type, cssClass, msg) {
    eventLog.unshift({ tick, type, cssClass, msg, timeStr: (tick / 60).toFixed(1) + 's' });
    if (eventLog.length > 60) eventLog.pop();
  }

  /* ─────────────────── PUBLIC API ─────────────────────────────────────────── */
  return {
    init,
    tick:       () => tickSim(),
    pause:      () => { paused = !paused; },
    isPaused:   () => paused,

    getAll:     () => organisms,
    getAlive:   () => organisms.filter(o => o.alive),
    getFood:    () => food,
    getLog:     () => eventLog,
    getHistory: () => history,
    getPhylo:   () => phylo,
    getTick:    () => tick,
    getDims:    () => ({ w: worldW, h: worldH }),

    setDims(w, h)   { worldW = w; worldH = h; },

    /** Manually inject a nutrient burst at (x, y). */
    injectNutrients(x, y, n = 14) {
      for (let i = 0; i < n; i++)
        food.push(new FoodParticle(
          x + (Math.random()-0.5)*80,
          y + (Math.random()-0.5)*80,
          'nutrient'
        ));
    },

    /** Serialise entire ecosystem to one snapshot object. */
    serialise() {
      return {
        tick, worldW, worldH,
        organisms: organisms.map(o => o.serialise()),
        phyloNodes: [...phylo.nodes.values()],
        history: JSON.parse(JSON.stringify(history)),
      };
    },
  };
})();
