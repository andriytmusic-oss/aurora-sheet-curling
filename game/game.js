"use strict";
/*
 * Aurora Sheet — an original top-down curling game.
 * Complete match play: ends, hammer, guards, takeouts, sweeping, scoring,
 * an AI opponent that searches real simulated deliveries, local 2-player,
 * synthesized sound, and an attract/demo mode. No external assets or network.
 */
(() => {
  const canvas = document.getElementById("game");
  if (!canvas || !canvas.getContext) {
    const fb = document.getElementById("fallback");
    if (fb) fb.hidden = false;
    return;
  }
  const ctx = canvas.getContext("2d");
  const W = 1280, H = 720;

  /* ---------------- sheet geometry (logical pixels) ---------------- */
  const SHEET = { x0: 64, x1: 1216, y0: 148, y1: 612 };
  const CY = (SHEET.y0 + SHEET.y1) / 2;          // centre line
  const HACK = { x: 158, y: CY };                // delivery point
  const HOUSE = { x: 1042, y: CY };              // button
  const RINGS = [122, 82, 42, 15];               // 12ft, 8ft, 4ft, button
  const HOG_X = 884;                             // far hog line
  const BACK_X = HOUSE.x + RINGS[0];             // back line (tangent)
  const TEE_X = HOUSE.x;
  const STONE_R = 16;
  const STONES_PER_END = 8;

  /* ---------------- physics constants ---------------- */
  const FRICTION = 68;          // px/s^2 rolling deceleration on pebbled ice
  const SWEEP_FRICTION = 0.70;  // sweeping melts a film: far less friction
  const SWEEP_CURL = 0.3;       // ...and the stone runs straighter
  const RESTITUTION = 0.94;     // granite on granite is lively
  const STOP_SPEED = 7;
  const MIN_SPEED = 120, MAX_SPEED = 560;

  const TEAMS = [
    { id: 0, name: "Ember", short: "EMB", main: "#e2483d", dark: "#8f1f18", light: "#ff9a8a", glow: "rgba(226,72,61,.55)" },
    { id: 1, name: "Glacier", short: "GLA", main: "#1f8fd0", dark: "#0d4d78", light: "#9adcff", glow: "rgba(31,143,208,.55)" },
  ];

  /* ---------------- deterministic rng (pebble, demo, AI noise) ---------------- */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  let rng = mulberry32(20261230);

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);
  const lerp = (a, b, t) => a + (b - a) * t;

  /* ---------------- game state ---------------- */
  const S = {
    screen: "menu",            // menu | play | over
    mode: "ai",                // ai | 2p
    difficulty: 1,             // 0 club, 1 league, 2 championship
    totalEnds: 4,
    end: 1,
    hammer: 1,                 // team throwing last this end
    turnTeam: 0,
    thrown: [0, 0],
    stones: [],                // {x,y,vx,vy,spin,team,angle,moving,dead,fade,trail:[]}
    score: [0, 0],
    endScores: [],             // [{points, team}] per finished end
    phase: "aim",              // aim | charge | slide | ai | endcard | over
    aimAngle: 0,
    guidePower: 0.52,
    charge: 0, chargeDir: 1,
    spin: 0.45,
    sweeping: false,
    delivered: null,           // stone thrown this turn
    touched: false,            // delivered stone made contact
    message: "",
    subMessage: "",
    banner: null,              // {title, sub, t}
    paused: false,
    showHelp: false,
    muted: false,
    aiTimer: 0,
    aiPlan: null,
    endTimer: 0,
    time: 0,
    brushTrail: [],            // {x,y,angle,t} swept marks on the ice
    particles: [],
    demo: null,
    lastScorer: -1,
  };

  function resetMatch() {
    S.end = 1;
    S.score = [0, 0];
    S.endScores = [];
    S.hammer = 1; // Glacier (the AI in solo play) starts with hammer; Ember throws first
    startEnd();
  }

  function startEnd() {
    S.stones = [];
    S.thrown = [0, 0];
    S.turnTeam = 1 - S.hammer;
    S.phase = "aim";
    S.delivered = null;
    S.brushTrail = [];
    S.particles = [];
    resetAim();
    setMessage(
      `End ${S.end} of ${S.totalEnds} — ${TEAMS[S.turnTeam].name} to throw`,
      `${TEAMS[S.hammer].name} holds the hammer (last stone).`
    );
    maybeAiTurn();
  }

  function resetAim() {
    S.aimAngle = Math.atan2(HOUSE.y - HACK.y, HOUSE.x - HACK.x);
    S.charge = 0; S.chargeDir = 1;
  }

  function setMessage(m, sub) { S.message = m; S.subMessage = sub || ""; }
  function showBanner(title, sub) { S.banner = { title, sub: sub || "", t: 0 }; }

  function isHumanTurn() {
    return S.mode === "2p" || S.turnTeam === 0;
  }

  /* ---------------- physics ---------------- */
  function makeStone(team, x, y) {
    return {
      x, y, vx: 0, vy: 0, spin: 0, team, angle: rng() * Math.PI * 2,
      moving: false, dead: false, fade: 1, trail: [], id: Math.floor(rng() * 1e9),
    };
  }

  // One physics step over a stone list. Returns collision events.
  // opts: {sweeping: bool, deliveredId} — sweeping only helps the delivered stone.
  function stepPhysics(stones, dt, opts) {
    const events = [];
    for (const st of stones) {
      if (st.dead) continue;
      const sp = Math.hypot(st.vx, st.vy);
      if (sp <= 0) { st.moving = false; continue; }
      st.moving = true;
      const swept = opts && opts.sweeping && st.id === opts.deliveredId && sp > 45;
      // curl: lateral acceleration, stronger as the stone slows
      const curlK = 15 * clamp(230 / Math.max(sp, 55), 0.38, 1.55) * (swept ? SWEEP_CURL : 1);
      const px = -st.vy / sp, py = st.vx / sp; // right of travel for +spin
      st.vx += px * st.spin * curlK * dt;
      st.vy += py * st.spin * curlK * dt;
      // friction
      const sp2 = Math.hypot(st.vx, st.vy);
      const dec = FRICTION * (swept ? SWEEP_FRICTION : 1) * dt;
      if (sp2 <= Math.max(dec, STOP_SPEED * dt * 8) && sp2 < 26) {
        // ease to a stop instead of jittering
        const keep = Math.max(0, sp2 - dec * 2.2) / (sp2 || 1);
        st.vx *= keep; st.vy *= keep;
        if (Math.hypot(st.vx, st.vy) < STOP_SPEED) { st.vx = 0; st.vy = 0; st.moving = false; }
      } else {
        const keep = Math.max(0, sp2 - dec) / sp2;
        st.vx *= keep; st.vy *= keep;
      }
      st.x += st.vx * dt;
      st.y += st.vy * dt;
      st.angle += st.spin * dt * 1.9;
      st.spin *= Math.pow(0.55, dt); // rotation bleeds off slowly
    }
    // stone-stone collisions (equal mass)
    for (let i = 0; i < stones.length; i++) {
      const a = stones[i]; if (a.dead) continue;
      for (let j = i + 1; j < stones.length; j++) {
        const b = stones[j]; if (b.dead) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        const d2 = dx * dx + dy * dy, min = STONE_R * 2;
        if (d2 >= min * min || d2 === 0) continue;
        const d = Math.sqrt(d2), nx = dx / d, ny = dy / d;
        const overlap = (min - d) / 2;
        a.x -= nx * overlap; a.y -= ny * overlap;
        b.x += nx * overlap; b.y += ny * overlap;
        const rvx = b.vx - a.vx, rvy = b.vy - a.vy;
        const along = rvx * nx + rvy * ny;
        if (along < 0) {
          const imp = -(1 + RESTITUTION) * along / 2;
          a.vx -= imp * nx; a.vy -= imp * ny;
          b.vx += imp * nx; b.vy += imp * ny;
          // a whisper of spin transfer on a glancing hit
          const tang = rvx * -ny + rvy * nx;
          a.spin = clamp(a.spin + tang * 0.0012, -1, 1);
          b.spin = clamp(b.spin - tang * 0.0012, -1, 1);
          a.moving = b.moving = true;
          events.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, force: Math.abs(along) });
        }
      }
    }
    return events;
  }

  function outOfPlay(st) {
    return st.y < SHEET.y0 - 4 || st.y > SHEET.y1 + 4 ||
           st.x > BACK_X + STONE_R || st.x < SHEET.x0 - 10;
  }

  function anyMoving(stones) {
    return stones.some((s) => !s.dead && (Math.abs(s.vx) > 0 || Math.abs(s.vy) > 0));
  }

  // Simulate a delivery on a clone; used for the aim guide and the AI search.
  function simulate(stones, team, angle, power, spin, sweep) {
    const sim = stones.filter((s) => !s.dead).map((s) => ({ ...s, trail: [] }));
    const speed = lerp(MIN_SPEED, MAX_SPEED, power);
    const shot = makeStone(team, HACK.x, HACK.y);
    shot.vx = Math.cos(angle) * speed;
    shot.vy = Math.sin(angle) * speed;
    shot.spin = spin; shot.moving = true;
    sim.push(shot);
    const path = [];
    const dt = 1 / 60;
    let touched = false;
    for (let t = 0; t < 14; t += dt) {
      const ev = stepPhysics(sim, dt, { sweeping: !!sweep, deliveredId: shot.id });
      if (ev.length) touched = true;
      if (path.length === 0 || dist(shot.x, shot.y, path[path.length - 1].x, path[path.length - 1].y) > 26) {
        path.push({ x: shot.x, y: shot.y });
      }
      for (const s of sim) if (!s.dead && outOfPlay(s)) { s.dead = true; s.vx = s.vy = 0; }
      if (!anyMoving(sim)) break;
    }
    if (!shot.dead && !touched && shot.x < HOG_X) shot.dead = true; // hog-line rule
    return { stones: sim, shot, path, touched };
  }

  /* ---------------- scoring ---------------- */
  function endScore(stones) {
    const inHouse = stones
      .filter((s) => !s.dead && dist(s.x, s.y, HOUSE.x, HOUSE.y) <= RINGS[0] + STONE_R)
      .map((s) => ({ team: s.team, d: dist(s.x, s.y, HOUSE.x, HOUSE.y) }))
      .sort((a, b) => a.d - b.d);
    if (!inHouse.length) return { team: -1, points: 0, shotDist: Infinity };
    const best = inHouse[0];
    let points = 0;
    for (const s of inHouse) {
      if (s.team === best.team) points++;
      else break;
    }
    return { team: best.team, points, shotDist: best.d };
  }

  // Positional value of a stone layout for `team` (AI evaluation).
  function evaluate(stones, team) {
    const sc = endScore(stones);
    let v = 0;
    if (sc.team === team) v += sc.points * 130;
    else if (sc.team !== -1) v -= sc.points * 130;
    for (const s of stones) {
      if (s.dead) continue;
      const d = dist(s.x, s.y, HOUSE.x, HOUSE.y);
      const sign = s.team === team ? 1 : -1;
      if (d <= RINGS[0] + STONE_R) v += sign * (150 - d) * 0.55;
      // guards: stones parked on the centre line in front of the house
      else if (s.x > HOG_X - 30 && s.x < HOUSE.x - 60 && Math.abs(s.y - CY) < 64) {
        v += sign * 26;
      }
    }
    return v;
  }

  /* ---------------- delivery & turn flow ---------------- */
  function deliver(team, angle, power, spin) {
    const speed = lerp(MIN_SPEED, MAX_SPEED, power);
    const st = makeStone(team, HACK.x, HACK.y);
    st.vx = Math.cos(angle) * speed;
    st.vy = Math.sin(angle) * speed;
    st.spin = spin;
    st.moving = true;
    S.stones.push(st);
    S.delivered = st;
    S.touched = false;
    S.thrown[team]++;
    S.phase = "slide";
    S.sweeping = false;
    playSlideStart();
    const kind = power > 0.82 ? "takeout weight" : power > 0.66 ? "hit weight" :
                 power > 0.46 ? "draw weight" : "guard weight";
    setMessage(
      `${TEAMS[team].name} delivers — ${kind}`,
      isHumanTurn() ? "Hold mouse / Space / S to sweep: farther and straighter." : ""
    );
  }

  function finishTurn() {
    // remove out-of-play stones and apply the hog-line rule to the delivery
    for (const s of S.stones) {
      if (!s.dead && outOfPlay(s)) s.dead = true;
    }
    if (S.delivered && !S.delivered.dead && !S.touched && S.delivered.x < HOG_X) {
      S.delivered.dead = true;
      setMessage("Hogged — the stone never crossed the hog line, so it comes off.", "");
    }
    S.delivered = null;
    S.sweeping = false;
    stopSlideSound();

    const done = S.thrown[0] >= STONES_PER_END && S.thrown[1] >= STONES_PER_END;
    if (done) { finishEnd(); return; }
    S.turnTeam = 1 - S.turnTeam;
    // a team that has thrown all its stones yields the rest of the end
    if (S.thrown[S.turnTeam] >= STONES_PER_END) S.turnTeam = 1 - S.turnTeam;
    S.phase = "aim";
    resetAim();
    const sc = endScore(S.stones);
    const left = STONES_PER_END - S.thrown[S.turnTeam];
    setMessage(
      `${TEAMS[S.turnTeam].name} to throw — ${left} stone${left === 1 ? "" : "s"} left`,
      sc.team === -1 ? "House is empty: first stone in counts." :
        `${TEAMS[sc.team].name} is counting ${sc.points}.`
    );
    maybeAiTurn();
  }

  function finishEnd() {
    const sc = endScore(S.stones);
    S.endScores.push({ team: sc.team, points: sc.points });
    if (sc.team !== -1) {
      S.score[sc.team] += sc.points;
      S.lastScorer = sc.team;
      // hammer passes to the team that did not score
      S.hammer = 1 - sc.team;
      showBanner(
        `${TEAMS[sc.team].name} scores ${sc.points}`,
        `End ${S.end} done — ${TEAMS[0].name} ${S.score[0]} : ${S.score[1]} ${TEAMS[1].name}`
      );
      playChime(sc.team === 0);
    } else {
      showBanner("Blank end", `No score — ${TEAMS[S.hammer].name} keeps the hammer.`);
    }
    S.phase = "endcard";
    S.endTimer = 0;
  }

  function advanceAfterEnd() {
    if (S.end >= S.totalEnds) {
      // tie after the last end: one extra end decides it
      if (S.score[0] === S.score[1]) {
        S.totalEnds++;
        S.end++;
        showBanner("Tied match", "One extra end to decide it.");
        startEnd();
        return;
      }
      S.screen = "over";
      S.phase = "over";
      const winner = S.score[0] > S.score[1] ? 0 : 1;
      showBanner(
        `${TEAMS[winner].name} wins ${S.score[winner]} : ${S.score[1 - winner]}`,
        S.mode === "ai" ? (winner === 0 ? "You took the sheet. Rematch?" : "The sheet goes to Glacier. Rematch?") : "Rematch?"
      );
      return;
    }
    S.end++;
    startEnd();
  }

  /* ---------------- AI opponent ---------------- */
  function maybeAiTurn() {
    if (S.screen !== "play" || S.mode !== "ai" || S.turnTeam !== 1 || S.phase !== "aim") return;
    S.phase = "ai";
    S.aiTimer = 0;
    S.aiPlan = null;
    setMessage("Glacier is reading the ice…", "It simulates hundreds of deliveries before choosing.");
  }

  function planAiShot() {
    const team = 1;
    const baseAngle = Math.atan2(HOUSE.y - HACK.y, HOUSE.x - HACK.x);
    const candidates = [];
    // grid search over line, weight and turn, scored by real simulation
    for (let da = -0.055; da <= 0.0551; da += 0.0092) {
      for (let power = 0.30; power <= 1.001; power += 0.05) {
        for (const spin of [-0.65, -0.3, 0, 0.3, 0.65]) {
          candidates.push({ angle: baseAngle + da, power, spin });
        }
      }
    }
    // plus precise lines at the opponent's shot stone and at the button
    const opp = S.stones.filter((s) => !s.dead && s.team === 0)
      .sort((a, b) => dist(a.x, a.y, HOUSE.x, HOUSE.y) - dist(b.x, b.y, HOUSE.x, HOUSE.y))[0];
    const targets = [{ x: HOUSE.x, y: HOUSE.y }];
    if (opp) targets.push({ x: opp.x, y: opp.y }, { x: opp.x - 30, y: opp.y });
    for (const t of targets) {
      const a = Math.atan2(t.y - HACK.y, t.x - HACK.x);
      for (let da = -0.02; da <= 0.0201; da += 0.01) {
        for (let power = 0.38; power <= 1.001; power += 0.045) {
          for (const spin of [-0.4, 0, 0.4]) candidates.push({ angle: a + da, power, spin });
        }
      }
    }
    const scored = candidates.map((c) => {
      const sim = simulate(S.stones, team, c.angle, c.power, c.spin, false);
      let v = evaluate(sim.stones, team);
      if (sim.shot.dead) v -= 55;              // wasting a stone is bad
      if (!sim.touched && sim.shot.x < HOG_X) v -= 80;
      return { ...c, v };
    }).sort((a, b) => b.v - a.v);

    const noise = [0.02, 0.0075, 0.0028][S.difficulty];
    const pool = S.difficulty === 0 ? scored.slice(0, 60) :
                 S.difficulty === 1 ? scored.slice(0, 14) : scored.slice(0, 4);
    const pick = pool[Math.floor(rng() * pool.length)] || scored[0];
    return {
      angle: pick.angle + (rng() * 2 - 1) * noise,
      power: clamp(pick.power + (rng() * 2 - 1) * noise * 1.6, 0.05, 1),
      spin: clamp(pick.spin + (rng() * 2 - 1) * noise * 4, -1, 1),
      sweep: pick.power < 0.58 && rng() < 0.75,
    };
  }

  /* ---------------- synthesized sound ---------------- */
  let audio = null, slideGain = null, slideSrc = null;
  function ensureAudio() {
    if (audio || S.muted) return;
    try {
      audio = new (window.AudioContext || window.webkitAudioContext)();
    } catch (e) { audio = null; }
  }
  function noiseBuffer() {
    const len = audio.sampleRate * 1.2;
    const buf = audio.createBuffer(1, len, audio.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) { // brownish noise: ice rumble
      const white = Math.random() * 2 - 1;
      last = (last + 0.04 * white) / 1.04;
      d[i] = last * 3.2;
    }
    return buf;
  }
  function playSlideStart() {
    ensureAudio();
    if (!audio || S.muted) return;
    stopSlideSound();
    slideSrc = audio.createBufferSource();
    slideSrc.buffer = noiseBuffer();
    slideSrc.loop = true;
    const filter = audio.createBiquadFilter();
    filter.type = "lowpass"; filter.frequency.value = 420;
    slideGain = audio.createGain();
    slideGain.gain.value = 0.0;
    slideSrc.connect(filter).connect(slideGain).connect(audio.destination);
    slideSrc.start();
  }
  function stopSlideSound() {
    if (slideSrc) { try { slideSrc.stop(); } catch (e) { /* already stopped */ } slideSrc = null; }
    slideGain = null;
  }
  function playClack(force) {
    if (!audio || S.muted) return;
    const t = audio.currentTime;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(1900 + Math.random() * 500, t);
    osc.frequency.exponentialRampToValueAtTime(700, t + 0.07);
    gain.gain.setValueAtTime(clamp(force / 900, 0.04, 0.4), t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
    osc.connect(gain).connect(audio.destination);
    osc.start(t); osc.stop(t + 0.12);
  }
  function playChime(good) {
    ensureAudio();
    if (!audio || S.muted) return;
    const notes = good ? [523.25, 659.25, 783.99] : [392, 329.63];
    notes.forEach((f, i) => {
      const t = audio.currentTime + i * 0.13;
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = "sine"; osc.frequency.value = f;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.16, t + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
      osc.connect(gain).connect(audio.destination);
      osc.start(t); osc.stop(t + 0.55);
    });
  }

  /* ---------------- rendering ---------------- */
  // pre-rendered pebbled ice
  const iceCanvas = document.createElement("canvas");
  iceCanvas.width = W; iceCanvas.height = H;
  (function paintIce() {
    const c = iceCanvas.getContext("2d");
    const g = c.createLinearGradient(SHEET.x0, 0, SHEET.x1, 0);
    g.addColorStop(0, "#dceefb");
    g.addColorStop(0.45, "#eef7ff");
    g.addColorStop(1, "#d7e9f8");
    c.fillStyle = g;
    c.fillRect(SHEET.x0, SHEET.y0, SHEET.x1 - SHEET.x0, SHEET.y1 - SHEET.y0);
    const r = mulberry32(777);
    for (let i = 0; i < 5200; i++) { // pebble
      const x = SHEET.x0 + r() * (SHEET.x1 - SHEET.x0);
      const y = SHEET.y0 + r() * (SHEET.y1 - SHEET.y0);
      c.fillStyle = r() > 0.5 ? "rgba(255,255,255,.5)" : "rgba(120,165,205,.28)";
      c.beginPath(); c.arc(x, y, 0.6 + r() * 1.5, 0, Math.PI * 2); c.fill();
    }
    c.strokeStyle = "rgba(140,180,220,.20)";
    for (let i = 0; i < 46; i++) { // skate scratches
      const x = SHEET.x0 + r() * (SHEET.x1 - SHEET.x0);
      const y = SHEET.y0 + r() * (SHEET.y1 - SHEET.y0);
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(x, y);
      c.quadraticCurveTo(x + 40 + r() * 90, y + (r() - 0.5) * 26, x + 110 + r() * 160, y + (r() - 0.5) * 40);
      c.stroke();
    }
    // soft sheen down the middle
    const sheen = c.createLinearGradient(0, SHEET.y0, 0, SHEET.y1);
    sheen.addColorStop(0, "rgba(255,255,255,0)");
    sheen.addColorStop(0.5, "rgba(255,255,255,.20)");
    sheen.addColorStop(1, "rgba(255,255,255,0)");
    c.fillStyle = sheen;
    c.fillRect(SHEET.x0, SHEET.y0, SHEET.x1 - SHEET.x0, SHEET.y1 - SHEET.y0);
  })();

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawArena() {
    // night arena + aurora ribbons
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, "#081c33");
    sky.addColorStop(0.55, "#0d2c4a");
    sky.addColorStop(1, "#07182b");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);
    const t = S.time;
    for (let band = 0; band < 3; band++) {
      ctx.beginPath();
      for (let x = 0; x <= W; x += 16) {
        const y = 26 + band * 22 + Math.sin(x * 0.006 + t * 0.35 + band * 1.7) * 15 +
                  Math.sin(x * 0.017 - t * 0.22 + band) * 6;
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = ["rgba(64,224,170,.30)", "rgba(80,180,255,.22)", "rgba(170,120,255,.16)"][band];
      ctx.lineWidth = 13 - band * 3;
      ctx.lineCap = "round";
      ctx.stroke();
    }
    // boards around the sheet
    ctx.fillStyle = "#123a5e";
    roundRect(SHEET.x0 - 14, SHEET.y0 - 14, SHEET.x1 - SHEET.x0 + 28, SHEET.y1 - SHEET.y0 + 28, 16);
    ctx.fill();
    ctx.strokeStyle = "rgba(150,205,255,.55)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.drawImage(iceCanvas, 0, 0);
  }

  function drawSheetMarkings() {
    ctx.save();
    ctx.beginPath();
    ctx.rect(SHEET.x0, SHEET.y0, SHEET.x1 - SHEET.x0, SHEET.y1 - SHEET.y0);
    ctx.clip();
    // house rings
    const ringColors = ["#14608f", "#ffffff", "#d84a3a", "#ffffff"];
    for (let i = 0; i < RINGS.length; i++) {
      ctx.beginPath();
      ctx.arc(HOUSE.x, HOUSE.y, RINGS[i], 0, Math.PI * 2);
      ctx.fillStyle = ringColors[i];
      ctx.fill();
      ctx.strokeStyle = "rgba(20,60,95,.35)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(HOUSE.x, HOUSE.y, 5, 0, Math.PI * 2);
    ctx.fillStyle = "#d84a3a"; ctx.fill();
    // lines
    const line = (x, color, width, dash) => {
      ctx.beginPath();
      ctx.setLineDash(dash || []);
      ctx.moveTo(x, SHEET.y0); ctx.lineTo(x, SHEET.y1);
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke();
      ctx.setLineDash([]);
    };
    line(HOG_X, "rgba(216,74,58,.85)", 5);
    line(TEE_X, "rgba(20,80,130,.55)", 2.5);
    line(BACK_X, "rgba(20,80,130,.55)", 2.5);
    line(HACK.x, "rgba(20,80,130,.35)", 2, [7, 7]);
    // centre line
    ctx.beginPath();
    ctx.moveTo(SHEET.x0, CY); ctx.lineTo(SHEET.x1, CY);
    ctx.strokeStyle = "rgba(20,80,130,.30)"; ctx.lineWidth = 2; ctx.stroke();
    // hack
    ctx.fillStyle = "#274b6b";
    roundRect(HACK.x - 16, CY - 5, 32, 10, 4); ctx.fill();
    // labels
    ctx.fillStyle = "rgba(18,64,102,.75)";
    ctx.font = "700 13px 'Segoe UI', system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("HOG LINE", HOG_X, SHEET.y0 + 20);
    ctx.fillText("TEE", TEE_X, SHEET.y1 - 12);
    ctx.fillText("BACK", BACK_X, SHEET.y0 + 20);
    ctx.fillText("HACK", HACK.x, CY + 34);
    ctx.restore();
  }

  function drawBrushTrail() {
    // swept path: two glossy streaks with brush hatching, fading with age
    for (const m of S.brushTrail) {
      const a = clamp(0.5 - m.t * 0.028, 0, 0.5);
      if (a <= 0) continue;
      ctx.save();
      ctx.translate(m.x, m.y);
      ctx.rotate(m.angle);
      ctx.fillStyle = `rgba(255,255,255,${a})`;
      ctx.fillRect(-14, -17, 28, 9);
      ctx.fillRect(-14, 8, 28, 9);
      ctx.strokeStyle = `rgba(90,150,200,${a * 0.9})`;
      ctx.lineWidth = 1.4;
      for (let i = -12; i <= 12; i += 6) {
        ctx.beginPath(); ctx.moveTo(i, -17); ctx.lineTo(i + 4, -8); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(i, 8); ctx.lineTo(i + 4, 17); ctx.stroke();
      }
      ctx.restore();
    }
  }

  function drawStone(st) {
    const team = TEAMS[st.team];
    ctx.save();
    ctx.globalAlpha = st.fade;
    // shadow
    ctx.beginPath();
    ctx.ellipse(st.x + 3, st.y + 6, STONE_R + 2, STONE_R - 3, 0, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(15,45,75,.30)";
    ctx.fill();
    // granite body
    const g = ctx.createRadialGradient(st.x - 6, st.y - 7, 3, st.x, st.y, STONE_R + 2);
    g.addColorStop(0, "#f4f7fa");
    g.addColorStop(0.55, "#c3cedb");
    g.addColorStop(1, "#7e8fa3");
    ctx.beginPath();
    ctx.arc(st.x, st.y, STONE_R, 0, Math.PI * 2);
    ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = "rgba(40,60,85,.55)"; ctx.lineWidth = 1.4; ctx.stroke();
    // running band
    ctx.beginPath();
    ctx.arc(st.x, st.y, STONE_R - 3.5, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(90,110,135,.5)"; ctx.lineWidth = 2; ctx.stroke();
    // coloured top + handle, rotating with the stone
    ctx.beginPath();
    ctx.arc(st.x, st.y, 10.5, 0, Math.PI * 2);
    const tg = ctx.createRadialGradient(st.x - 4, st.y - 4, 2, st.x, st.y, 11);
    tg.addColorStop(0, team.light);
    tg.addColorStop(1, team.dark);
    ctx.fillStyle = tg; ctx.fill();
    ctx.save();
    ctx.translate(st.x, st.y);
    ctx.rotate(st.angle);
    ctx.fillStyle = team.main;
    roundRect(-9, -3.2, 18, 6.4, 3.2); ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,.75)";
    roundRect(-9, -3.2, 18, 2.2, 1.1); ctx.fill();
    ctx.restore();
    ctx.restore();
  }

  function drawTrailsAndParticles() {
    for (const st of S.stones) {
      if (st.trail.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(st.trail[0].x, st.trail[0].y);
      for (const p of st.trail) ctx.lineTo(p.x, p.y);
      ctx.strokeStyle = TEAMS[st.team].glow.replace(/[\d.]+\)$/, "0.20)");
      ctx.lineWidth = 5; ctx.lineCap = "round"; ctx.stroke();
    }
    for (const p of S.particles) {
      ctx.globalAlpha = clamp(1 - p.t / p.life, 0, 1);
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawSweeper() {
    const st = S.delivered;
    if (!st || st.dead || S.phase !== "slide") return;
    const sp = Math.hypot(st.vx, st.vy);
    if (sp < 30) return;
    const ux = st.vx / sp, uy = st.vy / sp;
    const bx = st.x + ux * (STONE_R + 16), by = st.y + uy * (STONE_R + 16);
    const wiggle = S.sweeping ? Math.sin(S.time * 34) * 9 : Math.sin(S.time * 6) * 3;
    const px = -uy, py = ux;
    ctx.save();
    ctx.translate(bx + px * wiggle, by + py * wiggle);
    ctx.rotate(Math.atan2(uy, ux));
    // brush head
    ctx.fillStyle = S.sweeping ? "#ffb020" : "#8fb8d8";
    roundRect(-4, -19, 9, 38, 4); ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,.85)";
    for (let i = -16; i <= 16; i += 5) ctx.fillRect(4, i, 5, 2.4);
    // handle back toward the thrower
    ctx.strokeStyle = "#5a4326";
    ctx.lineWidth = 4; ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(-4, 0); ctx.lineTo(-46, -14); ctx.stroke();
    ctx.restore();
    if (S.sweeping) {
      ctx.fillStyle = "rgba(255,176,32,.92)";
      ctx.font = "800 15px 'Segoe UI', system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("SWEEP!", bx, by - 34);
    }
  }

  function drawAimGuide() {
    if (S.phase !== "aim" && S.phase !== "charge") return;
    if (!isHumanTurn() || S.screen !== "play") return;
    const power = S.phase === "charge" ? S.charge : S.guidePower;
    const sim = simulate(S.stones, S.turnTeam, S.aimAngle, power, S.spin, false);
    ctx.save();
    sim.path.forEach((p, i) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, i % 2 ? 3 : 4.2, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,255,255,${0.85 - i * 0.022})`;
      ctx.fill();
      ctx.strokeStyle = "rgba(20,80,130,.5)"; ctx.lineWidth = 1; ctx.stroke();
    });
    // ghost of where the stone would finish
    if (!sim.shot.dead) {
      ctx.beginPath();
      ctx.arc(sim.shot.x, sim.shot.y, STONE_R, 0, Math.PI * 2);
      ctx.strokeStyle = TEAMS[S.turnTeam].main;
      ctx.lineWidth = 2.4;
      ctx.setLineDash([6, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
    // stone waiting in the hack
    drawStone({ x: HACK.x, y: HACK.y, team: S.turnTeam, angle: S.aimAngle, fade: 1, trail: [] });
  }

  /* ---------------- HUD, menus, buttons ---------------- */
  let buttons = [];
  function button(id, x, y, w, h, label, opts) {
    const o = opts || {};
    buttons.push({ id, x, y, w, h });
    ctx.save();
    roundRect(x, y, w, h, 10);
    ctx.fillStyle = o.primary ? "#ffb020" : "rgba(16,52,86,.88)";
    ctx.fill();
    ctx.strokeStyle = o.primary ? "#ffe1a0" : "rgba(150,205,255,.6)";
    ctx.lineWidth = 1.6; ctx.stroke();
    ctx.fillStyle = o.primary ? "#3a2403" : "#eaf4ff";
    ctx.font = `${o.primary ? 800 : 700} ${o.font || 16}px 'Segoe UI', system-ui, sans-serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(label, x + w / 2, y + h / 2 + 1);
    ctx.restore();
  }

  function drawHud() {
    // top bar: title, end, hammer, score
    ctx.save();
    ctx.fillStyle = "rgba(6,24,42,.82)";
    roundRect(18, 14, W - 36, 104, 14); ctx.fill();
    ctx.strokeStyle = "rgba(150,205,255,.35)"; ctx.lineWidth = 1.4; ctx.stroke();

    ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 30px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("AURORA SHEET", 38, 56);
    ctx.fillStyle = "#9adcff";
    ctx.font = "700 14px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("C U R L I N G", 40, 80);

    // score blocks
    TEAMS.forEach((team, i) => {
      const x = 430 + i * 250;
      ctx.fillStyle = "rgba(255,255,255,.07)";
      roundRect(x, 26, 228, 80, 12); ctx.fill();
      ctx.beginPath(); ctx.arc(x + 30, 56, 15, 0, Math.PI * 2);
      ctx.fillStyle = team.main; ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.font = "800 19px 'Segoe UI', system-ui, sans-serif";
      ctx.fillText(team.name.toUpperCase(), x + 56, 52);
      ctx.font = "700 13px 'Segoe UI', system-ui, sans-serif";
      ctx.fillStyle = "#bcd9f2";
      const role = S.mode === "ai" ? (i === 0 ? "You" : "AI") : `Player ${i + 1}`;
      ctx.fillText(role + (S.hammer === i ? "  ·  🔨 hammer" : ""), x + 56, 74);
      ctx.textAlign = "right";
      ctx.fillStyle = "#ffffff";
      ctx.font = "900 44px 'Segoe UI', system-ui, sans-serif";
      ctx.fillText(String(S.score[i]), x + 208, 78);
      ctx.textAlign = "left";
      // stones remaining pips
      for (let sIdx = 0; sIdx < STONES_PER_END; sIdx++) {
        ctx.beginPath();
        ctx.arc(x + 24 + sIdx * 17, 96, 5.5, 0, Math.PI * 2);
        ctx.fillStyle = sIdx < S.thrown[i] ? "rgba(255,255,255,.18)" : team.main;
        ctx.fill();
      }
    });

    ctx.fillStyle = "#ffffff";
    ctx.font = "900 24px 'Segoe UI', system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(`END ${Math.min(S.end, S.totalEnds)} / ${S.totalEnds}`, 1032, 56);
    ctx.font = "700 13px 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = "#bcd9f2";
    const sc = endScore(S.stones);
    ctx.fillText(
      sc.team === -1 ? "house empty" : `${TEAMS[sc.team].name} counting ${sc.points}`,
      1032, 80
    );
    // per-end score strip
    ctx.font = "700 12px 'Segoe UI', system-ui, sans-serif";
    let strip = S.endScores.map((e, i) =>
      `E${i + 1}: ${e.team === -1 ? "—" : TEAMS[e.team].short + " " + e.points}`).join("   ");
    ctx.fillText(strip || "no ends finished yet", 1032, 100);
    ctx.restore();

    // bottom control bar
    ctx.save();
    ctx.fillStyle = "rgba(6,24,42,.82)";
    roundRect(18, 626, W - 36, 80, 14); ctx.fill();
    ctx.strokeStyle = "rgba(150,205,255,.35)"; ctx.lineWidth = 1.4; ctx.stroke();

    ctx.textAlign = "left";
    ctx.fillStyle = "#ffffff";
    ctx.font = "800 18px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText(S.message || "", 38, 656);
    ctx.fillStyle = "#bcd9f2";
    ctx.font = "600 14px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText(S.subMessage || "", 38, 680);

    // power meter
    const px = 742, py = 646, pw = 250, ph = 18;
    const power = S.phase === "charge" ? S.charge : S.guidePower;
    ctx.fillStyle = "rgba(255,255,255,.14)";
    roundRect(px, py, pw, ph, 9); ctx.fill();
    const pg = ctx.createLinearGradient(px, 0, px + pw, 0);
    pg.addColorStop(0, "#39d0a5"); pg.addColorStop(0.62, "#ffb020"); pg.addColorStop(1, "#e2483d");
    ctx.fillStyle = pg;
    if (power > 0.01) { roundRect(px, py, pw * power, ph, 9); ctx.fill(); }
    ctx.fillStyle = "#eaf4ff";
    ctx.font = "800 12px 'Segoe UI', system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(S.phase === "charge" ? "RELEASE TO DELIVER" : "POWER  (hold mouse / Space)", px + pw / 2, py - 6);
    // draw-weight marker
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(px + pw * 0.52 - 1, py - 3, 2, ph + 6);

    // spin indicator
    const sx = 742, sy = 688;
    ctx.textAlign = "left";
    ctx.font = "800 12px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("CURL", sx, sy + 4);
    ctx.strokeStyle = "rgba(255,255,255,.4)"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(sx + 52, sy); ctx.lineTo(sx + 202, sy); ctx.stroke();
    ctx.beginPath();
    ctx.arc(sx + 127 + S.spin * 72, sy, 8, 0, Math.PI * 2);
    ctx.fillStyle = "#9adcff"; ctx.fill();
    ctx.fillStyle = "#bcd9f2";
    ctx.fillText("◀ A", sx + 52, sy + 18);
    ctx.textAlign = "right";
    ctx.fillText("D ▶", sx + 202, sy + 18);
    ctx.restore();

    button("spin-", 1010, 640, 44, 40, "↺", { font: 20 });
    button("spin+", 1062, 640, 44, 40, "↻", { font: 20 });
    button("help", 1114, 640, 44, 40, "?", { font: 20 });
    button("sound", 1166, 640, 44, 40, S.muted ? "🔇" : "🔊", { font: 17 });
    button("menu", 1010, 682, 96, 22, "MENU", { font: 12 });
    button("restart", 1114, 682, 96, 22, "RESTART", { font: 12 });
  }

  function drawBanner() {
    if (!S.banner) return;
    const t = S.banner.t;
    const alpha = t < 0.25 ? t / 0.25 : t > 2.6 ? clamp((3.2 - t) / 0.6, 0, 1) : 1;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = "rgba(6,24,42,.88)";
    roundRect(W / 2 - 330, 236, 660, 128, 18); ctx.fill();
    ctx.strokeStyle = "#ffb020"; ctx.lineWidth = 2.4; ctx.stroke();
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 42px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText(S.banner.title, W / 2, 296);
    ctx.fillStyle = "#bcd9f2";
    ctx.font = "700 18px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText(S.banner.sub, W / 2, 332);
    ctx.restore();
  }

  function drawMenu() {
    ctx.save();
    ctx.fillStyle = "rgba(4,16,30,.55)";
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 76px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("AURORA SHEET", W / 2, 168);
    ctx.fillStyle = "#9adcff";
    ctx.font = "800 22px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("C U R L I N G   U N D E R   T H E   N O R T H E R N   L I G H T S", W / 2, 206);
    ctx.fillStyle = "#dceefb";
    ctx.font = "600 18px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("Draw, guard, freeze and take out. Sweep hard. Closest stone scores — every stone closer than theirs counts.", W / 2, 244);
    ctx.restore();

    const diffNames = ["Club", "League", "Championship"];
    button("play-ai", W / 2 - 190, 292, 380, 62, "▶  PLAY vs AI  (Glacier)", { primary: true, font: 21 });
    button("play-2p", W / 2 - 190, 368, 380, 54, "👥  2 PLAYERS, SAME SHEET", { font: 18 });
    button("difficulty", W / 2 - 190, 436, 184, 48, `AI: ${diffNames[S.difficulty]}`, { font: 16 });
    button("ends", W / 2 + 6, 436, 184, 48, `Ends: ${S.totalEnds}`, { font: 16 });
    button("help", W / 2 - 190, 498, 380, 48, "HOW TO PLAY", { font: 16 });

    ctx.save();
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(220,238,251,.85)";
    ctx.font = "600 15px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("Mouse aims · hold & release sets weight · A/D curls the stone · hold to sweep while it slides", W / 2, 596);
    ctx.restore();
  }

  function drawHelp() {
    ctx.save();
    ctx.fillStyle = "rgba(4,16,30,.78)";
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "rgba(8,32,56,.97)";
    roundRect(240, 92, 800, 536, 18); ctx.fill();
    ctx.strokeStyle = "#ffb020"; ctx.lineWidth = 2; ctx.stroke();
    ctx.textAlign = "left";
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 34px 'Segoe UI', system-ui, sans-serif";
    ctx.fillText("How to play", 286, 150);
    ctx.font = "600 17.5px 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = "#dceefb";
    const lines = [
      "Each end, both teams throw 8 stones, alternating. The team with",
      "the hammer throws last — that is the big advantage.",
      "",
      "AIM      Move the mouse (or ← →). The dotted line previews the",
      "           stone's path at the guide power (↑ ↓ adjusts it).",
      "WEIGHT  Hold mouse or Space to charge, release to deliver.",
      "           The white tick on the meter is draw weight to the button.",
      "CURL     A / D (or ↺ ↻) sets the turn. More turn, more curl —",
      "           and the curl bites hardest as the stone slows down.",
      "SWEEP   While your stone slides, hold mouse / Space / S.",
      "           Sweeping makes it run farther and straighter.",
      "",
      "SCORING  Only one team scores per end: one point for every stone",
      "           in the house closer to the button than the opponent's best.",
      "RULES    A stone that stops short of the hog line without touching",
      "           another stone is removed. Stones leaving the sheet are out.",
      "           The team that scores gives up the hammer next end;",
      "           a blank end keeps it where it is.",
    ];
    lines.forEach((ln, i) => ctx.fillText(ln, 286, 192 + i * 24));
    ctx.restore();
    button("close-help", W / 2 - 110, 648, 220, 48, "BACK TO THE ICE", { primary: true, font: 16 });
  }

  function drawOver() {
    drawBanner();
    button("rematch", W / 2 - 260, 420, 240, 56, "↻  REMATCH", { primary: true, font: 19 });
    button("menu", W / 2 + 20, 420, 240, 56, "MENU", { font: 19 });
  }

  function render() {
    buttons = [];
    drawArena();
    drawSheetMarkings();
    drawBrushTrail();
    drawTrailsAndParticles();
    const sorted = [...S.stones].sort((a, b) => a.y - b.y);
    for (const st of sorted) if (!st.dead || st.fade > 0) drawStone(st);
    drawSweeper();
    if (S.screen === "play") drawAimGuide();
    if (S.screen !== "menu") drawHud();
    if (S.screen === "menu") drawMenu();
    if (S.screen === "over") drawOver();
    else drawBanner();
    if (S.paused && S.screen === "play") {
      ctx.save();
      ctx.fillStyle = "rgba(4,16,30,.6)"; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#fff"; ctx.textAlign = "center";
      ctx.font = "900 52px 'Segoe UI', system-ui, sans-serif";
      ctx.fillText("PAUSED", W / 2, H / 2);
      ctx.font = "700 18px 'Segoe UI', system-ui, sans-serif";
      ctx.fillText("Press P or click to resume", W / 2, H / 2 + 40);
      ctx.restore();
    }
    if (S.showHelp) drawHelp();
  }

  /* ---------------- update ---------------- */
  function spawnParticles(x, y, n, color, speed) {
    for (let i = 0; i < n; i++) {
      const a = rng() * Math.PI * 2, v = (0.3 + rng() * 0.7) * speed;
      S.particles.push({
        x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 18,
        r: 1 + rng() * 2.4, t: 0, life: 0.45 + rng() * 0.5, color,
      });
    }
  }

  function update(dt) {
    S.time += dt;
    if (S.banner) {
      S.banner.t += dt;
      if (S.banner.t > 3.2 && S.screen !== "over") S.banner = null;
    }
    for (const m of S.brushTrail) m.t += dt;
    S.brushTrail = S.brushTrail.filter((m) => m.t < 16);
    for (const p of S.particles) {
      p.t += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 130 * dt;
    }
    S.particles = S.particles.filter((p) => p.t < p.life);
    for (const st of S.stones) {
      if (st.dead && st.fade > 0) st.fade = Math.max(0, st.fade - dt * 1.6);
    }
    if (S.paused || S.showHelp) return;

    if (S.phase === "charge") {
      S.charge += S.chargeDir * dt / 1.35;
      if (S.charge >= 1) { S.charge = 1; S.chargeDir = -1; }
      if (S.charge <= 0.04) { S.charge = 0.04; S.chargeDir = 1; }
    }

    if (S.phase === "ai") {
      S.aiTimer += dt;
      if (!S.aiPlan && S.aiTimer > 0.35) S.aiPlan = planAiShot();
      if (S.aiPlan && S.aiTimer > 1.05) {
        const plan = S.aiPlan;
        S.aiPlan = null;
        S.spin = plan.spin;
        deliver(1, plan.angle, plan.power, plan.spin);
        S.aiSweep = plan.sweep;
      }
    }

    if (S.phase === "slide") {
      // AI sweeps its own draw when it planned to
      if (S.mode === "ai" && S.delivered && S.delivered.team === 1) {
        const sp = Math.hypot(S.delivered.vx, S.delivered.vy);
        S.sweeping = !!S.aiSweep && sp > 60 && S.delivered.x > HOG_X - 260;
      }
      const sub = 3, sdt = dt / sub;
      for (let i = 0; i < sub; i++) {
        const events = stepPhysics(S.stones, sdt, {
          sweeping: S.sweeping,
          deliveredId: S.delivered ? S.delivered.id : -1,
        });
        for (const ev of events) {
          S.touched = true;
          if (ev.force > 55) {
            playClack(ev.force);
            spawnParticles(ev.x, ev.y, Math.min(16, 4 + ev.force / 22), "#ffffff", 90);
          }
        }
        for (const st of S.stones) {
          if (st.dead) continue;
          if (outOfPlay(st) && Math.hypot(st.vx, st.vy) > 0) {
            // let it visibly leave, then take it off
            if (st.x > SHEET.x1 + 26 || st.y < SHEET.y0 - 30 || st.y > SHEET.y1 + 30) {
              st.dead = true; st.vx = st.vy = 0;
            }
          }
          const sp = Math.hypot(st.vx, st.vy);
          if (sp > 26) {
            const last = st.trail[st.trail.length - 1];
            if (!last || dist(st.x, st.y, last.x, last.y) > 14) {
              st.trail.push({ x: st.x, y: st.y });
              if (st.trail.length > 42) st.trail.shift();
            }
          }
        }
        if (S.sweeping && S.delivered && !S.delivered.dead) {
          const st = S.delivered;
          const sp = Math.hypot(st.vx, st.vy);
          if (sp > 45) {
            const last = S.brushTrail[S.brushTrail.length - 1];
            if (!last || dist(st.x, st.y, last.x, last.y) > 20) {
              S.brushTrail.push({ x: st.x + st.vx / sp * 30, y: st.y + st.vy / sp * 30, angle: Math.atan2(st.vy, st.vx), t: 0 });
              if (S.brushTrail.length > 90) S.brushTrail.shift();
            }
            if (rng() < 0.55) spawnParticles(st.x + st.vx / sp * 34, st.y + st.vy / sp * 34, 2, "#eaf6ff", 55);
          }
        }
      }
      if (slideGain && S.delivered) {
        const sp = Math.hypot(S.delivered.vx, S.delivered.vy);
        slideGain.gain.value = S.muted ? 0 : clamp(sp / 5200, 0, 0.11) * (S.sweeping ? 1.5 : 1);
      }
      if (!anyMoving(S.stones)) finishTurn();
    }

    if (S.phase === "endcard") {
      S.endTimer += dt;
      if (S.endTimer > 3.4) advanceAfterEnd();
    }
  }

  /* ---------------- input ---------------- */
  function canvasPos(ev) {
    const r = canvas.getBoundingClientRect();
    return {
      x: (ev.clientX - r.left) * W / r.width,
      y: (ev.clientY - r.top) * H / r.height,
    };
  }
  function hitButton(p) {
    for (let i = buttons.length - 1; i >= 0; i--) {
      const b = buttons[i];
      if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) return b.id;
    }
    return null;
  }

  function pressButton(id) {
    ensureAudio();
    if (id === "play-ai" || id === "play-2p") {
      S.mode = id === "play-ai" ? "ai" : "2p";
      S.screen = "play";
      S.showHelp = false;
      resetMatch();
      showBanner(`End 1 of ${S.totalEnds}`, S.mode === "ai" ? "You are Ember. Glacier has the hammer." : "Ember throws first. Glacier has the hammer.");
    } else if (id === "difficulty") {
      S.difficulty = (S.difficulty + 1) % 3;
    } else if (id === "ends") {
      S.totalEnds = S.totalEnds >= 8 ? 2 : S.totalEnds + 2;
    } else if (id === "help") {
      S.showHelp = true;
    } else if (id === "close-help") {
      S.showHelp = false;
    } else if (id === "sound") {
      S.muted = !S.muted;
      if (S.muted) stopSlideSound();
    } else if (id === "menu") {
      S.screen = "menu"; S.phase = "aim"; S.banner = null; stopSlideSound();
      setupMenuScene();
    } else if (id === "restart" || id === "rematch") {
      S.screen = "play"; S.banner = null;
      resetMatch();
    } else if (id === "spin-") {
      S.spin = clamp(S.spin - 0.2, -1, 1);
    } else if (id === "spin+") {
      S.spin = clamp(S.spin + 0.2, -1, 1);
    }
  }

  let mouseDown = false;
  canvas.addEventListener("pointermove", (ev) => {
    const p = canvasPos(ev);
    if (S.screen === "play" && S.phase === "aim" && isHumanTurn() && !S.paused && !S.showHelp) {
      const a = Math.atan2(p.y - HACK.y, Math.max(p.x, HACK.x + 60) - HACK.x);
      S.aimAngle = clamp(a, -0.21, 0.21);
    }
  });
  canvas.addEventListener("pointerdown", (ev) => {
    ensureAudio();
    if (audio && audio.state === "suspended") audio.resume();
    const p = canvasPos(ev);
    const id = hitButton(p);
    if (id) { pressButton(id); return; }
    if (S.paused) { S.paused = false; return; }
    if (S.showHelp) return;
    mouseDown = true;
    if (S.screen === "play" && isHumanTurn() && S.phase === "aim") {
      S.phase = "charge";
      S.charge = 0.04; S.chargeDir = 1;
    } else if (S.screen === "play" && S.phase === "slide" && isHumanTurn()) {
      S.sweeping = true;
    } else if (S.phase === "endcard") {
      advanceAfterEnd();
    }
  });
  window.addEventListener("pointerup", () => {
    if (S.phase === "charge" && mouseDown) {
      const power = S.charge;
      S.guidePower = power;
      deliver(S.turnTeam, S.aimAngle, power, S.spin);
    }
    mouseDown = false;
    if (S.mode === "2p" || (S.delivered && S.delivered.team === 0)) S.sweeping = false;
  });

  const keys = {};
  window.addEventListener("keydown", (ev) => {
    const k = ev.key.toLowerCase();
    if ([" ", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(k)) ev.preventDefault();
    if (keys[k]) return;
    keys[k] = true;
    ensureAudio();
    if (k === "m") { S.muted = !S.muted; if (S.muted) stopSlideSound(); }
    if (k === "h" || k === "?") S.showHelp = !S.showHelp;
    if (k === "p" && S.screen === "play") S.paused = !S.paused;
    if (k === "escape") { S.showHelp = false; S.paused = false; }
    if (S.screen !== "play" || S.paused || S.showHelp) return;
    if (isHumanTurn() && S.phase === "aim") {
      if (k === "arrowleft") S.aimAngle = clamp(S.aimAngle - 0.006, -0.21, 0.21);
      if (k === "arrowright") S.aimAngle = clamp(S.aimAngle + 0.006, -0.21, 0.21);
      if (k === "arrowup") S.guidePower = clamp(S.guidePower + 0.02, 0.05, 1);
      if (k === "arrowdown") S.guidePower = clamp(S.guidePower - 0.02, 0.05, 1);
      if (k === "a" || k === "q") S.spin = clamp(S.spin - 0.2, -1, 1);
      if (k === "d" || k === "e") S.spin = clamp(S.spin + 0.2, -1, 1);
      if (k === " ") { S.phase = "charge"; S.charge = 0.04; S.chargeDir = 1; mouseDown = true; }
      if (k === "enter") deliver(S.turnTeam, S.aimAngle, S.guidePower, S.spin);
    }
    if (S.phase === "slide" && isHumanTurn() && (k === " " || k === "s")) S.sweeping = true;
  });
  window.addEventListener("keyup", (ev) => {
    const k = ev.key.toLowerCase();
    keys[k] = false;
    if (k === " " && S.phase === "charge") {
      const power = S.charge;
      S.guidePower = power;
      mouseDown = false;
      deliver(S.turnTeam, S.aimAngle, power, S.spin);
    }
    if ((k === " " || k === "s") && S.phase === "slide" &&
        (S.mode === "2p" || (S.delivered && S.delivered.team === 0))) {
      S.sweeping = false;
    }
  });

  /* ---------------- menu scene & demo states ---------------- */
  function placeStone(team, x, y) {
    const st = makeStone(team, x, y);
    S.stones.push(st);
    return st;
  }
  function setupMenuScene() {
    S.stones = []; S.brushTrail = []; S.particles = [];
    S.end = 3; S.score = [4, 3]; S.hammer = 1; S.thrown = [5, 5];
    S.endScores = [{ team: 0, points: 2 }, { team: 1, points: 3 }];
    placeStone(0, HOUSE.x - 8, HOUSE.y - 18);
    placeStone(1, HOUSE.x + 34, HOUSE.y + 26);
    placeStone(0, HOUSE.x - 58, HOUSE.y + 44);
    placeStone(1, HOUSE.x - 96, HOUSE.y - 8);
    placeStone(0, HOUSE.x - 150, HOUSE.y + 6);
    placeStone(1, HOUSE.x + 66, HOUSE.y - 52);
    placeStone(0, HOUSE.x + 12, HOUSE.y + 78);
    placeStone(1, 760, CY - 70);
    placeStone(0, 700, CY + 96);
    for (let i = 0; i < 16; i++) {
      S.brushTrail.push({ x: 560 + i * 21, y: CY + 46 - i * 1.6, angle: -0.07, t: i * 0.35 });
    }
    setMessage("End 3 — Ember to throw", "Glacier holds the hammer.");
  }

  // Scripted, honest game states for screenshots / attract mode (?demo=aim|slide|house|score)
  function setupDemo(kind) {
    S.screen = "play";
    S.mode = "ai";
    S.totalEnds = 4;
    setupMenuScene();
    S.screen = "play";
    if (kind === "aim") {
      S.turnTeam = 0; S.phase = "aim"; S.thrown = [5, 5];
      S.aimAngle = -0.028; S.guidePower = 0.54; S.spin = 0.45;
      setMessage("Ember to throw — 3 stones left", "Ember is counting 1. Draw around the guard and bury it.");
    } else if (kind === "slide") {
      S.turnTeam = 0; S.thrown = [6, 5];
      const st = placeStone(0, 640, CY + 30);
      st.vx = 248; st.vy = -22; st.spin = 0.5; st.moving = true;
      S.delivered = st; S.phase = "slide"; S.sweeping = true; S.touched = false;
      for (let i = 0; i < 20; i++) {
        S.brushTrail.push({ x: 430 + i * 13, y: CY + 52 - i * 1.15, angle: -0.085, t: i * 0.22 });
        st.trail.push({ x: 470 + i * 9, y: CY + 48 - i * 0.95 });
      }
      setMessage("Ember delivers — draw weight", "Hold mouse / Space / S to sweep: farther and straighter.");
    } else if (kind === "house") {
      S.turnTeam = 1; S.phase = "aim"; S.thrown = [7, 6];
      placeStone(1, HOUSE.x - 22, HOUSE.y + 8);
      placeStone(0, HOUSE.x + 44, HOUSE.y - 30);
      setMessage("Glacier to throw — 2 stones left", "Ember is counting 1. Hammer still to come.");
    } else if (kind === "score") {
      S.turnTeam = 0; S.thrown = [8, 8]; S.score = [6, 3];
      S.endScores = [{ team: 0, points: 2 }, { team: 1, points: 3 }, { team: 0, points: 2 }];
      S.phase = "endcard"; S.endTimer = 0;
      showBanner("Ember scores 2", "End 3 done — Ember 6 : 3 Glacier");
      setMessage("End 3 complete", "Hammer passes to Glacier.");
    }
    S.demo = kind;
  }

  /* ---------------- boot & main loop ---------------- */
  const params = new URLSearchParams(window.location.search);
  if (params.has("demo")) setupDemo(params.get("demo") || "aim");
  else { S.screen = "menu"; setupMenuScene(); }

  // small handle for automated play-testing
  window.__aurora = {
    state: () => ({
      screen: S.screen, phase: S.phase, end: S.end, score: [...S.score],
      hammer: S.hammer, turnTeam: S.turnTeam, thrown: [...S.thrown],
      stones: S.stones.filter((s) => !s.dead).length,
      counting: endScore(S.stones),
    }),
    demo: setupDemo,
    deliver: (power) => { if (S.phase === "aim") deliver(S.turnTeam, S.aimAngle, power || S.guidePower, S.spin); },
    simulate, endScore,
  };

  let last = performance.now();
  function frame(now) {
    const dt = clamp((now - last) / 1000, 0, 0.05);
    last = now;
    update(dt);
    render();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
