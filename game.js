(() => {
  "use strict";

  /** @type {HTMLCanvasElement} */
  const canvas = document.getElementById("game");
  const ctx = canvas.getContext("2d", { alpha: false });

  const overlay = document.getElementById("overlay");
  const titleEl = document.getElementById("title");
  const subtitleEl = document.getElementById("subtitle");
  const resultLine = document.getElementById("resultLine");
  const btnStart = document.getElementById("btnStart");
  const btnRestart = document.getElementById("btnRestart");

  const hud = document.getElementById("hud");
  const hudDistance = document.getElementById("hudDistance");
  const hudFinish = document.getElementById("hudFinish");
  const hudTime = document.getElementById("hudTime");
  const hudLevel = document.getElementById("hudLevel");
  const hudStage = document.getElementById("hudStage");

  const DPR = () => Math.max(1, Math.min(2, window.devicePixelRatio || 1));

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function formatSeconds(sec) {
    return sec.toFixed(2);
  }

  function randRange(min, max) {
    return min + Math.random() * (max - min);
  }

  // ----- Game config (tuned for "feel") -----
  const WORLD = {
    segmentLen: 22,
    viewSegments: 34,
    baseHalfWidth: 190,
    minHalfWidth: 110,
    wallPadding: 14,
    curveLimit: 260,
  };

  const CAR = {
    halfW: 18,
    halfH: 30,
    // "More physical" lateral model (still lightweight/arcade)
    steerMax: 0.62, // radians
    steerRate: 3.6, // rad/s
    steerReturn: 4.8, // rad/s (how fast it centers)
    wheelbase: 150, // in world-x units (tuning parameter)
    aeroDrag: 0.0009, // speed^2 drag
    rollingDrag: 0.35, // linear drag
    engineAccel: 520, // units/s^2
    brakeDecel: 720, // units/s^2
    gripBase: 1150, // max lateral accel (units/s^2)
    gripRamp: 560, // extra grip with difficulty
    slipDamp: 2.8, // lateral velocity damping
    maxSpeed: 980,
    minSpeed: 210,
  };

  const GAME = {
    // Stage system: each stage gets longer and curvier
    baseFinishDistance: 1800,
    finishAddPerStage: 650,
    baseTimeLimit: 40,
    timeAddPerStage: 6,
    difficultyRampEvery: 280, // distance
    maxLevel: 12,
    maxStage: 6,
  };

  // ----- World generation -----
  /** @type {{z:number, centerX:number, halfW:number}[]} */
  let segments = [];
  /** @type {{z:number, side:-1|1, kind:"lamp"|"tree"|"building", offset:number, w:number, h:number, hue:number}[]} */
  let props = [];

  let stage = 1;
  let finishDistance = GAME.baseFinishDistance;
  let timeLimit = GAME.baseTimeLimit;
  let stageCurveLimit = WORLD.curveLimit;

  function applyStageConfig() {
    finishDistance = GAME.baseFinishDistance + (stage - 1) * GAME.finishAddPerStage;
    timeLimit = GAME.baseTimeLimit + (stage - 1) * GAME.timeAddPerStage;
    stageCurveLimit = lerp(220, 560, (stage - 1) / (GAME.maxStage - 1));
  }

  function buildWorld() {
    segments = [];
    props = [];
    applyStageConfig();
    const totalSegments = Math.ceil((finishDistance + 980) / WORLD.segmentLen);

    // Generate continuous left/right turns using "turn blocks"
    let centerX = 0;
    let roadHeading = 0; // radians
    let curv = 0; // rad per segment (signed)
    let blockLeft = 0;
    let blockType = "normal"; // "normal" | "corner"
    function pickBlock(levelT) {
      // Occasionally inject a sharp 90°-ish corner.
      // Higher stages => higher chance.
      const cornerChance = lerp(0.02, 0.10, (stage - 1) / (GAME.maxStage - 1));
      const wantCorner = Math.random() < cornerChance && levelT > 0.10;
      blockType = wantCorner ? "corner" : "normal";

      const len = wantCorner
        ? Math.floor(randRange(7, 11))
        : Math.floor(lerp(10, 22, levelT) + randRange(-2, 3));

      const strength = wantCorner
        ? lerp(0.020, 0.032, (stage - 1) / (GAME.maxStage - 1)) * randRange(0.85, 1.15)
        : lerp(0.004, 0.011, levelT) * randRange(0.75, 1.15);
      const dir = Math.random() < 0.5 ? -1 : 1;
      blockLeft = Math.max(7, len);
      curv = dir * strength;
    }
    let halfW = WORLD.baseHalfWidth;

    for (let i = 0; i <= totalSegments; i++) {
      const z = i * WORLD.segmentLen;
      const level = difficultyLevelForDistance(z);
      const levelT = (level - 1) / (GAME.maxLevel - 1);
      const narrow = lerp(0, WORLD.baseHalfWidth - WORLD.minHalfWidth, (level - 1) / (GAME.maxLevel - 1));
      halfW = WORLD.baseHalfWidth - narrow;

      if (blockLeft <= 0) pickBlock(levelT);
      blockLeft--;

      const blockEase = clamp(blockLeft / 10, 0, 1);
      const easedCurv = curv * (1 - 0.35 * blockEase);

      roadHeading += easedCurv;
      const headingClamp = blockType === "corner" ? 1.32 : 0.65;
      roadHeading = clamp(roadHeading, -headingClamp, headingClamp);

      const curveScale = lerp(0.72, 1.35, (stage - 1) / (GAME.maxStage - 1));
      const k = blockType === "corner" ? 0.095 : 0.045;
      // Use tanh to saturate and create "hard corner" feel.
      centerX += Math.tanh(Math.sin(roadHeading) * 1.6) * stageCurveLimit * k * curveScale;
      const xClamp = blockType === "corner" ? 640 : 480;
      centerX = clamp(centerX, -xClamp, xClamp);

      segments.push({ z, centerX, halfW });

      // Streetscape props outside the walls (procedural)
      // Slightly denser early on, a bit more varied later.
      const density = lerp(0.28, 0.42, (level - 1) / (GAME.maxLevel - 1));
      if (i > 6 && Math.random() < density) {
        const side = Math.random() < 0.5 ? -1 : 1;
        const r = Math.random();
        /** @type {"lamp"|"tree"|"building"} */
        const kind = r < 0.50 ? "lamp" : r < 0.82 ? "tree" : "building";
        const baseOffset = kind === "building" ? randRange(80, 160) : randRange(36, 92);
        const offset = baseOffset + (WORLD.baseHalfWidth - halfW) * 0.25;
        const w = kind === "lamp" ? randRange(10, 16) : kind === "tree" ? randRange(20, 34) : randRange(56, 92);
        const h = kind === "lamp" ? randRange(84, 124) : kind === "tree" ? randRange(70, 118) : randRange(110, 220);
        const hue = kind === "building" ? randRange(210, 255) : kind === "tree" ? randRange(110, 150) : randRange(35, 55);
        props.push({ z, side, kind, offset, w, h, hue });
      }
    }
  }

  function difficultyLevelForDistance(distance) {
    const lvl = 1 + Math.floor(distance / GAME.difficultyRampEvery);
    return clamp(lvl, 1, GAME.maxLevel);
  }

  function segAt(z) {
    const idx = Math.floor(z / WORLD.segmentLen);
    return segments[clamp(idx, 0, segments.length - 1)];
  }

  function roadAt(z) {
    const maxIdx = segments.length - 1;
    const raw = z / WORLD.segmentLen;
    const i0 = clamp(Math.floor(raw), 0, maxIdx);
    const i1 = clamp(i0 + 1, 0, maxIdx);
    const t = clamp(raw - i0, 0, 1);
    const a = segments[i0];
    const b = segments[i1];
    return {
      centerX: lerp(a.centerX, b.centerX, t),
      halfW: lerp(a.halfW, b.halfW, t),
      bend: Math.abs(b.centerX - a.centerX),
    };
  }

  function collisionInset(bend, lateralV) {
    // Tighter boundary for more precise wall contact.
    const bendBuffer = clamp(bend * 0.14, 0, 3);
    const slipBuffer = clamp(Math.abs(lateralV) * 0.007, 0, 2);
    return WORLD.wallPadding + bendBuffer + slipBuffer;
  }

  function isCarColliding(prevX, nextX, centerZ, bodyYaw) {
    // Swept multi-point collision:
    // - sample multiple points along car length
    // - include previous->current lateral sweep to avoid tunneling
    // - account for yaw (drift angle) so front/rear occupy different x
    const zOffsets = [-0.85, -0.45, 0, 0.45, 0.85];
    const baseHalfW = CAR.halfW * 0.76;
    const yawTan = Math.tan(bodyYaw);

    for (let i = 0; i < zOffsets.length; i++) {
      const localZ = zOffsets[i] * CAR.halfH;
      const sampleZ = centerZ + localZ;
      const r = roadAt(sampleZ);

      const prevPointX = prevX + localZ * yawTan;
      const nextPointX = nextX + localZ * yawTan;

      const sideExtra = Math.abs(localZ) * Math.abs(Math.sin(bodyYaw)) * 0.16;
      const halfW = baseHalfW + sideExtra;

      const spanL = Math.min(prevPointX, nextPointX) - halfW;
      const spanR = Math.max(prevPointX, nextPointX) + halfW;

      // Same boundary used by rendering walls to keep visuals aligned with detection.
      const allowed = collisionInset(r.bend, carVX);

      const left = r.centerX - r.halfW + allowed;
      const right = r.centerX + r.halfW - allowed;

      if (spanL < left || spanR > right) return true;
    }

    return false;
  }

  // ----- State -----
  const State = {
    START: "start",
    PLAYING: "playing",
    WON: "won",
    OVER: "over",
  };

  let state = State.START;
  let lastT = 0;

  // "player" is at z distance; car is on screen moving laterally
  let playerZ = 0;
  let speed = 360;
  let timeLeft = timeLimit;
  let carX = 0;
  let carVX = 0; // lateral velocity in world-x units/s
  let steerAngle = 0; // radians
  let slipVisual = 0;

  const keys = new Set();

  function resetGame() {
    buildWorld();
    playerZ = 0;
    speed = 360;
    timeLeft = timeLimit;
    carX = 0;
    carVX = 0;
    steerAngle = 0;
    slipVisual = 0;
    lastT = 0;
  }

  // ----- Canvas size -----
  function resize() {
    const dpr = DPR();
    const w = Math.floor(window.innerWidth * dpr);
    const h = Math.floor(window.innerHeight * dpr);
    canvas.width = w;
    canvas.height = h;
    canvas.style.width = `${window.innerWidth}px`;
    canvas.style.height = `${window.innerHeight}px`;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = true;
  }

  window.addEventListener("resize", resize, { passive: true });

  // ----- Input -----
  window.addEventListener(
    "keydown",
    (e) => {
      const k = e.key.toLowerCase();
      if (["w", "a", "s", "d", " ", "shift"].includes(k)) e.preventDefault();
      keys.add(k);
      if (state === State.START && (k === " " || k === "enter")) startGame();
      if ((state === State.OVER || state === State.WON) && (k === " " || k === "enter")) restartGame();
    },
    { passive: false }
  );

  window.addEventListener(
    "keyup",
    (e) => {
      keys.delete(e.key.toLowerCase());
    },
    { passive: true }
  );

  // ----- UI actions -----
  btnStart.addEventListener("click", () => startGame());
  btnRestart.addEventListener("click", () => restartGame());

  function showOverlay(mode) {
    overlay.classList.remove("hidden");
    btnStart.classList.toggle("hidden", mode !== State.START);
    btnRestart.classList.toggle("hidden", mode === State.START);
    resultLine.classList.toggle("hidden", mode === State.START);
  }

  function hideOverlay() {
    overlay.classList.add("hidden");
  }

  function startGame() {
    resetGame();
    state = State.PLAYING;
    hideOverlay();
    hud.classList.remove("hidden");
  }

  function restartGame() {
    // Stage flow:
    // - Win => next stage (until maxStage)
    // - Game over => back to previous stage
    // - Otherwise => stage 1
    if (state === State.WON) stage = stage < GAME.maxStage ? stage + 1 : 1;
    else if (state === State.OVER) stage = Math.max(1, stage - 1);
    else stage = 1;
    startGame();
  }

  function endGame(win, loseReason = "") {
    state = win ? State.WON : State.OVER;
    hud.classList.add("hidden");
    showOverlay(state);

    if (win) {
      const isLast = stage >= GAME.maxStage;
      titleEl.textContent = isLast ? "全破！YOU WIN" : `過關！第 ${stage} 關完成`;
      const timeUsed = timeLimit - timeLeft;
      const score = Math.max(0, Math.round(timeLeft * 1000));
      resultLine.textContent = `目前關卡：第 ${stage} 關。用時 ${formatSeconds(timeUsed)}s，分數 ${score}。下一關會更長、更彎、更難。`;
      subtitleEl.textContent = isLast ? "已完成所有關卡！按下「重新開始」或空白鍵再玩一次。" : "按下「下一關」或空白鍵繼續。";
      btnRestart.textContent = isLast ? "重新開始" : "下一關";
    } else {
      titleEl.textContent = "GAME OVER";
      if (loseReason === "timeout") resultLine.textContent = `目前關卡：第 ${stage} 關。失敗原因：時間到。`;
      else if (loseReason === "wall") resultLine.textContent = `目前關卡：第 ${stage} 關。失敗原因：撞牆。`;
      else resultLine.textContent = `目前關卡：第 ${stage} 關。失敗原因：未指定。`;
      subtitleEl.textContent = "按下「重新開始」或空白鍵再試一次。";
      btnRestart.textContent = "重新開始";
    }
  }

  // ----- Simulation -----
  function update(dt) {
    if (state !== State.PLAYING) return;

    timeLeft -= dt;
    if (timeLeft <= 0) {
      timeLeft = 0;
      endGame(false, "timeout");
      return;
    }

    const level = difficultyLevelForDistance(playerZ);
    const levelT = (level - 1) / (GAME.maxLevel - 1);

    // Speed ramps up with difficulty (even if player doesn't accelerate)
    const targetMinSpeed = lerp(CAR.minSpeed, 420, levelT);
    const boosting = keys.has("shift");
    const boostMul = boosting ? 1.35 : 1.0;
    const maxSpeed = lerp(CAR.maxSpeed, 1280, levelT) * (boosting ? 1.12 : 1.0);

    // Throttle/brake + drag (more physical than hard clamp only)
    const throttle = keys.has("w") ? 1 : 0;
    const brake = keys.has("s") ? 1 : 0;
    // Shift = boost (stronger engine)
    const engine = (throttle + (boosting ? 0.65 : 0)) * CAR.engineAccel * boostMul;
    const braking = brake * CAR.brakeDecel;
    const drag = CAR.rollingDrag * speed + CAR.aeroDrag * speed * speed;
    speed += (engine - braking - drag) * dt;
    speed = clamp(speed, targetMinSpeed, maxSpeed);

    // Steering: target angle + rate limit + auto-centering
    let steerInput = 0;
    if (keys.has("a")) steerInput -= 1;
    if (keys.has("d")) steerInput += 1;
    const targetSteer = steerInput * CAR.steerMax;
    if (Math.abs(targetSteer) > Math.abs(steerAngle)) {
      steerAngle = moveToward(steerAngle, targetSteer, CAR.steerRate * dt);
    } else {
      steerAngle = moveToward(steerAngle, targetSteer, (CAR.steerRate * 0.85) * dt);
    }
    if (steerInput === 0) steerAngle = moveToward(steerAngle, 0, CAR.steerReturn * dt);

    // Lateral dynamics (bicycle-ish): yaw rate -> lateral accel, limited by "grip"
    const wheelbase = CAR.wheelbase;
    const yawRate = (speed / wheelbase) * Math.tan(steerAngle); // rad/s (scale-ish)
    let latAccel = speed * yawRate; // units/s^2 in world-x
    const maxLat = CAR.gripBase + CAR.gripRamp * levelT;
    latAccel = clamp(latAccel, -maxLat, maxLat);

    const prevCarX = carX;
    carVX += latAccel * dt;
    // Less damping at higher speed => more "tail-out" feel
    const slipDamp = lerp(CAR.slipDamp * 1.15, CAR.slipDamp * 0.65, clamp(speed / 1100, 0, 1));
    carVX *= Math.exp(-slipDamp * dt);
    carX += carVX * dt;

    // Visual slip (for rotating car + skid)
    const slip = Math.atan2(carVX, Math.max(1, speed));
    slipVisual = lerp(slipVisual, slip, 1 - Math.exp(-10 * dt));

    // Move forward
    playerZ += speed * dt;

    const bodyYaw = clamp(slipVisual * 0.9 + steerAngle * 0.18, -0.65, 0.65);
    const hitWall = isCarColliding(prevCarX, carX, playerZ, bodyYaw);
    if (hitWall) {
      endGame(false, "wall");
      return;
    }

    if (playerZ >= finishDistance) {
      endGame(true);
      return;
    }

    // HUD
    hudDistance.textContent = Math.min(finishDistance, Math.floor(playerZ)).toString();
    hudFinish.textContent = finishDistance.toString();
    hudTime.textContent = formatSeconds(timeLeft);
    hudLevel.textContent = level.toString();
    hudStage.textContent = stage.toString();
  }

  // ----- Rendering -----
  function draw() {
    const w = canvas.width;
    const h = canvas.height;

    // Background
    ctx.fillStyle = "#070a12";
    ctx.fillRect(0, 0, w, h);

    drawGlow(w, h);
    drawRoad(w, h);
    drawCar(w, h);
    drawFinishHint(w, h);
  }

  function drawGlow(w, h) {
    const g = ctx.createRadialGradient(w * 0.5, h * 0.35, 10, w * 0.5, h * 0.35, h * 0.9);
    g.addColorStop(0, "rgba(102, 227, 255, 0.08)");
    g.addColorStop(0.6, "rgba(124, 92, 255, 0.06)");
    g.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  function drawRoad(w, h) {
    // Simple pseudo-perspective: near segments are thicker and lower on screen
    const horizonY = h * 0.26;
    const roadBottomY = h * 1.02;

    const z0 = playerZ;

    // Precompute screen-space polylines for left/right boundaries
    const leftPts = [];
    const rightPts = [];
    const centerPts = [];
    const samples = [];

    for (let i = 0; i <= WORLD.viewSegments; i++) {
      const z = z0 + i * WORLD.segmentLen;
      const r = roadAt(z);

      const t = i / WORLD.viewSegments; // 0 near? we'll invert in mapping
      const inv = 1 - t;
      const y = lerp(roadBottomY, horizonY, t);

      // Width shrinks toward horizon
      const perspective = lerp(1.0, 0.14, t);

      const centerX = (w * 0.5) + (r.centerX - carX) * perspective;
      const halfW = r.halfW * perspective;

      centerPts.push({ x: centerX, y });
      leftPts.push({ x: centerX - halfW, y });
      rightPts.push({ x: centerX + halfW, y });
      samples.push({
        z,
        centerX,
        halfW,
        halfWWorld: r.halfW,
        bend: r.bend,
        perspective,
        y,
        t,
      });

      // subtle lane markers effect based on z
      if (i > 0 && inv > 0.12) {
        const dash = Math.sin((z * 0.08) + playerZ * 0.02);
        if (dash > 0.4) {
          ctx.strokeStyle = "rgba(255,255,255,0.08)";
          ctx.lineWidth = Math.max(1, 6 * perspective);
          ctx.beginPath();
          ctx.moveTo(centerX, y);
          ctx.lineTo(centerX, y + (h * 0.035 * perspective));
          ctx.stroke();
        }
      }
    }

    // Road fill
    ctx.fillStyle = "rgba(10, 14, 24, 0.95)";
    ctx.beginPath();
    ctx.moveTo(leftPts[0].x, leftPts[0].y);
    for (let i = 1; i < leftPts.length; i++) ctx.lineTo(leftPts[i].x, leftPts[i].y);
    for (let i = rightPts.length - 1; i >= 0; i--) ctx.lineTo(rightPts[i].x, rightPts[i].y);
    ctx.closePath();
    ctx.fill();

    // Road edge lines
    ctx.strokeStyle = "rgba(102, 227, 255, 0.18)";
    ctx.lineWidth = Math.max(1, w * 0.0022);
    strokePolyline(leftPts);
    strokePolyline(rightPts);

    // Walls
    drawWalls(samples);

    // Streetscape (outside the walls)
    drawProps(w, h, z0, samples);

    // Subtle center line (glow)
    ctx.strokeStyle = "rgba(124, 92, 255, 0.10)";
    ctx.lineWidth = Math.max(1, w * 0.0015);
    strokePolyline(centerPts);

    // Vignette
    const vg = ctx.createLinearGradient(0, 0, 0, h);
    vg.addColorStop(0, "rgba(0,0,0,0.18)");
    vg.addColorStop(0.5, "rgba(0,0,0,0)");
    vg.addColorStop(1, "rgba(0,0,0,0.55)");
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, w, h);
  }

  function strokePolyline(pts) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
  }

  function drawWalls(samples) {
    for (let i = 0; i < samples.length - 1; i++) {
      const s0 = samples[i];
      const s1 = samples[i + 1];

      // Render exactly where collision is detected (inset boundary),
      // so wall line, streetscape, and collision all align.
      const inset0 = collisionInset(s0.bend, carVX);
      const inset1 = collisionInset(s1.bend, carVX);
      const half0 = Math.max(8, s0.halfWWorld - inset0) * s0.perspective;
      const half1 = Math.max(8, s1.halfWWorld - inset1) * s1.perspective;

      const aL = { x: s0.centerX - half0, y: s0.y };
      const bL = { x: s1.centerX - half1, y: s1.y };
      const aR = { x: s0.centerX + half0, y: s0.y };
      const bR = { x: s1.centerX + half1, y: s1.y };

      const t = i / (samples.length - 1);
      const alpha = lerp(0.62, 0.06, t);
      const thick = lerp(14, 2, t);

      // left wall
      ctx.strokeStyle = `rgba(255, 96, 96, ${alpha})`;
      ctx.lineWidth = thick;
      ctx.beginPath();
      ctx.moveTo(aL.x, aL.y);
      ctx.lineTo(bL.x, bL.y);
      ctx.stroke();

      // right wall
      ctx.strokeStyle = `rgba(255, 96, 96, ${alpha})`;
      ctx.lineWidth = thick;
      ctx.beginPath();
      ctx.moveTo(aR.x, aR.y);
      ctx.lineTo(bR.x, bR.y);
      ctx.stroke();
    }
  }

  function drawCar(w, h) {
    const carY = h * 0.78;
    const cx = w * 0.5;

    const bodyW = CAR.halfW * 2;
    const bodyH = CAR.halfH * 2;

    // Shadow
    ctx.fillStyle = "rgba(0,0,0,0.45)";
    ctx.beginPath();
    ctx.ellipse(cx, carY + bodyH * 0.44, bodyW * 0.62, bodyH * 0.26, 0, 0, Math.PI * 2);
    ctx.fill();

    // Skid marks when drifting
    const drift = clamp(Math.abs(slipVisual) * (speed / 900), 0, 1);
    if (drift > 0.28) {
      ctx.strokeStyle = `rgba(0,0,0,${0.18 + drift * 0.22})`;
      ctx.lineWidth = Math.max(1, w * 0.0011);
      ctx.beginPath();
      ctx.moveTo(cx - bodyW * 0.22, carY + bodyH * 0.58);
      ctx.lineTo(cx - bodyW * 0.36, carY + bodyH * 0.88);
      ctx.moveTo(cx + bodyW * 0.22, carY + bodyH * 0.58);
      ctx.lineTo(cx + bodyW * 0.36, carY + bodyH * 0.88);
      ctx.stroke();
    }

    // Body (rotate slightly with slip to sell drifting)
    const steerN = clamp(steerAngle / CAR.steerMax, -1, 1);
    const rot = clamp(slipVisual * 0.75 + steerN * 0.10, -0.55, 0.55);
    ctx.save();
    ctx.translate(cx, carY);
    ctx.rotate(rot);
    ctx.translate(-cx, -carY);

    const grd = ctx.createLinearGradient(cx - bodyW, carY - bodyH, cx + bodyW, carY + bodyH);
    grd.addColorStop(0, "rgba(102, 227, 255, 0.92)");
    grd.addColorStop(0.55, "rgba(124, 92, 255, 0.88)");
    grd.addColorStop(1, "rgba(255, 255, 255, 0.15)");

    roundRectFill(cx - bodyW / 2, carY - bodyH / 2, bodyW, bodyH, 10, grd);
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.lineWidth = Math.max(1, w * 0.0014);
    roundRectStroke(cx - bodyW / 2, carY - bodyH / 2, bodyW, bodyH, 10);

    // Windshield
    roundRectFill(cx - bodyW * 0.28, carY - bodyH * 0.26, bodyW * 0.56, bodyH * 0.38, 8, "rgba(10,14,24,0.7)");

    // Direction hint (small arrow)
    const steer = steerN;
    ctx.fillStyle = "rgba(255,255,255,0.20)";
    ctx.beginPath();
    ctx.moveTo(cx + steer * 10, carY - bodyH * 0.58);
    ctx.lineTo(cx - 10 + steer * 10, carY - bodyH * 0.42);
    ctx.lineTo(cx + 10 + steer * 10, carY - bodyH * 0.42);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  function moveToward(v, target, maxDelta) {
    if (v < target) return Math.min(target, v + maxDelta);
    if (v > target) return Math.max(target, v - maxDelta);
    return v;
  }

  function drawProps(w, h, z0, samples) {
    if (!props.length) return;

    const z1 = z0 + WORLD.segmentLen * WORLD.viewSegments;
    // Draw far -> near so near props overlap nicely
    for (let pIdx = 0; pIdx < props.length; pIdx++) {
      const p = props[pIdx];
      if (p.z < z0 || p.z > z1) continue;

      const i = clamp(Math.floor((p.z - z0) / WORLD.segmentLen), 0, samples.length - 1);
      const s = samples[i];
      const edgeX = s.centerX + p.side * s.halfW;
      const px = edgeX + p.side * (p.offset * s.perspective);
      const baseY = s.y;

      const scale = s.perspective;
      const pw = p.w * scale;
      const ph = p.h * scale;

      const fade = clamp(1 - s.t * 0.92, 0.06, 1);

      if (p.kind === "building") {
        // building block
        const col = `hsla(${p.hue}, 40%, 58%, ${0.22 * fade})`;
        roundRectFill(px - pw / 2, baseY - ph, pw, ph, 6 * scale, col);
        // windows
        const winAlpha = 0.16 * fade;
        ctx.fillStyle = `rgba(255, 255, 255, ${winAlpha})`;
        const rows = Math.max(2, Math.floor(ph / (14 * scale)));
        const cols = Math.max(2, Math.floor(pw / (16 * scale)));
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            if (Math.sin((p.z * 0.01) + r * 1.7 + c * 2.1) < 0.25) continue;
            ctx.fillRect(px - pw / 2 + (c + 0.25) * (pw / cols), baseY - ph + (r + 0.25) * (ph / rows), (pw / cols) * 0.35, (ph / rows) * 0.28);
          }
        }
        // base shadow
        ctx.fillStyle = `rgba(0,0,0,${0.20 * fade})`;
        ctx.fillRect(px - pw / 2, baseY - 2 * scale, pw, 4 * scale);
      } else if (p.kind === "tree") {
        // trunk
        ctx.fillStyle = `rgba(120, 86, 54, ${0.38 * fade})`;
        ctx.fillRect(px - (pw * 0.12), baseY - ph * 0.28, pw * 0.24, ph * 0.28);
        // canopy
        const g = ctx.createRadialGradient(px, baseY - ph * 0.52, 2, px, baseY - ph * 0.52, ph * 0.34);
        g.addColorStop(0, `hsla(${p.hue}, 48%, 56%, ${0.34 * fade})`);
        g.addColorStop(1, `hsla(${p.hue}, 48%, 38%, ${0.10 * fade})`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(px, baseY - ph * 0.52, pw * 0.42, ph * 0.34, 0, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // lamp post
        ctx.strokeStyle = `rgba(220, 232, 255, ${0.26 * fade})`;
        ctx.lineWidth = Math.max(1, 3.5 * scale);
        ctx.beginPath();
        ctx.moveTo(px, baseY);
        ctx.lineTo(px, baseY - ph);
        ctx.stroke();

        // lamp head glow
        const glow = ctx.createRadialGradient(px, baseY - ph, 1, px, baseY - ph, 26 * scale);
        glow.addColorStop(0, `rgba(255, 244, 190, ${0.22 * fade})`);
        glow.addColorStop(1, "rgba(255, 244, 190, 0)");
        ctx.fillStyle = glow;
        ctx.fillRect(px - 28 * scale, baseY - ph - 28 * scale, 56 * scale, 56 * scale);
      }
    }
  }

  function drawFinishHint(w, h) {
    if (state !== State.PLAYING) return;
    const remain = finishDistance - playerZ;
    if (remain > 620) return;

    const t = clamp(1 - remain / 620, 0, 1);
    const alpha = lerp(0, 0.85, t);
    const y = lerp(h * 0.22, h * 0.12, t);

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = "rgba(255,255,255,0.10)";
    roundRectFill(w * 0.5 - 180, y - 18, 360, 36, 12, "rgba(255,255,255,0.10)");
    ctx.fillStyle = "rgba(255,255,255,0.86)";
    ctx.font = `${Math.floor(h * 0.02)}px ui-sans-serif, system-ui`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("終點在前方！別撞牆！", w * 0.5, y);
    ctx.restore();
  }

  function roundRectFill(x, y, w, h, r, fillStyle) {
    ctx.fillStyle = fillStyle;
    ctx.beginPath();
    roundRectPath(x, y, w, h, r);
    ctx.fill();
  }

  function roundRectStroke(x, y, w, h, r) {
    ctx.beginPath();
    roundRectPath(x, y, w, h, r);
    ctx.stroke();
  }

  function roundRectPath(x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  // ----- Main loop -----
  function frame(tMs) {
    const t = tMs / 1000;
    const dt = lastT ? clamp(t - lastT, 0, 0.05) : 0;
    lastT = t;

    update(dt);
    draw();

    requestAnimationFrame(frame);
  }

  // ----- Boot -----
  function boot() {
    resize();
    resetGame();

    state = State.START;
    titleEl.textContent = "車車遊戲";
    subtitleEl.textContent = "W/S 加減速，A/D 轉向。限時內到終點且不能撞牆。";
    resultLine.classList.add("hidden");
    btnStart.classList.remove("hidden");
    btnRestart.classList.add("hidden");
    overlay.classList.remove("hidden");
    hud.classList.add("hidden");

    hudFinish.textContent = finishDistance.toString();
    hudStage.textContent = stage.toString();

    requestAnimationFrame(frame);
  }

  boot();
})();
