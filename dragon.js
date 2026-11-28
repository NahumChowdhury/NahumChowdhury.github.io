/* ===== White dragon cursor =====
   A winged white dragon that follows the mouse.

   - The head chases the cursor and always turns to face it.
   - Every body segment follows the one in front of it, with a limited
     bend per joint so the neck and body curve smoothly instead of kinking.
   - A travelling wave ripples from the neck to the tail (the tail lags a
     little behind, which gives the whip-like flow).
   - Two membrane wings flap continuously; flapping is faster and stronger
     while the dragon is moving, and the wing tips lag behind the shoulders.
   - Drawn on one fixed, click-through <canvas id="dragon-canvas">.
   - Switched off for touch devices and for prefers-reduced-motion.        */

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
  const SEGMENTS = 44;       // body length (segments)
  const SPACING = 7.5;       // distance between segments (px)
  const FOLLOW_SPEED = 9;    // how quickly the head chases the cursor
  const TURN_SPEED = 12;     // how quickly the head turns to face the cursor
  const MAX_BEND = 0.4;      // max bend per joint in radians (smaller = stiffer)
  const SHOULDER = 8;        // body segment the wings attach to
  const WING_REAR = 17;      // body segment the rear edge of the wings attaches to
  const WING_SCALE = 0.9;    // wing size
  const LIGHT = { x: 0.55, y: 0.83 }; // light direction (shadows fall away from it)
  const C = {
    body: "#F6F8FA",
    bodyEnd: "#E3E8EE",
    edge: "#7B8795",
    edgeSoft: "rgba(123, 135, 149, 0.55)",
    shade: "rgba(112, 127, 148, 0.30)",
    light: "rgba(255, 255, 255, 0.95)",
    shadow: "rgba(25, 35, 55, 0.17)",
    bone: "#FAFBFD",
    horn: "#EEE7D6",
    iris: "#8FD0F2",
    pupil: "#27313F",
  };
  /* -------------------------------------------- */

  const TAU = Math.PI * 2;
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const lerpAngle = (a, b, t) => a + wrap(b - a) * t;
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

  /* ---------- canvas size ---------- */
  let dpr = 1;
  let width = 0;
  let height = 0;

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

  /* ---------- body width profile (half-width in px) ---------- */
  const WIDTH_KEYS = [
    [0, 4.6], [0.07, 5.2], [0.16, 7.4], [0.28, 9.4],
    [0.45, 7.2], [0.65, 4.4], [0.85, 2.3], [1, 0.8],
  ];
  const halfW = new Float32Array(SEGMENTS);
  for (let i = 0; i < SEGMENTS; i++) {
    const t = i / (SEGMENTS - 1);
    let k = 0;
    while (k < WIDTH_KEYS.length - 2 && t > WIDTH_KEYS[k + 1][0]) k++;
    const [t0, w0] = WIDTH_KEYS[k];
    const [t1, w1] = WIDTH_KEYS[k + 1];
    const u = clamp((t - t0) / (t1 - t0), 0, 1);
    const s = u * u * (3 - 2 * u);
    halfW[i] = w0 + (w1 - w0) * s;
  }

  /* ---------- state ---------- */
  const pointer = { x: 0, y: 0, seen: false, inside: true };
  const head = { x: 0, y: 0, angle: 0 };
  const lead = Array.from({ length: SEGMENTS }, () => ({ x: 0, y: 0 }));   // physics chain
  const soft = Array.from({ length: SEGMENTS }, () => ({ x: 0, y: 0 }));   // delayed chain
  const pts = Array.from({ length: SEGMENTS }, () => ({ x: 0, y: 0, a: 0, nx: 0, ny: 0 })); // drawn
  const edgeA = Array.from({ length: SEGMENTS }, () => ({ x: 0, y: 0 }));
  const edgeB = Array.from({ length: SEGMENTS }, () => ({ x: 0, y: 0 }));
  const lo = new Float32Array(SEGMENTS);
  const hi = new Float32Array(SEGMENTS);

  let time = 0;
  let wavePhase = 0;
  let wingPhase = 0;
  let moveEnergy = 0;
  let alpha = 0;
  let running = false;
  let last = 0;
  let prevBounds = null;

  // Legs: segment index, side, length, foot position
  const legs = [
    { seg: 10, side: -1, len: 19 },
    { seg: 10, side: 1, len: 19 },
    { seg: 21, side: -1, len: 17 },
    { seg: 21, side: 1, len: 17 },
  ].map((l) => ({ ...l, fx: 0, fy: 0, init: false }));

  /* Wing skeleton in local units: u = forward along body, v = outward.
     shoulder, elbow, wrist, then four finger tips fanning backwards. */
  const WING_SKELETON = [
    [0, 0], [4, 34], [16, 62],
    [26, 108], [-8, 118], [-40, 104], [-66, 72],
  ].map(([u, v]) => [u * WING_SCALE, v * WING_SCALE]);
  const wings = [-1, 1].map((side) => ({
    side,
    path: new Path2D(),
    p: Array.from({ length: 8 }, () => ({ x: 0, y: 0 })),
  }));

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

  const headSkull = new Path2D();
  (() => {
    // outline from the snout tip round to the back of the skull ...
    const top = [
      [31, 0], [27, -2.6], [21, -4.2], [17, -4.8], [14, -6.8],
      [8, -8.4], [1, -9.8], [-6, -9.2], [-11, -5.5], [-13, 0],
    ];
    // ... then mirrored back along the other side
    const bottom = top.slice(1, -1).reverse().map(([x, y]) => [x, -y]);
    closedCurve(headSkull, [...top, ...bottom]);
  })();

  const headHorns = [-1, 1].map((s) => {
    const p = new Path2D();
    p.moveTo(-5, s * 7);
    p.quadraticCurveTo(-21, s * 20, -38, s * 11);
    p.quadraticCurveTo(-22, s * 13, -9, s * 3.5);
    p.closePath();
    return p;
  });

  const headFins = [-1, 1].map((s) => {
    const p = new Path2D();
    p.moveTo(2, s * 9);
    p.quadraticCurveTo(-4, s * 17, -14, s * 18);
    p.quadraticCurveTo(-9, s * 12, -9, s * 7);
    p.closePath();
    return p;
  });

  /* ---------- pointer handling ---------- */
  function spawn(x, y) {
    // Start with the head pointing away from the middle of the screen so the
    // whole body trails out behind it, toward the middle (always in view).
    let heading = Math.atan2(y - height / 2, x - width / 2);
    if (Math.hypot(x - width / 2, y - height / 2) < 20) heading = -Math.PI / 4;

    head.x = x;
    head.y = y;
    head.angle = heading;
    for (let i = 0; i < SEGMENTS; i++) {
      const px = x - Math.cos(heading) * SPACING * i;
      const py = y - Math.sin(heading) * SPACING * i;
      lead[i].x = soft[i].x = px;
      lead[i].y = soft[i].y = py;
    }
    legs.forEach((l) => { l.init = false; });
    alpha = 0;
    moveEnergy = 0;
    refreshPose();
  }

  function onMove(event) {
    if (event.pointerType === "touch") return;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.inside = true;
    if (!pointer.seen) {
      pointer.seen = true;
      spawn(pointer.x, pointer.y);
    }
    start();
  }

  window.addEventListener("pointermove", onMove, { passive: true });
  document.addEventListener("mouseout", (event) => {
    if (!event.relatedTarget) pointer.inside = false;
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

  /* ---------- simulation ---------- */
  function refreshPose() {
    // Ripple + final positions + tangents for drawing.
    for (let i = 0; i < SEGMENTS; i++) {
      const prev = soft[Math.max(i - 1, 0)];
      const next = soft[Math.min(i + 1, SEGMENTS - 1)];
      const ang = Math.atan2(prev.y - next.y, prev.x - next.x);
      const t = i / (SEGMENTS - 1);
      const amp = 3 + 9 * moveEnergy;
      const off = Math.sin(wavePhase - i * 0.46) * amp * Math.pow(t, 1.2) * 1.5;
      pts[i].x = soft[i].x + Math.cos(ang + Math.PI / 2) * off;
      pts[i].y = soft[i].y + Math.sin(ang + Math.PI / 2) * off;
    }
    for (let i = 0; i < SEGMENTS; i++) {
      const a = pts[Math.max(i - 1, 0)];
      const b = pts[Math.min(i + 1, SEGMENTS - 1)];
      const ang = Math.atan2(a.y - b.y, a.x - b.x);
      pts[i].a = ang;
      pts[i].nx = Math.cos(ang + Math.PI / 2);
      pts[i].ny = Math.sin(ang + Math.PI / 2);
    }
  }

  function update(dt) {
    time += dt;

    // Head glides to the cursor and turns to face it
    const dx = pointer.x - head.x;
    const dy = pointer.y - head.y;
    const dist = Math.hypot(dx, dy);
    const px = head.x;
    const py = head.y;
    const k = 1 - Math.exp(-FOLLOW_SPEED * dt);
    head.x += dx * k;
    head.y += dy * k;
    if (dist > 5) {
      head.angle = lerpAngle(head.angle, Math.atan2(dy, dx), 1 - Math.exp(-TURN_SPEED * dt));
    }

    const speed = Math.hypot(head.x - px, head.y - py) / Math.max(dt, 0.001);
    moveEnergy += (Math.min(speed / 450, 1) - moveEnergy) * (1 - Math.exp(-4 * dt));

    // Follow-the-leader chain with a limited bend at every joint
    lead[0].x = head.x;
    lead[0].y = head.y;
    let ref = head.angle + Math.PI; // direction "behind" the head
    for (let i = 1; i < SEGMENTS; i++) {
      const p = lead[i - 1];
      const s = lead[i];
      let a = Math.atan2(s.y - p.y, s.x - p.x);
      const limit = i === 1 ? 0.55 : MAX_BEND;
      a = ref + clamp(wrap(a - ref), -limit, limit);
      s.x = p.x + Math.cos(a) * SPACING;
      s.y = p.y + Math.sin(a) * SPACING;
      ref = a;
    }

    // Delayed copy: the further from the head, the more it lags (flowing tail)
    soft[0].x = head.x;
    soft[0].y = head.y;
    for (let i = 1; i < SEGMENTS; i++) {
      const t = i / (SEGMENTS - 1);
      const kk = 1 - Math.exp(-dt * (34 - 20 * t));
      soft[i].x += (lead[i].x - soft[i].x) * kk;
      soft[i].y += (lead[i].y - soft[i].y) * kk;
    }

    wavePhase += dt * (5.5 + 4.5 * moveEnergy);
    wingPhase += dt * (6.4 + 6 * moveEnergy);
    refreshPose();

    // Legs plant a foot, then step when the body has moved on
    legs.forEach((leg) => {
      const s = pts[leg.seg];
      const ox = Math.cos(s.a + (Math.PI / 2) * leg.side);
      const oy = Math.sin(s.a + (Math.PI / 2) * leg.side);
      const ideal = {
        x: s.x + ox * leg.len * 1.1 - Math.cos(s.a) * 7,
        y: s.y + oy * leg.len * 1.1 - Math.sin(s.a) * 7,
      };
      if (!leg.init) {
        leg.fx = ideal.x;
        leg.fy = ideal.y;
        leg.init = true;
      }
      if (Math.hypot(ideal.x - leg.fx, ideal.y - leg.fy) > leg.len * 0.85) {
        const step = Math.max(1 - Math.exp(-22 * dt), 0.35);
        leg.fx += (ideal.x - leg.fx) * step;
        leg.fy += (ideal.y - leg.fy) * step;
      }
    });

    const wantAlpha = pointer.inside ? 1 : 0;
    alpha += (wantAlpha - alpha) * (1 - Math.exp(-7 * dt));
  }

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
    for (let i = 0; i < SEGMENTS; i++) {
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

  /* Wing shape. Points: 0 body edge, 1 elbow, 2 wrist,
     3..6 finger tips, 7 rear body attach. */
  function buildWingShape(wing) {
    const side = wing.side;
    const sh = pts[SHOULDER];
    const rear = pts[WING_REAR];
    const ca = Math.cos(sh.a);
    const sa = Math.sin(sh.a);
    const rdx = rear.x - sh.x;
    const rdy = rear.y - sh.y;
    const rearU = rdx * ca + rdy * sa;
    const rearV = side * (-rdx * sa + rdy * ca);
    const amp = 0.5 + 0.35 * moveEnergy;

    const place = (u, v, out) => {
      const phi = 0.25 + amp * Math.sin(wingPhase - (0.9 * v) / 100);
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);
      const uu = u - 0.28 * v * sp;
      const vv = v * cp;
      out.x = sh.x + ca * uu - side * sa * vv;
      out.y = sh.y + sa * uu + side * ca * vv;
    };

    const p = wing.p;
    place(0, halfW[SHOULDER] * 0.7, p[0]);
    for (let k = 1; k < WING_SKELETON.length; k++) {
      place(WING_SKELETON[k][0], WING_SKELETON[k][1], p[k]);
    }
    place(rearU, rearV + halfW[WING_REAR] * 0.6, p[7]);

    const path = new Path2D();
    path.moveTo(p[0].x, p[0].y);
    path.lineTo(p[1].x, p[1].y);
    path.lineTo(p[2].x, p[2].y);
    path.lineTo(p[3].x, p[3].y);
    for (let k = 3; k <= 6; k++) {
      const a = p[k];
      const b = p[k === 6 ? 7 : k + 1];
      const pull = k === 6 ? 0.1 : 0.22;
      const cx = (a.x + b.x) / 2 + (p[2].x - (a.x + b.x) / 2) * pull;
      const cy = (a.y + b.y) / 2 + (p[2].y - (a.y + b.y) / 2) * pull;
      path.quadraticCurveTo(cx, cy, b.x, b.y);
    }
    path.closePath();
    wing.path = path;
    wing.lift = (Math.sin(wingPhase) + 1) / 2; // 1 = wing raised
  }

  /* ---------- drawing ---------- */
  function drawWing(wing) {
    const p = wing.p;
    const g = ctx.createLinearGradient(p[0].x, p[0].y, p[4].x, p[4].y);
    g.addColorStop(0, "#FFFFFF");
    g.addColorStop(1, "#DCE2EA");
    ctx.fillStyle = g;
    ctx.fill(wing.path);

    // raised wing shows its underside: a little darker
    ctx.fillStyle = `rgba(110, 125, 150, ${0.04 + 0.14 * wing.lift})`;
    ctx.fill(wing.path);

    ctx.strokeStyle = C.edge;
    ctx.lineWidth = 1.3;
    ctx.stroke(wing.path);

    // finger bones (dark edge, then light core)
    const drawBones = (width, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(p[0].x, p[0].y);
      ctx.lineTo(p[1].x, p[1].y);
      ctx.lineTo(p[2].x, p[2].y);
      for (let k = 3; k <= 6; k++) {
        ctx.moveTo(p[2].x, p[2].y);
        ctx.lineTo(p[k].x, p[k].y);
      }
      ctx.stroke();
    };
    drawBones(3.6, C.edge);
    drawBones(2, C.bone);

    // small claw at the wrist
    ctx.strokeStyle = C.edge;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(p[2].x, p[2].y);
    ctx.lineTo(p[2].x + (p[2].x - p[1].x) * 0.28, p[2].y + (p[2].y - p[1].y) * 0.28);
    ctx.stroke();
  }

  function drawLegs() {
    legs.forEach((leg) => {
      const s = pts[leg.seg];
      const sx = s.x + s.nx * leg.side * halfW[leg.seg] * 0.8;
      const sy = s.y + s.ny * leg.side * halfW[leg.seg] * 0.8;
      const upper = leg.len * 0.62;
      const lower = leg.len * 0.62;
      let dx = leg.fx - sx;
      let dy = leg.fy - sy;
      let d = Math.hypot(dx, dy);
      const reach = upper + lower - 0.5;
      if (d > reach) {
        dx *= reach / d;
        dy *= reach / d;
        d = reach;
      }
      const base = Math.atan2(dy, dx);
      const cosB = clamp((upper * upper + d * d - lower * lower) / (2 * upper * Math.max(d, 0.01)), -1, 1);
      const knee = base + Math.acos(cosB) * leg.side;
      const kx = sx + Math.cos(knee) * upper;
      const ky = sy + Math.sin(knee) * upper;
      const fx = sx + dx;
      const fy = sy + dy;

      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(kx, ky);
      ctx.lineTo(fx, fy);
      ctx.strokeStyle = C.edge;
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.strokeStyle = C.body;
      ctx.lineWidth = 3;
      ctx.stroke();

      const fa = Math.atan2(fy - ky, fx - kx);
      ctx.strokeStyle = C.edge;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (const off of [-0.55, 0, 0.55]) {
        ctx.moveTo(fx, fy);
        ctx.lineTo(fx + Math.cos(fa + off) * 6, fy + Math.sin(fa + off) * 6);
      }
      ctx.stroke();
    });
  }

  function neckSpikes() {
    const path = new Path2D();
    for (const i of [2, 4, 6]) {
      for (const sd of [-1, 1]) {
        const a = pts[i];
        const b = pts[i + 1];
        const e0x = a.x + a.nx * sd * halfW[i];
        const e0y = a.y + a.ny * sd * halfW[i];
        const e1x = b.x + b.nx * sd * halfW[i + 1];
        const e1y = b.y + b.ny * sd * halfW[i + 1];
        const ax = e1x + b.nx * sd * 5.5 - Math.cos(b.a) * 4;
        const ay = e1y + b.ny * sd * 5.5 - Math.sin(b.a) * 4;
        path.moveTo(e0x, e0y);
        path.lineTo(ax, ay);
        path.lineTo(e1x, e1y);
        path.closePath();
      }
    }
    return path;
  }

  function tailFin() {
    const e = pts[SEGMENTS - 1];
    const tx = -Math.cos(e.a);
    const ty = -Math.sin(e.a);
    const path = new Path2D();
    path.moveTo(e.x - tx * 2, e.y - ty * 2);
    path.quadraticCurveTo(
      e.x + tx * 9 + e.nx * 11, e.y + ty * 9 + e.ny * 11,
      e.x + tx * 27, e.y + ty * 27
    );
    path.quadraticCurveTo(
      e.x + tx * 9 - e.nx * 11, e.y + ty * 9 - e.ny * 11,
      e.x - tx * 2, e.y - ty * 2
    );
    path.closePath();
    return path;
  }

  function chevrons() {
    const path = new Path2D();
    for (let i = 3; i < SEGMENTS - 5; i += 2) {
      const p = pts[i];
      const fx = Math.cos(p.a);
      const fy = Math.sin(p.a);
      const w = halfW[i] * 0.55;
      const tipX = p.x + fx * 2.4;
      const tipY = p.y + fy * 2.4;
      path.moveTo(p.x - fx * 1.6 + p.nx * w, p.y - fy * 1.6 + p.ny * w);
      path.lineTo(tipX, tipY);
      path.lineTo(p.x - fx * 1.6 - p.nx * w, p.y - fy * 1.6 - p.ny * w);
    }
    return path;
  }

  function drawHead(shadowOnly) {
    const h = pts[0];
    ctx.save();
    if (shadowOnly) {
      ctx.translate(h.x + 5, h.y + 8);
      ctx.rotate(head.angle);
      ctx.fillStyle = C.shadow;
      headHorns.forEach((p) => ctx.fill(p));
      ctx.fill(headSkull);
      ctx.restore();
      return;
    }
    ctx.translate(h.x, h.y);
    ctx.rotate(head.angle);

    // horns and cheek fins sit behind the skull
    headHorns.forEach((p) => {
      ctx.fillStyle = C.horn;
      ctx.fill(p);
      ctx.strokeStyle = C.edge;
      ctx.lineWidth = 1.2;
      ctx.stroke(p);
    });
    headFins.forEach((p) => {
      ctx.fillStyle = "#F1F4F7";
      ctx.fill(p);
      ctx.strokeStyle = C.edge;
      ctx.lineWidth = 1.1;
      ctx.stroke(p);
    });

    const g = ctx.createLinearGradient(-13, -10, 18, 10);
    g.addColorStop(0, "#FFFFFF");
    g.addColorStop(1, "#D9DFE7");
    ctx.fillStyle = g;
    ctx.fill(headSkull);
    ctx.strokeStyle = C.edge;
    ctx.lineWidth = 1.4;
    ctx.stroke(headSkull);

    // brow ridges, nose line
    ctx.strokeStyle = C.edgeSoft;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    for (const s of [-1, 1]) {
      ctx.moveTo(15, s * 5.2);
      ctx.quadraticCurveTo(8, s * 7.4, -1, s * 6);
    }
    ctx.moveTo(30, 0);
    ctx.lineTo(8, 0);
    ctx.stroke();

    // eyes
    for (const s of [-1, 1]) {
      ctx.fillStyle = C.iris;
      ctx.strokeStyle = C.edge;
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.ellipse(5.5, s * 5, 2.7, 2.1, 0, 0, TAU);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = C.pupil;
      ctx.beginPath();
      ctx.ellipse(5.9, s * 5, 0.8, 1.7, 0, 0, TAU);
      ctx.fill();
    }

    // nostrils
    ctx.fillStyle = C.edge;
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(27.2, s * 1.1, 0.8, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  /* ---------- one frame ---------- */
  function render() {
    // Only clear the area that was/is covered, not the entire screen
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < SEGMENTS; i++) {
      const p = pts[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const pad = 150;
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
    ctx.globalAlpha = alpha;

    wings.forEach(buildWingShape);

    const bodyPath = stripPath(fill(lo, -1), fill(hi, 1));
    for (let i = 0; i < SEGMENTS; i++) {
      const p = pts[i];
      const dot = p.nx * LIGHT.x + p.ny * LIGHT.y;
      lo[i] = clamp(dot * 0.5 - 0.42, -0.97, 0.97);
      hi[i] = clamp(dot * 0.5 + 0.42, -0.97, 0.97);
    }
    const shadePath = stripPath(lo, hi);
    for (let i = 0; i < SEGMENTS; i++) {
      const p = pts[i];
      const dot = p.nx * LIGHT.x + p.ny * LIGHT.y;
      lo[i] = clamp(-dot * 0.45 - 0.16, -0.97, 0.97);
      hi[i] = clamp(-dot * 0.45 + 0.16, -0.97, 0.97);
    }
    const lightPath = stripPath(lo, hi);
    const finPath = tailFin();

    // soft drop shadows (cheap offset copies, no blur)
    ctx.save();
    ctx.translate(5, 8);
    ctx.fillStyle = C.shadow;
    wings.forEach((w) => ctx.fill(w.path));
    ctx.fill(bodyPath);
    ctx.fill(finPath);
    ctx.restore();
    drawHead(true);

    drawLegs();
    wings.forEach(drawWing);

    // body
    const bg = ctx.createLinearGradient(pts[0].x, pts[0].y, pts[SEGMENTS - 1].x, pts[SEGMENTS - 1].y);
    bg.addColorStop(0, C.body);
    bg.addColorStop(1, C.bodyEnd);
    ctx.fillStyle = bg;
    ctx.fill(bodyPath);
    ctx.fillStyle = C.shade;
    ctx.fill(shadePath);
    ctx.fillStyle = C.light;
    ctx.fill(lightPath);
    ctx.strokeStyle = C.edge;
    ctx.lineWidth = 1.3;
    ctx.stroke(bodyPath);

    ctx.strokeStyle = C.edgeSoft;
    ctx.lineWidth = 1;
    ctx.stroke(chevrons());

    // tail fin and neck spikes
    ctx.fillStyle = "#F4F6F9";
    ctx.fill(finPath);
    ctx.strokeStyle = C.edge;
    ctx.lineWidth = 1.3;
    ctx.stroke(finPath);
    const spikes = neckSpikes();
    ctx.fillStyle = "#F4F6F9";
    ctx.fill(spikes);
    ctx.stroke(spikes);

    drawHead(false);
    ctx.globalAlpha = 1;
  }

  // helper used for the full-width body ribbon (-1 .. +1)
  function fill(arr, value) {
    arr.fill(value);
    return arr;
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
