/*
 * Dot scenes: small animated pictures for the project cards on the homepage,
 * one per project, all drawn the same way.
 *
 * Each scene shades a grid of cells (a colour ramp, a tone and a brightness)
 * and the engine draws every cell as a halftone dot: brightness picks one of
 * three dot sizes through an ordered dither. A scene can also ask for static
 * over part of the picture; under static the scene is sampled in coarse
 * blocks, so it resolves coarse-first. Every scene starts as static and
 * clears from left to right the first time it scrolls into view.
 *
 * Scenes:
 *   rda     weather rolling through a window: clean past, noisy forecast
 *   drf     satellite tracks filling in a field on a globe, with uncertainty
 *   seaice  an Arctic night; a satellite scans the pack ice and classifies it
 *
 * Use: <canvas class="dot-scene" data-scene="rda"></canvas> inside a sized box.
 * The dot-grid look is inspired by ascii.rest (MIT).
 */
(function () {
  "use strict";

  var FPS = 12;
  var FLICKER = 2; // how many times a second a cell of static changes
  var REST_AFTER = 75; // seconds without any mouse, key, touch or scroll before the scenes stop until the next one
  var BOOT = 2.4; // seconds for the opening static to clear
  var BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  var NOISE = ["#262d3b", "#465064", "#768296", "#aeb8c7", "#e6ebf3", "#3fd7a0", "#6c4dc2", "#ff9d6b"];
  var TWO_PI = Math.PI * 2;

  // ---------------------------------------------------------------- maths
  function hash(i, j) {
    var h = (Math.imul(i | 0, 374761393) + Math.imul(j | 0, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function vn1(x, s) {
    var i = Math.floor(x),
      f = x - i,
      u = f * f * (3 - 2 * f);
    var a = hash(i, s),
      b = hash(i + 1, s);
    return a + (b - a) * u;
  }
  function fbm1(x, s) {
    return (vn1(x, s) + 0.5 * vn1(x * 2.03, s + 11) + 0.25 * vn1(x * 4.01, s + 23)) / 1.75;
  }
  // A mountain skyline. Sharp-crested noise at three scales: main peaks, the
  // shoulders on their flanks, and small crags, all inside a slow envelope so
  // the range rises and falls. The main shape and the detail are returned
  // separately because the lighting treats them differently.
  var rgBig = 0,
    rgDet = 0;
  function crest(x, s) {
    return 1 - Math.abs(2 * vn1(x, s) - 1);
  }
  function range(x, s) {
    x += 0.3 * (vn1(x * 1.7, s + 5) - 0.5); // stretch the ground unevenly, so no peak is symmetric
    var env = 0.2 + 0.8 * smooth(0.12, 0.88, vn1(x * 0.31, s + 1));
    var r1 = crest(x, s + 2),
      r2 = crest(x * 2.3 + 7, s + 3),
      r3 = crest(x * 5.3 + 3, s + 4),
      r4 = crest(x * 11.7 + 1, s + 6);
    rgBig = env * 0.56 * (0.12 + 0.88 * Math.pow(r1, 1.15));
    rgDet = env * (0.34 * r2 * (0.3 + 0.7 * r1) + 0.17 * r3 * (0.3 + 0.7 * r2) + 0.05 * r4 * r3);
  }
  function vn2(x, y, s) {
    var i = Math.floor(x),
      j = Math.floor(y),
      fx = x - i,
      fy = y - j;
    var ux = fx * fx * (3 - 2 * fx),
      uy = fy * fy * (3 - 2 * fy);
    var a = hash(i + s * 57, j),
      b = hash(i + 1 + s * 57, j),
      c = hash(i + s * 57, j + 1),
      d = hash(i + 1 + s * 57, j + 1);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  }
  function fbm2(x, y, s) {
    return (vn2(x, y, s) + 0.5 * vn2(x * 2.02, y * 2.02, s + 5) + 0.25 * vn2(x * 4.03, y * 4.03, s + 9)) / 1.75;
  }
  function smooth(a, b, v) {
    var x = (v - a) / (b - a);
    x = x < 0 ? 0 : x > 1 ? 1 : x;
    return x * x * (3 - 2 * x);
  }
  // Cellular noise: distance to the nearest and second-nearest feature point.
  // The gap between the two is small along cell borders.
  var vF1 = 0,
    vF2 = 0,
    vId = 0;
  function voronoi(x, y) {
    var ix = Math.floor(x),
      iy = Math.floor(y);
    var f1 = 9,
      f2 = 9,
      id = 0;
    for (var j = -1; j <= 1; j++) {
      for (var i = -1; i <= 1; i++) {
        var cx = ix + i,
          cy = iy + j;
        var dx = cx + 0.12 + 0.76 * hash(cx, cy) - x;
        var dy = cy + 0.12 + 0.76 * hash(cx + 911, cy + 577) - y;
        var d = dx * dx + dy * dy;
        if (d < f1) {
          f2 = f1;
          f1 = d;
          id = hash(cx + 31, cy + 77);
        } else if (d < f2) f2 = d;
      }
    }
    vF1 = Math.sqrt(f1);
    vF2 = Math.sqrt(f2);
    vId = id;
  }
  function unit(v) {
    var l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    return [v[0] / l, v[1] / l, v[2] / l];
  }
  function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }

  var SCENES = {};

  // ================================================================ rda
  // Weather seen from above, held in a window of nine frames: four of
  // history, "now", and four of forecast. The forecast is static, heavier the
  // further ahead. Every frame up to "now" carries its measurements: weather
  // stations (green) and one satellite track (orange). The scene moves in
  // steps, the way the method does:
  //   1. the window rolls one frame to the left, so a new, still noisy frame
  //      arrives at "now";
  //   2. its measurements come in: the stations report, each with a ring, and
  //      a satellite sweeps its track across the frame. The measurements
  //      already in the window light up with them, because they are used
  //      again, together. The static clears outwards from the new ones;
  //   3. a ripple runs back through the history. As it passes, the
  //      measurements there flash and the weather shifts a little: the past
  //      is revised as well.
  //
  // The weather pattern is the costly part, so it is kept in a cache: when
  // the window rolls the cache is shifted and only the new columns are worked
  // out, and between rolls only a small share of the cells is refreshed each
  // frame, which is enough for the clouds to churn slowly.
  SCENES.rda = function (E) {
    var S = E.S,
      out = E.out;
    var PERIOD = 6.6; // seconds per step
    var FIRST = 2.4; // the first step starts as the opening static clears
    var ROLL = 1.0; // seconds for the window to roll one frame
    var SWEEP_AT = 1.5; // when the satellite starts its track, and how long it takes
    var SWEEP = 1.3;
    var RIPPLE_AT = 3.0;
    var RIPPLE = 2.6;
    var GRID = 9; // one possible station per GRID x GRID cells
    var HAZE = 0.5; // how much static the arriving frame carries
    var PING = 1.3; // seconds a station's ring takes to spread
    var REFRESH = 11; // one cell in this many is refreshed each frame
    var cols = 0,
      rows = 0,
      wPal, // cached weather: palette index and brightness per cell
      wB,
      wSt, // 1 where a weather station sits
      lastPan = 0,
      lastL = 0,
      lastR = 0,
      lastT = -99,
      count = 0;
    var pan = 0, // how far the window has rolled, in whole cells
      fw = 1,
      nowL = 0,
      nowR = 0,
      step = -1, // number of the current step
      tau = 99, // seconds into it
      cur = 4, // the frame now at "now"
      settled = 1, // 0..1: how far the frame at "now" has been cleaned up regardless of where
      inUse = 0, // 0..1: the window's measurements are being used right now
      frontL = -99, // the ripple moving back through the history
      frontR = 9999; // and its twin moving out into the forecast
    var cPal = 0,
      cB = 0;
    function put(ramp, tone, b) {
      cPal = E.pal(ramp, tone);
      cB = b;
    }
    // The weather at one cell, as a turbulent flow. Positions are pushed around
    // twice before the cloud pattern is read off: first by large eddies that
    // turn over slowly, then by smaller, faster ones riding on them. A slow
    // wave bends the whole flow, like a meandering jet stream.
    function weather(c, r, t) {
      var U = S.U,
        wx = c + pan;
      if (wx % fw < 1 && r % 2 === 0) {
        put("grid", 0, 0.42); // frame boundaries
        return;
      }
      var x = wx / U,
        y = r / U;
      // Each step revises the picture a little. The revision starts at "now"
      // and travels outwards, so a cell uses the latest version once the
      // ripple has reached it.
      var version = c > frontL && c < frontR ? step : step - 1;
      var revise = 0.085 * (c < nowL ? 0.45 + 0.55 * (c / nowL) : 1);
      x += (vn2(x * 0.9 + version * 13.7, y * 0.9, 61) - 0.5) * revise;
      y += (vn2(x * 0.9 + 5.3, y * 0.9 + version * 9.1, 67) - 0.5) * revise;
      var yj = y + 0.17 * Math.sin(x * 1.25 + t * 0.09) + 0.08 * Math.sin(x * 2.9 - t * 0.14);
      var ax = vn2(x * 1.05 + t * 0.06, yj * 1.5, 41) - 0.5,
        ay = vn2(x * 1.05 + 9.2, yj * 1.5 - t * 0.055, 43) - 0.5;
      var qx = x + 1.05 * ax,
        qy = yj + 1.05 * ay;
      var bx = vn2(qx * 2.6 - t * 0.13, qy * 3.0, 47) - 0.5,
        by = vn2(qx * 2.6 + 4.1, qy * 3.0 + t * 0.12, 53) - 0.5;
      var rx = qx + 0.46 * bx,
        ry = qy + 0.46 * by;
      // Cloud decks, streaky along the flow.
      var deck = fbm2(rx * 1.45, ry * 3.3, 7);
      var cloud = smooth(0.43, 0.72, deck) * 0.95;
      // Now and then a low: spiral bands, torn by the same eddies.
      var L = U * 2.6,
        i0 = Math.floor((x * U) / L);
      for (var i = i0 - 1; i <= i0 + 1; i++) {
        if (hash(i, 4) > 0.7) continue;
        var dx = x * U + U * (0.55 * ax + 0.3 * bx) - (i + 0.25 + 0.5 * hash(i, 1)) * L;
        var dy = y * U + U * (0.55 * ay + 0.3 * by) - S.rows * (0.25 + 0.5 * hash(i, 2));
        var rho = Math.sqrt(dx * dx + dy * dy) / (U * (0.42 + 0.3 * hash(i, 3)));
        if (rho < 1.5) {
          var arm = Math.cos(2 * Math.atan2(dy, dx) - 5.5 * Math.log(rho + 0.06) + t * 0.32 + i * 1.7);
          var val = Math.exp(-rho * rho * 1.8) * (0.25 + 0.75 * (0.5 + 0.5 * arm)) * smooth(0.02, 0.1, rho) * (0.75 + 0.9 * deck);
          if (val > cloud) cloud = val;
        }
      }
      if (cloud > 1) cloud = 1;
      if (cloud > 0.16) {
        put("cloud", Math.pow(cloud, 0.9), 0.14 + 0.82 * cloud);
        return;
      }
      // Thin high cloud: fine streaks over the gaps.
      var veil = vn2(rx * 3.1 + 5, ry * 8.5, 19);
      if (veil > 0.66) put("cloud", (veil - 0.66) * 1.4, 0.2 + (veil - 0.66) * 1.1);
      else put("sea", 0.3 + 0.7 * vn2(x * 0.6, y * 0.6, 5), 0.17);
    }
    // Is there a weather station exactly on this world cell?
    function stationAt(wx, r) {
      var ix = Math.floor(wx / GRID),
        iy = Math.floor(r / GRID);
      if (hash(ix + 400, iy) > 0.5) return 0;
      return Math.floor((ix + 0.2 + 0.6 * hash(ix, iy + 800)) * GRID) === wx && Math.floor((iy + 0.2 + 0.6 * hash(ix + 800, iy)) * GRID) === r
        ? 1
        : 0;
    }
    // Work out the cached weather for columns c0..c1-1.
    function fill(c0, c1, t) {
      for (var c = c0; c < c1; c++) {
        for (var r = 0; r < rows; r++) {
          weather(c, r, t);
          var i = r * cols + c;
          wPal[i] = cPal;
          wB[i] = cB;
          wSt[i] = stationAt(c + pan, r);
        }
      }
    }
    // When a station in the arriving frame reports, in seconds into the step.
    function reportsAt(wx, r) {
      return ROLL + 1.5 * hash(Math.floor(wx / GRID) + 77, Math.floor(r / GRID) + 13);
    }
    // Distance from a cell to the satellite track of a frame, in cells. Each
    // frame's track crosses it at its own place and slant.
    function trackDist(frame, wx, r) {
      var slant = (hash(frame, 501) < 0.5 ? -1 : 1) * (0.16 + 0.14 * hash(frame, 502));
      return Math.abs(wx - ((frame + 0.4 + 0.2 * hash(frame, 503)) * fw + (r - rows / 2) * slant));
    }
    // Seconds since the satellite passed this row of the frame at "now" (negative: not yet).
    function sweptFor(r) {
      return tau - SWEEP_AT - (SWEEP * r) / rows;
    }
    // How well a cell of the frame at "now" is pinned down by its new measurements so far, 0..1.
    function observed(wx, r) {
      var best = 0,
        gx = Math.floor(wx / GRID),
        gy = Math.floor(r / GRID);
      for (var j = -1; j <= 1; j++) {
        for (var i = -1; i <= 1; i++) {
          var ix = gx + i,
            iy = gy + j;
          if (hash(ix + 400, iy) > 0.5) continue; // no station in this square
          var since = tau - (ROLL + 1.5 * hash(ix + 77, iy + 13));
          if (since <= 0) continue;
          var sx = Math.floor((ix + 0.2 + 0.6 * hash(ix, iy + 800)) * GRID);
          if (Math.floor(sx / fw) !== cur) continue;
          var sy = Math.floor((iy + 0.2 + 0.6 * hash(ix + 800, iy)) * GRID);
          var reach = 1.5 + 7.5 * smooth(0, 1.7, since); // what it tells spreads outwards
          var v = 1 - ((wx - sx) * (wx - sx) + (r - sy) * (r - sy)) / (reach * reach);
          if (v > best) best = v;
        }
      }
      var swept = sweptFor(r);
      if (swept > 0) {
        var w = 1 - trackDist(cur, wx, r) / (1 + 7 * smooth(0, 1.3, swept));
        if (w > best) best = w;
      }
      return best < 0 ? 0 : best > 0.5 ? 1 : best / 0.5;
    }
    return {
      ramps: {
        sea: ["#0a1322", "#0d1a30", "#11233f", "#152d50", "#1a3862"],
        cloud: ["#3a4a66", "#5d7090", "#8a9bb8", "#b9c6dc", "#eef3fb"],
        grid: ["#3a4f74"],
        now: ["#b8754f", "#ffb98a"],
        track: ["#8a5a3c", "#c47a4a", "#f0a06a", "#ffc79a", "#fff0dc"],
        obs: ["#1f9d75", "#35c492", "#5fe6b4", "#b6fbe0"],
        wave: ["#8fdcff", "#e2f6ff"],
      },
      frame: function (t) {
        fw = S.cols / 9;
        nowL = Math.round(4 * fw);
        nowR = Math.round(5 * fw);
        step = t < FIRST ? -1 : Math.floor((t - FIRST) / PERIOD);
        tau = step < 0 ? 99 : t - FIRST - step * PERIOD;
        var roll = tau >= ROLL ? 1 : tau / ROLL;
        roll = roll * roll * roll * (roll * (roll * 6 - 15) + 10); // ease in and out
        pan = Math.round((step + roll) * fw);
        cur = step + 5;
        settled = smooth(SWEEP_AT + SWEEP + 0.2, SWEEP_AT + SWEEP + 1.3, tau);
        inUse = smooth(ROLL, ROLL + 0.5, tau) * (1 - smooth(SWEEP_AT + SWEEP + 0.6, SWEEP_AT + SWEEP + 1.8, tau));
        var going = tau >= RIPPLE_AT && tau < RIPPLE_AT + RIPPLE ? (tau - RIPPLE_AT) / RIPPLE : -1;
        frontL = going < 0 ? (tau >= RIPPLE_AT + RIPPLE ? -99 : nowR + 1) : nowR - going * (nowR + 3);
        frontR = going < 0 ? (tau >= RIPPLE_AT + RIPPLE ? 9999 : nowR) : nowR + going * (S.cols - nowR + 3);

        // Keep the cached weather up to date.
        var slid = 0;
        if (cols !== S.cols || rows !== S.rows) {
          cols = S.cols;
          rows = S.rows;
          wPal = new Uint8Array(cols * rows);
          wB = new Float32Array(cols * rows);
          wSt = new Uint8Array(cols * rows);
          fill(0, cols, t);
        } else {
          var shift = pan - lastPan;
          if (shift < 0 || shift >= cols || Math.abs(t - lastT) > 0.6) fill(0, cols, t); // time jumped: start afresh
          else if (shift > 0) {
            slid = shift;
            // The window rolled: slide the cache and work out only the columns that came in.
            for (var r = 0; r < rows; r++) {
              wPal.copyWithin(r * cols, r * cols + shift, r * cols + cols);
              wB.copyWithin(r * cols, r * cols + shift, r * cols + cols);
              wSt.copyWithin(r * cols, r * cols + shift, r * cols + cols);
            }
            fill(cols - shift, cols, t);
          }
          // Columns the ripples crossed since the last frame switch to the revised weather.
          if (frontL < lastL) fill(Math.max(0, Math.floor(frontL)), Math.min(cols, Math.ceil(lastL) + 1), t);
          if (frontR > lastR) fill(Math.max(0, Math.floor(lastR)), Math.min(cols, Math.ceil(frontR) + 1), t);
          // Slow churn: a share of the cells, scattered over the picture, is refreshed each frame.
          count++;
          for (var i = count % REFRESH; i < cols * rows; i += REFRESH) {
            weather(i % cols, (i / cols) | 0, t);
            wPal[i] = cPal;
            wB[i] = cB;
          }
        }
        lastPan = pan;
        lastL = frontL;
        lastR = frontR;
        lastT = t;
        return slid; // the engine slides the drawn picture by this many cells
      },
      sigma: function (c, r) {
        var frame = Math.floor((c + pan) / fw);
        if (frame < cur) return 0; // history
        if (frame === cur) return settled >= 1 ? 0 : HAZE * (1 - Math.max(settled, observed(c + pan, r)));
        var ahead = (c - nowR) / (S.cols - nowR); // the forecast: heavier the further ahead
        return HAZE + 0.06 + (0.94 - HAZE) * Math.pow(ahead < 0 ? 0 : ahead, 1.1);
      },
      top: function (c, r, t) {
        // "now" is marked by a line on each side of its frame.
        if ((c === nowL || c === nowR) && r & 1) {
          out("now", 1, 0.5);
          return true;
        }
        var wx = c + pan,
          frame = Math.floor(wx / fw);
        if (frame > cur) return false; // no measurements of the future
        // Measurements already in the window light up while they are being used: together with the
        // new ones during the step, and again as the ripple passes them.
        var lit = frame === cur ? 1 : inUse;
        if (frontL > -50 && c < nowL && Math.abs(c - frontL) < 7) lit = 1;
        // The satellite track of this frame.
        var d = trackDist(frame, wx, r);
        if (frame === cur) {
          var swept = sweptFor(r);
          if (swept > 0 && d < (swept < 0.25 ? 1.6 : 0.6)) {
            if (swept < 0.25) out("track", 1, 1); // the satellite itself, passing
            else out("track", 0.7, 0.9);
            return true;
          }
        } else if (d < 0.6 && (lit > 0.3 || r & 1)) {
          out("track", 0.3 + 0.45 * lit, 0.5 + 0.36 * lit);
          return true;
        }
        // Weather stations.
        if (wSt[r * cols + c]) {
          var since = frame === cur ? tau - reportsAt(wx, r) : 99;
          if (since > 0) {
            if (since < PING) out("obs", 1, 1); // it has just reported
            else out("obs", 0.3 + 0.7 * lit, 0.62 + 0.36 * lit);
            return true;
          }
        }
        // Rings spreading from the stations that are reporting in the frame at "now".
        if (frame === cur && tau > ROLL && tau < ROLL + 1.5 + PING) {
          var gx = Math.floor(wx / GRID),
            gy = Math.floor(r / GRID);
          for (var j = -1; j <= 1; j++) {
            for (var i = -1; i <= 1; i++) {
              var ix = gx + i,
                iy = gy + j;
              if (hash(ix + 400, iy) > 0.5) continue;
              var ago = tau - (ROLL + 1.5 * hash(ix + 77, iy + 13));
              if (ago <= 0 || ago >= PING) continue;
              var sx = Math.floor((ix + 0.2 + 0.6 * hash(ix, iy + 800)) * GRID);
              if (Math.floor(sx / fw) !== cur) continue;
              var dx = wx - sx,
                dy = r - Math.floor((iy + 0.2 + 0.6 * hash(ix + 800, iy)) * GRID);
              if (Math.abs(Math.sqrt(dx * dx + dy * dy) - 1.2 - (ago / PING) * 6.5) < 0.55) {
                out("obs", 0.4, 0.35 + 0.5 * (1 - ago / PING));
                return true;
              }
            }
          }
        }
        if (frontL > -50 && c < nowL && Math.abs(c - frontL) < 1.1 && hash(c, r + Math.floor(t * 15)) < 0.55) {
          out("wave", 1, 0.62);
          return true;
        }
        return false;
      },
      shade: function (c, r) {
        var i = r * cols + c;
        E.set(wPal[i], wB[i]);
      },
    };
  };

  // ================================================================ drf
  // The top of a slowly turning globe. At first nothing is known: the surface
  // is a grey flicker. Satellites cross near the pole one after another and
  // leave tracks of measurements, and for a while the tracks are all there
  // is. Then the field is filled in: it grows outwards from every track at
  // once until the gaps between them close and the whole field is there,
  // coarse at its advancing edge and finer behind it. Then it clears and
  // starts again. The field itself is a sum of a few random waves on the
  // sphere, which is what a random-feature model looks like.
  SCENES.drf = function (E) {
    var S = E.S,
      out = E.out;
    var NT = 5; // tracks in one round
    var GAP = 2.0; // seconds between tracks
    var FIRST = 3.9; // when the first satellite passes the pole
    var OMEGA = 0.6; // satellite speed along its track, radians per second
    var FILL_AT = FIRST + (NT - 1) * GAP + 1.9; // the field starts to fill in once the last track is laid
    var FILL = 6; // seconds for it to cover everything
    var ROUND = 30; // seconds for one round: tracks, fill, hold, clear
    var pole = unit([0.1, 0.84, 0.53]); // the spin axis, inside the part of the globe we see
    var e1 = unit(cross(pole, [0, 0, 1]));
    var e2 = cross(pole, e1);
    var waves = []; // from long waves to short ones
    for (var k = 0; k < 7; k++) {
      var z = 2 * hash(k, 301) - 1,
        az = TWO_PI * hash(k, 302),
        q = Math.sqrt(1 - z * z);
      waves.push([
        q * Math.cos(az),
        q * Math.sin(az),
        z,
        3.6 + 1.7 * k + hash(k, 303),
        TWO_PI * hash(k, 304),
        1.1 - 0.07 * k,
        (hash(k, 306) - 0.5) * 0.5,
      ]);
    }
    var Rs = 1,
      cx = 0,
      cy = 0,
      ca = 1,
      sa = 0,
      keep = 1,
      reach = 0; // how far the field has grown out from the tracks, as the sine of an angle; 0 before it starts
    var tu = [],
      tw = [],
      tm = [],
      tpsi = [],
      tbright = [];
    return {
      ramps: {
        space: ["#0b111d"],
        star: ["#8fa3c4", "#f4f8ff"],
        atm: ["#0e3340", "#17606f", "#2ba5b8", "#7fe3ee"],
        unk: ["#18202e", "#222d40", "#2f3d56", "#40506e"],
        div: ["#1b4da0", "#2a78cc", "#57a9e6", "#a3d2f1", "#e9eef2", "#f7d2a3", "#f4a463", "#e5733c", "#c94c2b"],
        track: ["#7386a6", "#aebbd2", "#eef3fb"],
        sat: ["#ffd08a"],
      },
      frame: function (t) {
        Rs = S.cols * 0.62;
        cx = S.cols * 0.5;
        cy = Rs + S.rows * 0.14;
        var a = t * 0.03;
        ca = Math.cos(a);
        sa = Math.sin(a);
        var round = Math.floor(t / ROUND),
          tau = t - round * ROUND;
        keep = 1 - smooth(ROUND - 3.6, ROUND - 0.6, tau);
        var grown = (tau - FILL_AT) / FILL;
        grown = grown < 0 ? 0 : grown > 1 ? 1 : grown;
        reach = 1.3 * grown * grown * (3 - 2 * grown);
        for (var j = 0; j < NT; j++) {
          var psi = OMEGA * (tau - FIRST - j * GAP); // zero as the satellite passes the pole
          // Each track crosses near the pole in a new direction.
          var turn = (round * NT + j) * 2.4 + 0.7;
          var off = turn * 1.7;
          var u = unit([
            pole[0] + 0.14 * (Math.cos(off) * e1[0] + Math.sin(off) * e2[0]),
            pole[1] + 0.14 * (Math.cos(off) * e1[1] + Math.sin(off) * e2[1]),
            pole[2] + 0.14 * (Math.cos(off) * e1[2] + Math.sin(off) * e2[2]),
          ]);
          var d = [
            Math.cos(turn) * e1[0] + Math.sin(turn) * e2[0],
            Math.cos(turn) * e1[1] + Math.sin(turn) * e2[1],
            Math.cos(turn) * e1[2] + Math.sin(turn) * e2[2],
          ];
          var du = d[0] * u[0] + d[1] * u[1] + d[2] * u[2];
          var w = unit([d[0] - du * u[0], d[1] - du * u[1], d[2] - du * u[2]]);
          tu[j] = u;
          tw[j] = w;
          tm[j] = cross(u, w);
          tpsi[j] = psi;
          tbright[j] = 0.55 + 0.45 * Math.exp(-Math.max(0, psi) / OMEGA / 7); // older tracks dim a little
        }
      },
      shade: function (c, r, t) {
        var X = (c - cx) / Rs,
          Y = (cy - r) / Rs,
          d2 = X * X + Y * Y;
        if (d2 >= 1) {
          if (d2 < 1.055) {
            var glow = 1 - (d2 - 1) / 0.055;
            out("atm", glow * glow, 0.12 + 0.55 * glow * glow);
            return;
          }
          var st = hash(c + 7919, r);
          if (st > 0.994) {
            var tw2 = 0.55 + 0.45 * Math.sin(t * (1 + st * 40) + st * 600);
            out("star", tw2 > 0.6 ? 1 : 0, 0.3 + 0.45 * tw2);
            return;
          }
          out("space", 0, 0.1);
          return;
        }
        var Z = Math.sqrt(1 - d2);
        // Into the globe's own frame: undo its slow spin about the pole.
        var nv = pole[0] * X + pole[1] * Y + pole[2] * Z;
        var kx = pole[1] * Z - pole[2] * Y,
          ky = pole[2] * X - pole[0] * Z,
          kz = pole[0] * Y - pole[1] * X;
        var px = X * ca - kx * sa + pole[0] * nv * (1 - ca);
        var py = Y * ca - ky * sa + pole[1] * nv * (1 - ca);
        var pz = Z * ca - kz * sa + pole[2] * nv * (1 - ca);

        var gap = 9, // distance to the nearest track already laid, as the sine of an angle
          onTrack = 0,
          head = false;
        for (var j = 0; j < NT; j++) {
          var psi = tpsi[j];
          if (psi < -1.3) break; // this satellite, and the ones after it, have not arrived yet
          var u = tu[j],
            w = tw[j],
            m = tm[j];
          var pm = px * m[0] + py * m[1] + pz * m[2];
          var on = Math.abs(pm) * Rs < 0.62;
          if (psi < 1.3) {
            // The satellite is still crossing: only the part behind it is laid.
            var behind = psi - Math.atan2(px * w[0] + py * w[1] + pz * w[2], px * u[0] + py * u[1] + pz * u[2]);
            if (behind < 0) continue;
            if (on && behind < 0.11) head = true;
          }
          if (Math.abs(pm) < gap) gap = Math.abs(pm);
          if (on && tbright[j] > onTrack) onTrack = tbright[j];
        }
        var limb = 0.6 + 0.4 * Math.min(1, Z * 2.2);
        if (head && keep > 0.5) {
          out("sat", 0, 1);
          return;
        }
        if (onTrack > 0 && hash(c + 3, r + 11) < keep) {
          out("track", onTrack, 0.3 + 0.6 * onTrack);
          return;
        }
        // The field grows out from the tracks: a point is filled in once the growing edge has reached it.
        var inside = reach - gap; // > 0 behind the edge
        if (reach > 0 && keep * smooth(-0.1, 0.03, inside) > 0.12 + 0.5 * hash(c, r)) {
          var f = 0,
            norm = 0;
          for (var k = 0; k < 7; k++) {
            var amp = smooth(0.05 * k - 0.04, 0.05 * k + 0.2, inside); // coarse at the edge, finer behind it
            if (amp <= 0) break;
            var wv = waves[k];
            amp *= wv[5];
            f += amp * Math.cos(wv[3] * (px * wv[0] + py * wv[1] + pz * wv[2]) + wv[4] + wv[6] * t);
            norm += amp;
          }
          f = (f / (norm + 0.6)) * 2.5;
          f = f < -1 ? -1 : f > 1 ? 1 : f;
          out("div", 0.5 + 0.5 * f, (0.26 + 0.66 * Math.pow(Math.abs(f), 0.7)) * limb);
          return;
        }
        var step = Math.floor(t * 1.5 + hash(c, r));
        var n = hash(c + step * 31, r + step * 7);
        out("unk", n, (0.12 + 0.32 * n) * limb);
      },
    };
  };

  // ================================================================ seaice
  // An Arctic night: aurora, snowy peaks, and pack ice running to the horizon
  // with dark leads of open water. A satellite crosses the sky. Its scan line
  // sweeps over the ice, and it leaves a line of labels along its ground
  // track. Behind the scan line the classification spreads out from that
  // track, floe by floe: ice turns blue and leads turn orange. It fades before
  // the next pass.
  SCENES.seaice = function (E) {
    var S = E.S,
      out = E.out;
    var SPEED = 1.7; // drift of the nearest ice, cells per second
    var PERIOD = 17; // seconds between passes
    var CROSS = 7.5; // seconds for the satellite to cross the picture
    var TRACK = 0.4; // where the ground track lies on the ice: 0 at the horizon, 1 at the bottom edge
    var PAD = 48; // the mountain profiles are kept this many cells past each edge, for the lighting
    var n = 0,
      bigA,
      detA,
      bigB,
      detB,
      auY,
      auRay,
      auEnv,
      auLen;
    var hz = 0,
      U = 0,
      panG = 0,
      panB = 0,
      nadir = 0, // the satellite's position along the ice, in near-ice cells
      speed = 1,
      keep = 1,
      lineW = 1.4,
      satC = -99,
      satR = 0,
      trackR = 0,
      auHue = 0;
    function alloc(cols) {
      n = cols;
      bigA = new Float32Array(n + 2 * PAD);
      detA = new Float32Array(n + 2 * PAD);
      bigB = new Float32Array(n + 2 * PAD);
      detB = new Float32Array(n + 2 * PAD);
      auY = [new Float32Array(n), new Float32Array(n)];
      auRay = [new Float32Array(n), new Float32Array(n)];
      auEnv = [new Float32Array(n), new Float32Array(n)];
      auLen = [new Float32Array(n), new Float32Array(n)];
    }
    // How much a point on a mountain faces the light, which comes from the
    // left: 0 in full shade, 1 fully lit. It reads the slope of the skyline a
    // little to one side, further the deeper the point lies below the crest,
    // so each crest throws a ridge that runs down the face at a slant and
    // wanders a little. Small crags stop mattering lower down.
    function light(big, det, c, depth) {
      var wander = (vn1(depth * 0.4 + c * 0.06, 211) - 0.5) * 3;
      var i = c + PAD + Math.round(-0.42 * depth + wander);
      if (i < 2) i = 2;
      else if (i > n + 2 * PAD - 3) i = n + 2 * PAD - 3;
      var main = (big[i + 2] - big[i - 2]) * 0.5;
      var crag = det[i + 1] - det[i - 1];
      main = main / (1 + Math.abs(main)); // squash to -1..1
      crag = crag / (0.6 + Math.abs(crag));
      var v = 0.5 + 0.3 * main + 0.42 * crag * Math.exp(-depth / 9);
      return v < 0 ? 0 : v > 1 ? 1 : v;
    }
    // Aurora brightness at a cell; also sets auHue (0 bright edge, 1 green, 2 teal, 3 violet).
    function aurora(c, r) {
      var best = 0;
      for (var k = 0; k < 2; k++) {
        var dy = auY[k][c] - r; // > 0 above the curtain's lower edge
        var len = auLen[k][c];
        var v = (dy >= 0 ? Math.exp(-dy / len) : Math.exp(dy / 0.9)) * auEnv[k][c] * auRay[k][c];
        if (v > best) {
          best = v;
          var q = dy / len;
          auHue = q < 0.16 ? 0 : q < 0.95 ? 1 : q < 1.7 ? 2 : 3;
        }
      }
      return best;
    }
    return {
      ramps: {
        sky: ["#0c1322", "#101a2e", "#15223b", "#1b2c4a", "#233759"],
        aurG: ["#0e4a3b", "#13755a", "#1fae7d", "#45e0a3", "#a6f8d4"],
        aurC: ["#0d4552", "#11707f", "#1ba4b6", "#55d6e8", "#b6f2fb"],
        aurV: ["#2b2058", "#47318c", "#6c4dc2", "#9d7fe8"],
        snow: ["#34415a", "#566786", "#8093b5", "#b0c0dd", "#e4edfb"],
        rock: ["#232c3f", "#313c54", "#414e6a"],
        ice: ["#465a79", "#6c84a8", "#9cb2d3", "#cddbf0", "#f3f8ff"],
        water: ["#0a1120", "#0d1628", "#111d33"],
        star: ["#8fa3c4", "#f4f8ff"],
        iceC: ["#2a8fb4", "#3fb2d6", "#6bd0ea", "#aeeefa"],
        leadC: ["#c9581c", "#ee7a2a", "#ff9a45", "#ffc27a"],
        scan: ["#ffe6b8", "#ffffff"],
        sat: ["#ff9d6b", "#ffd08a"],
        beam: ["#8a623c", "#d39558"],
      },
      frame: function (t) {
        var cols = S.cols,
          rows = S.rows,
          c,
          k;
        if (n !== cols) alloc(cols);
        hz = Math.round(rows * 0.56);
        U = Math.min(rows, cols * 0.3);
        panG = t * SPEED;
        panB = panG * 0.3;
        var panA = panG * 0.16;
        for (c = -PAD; c < cols + PAD; c++) {
          range((c + panA) / (U * 0.42), 31);
          bigA[c + PAD] = U * (0.03 + 0.3 * rgBig);
          detA[c + PAD] = U * 0.3 * rgDet;
          range((c + panB) / (U * 0.6), 61);
          bigB[c + PAD] = U * 0.5 * rgBig;
          detB[c + PAD] = U * 0.5 * rgDet;
        }
        for (c = 0; c < cols; c++) {
          for (k = 0; k < 2; k++) {
            var ph = k * 2.4,
              x = c / cols;
            auY[k][c] = hz * ((k ? 0.72 : 0.5) + 0.13 * Math.sin(x * 4.3 + t * 0.1 + ph) + 0.06 * Math.sin(x * 10.1 - t * 0.16 + ph * 2));
            var fine = vn1(c * 0.85 + t * (k ? -0.8 : 1.0), 90 + k);
            auRay[k][c] = (0.3 + 0.7 * fine * fine) * (0.45 + 0.55 * vn1(c * 0.1 - t * 0.12, 95 + k));
            auLen[k][c] = hz * (k ? 0.12 : 0.22) * (0.45 + 1.0 * vn1(c * 0.055 + t * 0.05, 99 + k)) * (0.55 + 0.9 * vn1(c * 0.6 - t * 0.5, 103 + k));
            auEnv[k][c] = (0.3 + 0.7 * smooth(0.25, 0.72, vn1(x * 2.7 + t * 0.04 + ph, 120 + k))) * (k ? 0.6 : 0.85);
          }
        }
        // The satellite: where its ground track is, and where it shows in the sky.
        var tau = (t + PERIOD - 2.8) % PERIOD; // the first pass comes just after the opening static
        var z0 = 1 / (TRACK * 0.8 + 0.2);
        speed = ((cols + 14) * z0) / CROSS + SPEED;
        nadir = (t - tau) * SPEED + (-7 - cols * 0.5) * z0 + speed * tau;
        keep = 1 - smooth(PERIOD - 4.5, PERIOD - 1.5, tau); // the colours dissolve before the next pass
        satC = Math.round(cols * 0.5 + (nadir - panG) / z0);
        satR = Math.round(rows * 0.09);
        trackR = Math.round(hz + TRACK * (rows - hz) - 0.5);
        // Away from the centre the scan line lies at a shallow angle, so it is drawn thicker to stay unbroken.
        lineW = Math.max(1.4, (Math.abs(nadir - panG) * 0.8) / (rows - hz) + 0.6);
      },
      top: function (c, r) {
        if (r === satR && c <= satC && c > satC - 5) {
          var tail = satC - c;
          out("sat", tail ? 0 : 1, 1 - tail * 0.18);
          return true;
        }
        if (c === satC && r > satR + 1 && r < trackR && r & 1) {
          out("beam", 1, 0.58);
          return true;
        }
        return false;
      },
      shade: function (c, r, t) {
        var cols = S.cols,
          rows = S.rows;
        var e = hz - r; // cells above the horizon
        if (e > 0) {
          // The near range: snow that is white where it faces the light and
          // blue in shade, with dark rock showing through on steep shaded faces.
          var hB = bigB[c + PAD] + detB[c + PAD];
          if (e <= hB) {
            var depth = hB - e;
            var lit = light(bigB, detB, c, depth);
            var rockiness = vn2((c + panB - 0.42 * depth) * 0.55, depth * 0.16, 73);
            if (e <= 1) out("rock", 0.2, 0.24); // a dark shoreline where the land meets the ice
            else if (lit < 0.46 && rockiness > 0.54) out("rock", (rockiness - 0.54) * 4, 0.3 + 0.1 * rockiness);
            else if (lit > 0.6 && rockiness > 0.78) out("snow", 0.5, 0.5); // a streak of thinner snow on a lit face
            else out("snow", 0.12 + 0.9 * lit, 0.36 + 0.56 * lit + (depth < 1.2 ? 0.08 : 0));
            return;
          }
          // The far range: the same lighting, paler and hazier.
          var hA = bigA[c + PAD] + detA[c + PAD];
          if (e <= hA) {
            var litA = light(bigA, detA, c, hA - e);
            if (e <= 1) out("rock", 0.2, 0.24);
            else out("snow", 0.2 + 0.36 * litA, 0.32 + 0.2 * litA);
            return;
          }
          var a = aurora(c, r);
          if (a > 0.05) {
            var g = Math.pow(a, 0.6);
            if (auHue === 0) out("aurG", 0.62 + g * 0.45, 0.3 + g * 0.8);
            else if (auHue === 1) out("aurG", 0.3 + g * 0.6, 0.2 + g * 0.75);
            else if (auHue === 2) out("aurC", 0.3 + g * 0.6, 0.18 + g * 0.7);
            else out("aurV", 0.35 + g * 0.9, 0.18 + g * 0.8);
            return;
          }
          var st = hash(c + 7919, r);
          if (st > 0.9955) {
            var tw = 0.55 + 0.45 * Math.sin(t * (1 + st * 40) + st * 600);
            out("star", tw > 0.62 ? 1 : 0, 0.3 + 0.45 * tw);
            return;
          }
          out("sky", (r / hz) * 0.9, 0.13 + 0.15 * (r / hz));
          return;
        }

        // Below the horizon: pack ice on a flat plane seen in perspective, so
        // near floes are larger and drift faster. Floes are cells of a
        // cellular noise; the borders between them are leads of open water.
        var d = (r - hz + 0.5) / (rows - hz); // 0 at the horizon, 1 at the bottom edge
        var z = 1 / (d * 0.8 + 0.2);
        var gx = (c - cols * 0.5) * z + panG; // position along the ice, in near-ice cells
        voronoi((gx * 1.25) / U, z * 1.9);
        var lead = (vF2 - vF1 < 0.085 * (0.35 + 0.65 * d) || vId < 0.055) && d >= 0.07;

        // Has the satellite passed over this piece of ice, and how long ago?
        var passed = nadir - gx;
        if (passed >= 0 && passed / z < lineW && d > 0.05) {
          out("scan", 1, 0.5 + 0.45 * d); // the scan line itself
          return;
        }
        var age = passed / speed;
        if (age > 0 && keep > 0) {
          if (r === trackR) {
            // Labels along the ground track.
            if (hash(Math.floor(gx), 5) < keep) {
              if (lead) out("leadC", 1, 1);
              else out("iceC", 1, 0.86);
              return;
            }
          } else if (Math.abs(d - TRACK) < 1.25 * smooth(0, 3.6, age) + (vId - 0.5) * 0.3 && hash(Math.floor(vId * 9973), 3) < keep) {
            // The classification, spreading out from the track one floe at a time.
            if (lead && vId < 0.055) out("leadC", 0.1, 0.4); // a wide patch of open water: a quieter orange
            else if (lead) out("leadC", 0.25 + 0.4 * d, 0.5 + 0.3 * d);
            else out("iceC", 0.1 + 0.75 * vId, (0.46 + 0.26 * vId) * (0.74 + 0.26 * d));
            return;
          }
        }
        if (!lead) {
          var rim = vF2 - vF1 < 0.2 ? 0.14 : 0; // floe edges catch a little more light
          out("ice", (0.22 + 0.6 * vId) * (0.5 + 0.5 * d) + rim, (0.38 + 0.26 * vId + rim) * (0.74 + 0.26 * d));
          return;
        }
        // Open water mirrors the aurora, broken by a shimmer.
        var rr = Math.round(hz - (r - hz) * 1.25 - 2);
        var cc = c + Math.round(Math.sin(r * 1.9 + t * 1.6) * 1.4);
        if (rr >= 0 && cc >= 0 && cc < cols) {
          var refl = aurora(cc, rr) * 0.7;
          if (refl > 0.1) {
            out(auHue <= 1 ? "aurG" : auHue === 2 ? "aurC" : "aurV", refl * 0.7, 0.12 + refl * 0.6);
            return;
          }
        }
        out("water", 0.5, 0.1);
      },
    };
  };

  // ---------------------------------------------------------------- engine
  function mount(canvas) {
    var make = SCENES[canvas.getAttribute("data-scene")];
    if (!make || !canvas.getContext) return null;
    var host = canvas.parentElement;
    var ctx = canvas.getContext("2d");
    var S = { cols: 0, rows: 0, U: 0 };
    var OFF = {},
      LEN = {},
      PAL = [];
    var oPal = 0,
      oB = 0;
    // A scene reports a cell either by ramp and tone, or by a palette index it worked out earlier.
    function pal(ramp, tone) {
      var n = LEN[ramp];
      var i = Math.floor((tone < 0 ? 0 : tone > 1 ? 1 : tone) * n);
      return OFF[ramp] + (i >= n ? n - 1 : i);
    }
    function set(index, b) {
      oPal = index;
      oB = b;
    }
    function out(ramp, tone, b) {
      oPal = pal(ramp, tone);
      oB = b;
    }
    var scene = make({ S: S, out: out, pal: pal, set: set });
    for (var name in scene.ramps) {
      OFF[name] = PAL.length;
      LEN[name] = scene.ramps[name].length;
      PAL = PAL.concat(scene.ramps[name]);
    }
    var noiseOff = PAL.length;
    PAL = PAL.concat(NOISE);

    var cellPx = 10,
      atlas = null,
      prev = null,
      bootCol = null,
      ground = null, // the panel's background colour, painted into every sprite so a cell is one draw
      scrolled = 0; // how many cells the scene has scrolled in total; the static travels with it
    var running = false,
      visible = false,
      seen = false,
      frozen = false,
      raf = 0,
      last = 0,
      clock = 0;
    var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    function resize() {
      var rect = host.getBoundingClientRect();
      var W = Math.max(1, Math.round(rect.width)),
        H = Math.max(1, Math.round(rect.height));
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      cellPx = Math.max(2, Math.round((W < 520 ? 4 : 5) * dpr));
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      S.cols = Math.ceil(canvas.width / cellPx);
      S.rows = Math.ceil(canvas.height / cellPx);
      S.U = S.rows;
      prev = new Int16Array(S.cols * S.rows).fill(-1);
      bootCol = new Float32Array(S.cols);
      // One sprite per (colour, dot size), so changing a cell is one drawImage
      // call. If the panel behind the canvas has a solid colour, it is painted
      // into the sprites, and a cell never has to be cleared first.
      var bgc = /rgba?\(([^)]+)\)/.exec(window.getComputedStyle(host).backgroundColor || "");
      var parts = bgc ? bgc[1].split(",").map(parseFloat) : [];
      ground = parts.length === 3 || (parts.length === 4 && parts[3] === 1) ? "rgb(" + parts[0] + "," + parts[1] + "," + parts[2] + ")" : null;
      atlas = document.createElement("canvas");
      atlas.width = PAL.length * cellPx;
      atlas.height = 4 * cellPx; // row 0 is the empty cell, rows 1 to 3 the three dot sizes
      var a = atlas.getContext("2d");
      if (ground) {
        a.fillStyle = ground;
        a.fillRect(0, 0, atlas.width, atlas.height);
      }
      var radii = [0.15, 0.27, 0.42];
      for (var p = 0; p < PAL.length; p++) {
        a.fillStyle = PAL[p];
        for (var l = 0; l < 3; l++) {
          a.beginPath();
          a.arc(p * cellPx + cellPx / 2, (l + 1) * cellPx + cellPx / 2, Math.max(0.6, radii[l] * cellPx), 0, TWO_PI);
          a.fill();
        }
      }
    }

    function draw(t) {
      var cols = S.cols,
        rows = S.rows,
        c,
        r;
      // A scene that slides sideways says by how many cells. The picture already
      // on the canvas is moved in one go, and only what is new gets drawn.
      var slide = scene.frame(t) | 0;
      if (slide > 0 && slide < cols) {
        scrolled += slide;
        ctx.globalCompositeOperation = "copy";
        ctx.drawImage(canvas, -slide * cellPx, 0);
        ctx.globalCompositeOperation = "source-over";
        for (r = 0; r < rows; r++) {
          prev.copyWithin(r * cols, r * cols + slide, r * cols + cols);
          prev.fill(-1, r * cols + cols - slide, r * cols + cols);
        }
      }
      var booting = !reduce && t < BOOT * 1.3;
      if (booting) {
        var front = -0.25 + (t / BOOT) * 1.6;
        for (c = 0; c < cols; c++) bootCol[c] = smooth(front - 0.3, front, c / Math.max(1, cols - 1));
      }
      var tick = t * FLICKER;
      for (r = 0; r < rows; r++) {
        for (c = 0; c < cols; c++) {
          var sg = scene.sigma ? scene.sigma(c, r) : 0;
          if (booting && bootCol[c] > sg) sg = bootCol[c];
          var pal,
            level,
            isNoise = false,
            step = 0;
          var cw = c + scrolled;
          if (sg > 0.004) {
            // Static: each cell changes a couple of times a second, out of step with its neighbours.
            // Half of the cells change four times more slowly than the rest: it still reads as static, with less to redraw.
            step = Math.floor((hash(cw + 901, r) < 0.5 ? tick : tick * 0.25) + hash(cw, r));
            isNoise = hash(cw + step * 131, r + step * 17) < Math.pow(sg, 1.25);
          }
          // Markers (stations, tracks, satellites) sit on top of the static, except during the opening.
          var marked = scene.top && !(booting && bootCol[c] > 0.4) && scene.top(c, r, t);
          if (isNoise && !marked) {
            var n = hash(cw * 3 + step, r * 5 + 99);
            var n2 = hash(cw + 55, r + step * 3);
            level = n < 0.34 ? 0 : n < 0.66 ? 1 : n < 0.88 ? 2 : 3;
            pal = noiseOff + (n2 < 0.86 ? Math.floor((n2 / 0.86) * 5) : 5 + Math.floor(((n2 - 0.86) / 0.14) * 3));
          } else {
            if (!marked) {
              // Coarse first: under static the scene is sampled in blocks that shrink as it clears.
              if (sg > 0.12) {
                var B = 1 + Math.floor(sg * 3.99);
                scene.shade(Math.min(cols - 1, Math.floor(c / B) * B + (B >> 1)), Math.min(rows - 1, Math.floor(r / B) * B + (B >> 1)), t);
              } else scene.shade(c, r, t);
            } else sg = 0;
            var v = oB * (1 - 0.35 * sg) * 3;
            var base = Math.floor(v);
            level = base + (v - base > (BAYER[(cw & 3) + ((r & 3) << 2)] + 0.5) / 16 ? 1 : 0); // the dither pattern slides with the picture
            if (level > 3) level = 3;
            pal = oPal;
          }
          // Redraw a cell only when what it shows has changed.
          var code = level > 0 ? pal * 4 + level : 0;
          var idx = r * cols + c;
          if (prev[idx] !== code) {
            prev[idx] = code;
            if (ground) ctx.drawImage(atlas, level > 0 ? pal * cellPx : 0, level * cellPx, cellPx, cellPx, c * cellPx, r * cellPx, cellPx, cellPx);
            else {
              ctx.clearRect(c * cellPx, r * cellPx, cellPx, cellPx);
              if (level > 0) ctx.drawImage(atlas, pal * cellPx, level * cellPx, cellPx, cellPx, c * cellPx, r * cellPx, cellPx, cellPx);
            }
          }
        }
      }
    }

    function frame(now) {
      if (!running) return;
      if (now - lastActive > REST_AFTER * 1000) {
        running = false; // nobody is here: stop until the page is used again
        return;
      }
      raf = requestAnimationFrame(frame);
      if (now - last < 1000 / FPS - 2) return;
      clock += Math.min(0.25, (now - last) / 1000);
      last = now;
      draw(clock);
    }
    function start() {
      if (running || reduce || frozen || !visible || document.hidden) return;
      running = true;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }
    function stop() {
      running = false;
      cancelAnimationFrame(raf);
    }
    function still() {
      draw(reduce ? 40 : clock);
    }

    resize();
    canvas.style.opacity = "1";
    still();
    if ("ResizeObserver" in window) {
      new ResizeObserver(function () {
        resize();
        still();
      }).observe(host);
    }
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(
        function (entries) {
          visible = entries[0].isIntersecting;
          if (visible && !seen) {
            seen = true;
            clock = 0; // the opening static plays when the scene is first seen
          }
          if (visible) start();
          else stop();
        },
        { threshold: 0.15 }
      ).observe(host);
    } else {
      visible = true;
      start();
    }
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) stop();
      else start();
    });

    return {
      draw: draw,
      wake: start,
      freeze: function () {
        frozen = true;
        stop();
      },
      restart: function () {
        clock = 0;
      },
    };
  }

  var mounted = [];
  var lastActive = 0;
  function active() {
    lastActive = performance.now();
    for (var i = 0; i < mounted.length; i++) mounted[i].wake();
  }
  ["pointermove", "pointerdown", "keydown", "wheel", "touchstart", "scroll"].forEach(function (type) {
    window.addEventListener(type, active, { passive: true });
  });
  function init() {
    lastActive = performance.now();
    var list = document.querySelectorAll("canvas.dot-scene");
    for (var i = 0; i < list.length; i++) {
      var h = mount(list[i]);
      if (h) mounted.push(h);
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
  window.DotScenes = { mounted: mounted };
})();
