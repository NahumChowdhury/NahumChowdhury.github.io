/* ===== White dragon cursor (physics-based) =====

   A slender, serpentine dragon that you steer with the mouse.

   PHYSICS MODEL
   - Head: a point mass pulled to the cursor by a spring-damper. It has real
     velocity, acceleration and momentum. Its heading is a second
     spring-damper (angular velocity + angular damping) that turns toward the
     direction of travel.
   - Body: a chain of particles integrated with Verlet integration (inertia)
     plus air drag, simulated at a fixed 120 Hz step. The drawing interpolates
     between steps, so it stays smooth at any refresh rate.
   - Position-based constraints, solved every step:
       * segment-length constraints keep the body connected (no stretching),
       * a joint pass limits the turn at every joint (no kinks) and gently
         eases the spine toward straight; the neck is measured against the
         head's heading, so the head blends into the neck,
       * self-collision keeps the body from passing through itself,
       * neighbour velocity damping makes whip-like motion die out.
     Movement travels from the head to the tail with a delay; the light tail
     swings out wider and later on sharp turns.
   - Swimming: a small sideways force that exists only while the head moves
     (its phase follows distance travelled, not time).
   - Wings: two feathered fans. Flap rate and size follow speed and turning,
     and settle to a slow, tiny movement when the dragon rests.

   Drawn on one fixed, click-through <canvas id="dragon-canvas">.
   Switched off for touch screens and for prefers-reduced-motion.           */

(() => {
  "use strict";

  const canvas = document.getElementById("dragon-canvas");
  if (!canvas) return;

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const noHover = window.matchMedia("(hover: none), (pointer: coarse)");
  if (reduceMotion.matches || noHover.matches) {
    canvas.remove();
    return;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    canvas.remove();
    return;
  }

  /* ---------- settings you can tweak ---------- */
  const N = 52;              // body particles (long and slender)
  const L = 6;               // rest length of each segment (px)
  const STEP = 1 / 120;      // fixed physics time step (s)
  const ITERATIONS = 6;      // constraint solver passes per step

  const HEAD_K = 230;        // head spring toward the cursor (higher = snappier)
  const HEAD_C = 27;         // head damping (higher = less overshoot)
  const HEAD_VMAX = 2600;    // head speed limit (px/s)
  const TURN_K = 140;        // head turning spring
  const TURN_C = 21;         // head turning damping
  const TURN_MAX = 18;       // max head turn rate (rad/s)

  const DRAG = 2.2;          // air drag on the body (1/s): how long momentum lasts
  const REL_DAMP = 0.06;     // damping of velocity differences between neighbours
  const BEND_NECK = 0.2;     // max turn per joint near the head (rad)
  const BEND_BODY = 0.26;    // max turn per joint along the body (rad)
  const BEND_TAIL = 0.30;    // max turn per joint in the tail (rad)
  const STRAIGHTEN = 0.035;  // how strongly the spine eases toward straight
  const SWIM_FORCE = 7500;   // sideways swimming acceleration at full speed
  const SWIM_WAVE = 0.26;    // wave length along the body (rad per segment)
  const SWIM_RATE = 0.05;    // wave phase per px travelled by the head

  const LIGHT = { x: 0.55, y: 0.83 };
  const C = {
    body: "#FBFCFD",
    bodyEnd: "#E7ECF1",
    edge: "#738193",
    edgeSoft: "rgba(115, 129, 147, 0.7)",
    shade: "rgba(120, 135, 155, 0.22)",
    light: "rgba(255, 255, 255, 0.95)",
    shadow: "rgba(25, 35, 55, 0.10)",
    wash: "rgba(190, 202, 217, 0.15)",
    featherDark: "rgba(104, 118, 137, 0.62)",
    featherLight: "rgba(255, 255, 255, 0.97)",
    horn: "#EFEBDF",
    eye: "#46535F",
  };

  // Feathered fans (wings). u = forward along the body, v = outward.
  // Angles are measured from straight out, sweeping backwards.
  const FANS = [
    // small hind fan (drawn first, behind)
    { seg: 25, rear: 32, scale: 0.62, wrist: [4, 11], elbow: [-1, 6], n: 6, a0: 0.1, a1: 1.55, len0: 26, len1: 40, inner: 3, phase: 1.3 },
    // main wings: narrow and restrained
    { seg: 9, rear: 19, scale: 1, wrist: [6, 15], elbow: [-1, 8], n: 9, a0: -0.2, a1: 1.5, len0: 30, len1: 50, inner: 4, phase: 0 },
  ];
  /* -------------------------------------------- */

  const TAU = Math.PI * 2;
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const lerp = (a, b, t) => a + (b - a) * t;

  /* ---------- canvas size ---------- */
  let dpr = 1;
  let width = 0;
  let height = 0;
  let prevBounds = null;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = document.documentElement.clientWidth;
    height = document.documentElement.clientHeight;
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    prevBounds = null;
  }

  /* ---------- body width profile (half-width in px): very slender ---------- */
  const WIDTH_KEYS = [
    [0, 1.7], [0.04, 2.0], [0.12, 2.9], [0.3, 3.5],
    [0.5, 2.8], [0.72, 1.8], [0.9, 0.9], [1, 0.3],
  ];
  const halfW = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const t = i / (N - 1);
    let k = 0;
    while (k < WIDTH_KEYS.length - 2 && t > WIDTH_KEYS[k + 1][0]) k++;
    const [t0, w0] = WIDTH_KEYS[k];
    const [t1, w1] = WIDTH_KEYS[k + 1];
    const u = clamp((t - t0) / (t1 - t0), 0, 1);
    halfW[i] = w0 + (w1 - w0) * (u * u * (3 - 2 * u));
  }

  /* ---------- physics state ---------- */
  // Particles 0..N-1 are the body (0 = head).
  const X = new Float64Array(N);
  const Y = new Float64Array(N);
  const OX = new Float64Array(N); // previous positions (Verlet)
  const OY = new Float64Array(N);
  const PX = new Float64Array(N); // state before the last step (for interpolation)
  const PY = new Float64Array(N);
  const W = new Float64Array(N);  // inverse mass: tail is lighter => more follow-through
  const BEND = new Float64Array(N);
  const STIFF = new Float64Array(N);
  const DAMP = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const t = i / (N - 1);
    W[i] = i === 0 ? 0 : 1 + 1.4 * Math.pow(t, 1.4);
    BEND[i] = i < 8 ? BEND_NECK : t > 0.7 ? BEND_TAIL : BEND_BODY;
    STIFF[i] = STRAIGHTEN * (1 - 0.65 * t);
    DAMP[i] = Math.exp(-(DRAG * (1.15 - 0.35 * t)) * STEP);
  }

  const head = { x: 0, y: 0, vx: 0, vy: 0, angle: 0, omega: 0, pa: 0 };
  const pointer = { x: 0, y: 0, seen: false, inside: true };

  let travel = 0;       // distance the head has travelled: drives the swim wave
  let speedSm = 0;      // smoothed speed (fast attack, slow release)
  let turnSm = 0;       // smoothed |turn rate|
  let omegaSm = 0;      // smoothed signed turn rate (wing banking)
  let wingFreq = 2;     // current wing beat rate (rad/s)
  let wingAmp = 0.1;    // current wing stroke size (rad)
  let wingPhase = 0;
  let renderAngle = 0;  // interpolated head angle used for drawing
  let acc = 0;
  let alpha = 0;
  let running = false;
  let last = 0;

  // Drawn pose derived (and interpolated) from the particles
  const pts = Array.from({ length: N }, () => ({ x: 0, y: 0, a: 0, nx: 0, ny: 0 }));
  const edgeA = Array.from({ length: N }, () => ({ x: 0, y: 0 }));
  const edgeB = Array.from({ length: N }, () => ({ x: 0, y: 0 }));
  const lo = new Float32Array(N);
  const hi = new Float32Array(N);

  /* ---------- constraint helpers ---------- */
  // Move particles i and j so their distance becomes `target` (weighted by
  // inverse mass, scaled by stiffness k).
  function solvePair(i, j, target, k) {
    const dx = X[j] - X[i];
    const dy = Y[j] - Y[i];
    const d = Math.hypot(dx, dy) || 1e-6;
    const wsum = W[i] + W[j];
    if (wsum === 0) return;
    const s = (k * (d - target)) / (d * wsum);
    X[i] += dx * s * W[i];
    Y[i] += dy * s * W[i];
    X[j] -= dx * s * W[j];
    Y[j] -= dy * s * W[j];
  }

  /* ---------- one fixed physics step ---------- */
  function step(h) {
    // remember the previous state so rendering can interpolate between steps
    for (let i = 0; i < N; i++) {
      PX[i] = X[i];
      PY[i] = Y[i];
    }
    head.pa = head.angle;

    // 1) Head: spring-damper toward the cursor (mass with momentum)
    const dx = pointer.x - head.x;
    const dy = pointer.y - head.y;
    head.vx += (HEAD_K * dx - HEAD_C * head.vx) * h;
    head.vy += (HEAD_K * dy - HEAD_C * head.vy) * h;
    let sp = Math.hypot(head.vx, head.vy);
    if (sp > HEAD_VMAX) {
      head.vx *= HEAD_VMAX / sp;
      head.vy *= HEAD_VMAX / sp;
      sp = HEAD_VMAX;
    }
    head.x += head.vx * h;
    head.y += head.vy * h;
    travel += sp * h;

    // 2) Head heading: angular spring-damper toward the direction of travel
    let target = head.angle;
    if (sp > 70) target = Math.atan2(head.vy, head.vx);
    else if (Math.hypot(dx, dy) > 10) target = Math.atan2(dy, dx);
    head.omega += (TURN_K * wrap(target - head.angle) - TURN_C * head.omega) * h;
    head.omega = clamp(head.omega, -TURN_MAX, TURN_MAX);
    head.angle = wrap(head.angle + head.omega * h);

    // 3) Pin the head to its simulated position
    X[0] = head.x;
    Y[0] = head.y;
    OX[0] = X[0];
    OY[0] = Y[0];

    // 4) Verlet integration of the body (inertia + drag + swimming force).
    //    Neighbouring segments also damp their velocity difference, which is
    //    what lets whip-like motion die out from head to tail.
    const swim = SWIM_FORCE * Math.pow(clamp(sp / 900, 0, 1), 1.6); // gentle when slow
    const phase = travel * SWIM_RATE;
    const hh = h * h;
    let pvx = head.vx * h;
    let pvy = head.vy * h;
    for (let i = 1; i < N; i++) {
      const t = i / (N - 1);
      let vx = (X[i] - OX[i]) * DAMP[i];
      let vy = (Y[i] - OY[i]) * DAMP[i];
      vx += (pvx - vx) * REL_DAMP;
      vy += (pvy - vy) * REL_DAMP;
      pvx = vx;
      pvy = vy;
      let ax = 0;
      let ay = 0;
      if (swim > 1) {
        const fx = X[i - 1] - X[Math.min(i + 1, N - 1)];
        const fy = Y[i - 1] - Y[Math.min(i + 1, N - 1)];
        const fl = Math.hypot(fx, fy) || 1;
        const s = Math.sin(phase - i * SWIM_WAVE) * swim * Math.pow(t, 0.9);
        ax = (-fy / fl) * s;
        ay = (fx / fl) * s;
      }
      OX[i] = X[i];
      OY[i] = Y[i];
      X[i] += vx + ax * hh;
      Y[i] += vy + ay * hh;
    }

    // 5) Constraint solver (position-based dynamics)
    for (let it = 0; it < ITERATIONS; it++) {
      if (it % 2 === 0) for (let i = 1; i < N; i++) solvePair(i - 1, i, L, 1);
      else for (let i = N - 1; i >= 1; i--) solvePair(i - 1, i, L, 1);

    }

    // 6) Self-collision: body parts may not pass through each other
    for (let i = 0; i < N - 6; i++) {
      for (let j = i + 6; j < N; j++) {
        const sx = X[j] - X[i];
        const sy = Y[j] - Y[i];
        const minSep = (halfW[i] + halfW[j]) * 0.8 + 2;
        if (Math.abs(sx) > minSep || Math.abs(sy) > minSep) continue;
        const d = Math.hypot(sx, sy);
        if (d < minSep) solvePair(i, j, minSep, 0.5);
      }
    }

    // 7) Final pass, head to tail. For every joint:
    //    - the segment eases toward the straight continuation of the one before
    //      it (the spine resists bending a little, the tail least),
    //    - the turn is limited to BEND[i] (no kinks; the neck is measured
    //      against the head's heading so it blends into the head),
    //    - the segment is placed at exactly L, so the body never stretches.
    // the spine is soft while flying and firms up as the dragon comes to rest
    const relax = 1 + 11 * (1 - clamp(speedSm / 500, 0, 1));
    let ref = head.angle + Math.PI; // direction "behind" the previous particle
    for (let i = 1; i < N; i++) {
      const px = X[i - 1];
      const py = Y[i - 1];
      const vx = X[i] - OX[i]; // this step's movement (momentum)
      const vy = Y[i] - OY[i];
      // relax toward straight: a position-only easing (no velocity), so the
      // spine eases out gradually instead of ringing like a spring
      X[i] += (px + Math.cos(ref) * L - X[i]) * STIFF[i] * relax;
      Y[i] += (py + Math.sin(ref) * L - Y[i]) * STIFF[i] * relax;
      const sx = X[i];
      const sy = Y[i];
      // joint limit + exact length: also pure projections, so a neck
      // correction can never spin the whole body.
      let a = Math.atan2(sy - py, sx - px);
      const turn = wrap(a - ref);
      const hit = Math.abs(turn) > BEND[i];
      a = ref + clamp(turn, -BEND[i], BEND[i]);
      X[i] = px + Math.cos(a) * L;
      Y[i] = py + Math.sin(a) * L;
      // a joint pressed against its limit loses part of its momentum
      const keep = hit ? 0.55 : 1;
      OX[i] = X[i] - vx * keep;
      OY[i] = Y[i] - vy * keep;
      ref = a;
    }

    // 8) Movement state used by the wings
    const rate = sp > speedSm ? 10 : 1.6; // react fast, settle slowly
    speedSm += (sp - speedSm) * (1 - Math.exp(-rate * h));
    const om = Math.abs(head.omega);
    turnSm += (om - turnSm) * (1 - Math.exp(-(om > turnSm ? 10 : 1.6) * h));
    omegaSm += (head.omega - omegaSm) * (1 - Math.exp(-5 * h));
  }


  function updatePose(k) {
    // k = how far we are between the last two physics steps (0..1)
    for (let i = 0; i < N; i++) {
      pts[i].x = PX[i] + (X[i] - PX[i]) * k;
      pts[i].y = PY[i] + (Y[i] - PY[i]) * k;
    }
    for (let i = 0; i < N; i++) {
      const a = pts[Math.max(i - 1, 0)];
      const b = pts[Math.min(i + 1, N - 1)];
      const ang = Math.atan2(a.y - b.y, a.x - b.x);
      pts[i].a = ang;
      pts[i].nx = Math.cos(ang + Math.PI / 2);
      pts[i].ny = Math.sin(ang + Math.PI / 2);
    }
    renderAngle = head.pa + wrap(head.angle - head.pa) * k;
  }

  function update(dt) {
    acc += dt;
    let n = 0;
    while (acc >= STEP && n < 8) {
      step(STEP);
      acc -= STEP;
      n++;
    }
    if (n === 8) acc = 0;
    updatePose(acc / STEP);

    // Wings: beat rate and stroke size follow speed and turning (kept small);
    // both ease back down to a slow, tiny movement when the dragon settles.
    const energy = clamp(speedSm / 900 + turnSm / 12, 0, 1);
    wingFreq += (2 + 7 * energy - wingFreq) * (1 - Math.exp(-3 * dt));
    wingAmp += (0.1 + 0.3 * energy - wingAmp) * (1 - Math.exp(-3 * dt));
    wingPhase += wingFreq * dt;

    alpha += ((pointer.inside ? 1 : 0) - alpha) * (1 - Math.exp(-7 * dt));
  }

  /* ---------- pointer handling ---------- */
  function spawn(x, y) {
    // The head faces the middle of the page and the whole body is laid out
    // straight behind it (toward the edge it came from), so a mouse entering
    // from the side moves "forward" along the dragon's heading.
    let heading = Math.atan2(height / 2 - y, width / 2 - x);
    if (Math.hypot(x - width / 2, y - height / 2) < 20) heading = -Math.PI / 4;

    head.x = x;
    head.y = y;
    head.vx = head.vy = 0;
    head.angle = head.pa = heading;
    head.omega = 0;
    for (let i = 0; i < N; i++) {
      X[i] = OX[i] = PX[i] = x - Math.cos(heading) * L * i;
      Y[i] = OY[i] = PY[i] = y - Math.sin(heading) * L * i;
    }
    travel = speedSm = turnSm = omegaSm = 0;
    wingFreq = 2;
    wingAmp = 0.1;
    acc = 0;
    alpha = 0;
    updatePose(0);
  }

  function onMove(event) {
    if (event.pointerType === "touch") return;
    const wasAway = !pointer.inside && alpha < 0.05;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.inside = true;
    // First appearance, or the mouse came back in somewhere far away while the
    // dragon had faded out: start fresh at the new spot instead of whipping the
    // whole body across the screen.
    if (!pointer.seen || (wasAway && Math.hypot(pointer.x - head.x, pointer.y - head.y) > 200)) {
      pointer.seen = true;
      spawn(pointer.x, pointer.y);
    }
    start();
  }

  window.addEventListener("pointermove", onMove, { passive: true });
  document.addEventListener("mouseout", (event) => {
    if (!event.relatedTarget) pointer.inside = false; // head keeps its last target
  });
  window.addEventListener("blur", () => { pointer.inside = false; });
  window.addEventListener("resize", resize);

  reduceMotion.addEventListener("change", () => {
    if (reduceMotion.matches) {
      running = false;
      canvas.style.display = "none";
    } else {
      canvas.style.display = "";
    }
  });

  function start() {
    if (running || reduceMotion.matches) return;
    running = true;
    last = performance.now();
    requestAnimationFrame(frame);
  }

  /* ---------- the head, built once in local coordinates (faces +x) ---------- */
  function closedCurve(path, arr) {
    const n = arr.length;
    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const m0 = mid(arr[n - 1], arr[0]);
    path.moveTo(m0[0], m0[1]);
    for (let i = 0; i < n; i++) {
      const m = mid(arr[i], arr[(i + 1) % n]);
      path.quadraticCurveTo(arr[i][0], arr[i][1], m[0], m[1]);
    }
    path.closePath();
  }

  // small, narrow skull with a long muzzle
  const headSkull = new Path2D();
  (() => {
    const top = [
      [14, 0], [11, -1.2], [7.5, -2.3], [3.2, -3.2], [-1, -3.4], [-4.2, -2.5], [-5.6, 0],
    ];
    const bottom = top.slice(1, -1).reverse().map(([x, y]) => [x, -y]);
    closedCurve(headSkull, [...top, ...bottom]);
  })();

  // two long, slender, swept-back horns
  const headHorns = [-1, 1].map((s) => {
    const p = new Path2D();
    p.moveTo(-1, s * 2.4);
    p.quadraticCurveTo(-11, s * 7, -24, s * 4.4);
    p.quadraticCurveTo(-12, s * 4.1, -3.5, s * 1);
    p.closePath();
    return p;
  });

  // tiny cheek spines
  const headSpines = [-1, 1].map((s) => {
    const p = new Path2D();
    p.moveTo(-1.5, s * 3);
    p.lineTo(-8.5, s * 6.4);
    p.lineTo(-5, s * 2.2);
    p.closePath();
    return p;
  });

  /* ---------- path builders ---------- */
  function curveThrough(path, arr, begin) {
    if (begin) path.moveTo(arr[0].x, arr[0].y);
    else path.lineTo(arr[0].x, arr[0].y);
    for (let k = 1; k < arr.length - 1; k++) {
      const p = arr[k];
      const q = arr[k + 1];
      path.quadraticCurveTo(p.x, p.y, (p.x + q.x) / 2, (p.y + q.y) / 2);
    }
    const end = arr[arr.length - 1];
    path.lineTo(end.x, end.y);
  }

  const reversed = (arr) => arr.slice().reverse();

  function stripPath(loArr, hiArr) {
    for (let i = 0; i < N; i++) {
      const p = pts[i];
      edgeA[i].x = p.x + p.nx * halfW[i] * loArr[i];
      edgeA[i].y = p.y + p.ny * halfW[i] * loArr[i];
      edgeB[i].x = p.x + p.nx * halfW[i] * hiArr[i];
      edgeB[i].y = p.y + p.ny * halfW[i] * hiArr[i];
    }
    const path = new Path2D();
    curveThrough(path, edgeA, true);
    curveThrough(path, reversed(edgeB), false);
    path.closePath();
    return path;
  }

  /* ---------- drawing ---------- */

  // One feathered fan (a wing) on one side of the body.
  function drawFan(fan, side) {
    const sh = pts[fan.seg];
    const rear = pts[fan.rear];
    const ca = Math.cos(sh.a);
    const sa = Math.sin(sh.a);
    const rdx = rear.x - sh.x;
    const rdy = rear.y - sh.y;
    const rearU = rdx * ca + rdy * sa;
    const rearV = side * (-rdx * sa + rdy * ca);
    const bank = clamp(omegaSm * 0.1, -0.35, 0.35); // outer wing rises in a turn
    const sc = fan.scale;

    // wing-local (u forward, v outward) -> screen; raising the wing shortens
    // its span seen from above and sweeps the tip back; outer parts lag.
    const place = (u, v) => {
      const phi = 0.2 + wingAmp * Math.sin(wingPhase + fan.phase - (0.9 * v) / 60) - side * bank;
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);
      const uu = u - 0.28 * v * sp;
      const vv = v * cp;
      return [sh.x + ca * uu - side * sa * vv, sh.y + sa * uu + side * ca * vv];
    };

    const S = place(0, halfW[fan.seg] * 0.8);
    const E = place(fan.elbow[0] * sc, fan.elbow[1] * sc);
    const Wr = place(fan.wrist[0] * sc, fan.wrist[1] * sc);
    const B = place(rearU, rearV + halfW[fan.rear] * 0.6);
    const wu = fan.wrist[0] * sc;
    const wv = fan.wrist[1] * sc;

    const feathers = new Path2D();
    const tips = [];
    for (let k = 0; k < fan.n; k++) {
      const f = k / (fan.n - 1);
      const th = lerp(fan.a0, fan.a1, f);
      const len = (fan.len0 + (fan.len1 - fan.len0) * Math.sin(Math.PI * Math.pow(f, 0.8))) * sc;
      const du = -Math.sin(th);
      const dv = Math.cos(th);
      const tip = place(wu + du * len, wv + dv * len);
      const ctl = place(wu + du * len * 0.5 - Math.cos(th) * len * 0.1, wv + dv * len * 0.5 - Math.sin(th) * len * 0.1);
      feathers.moveTo(Wr[0], Wr[1]);
      feathers.quadraticCurveTo(ctl[0], ctl[1], tip[0], tip[1]);
      tips.push(tip);
    }
    // short inner feathers from the elbow, filling toward the body
    const eu = fan.elbow[0] * sc;
    const ev = fan.elbow[1] * sc;
    for (let k = 0; k < fan.inner; k++) {
      const f = fan.inner === 1 ? 0 : k / (fan.inner - 1);
      const th = lerp(1.05, 1.9, f);
      const len = lerp(18, 12, f) * sc;
      const tip = place(eu - Math.sin(th) * len, ev + Math.cos(th) * len);
      const ctl = place(eu - Math.sin(th) * len * 0.5 - Math.cos(th) * len * 0.1, ev + Math.cos(th) * len * 0.5 - Math.sin(th) * len * 0.1);
      feathers.moveTo(E[0], E[1]);
      feathers.quadraticCurveTo(ctl[0], ctl[1], tip[0], tip[1]);
    }

    // very light membrane wash between the feather tips
    const wash = new Path2D();
    wash.moveTo(S[0], S[1]);
    wash.lineTo(E[0], E[1]);
    wash.lineTo(Wr[0], Wr[1]);
    wash.lineTo(tips[0][0], tips[0][1]);
    for (let k = 0; k < tips.length; k++) {
      const a = tips[k];
      const b = k === tips.length - 1 ? B : tips[k + 1];
      const pull = k === tips.length - 1 ? 0.1 : 0.25;
      const mx = (a[0] + b[0]) / 2;
      const my = (a[1] + b[1]) / 2;
      wash.quadraticCurveTo(mx + (Wr[0] - mx) * pull, my + (Wr[1] - my) * pull, b[0], b[1]);
    }
    wash.closePath();
    ctx.fillStyle = C.wash;
    ctx.fill(wash);

    ctx.lineWidth = 1.8;
    ctx.strokeStyle = C.featherDark;
    ctx.stroke(feathers);
    ctx.lineWidth = 0.8;
    ctx.strokeStyle = C.featherLight;
    ctx.stroke(feathers);

    // slim arm bones
    const bones = new Path2D();
    bones.moveTo(S[0], S[1]);
    bones.lineTo(E[0], E[1]);
    bones.lineTo(Wr[0], Wr[1]);
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = C.featherDark;
    ctx.stroke(bones);
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = C.featherLight;
    ctx.stroke(bones);
  }

  // Small arrow-shaped vertebrae down the spine, as in the reference
  function vertebrae() {
    const path = new Path2D();
    for (let i = 2; i < N - 4; i++) {
      const p = pts[i];
      const fx = Math.cos(p.a);
      const fy = Math.sin(p.a);
      const w = halfW[i] * 0.75;
      path.moveTo(p.x - fx * 1.5 + p.nx * w, p.y - fy * 1.5 + p.ny * w);
      path.lineTo(p.x + fx * 1.8, p.y + fy * 1.8);
      path.lineTo(p.x - fx * 1.5 - p.nx * w, p.y - fy * 1.5 - p.ny * w);
    }
    return path;
  }

  // Fine crest spines along the neck
  function neckSpikes() {
    const path = new Path2D();
    for (const i of [3, 5, 7, 9, 11]) {
      const size = 4.4 - (i - 3) * 0.28;
      for (const sd of [-1, 1]) {
        const a = pts[i];
        const b = pts[i + 1];
        const e0x = a.x + a.nx * sd * halfW[i];
        const e0y = a.y + a.ny * sd * halfW[i];
        const e1x = b.x + b.nx * sd * halfW[i + 1];
        const e1y = b.y + b.ny * sd * halfW[i + 1];
        path.moveTo(e0x, e0y);
        path.lineTo(e1x + b.nx * sd * size - Math.cos(b.a) * size * 0.9, e1y + b.ny * sd * size - Math.sin(b.a) * size * 0.9);
        path.lineTo(e1x, e1y);
        path.closePath();
      }
    }
    return path;
  }

  // Delicate leaf at the tip of the tail
  function tailFin() {
    const e = pts[N - 1];
    const tx = -Math.cos(e.a);
    const ty = -Math.sin(e.a);
    const path = new Path2D();
    path.moveTo(e.x, e.y);
    path.quadraticCurveTo(e.x + tx * 5 + e.nx * 4, e.y + ty * 5 + e.ny * 4, e.x + tx * 15, e.y + ty * 15);
    path.quadraticCurveTo(e.x + tx * 5 - e.nx * 4, e.y + ty * 5 - e.ny * 4, e.x, e.y);
    path.closePath();
    return path;
  }

  function drawHead() {
    const h = pts[0];
    ctx.save();
    ctx.translate(h.x, h.y);
    ctx.rotate(renderAngle);

    // whiskers swing opposite to the turn
    const sway = clamp(-head.omega * 1.4, -7, 7);
    ctx.strokeStyle = C.edgeSoft;
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    for (const s of [-1, 1]) {
      ctx.moveTo(10.5, s * 0.9);
      ctx.quadraticCurveTo(-2, s * 3.6 + sway * 0.4, -17, s * 7 + sway);
    }
    ctx.stroke();

    ctx.lineWidth = 0.8;
    for (const s of [0, 1]) {
      const horn = headHorns[s];
      ctx.fillStyle = C.horn;
      ctx.fill(horn);
      ctx.strokeStyle = C.edge;
      ctx.stroke(horn);
      const spine = headSpines[s];
      ctx.fillStyle = "#F6F8FA";
      ctx.fill(spine);
      ctx.stroke(spine);
    }

    const g = ctx.createLinearGradient(-5, -3, 12, 3);
    g.addColorStop(0, "#FFFFFF");
    g.addColorStop(1, "#DDE3EA");
    ctx.fillStyle = g;
    ctx.fill(headSkull);
    ctx.strokeStyle = C.edge;
    ctx.lineWidth = 1;
    ctx.stroke(headSkull);

    ctx.strokeStyle = C.edgeSoft;
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    ctx.moveTo(13, 0);
    ctx.lineTo(0, 0);
    ctx.stroke();

    ctx.fillStyle = C.eye;
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(3.4, s * 1.9, 0.75, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  /* ---------- one frame ---------- */
  function fillArr(arr, value) {
    arr.fill(value);
    return arr;
  }

  function render() {
    // Only clear the area that was and is covered, not the whole screen
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < N; i++) {
      const p = pts[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const pad = 95;
    const b = { x0: minX - pad, y0: minY - pad, x1: maxX + pad, y1: maxY + pad };
    const u = prevBounds
      ? {
          x0: Math.min(b.x0, prevBounds.x0), y0: Math.min(b.y0, prevBounds.y0),
          x1: Math.max(b.x1, prevBounds.x1), y1: Math.max(b.y1, prevBounds.y1),
        }
      : { x0: 0, y0: 0, x1: width, y1: height };
    ctx.clearRect(u.x0, u.y0, u.x1 - u.x0, u.y1 - u.y0);
    prevBounds = b;

    if (alpha < 0.01) return;
    ctx.globalAlpha = alpha * 0.97;

    const bodyPath = stripPath(fillArr(lo, -1), fillArr(hi, 1));
    for (let i = 0; i < N; i++) {
      const dot = pts[i].nx * LIGHT.x + pts[i].ny * LIGHT.y;
      lo[i] = clamp(dot * 0.5 - 0.42, -0.97, 0.97);
      hi[i] = clamp(dot * 0.5 + 0.42, -0.97, 0.97);
    }
    const shadePath = stripPath(lo, hi);
    for (let i = 0; i < N; i++) {
      const dot = pts[i].nx * LIGHT.x + pts[i].ny * LIGHT.y;
      lo[i] = clamp(-dot * 0.45 - 0.16, -0.97, 0.97);
      hi[i] = clamp(-dot * 0.45 + 0.16, -0.97, 0.97);
    }
    const lightPath = stripPath(lo, hi);
    const finPath = tailFin();

    // faint shadow so it stays readable over text, photos and plain background
    ctx.save();
    ctx.translate(2, 3);
    ctx.fillStyle = C.shadow;
    ctx.fill(bodyPath);
    ctx.fill(finPath);
    ctx.restore();

    // wings (hind fans first so the main wings sit in front)
    FANS.forEach((fan) => {
      drawFan(fan, -1);
      drawFan(fan, 1);
    });

    // body
    const bg = ctx.createLinearGradient(pts[0].x, pts[0].y, pts[N - 1].x, pts[N - 1].y);
    bg.addColorStop(0, C.body);
    bg.addColorStop(1, C.bodyEnd);
    ctx.fillStyle = bg;
    ctx.fill(bodyPath);
    ctx.fillStyle = C.shade;
    ctx.fill(shadePath);
    ctx.fillStyle = C.light;
    ctx.fill(lightPath);
    ctx.strokeStyle = C.edge;
    ctx.lineWidth = 0.9;
    ctx.stroke(bodyPath);

    ctx.strokeStyle = C.edgeSoft;
    ctx.lineWidth = 0.7;
    ctx.stroke(vertebrae());

    ctx.fillStyle = "#F7F9FB";
    ctx.fill(finPath);
    ctx.strokeStyle = C.edge;
    ctx.lineWidth = 0.8;
    ctx.stroke(finPath);
    const spikes = neckSpikes();
    ctx.fillStyle = "#F7F9FB";
    ctx.fill(spikes);
    ctx.stroke(spikes);

    drawHead();
    ctx.globalAlpha = 1;
  }

  function frame(now) {
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;

    update(dt);
    render();

    if (pointer.inside || alpha > 0.01) {
      requestAnimationFrame(frame);
    } else {
      running = false;
      ctx.clearRect(0, 0, width, height);
      prevBounds = null;
    }
  }

  resize();
})();
