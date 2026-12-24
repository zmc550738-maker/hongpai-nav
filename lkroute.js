/* 導航王路網（LKG4／LKG5／LKG6）路線引擎參考實作
   - LKG6＝LKG5＋每邊通行權 ACC（bit0 汽車、bit1 大型重機），同一份路網供重機與汽車模式；
     plan／nearest／roadAt／junctionNames／forkAt 都多一個 mode 參數（"car"，其他為重機），
     不給時預設重機；LKG4／LKG5 沒有 ACC，汽車模式 plan 回傳 null
   - 路網資料只來自使用者手機上的個人資料包（IndexedDB），不得放進 repo；本檔只有程式
   - LK.loadGraph(arrayBuffer)：解析已解壓的 LKG4／LKG5，自建 CSR 與 1 公里格網
       LKG5＝LKG4 內容原樣（開頭改 "LKG5"），名稱區塊之後多一段
       Uint8Array SPL（長度 K）：邊 e 的法定速限 km/h，0＝未知；
       讀進 G.SPL，LKG4 時 G.SPL＝null。速限只供顯示，不影響路線權重
   - LK.plan(G, from, to, opts)：A* 算最快路線，回傳導引點 [{lat,lng,bearing}]
       與完整 geometry [{lat,lng}]、edges [{name,distance,duration,
       level,ramp,startIdx,endIdx,bearingIn,bearingOut}]（.51 直接導航用）
       opts.avoidMountain（預設 true）：山區管制框內路段權重 ×8（山路卡設 false）
       opts.spacing：導引點間距（公尺，預設 6000）
       谷關～德基（旗標 8）一律不走
   - v7：forkAt 左右改看分開後的實際路形（多一個選填參數 ahead）
   - LK.forkAt(G, lat, lng, inBearing, outBearing)：分岔時回傳 {side, otherName, otherRamp, otherLevel}，否則 null
   - LK.roadAt(G, lat, lng, heading)：目前所在路段 {name, level, distM, limit, mtn}（mtn＝山區管制框內）
       limit：速限 km/h，0＝未知（LKG4 或上下層重疊且速限不同時為 0）
       level：0 地下／1 平面／2 高架／3 第二層高架
   邊旗標 F：1 山區管制框、2 可放導引點、4 匝道、8 谷關德基（index 載入時也把本 App 禁行路名標 8）、16 單行(u→v)、bit5-6 高度層 */
(function (root) {
  var R = Math.PI / 180;
  function tm2Fwd(lat, lon) {
    var a = 6378137, f = 1 / 298.257222101, e2 = f * (2 - f), ep2 = e2 / (1 - e2), k0 = 0.9999;
    var phi = lat * R, lam = (lon - 121) * R;
    var N = a / Math.sqrt(1 - e2 * Math.pow(Math.sin(phi), 2)), T = Math.pow(Math.tan(phi), 2);
    var C = ep2 * Math.pow(Math.cos(phi), 2), A = lam * Math.cos(phi);
    var M = a * ((1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 * e2 * e2 / 256) * phi -
      (3 * e2 / 8 + 3 * e2 * e2 / 32 + 45 * e2 * e2 * e2 / 1024) * Math.sin(2 * phi) +
      (15 * e2 * e2 / 256 + 45 * e2 * e2 * e2 / 1024) * Math.sin(4 * phi) -
      (35 * e2 * e2 * e2 / 3072) * Math.sin(6 * phi));
    return [250000 + k0 * N * (A + (1 - T + C) * Math.pow(A, 3) / 6 +
      (5 - 18 * T + T * T + 72 * C - 58 * ep2) * Math.pow(A, 5) / 120),
      k0 * (M + N * Math.tan(phi) * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4) / 24 +
      (61 - 58 * T + T * T + 600 * C - 330 * ep2) * Math.pow(A, 6) / 720))];
  }
  function tm2Inv(E, Nn) {
    var a = 6378137, f = 1 / 298.257222101, e2 = f * (2 - f), ep2 = e2 / (1 - e2), k0 = 0.9999;
    var x = E - 250000, M = Nn / k0;
    var mu = M / (a * (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 * e2 * e2 / 256));
    var e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
    var p1 = mu + (3 * e1 / 2 - 27 * Math.pow(e1, 3) / 32) * Math.sin(2 * mu) +
      (21 * e1 * e1 / 16 - 55 * Math.pow(e1, 4) / 32) * Math.sin(4 * mu) +
      (151 * Math.pow(e1, 3) / 96) * Math.sin(6 * mu);
    var C1 = ep2 * Math.pow(Math.cos(p1), 2), T1 = Math.pow(Math.tan(p1), 2);
    var N1 = a / Math.sqrt(1 - e2 * Math.pow(Math.sin(p1), 2));
    var R1 = a * (1 - e2) / Math.pow(1 - e2 * Math.pow(Math.sin(p1), 2), 1.5);
    var D = x / (N1 * k0);
    var lat = p1 - (N1 * Math.tan(p1) / R1) * (D * D / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * Math.pow(D, 4) / 24 +
      (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * Math.pow(D, 6) / 720);
    var lon = (D - (1 + 2 * T1 + C1) * Math.pow(D, 3) / 6 +
      (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * Math.pow(D, 5) / 120) / Math.cos(p1);
    return { lat: lat / R, lng: 121 + lon / R };
  }

  function loadGraph(buf) {
    var dv = new DataView(buf), p = 0;
    var magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
    if (magic !== "LKG4" && magic !== "LKG5" && magic !== "LKG6") throw new Error("路網格式不對（需要 LKG4／LKG5／LKG6）");
    var N = dv.getUint32(4, true), K = dv.getUint32(8, true), S = dv.getUint32(12, true), NB = dv.getUint32(16, true);
    p = 20;
    function take(Ctor, n, bytes) { var a = new Ctor(buf.slice(p, p + n * bytes)); p += n * bytes; return a; }
    var XYd = take(Int32Array, 2 * N, 4), DEG = take(Uint8Array, N, 1), EVd = take(Int32Array, K, 4);
    var W = take(Uint16Array, K, 2), F = take(Uint8Array, K, 1), NM = take(Uint32Array, K, 4);
    var SC = take(Uint8Array, K, 1), SP = take(Int16Array, 2 * S, 2);
    var names = new TextDecoder("utf-8").decode(new Uint8Array(buf, p, NB)).split("\n");
    p += NB;
    /* LKG5：名稱區塊後接每條邊的速限（km/h，0＝未知） */
    var SPL = null, ACC = null;
    if (magic === "LKG5" || magic === "LKG6") {
      if (buf.byteLength < p + K) throw new Error("路網速限資料不完整（" + magic + "）");
      SPL = new Uint8Array(buf.slice(p, p + K)); p += K;
    }
    /* LKG6：速限之後接每條邊的通行權 ACC（bit0 汽車、bit1 大型重機）；
       LKG4／LKG5 只有重機路網，ACC＝null 視為全部重機可走 */
    if (magic === "LKG6") {
      if (buf.byteLength < p + K) throw new Error("路網通行權資料不完整（LKG6）");
      ACC = new Uint8Array(buf.slice(p, p + K)); p += K;
    }
    var i, e;
    var XY = new Int32Array(2 * N), ax = 0, ay = 0;
    for (i = 0; i < N; i++) { ax += XYd[2 * i]; ay += XYd[2 * i + 1]; XY[2 * i] = ax; XY[2 * i + 1] = ay; }
    var EU = new Uint32Array(K), EV = new Uint32Array(K), SOFF = new Uint32Array(K + 1);
    e = 0;
    for (i = 0; i < N; i++) for (var d = 0; d < DEG[i]; d++, e++) { EU[e] = i; EV[e] = i + EVd[e]; }
    for (e = 0; e < K; e++) SOFF[e + 1] = SOFF[e] + SC[e];
    /* 每邊頭尾方位（度，Uint16）：A* 轉彎罰分用。取頭／尾約 30 公尺 */
    var BS = new Uint16Array(K), BE = new Uint16Array(K);
    for (e = 0; e < K; e++) {
      var sx0 = XY[2 * EU[e]], sy0 = XY[2 * EU[e] + 1], ex0 = XY[2 * EV[e]], ey0 = XY[2 * EV[e] + 1];
      var so = SOFF[e], sc = SOFF[e + 1] - so;
      /* 頭：起點往第一個距離 ≥30 公尺的形狀點 */
      var hx = ex0, hy = ey0, px = sx0, py = sy0, q;
      for (q = 0; q < sc; q++) { px += SP[2 * (so + q)]; py += SP[2 * (so + q) + 1];
        if (Math.hypot(px - sx0, py - sy0) >= 30) { hx = px; hy = py; break; } }
      BS[e] = Math.round((Math.atan2(hx - sx0, hy - sy0) / R + 360) % 360) % 360;
      /* 尾：最後一個距終點 ≥30 公尺的形狀點往終點 */
      var tx2 = sx0, ty2 = sy0; px = sx0; py = sy0;
      for (q = 0; q < sc; q++) { px += SP[2 * (so + q)]; py += SP[2 * (so + q) + 1];
        if (Math.hypot(ex0 - px, ey0 - py) >= 30) { tx2 = px; ty2 = py; } }
      BE[e] = Math.round((Math.atan2(ex0 - tx2, ey0 - ty2) / R + 360) % 360) % 360;
    }
    /* CSR：正向弧 u→v，非單行再加反向弧 v→u；ARC 記邊號，最高位元表示反向 */
    var outDeg = new Uint32Array(N + 1);
    for (e = 0; e < K; e++) { outDeg[EU[e]]++; if (!(F[e] & 16)) outDeg[EV[e]]++; }
    var OFF = new Uint32Array(N + 1);
    for (i = 0; i < N; i++) OFF[i + 1] = OFF[i] + outDeg[i];
    var M = OFF[N], TGT = new Uint32Array(M), ARC = new Uint32Array(M), fill = OFF.slice(0, N);
    for (e = 0; e < K; e++) {
      var u = EU[e], v = EV[e], k = fill[u]++;
      TGT[k] = v; ARC[k] = e;
      if (!(F[e] & 16)) { k = fill[v]++; TGT[k] = u; ARC[k] = (e | 0x80000000) >>> 0; }
    }
    /* 1 公里格網（密集陣列＋計數排序，不用 Map，省記憶體）：節點找起訖、邊找目前路段 */
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (i = 0; i < N; i++) {
      var gx0 = XY[2 * i], gy0 = XY[2 * i + 1];
      if (gx0 < minX) minX = gx0; if (gx0 > maxX) maxX = gx0;
      if (gy0 < minY) minY = gy0; if (gy0 > maxY) maxY = gy0;
    }
    var gx = Math.floor(minX / 1000), gy = Math.floor(minY / 1000);
    var GW = Math.floor(maxX / 1000) - gx + 1, GH = Math.floor(maxY / 1000) - gy + 1;
    function cellOf(x, y) { return (Math.floor(x / 1000) - gx) * GH + (Math.floor(y / 1000) - gy); }
    function buildIndex(count, cellsOfItem) {
      var start = new Uint32Array(GW * GH + 1), c, j, cells;
      for (j = 0; j < count; j++) {
        cells = cellsOfItem(j);
        for (c = 0; c < cells.length; c++) start[cells[c] + 1]++;
      }
      for (j = 0; j < GW * GH; j++) start[j + 1] += start[j];
      var items = new Uint32Array(start[GW * GH]), pos = start.slice(0, GW * GH);
      for (j = 0; j < count; j++) {
        cells = cellsOfItem(j);
        for (c = 0; c < cells.length; c++) items[pos[cells[c]]++] = j;
      }
      return { start: start, items: items };
    }
    var nodeIdx = buildIndex(N, function (n) {
      return [cellOf(XY[2 * n], XY[2 * n + 1])];
    });
    /* .73：邊索引登記整段形狀外框涵蓋的所有格子（舊版只登記
       兩端點，長邊中段 roadAt 查不到、路名層級漏判）。 */
    var edgeIdx = buildIndex(K, function (e2) {
      var x = XY[2 * EU[e2]], y = XY[2 * EU[e2] + 1];
      var minX2 = x, maxX2 = x, minY2 = y, maxY2 = y;
      for (var s2 = SOFF[e2]; s2 < SOFF[e2 + 1]; s2++) {
        x += SP[2 * s2]; y += SP[2 * s2 + 1];
        if (x < minX2) minX2 = x; if (x > maxX2) maxX2 = x;
        if (y < minY2) minY2 = y; if (y > maxY2) maxY2 = y;
      }
      x = XY[2 * EV[e2]]; y = XY[2 * EV[e2] + 1];
      if (x < minX2) minX2 = x; if (x > maxX2) maxX2 = x;
      if (y < minY2) minY2 = y; if (y > maxY2) maxY2 = y;
      var cells = [];
      for (var cx2 = Math.floor(minX2 / 1000);
           cx2 <= Math.floor(maxX2 / 1000); cx2++)
        for (var cy2 = Math.floor(minY2 / 1000);
             cy2 <= Math.floor(maxY2 / 1000); cy2++)
          cells.push(cellOf(cx2 * 1000, cy2 * 1000));
      return cells;
    });
    function cellList(idx, cx, cy) {
      var ix = cx - gx, iy = cy - gy;
      if (ix < 0 || iy < 0 || ix >= GW || iy >= GH) return null;
      var c = ix * GH + iy;
      return { items: idx.items, from: idx.start[c], to: idx.start[c + 1] };
    }
    return { N: N, K: K, M: M, XY: XY, EU: EU, EV: EV, W: W, F: F, NM: NM, SOFF: SOFF, SP: SP,
             names: names, OFF: OFF, TGT: TGT, ARC: ARC, BS: BS, BE: BE, ACC: ACC, SPL: SPL,
             nodeCell: function (cx, cy) { return cellList(nodeIdx, cx, cy); },
             edgeCell: function (cx, cy) { return cellList(edgeIdx, cx, cy); } };
  }

  /* 邊的完整形狀（TM2 公尺），方向 u→v */
  function edgeShape(G, e) {
    var pts = [[G.XY[2 * G.EU[e]], G.XY[2 * G.EU[e] + 1]]];
    var x = pts[0][0], y = pts[0][1];
    for (var s = G.SOFF[e]; s < G.SOFF[e + 1]; s++) { x += G.SP[2 * s]; y += G.SP[2 * s + 1]; pts.push([x, y]); }
    pts.push([G.XY[2 * G.EV[e]], G.XY[2 * G.EV[e] + 1]]);
    return pts;
  }
  /* 通行權：mode "car" 只走汽車可通行邊，其他（預設）只走大型重機可通行邊。
     LKG4／LKG5 沒有 ACC：全部視為重機路網，汽車模式不可用 */
  function modeMask(mode) { return mode === "car" ? 1 : 2; }
  function edgeOk(G, e, mask) { return !G.ACC || !!(G.ACC[e] & mask); }
  function nodeOk(G, n, mask) {
    if (!G.ACC) return true;
    for (var a = G.OFF[n]; a < G.OFF[n + 1]; a++) if (G.ACC[G.ARC[a] & 0x7fffffff] & mask) return true;
    /* 只有進來的弧（單行終點）也算：查有沒有可通行的邊以此為終點較耗時，這裡從寬 */
    return G.OFF[n + 1] === G.OFF[n];
  }
  function nearest(G, lat, lng, mode) {
    var mask = modeMask(mode);
    var xy = tm2Fwd(lat, lng), cx = Math.floor(xy[0] / 1000), cy = Math.floor(xy[1] / 1000), best = -1, bd = Infinity;
    /* .73：逐圈擴大，直到已找到的距離小於下一圈的最小可能
       距離才停，保證是真最近（舊版找到任一就停）。 */
    for (var r = 0; r <= 20; r++) {
      for (var dx = -r; dx <= r; dx++) for (var dy = -r; dy <= r; dy++) {
        if (r && Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        var lst = G.nodeCell(cx + dx, cy + dy); if (!lst) continue;
        for (var j = lst.from; j < lst.to; j++) {
          var n = lst.items[j], ex = G.XY[2 * n] - xy[0], ey = G.XY[2 * n + 1] - xy[1], d = ex * ex + ey * ey;
          if (d < bd && nodeOk(G, n, mask)) { bd = d; best = n; }
        }
      }
      if (best >= 0 && Math.sqrt(bd) < r * 1000) break;
    }
    return best < 0 ? null : { node: best, distM: Math.sqrt(bd) };
  }
  /* 目前所在路段：最近的邊（30 公尺內），有行進方向時只取方向差 45 度內（雙向路兩個方向都算）。
     高架與平面重疊時（另一高度層的邊距離只多 10 公尺內）level 回傳 -1（無法確定），
     App 遇到 -1 不做高架／平面過濾，寧可多響不要漏響 */
  function roadAtF(G, lat, lng, heading, mask) {
    var xy = tm2Fwd(lat, lng), cx = Math.floor(xy[0] / 1000), cy = Math.floor(xy[1] / 1000);
    var bestPer = {}, best = null, seenEdge = {};
    for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) {
      var lst = G.edgeCell(cx + dx, cy + dy); if (!lst) continue;
      for (var j = lst.from; j < lst.to; j++) {
        var e = lst.items[j];
        if (seenEdge[e]) continue;
        seenEdge[e] = 1;
        if (mask && !edgeOk(G, e, mask)) continue;
        var pts = edgeShape(G, e), lv = (G.F[e] >> 5) & 3;
        for (var s = 0; s + 1 < pts.length; s++) {
          var ax = pts[s][0], ay = pts[s][1], bx = pts[s + 1][0], by = pts[s + 1][1];
          var vx = bx - ax, vy = by - ay, L2 = vx * vx + vy * vy;
          var t = L2 ? Math.max(0, Math.min(1, ((xy[0] - ax) * vx + (xy[1] - ay) * vy) / L2)) : 0;
          var d = Math.hypot(xy[0] - ax - t * vx, xy[1] - ay - t * vy);
          if (d > 30) continue;
          if (heading != null && L2) {
            var brg = (Math.atan2(vx, vy) / R + 360) % 360, diff = Math.abs(((heading - brg) % 360 + 540) % 360 - 180);
            if (!(diff <= 45 || (!(G.F[e] & 16) && diff >= 135))) continue;
          }
          if (!bestPer[lv] || d < bestPer[lv].distM) bestPer[lv] = { edge: e, distM: d };
          if (!best || d < best.distM) best = { edge: e, distM: d, level: lv };
        }
      }
    }
    if (!best) return null;
    var level = best.level;
    var limit = G.SPL ? G.SPL[best.edge] : 0;
    var alts = [];
    for (var k in bestPer) if (+k !== best.level && bestPer[k].distM <= best.distM + 10) {
      level = -1; alts.push(bestPer[k].edge);
      /* 上下層重疊分不出在哪一層：兩層速限不同就當未知 */
      if (G.SPL && G.SPL[bestPer[k].edge] !== limit) limit = 0;
    }
    return { edge: best.edge, alts: alts, name: G.names[G.NM[best.edge]] || "", level: level, distM: best.distM, limit: limit,
             mtn: !!(G.F[best.edge] & 1) };
  }
  /* 弧為狀態的 A*（含轉彎罰分）：導航王資料沒有路口禁止轉向，
     至少讓路線不隨便迴轉、少繞彎。罰分（秒）：
     夾角 ≥150° 迴轉 60（同一條邊原路折返只在死巷允許）、
     100～150° 急轉 15、45～100° 一般轉彎 左 10／右 6、20～45° 偏轉 2 */
  function arcStartBrg(G, a) { var e = G.ARC[a] & 0x7fffffff; return (G.ARC[a] & 0x80000000) ? (G.BE[e] + 180) % 360 : G.BS[e]; }
  function arcEndBrg(G, a) { var e = G.ARC[a] & 0x7fffffff; return (G.ARC[a] & 0x80000000) ? (G.BS[e] + 180) % 360 : G.BE[e]; }
  function turnCost(inB, outB) {
    var d = ((outB - inB) % 360 + 540) % 360 - 180, ad = Math.abs(d);   /* d>0 右轉 */
    if (ad >= 150) return 600;
    if (ad >= 100) return 150;
    if (ad >= 45) return d > 0 ? 60 : 100;
    if (ad >= 20) return 20;
    return 0;
  }
  /* mode 可通行的邊優先；30 公尺內都沒有（例如重機誤上國道）才看全部邊，
     讓 App 仍知道所在路名 */
  function roadAt(G, lat, lng, heading, mode) {
    return roadAtF(G, lat, lng, heading, modeMask(mode)) || roadAtF(G, lat, lng, heading, 0);
  }
  function astar(G, s, t, avoidMountain, mask) {
    mask = mask || 2;
    var M = G.M, g = new Float64Array(M), prevArc = new Int32Array(M);
    g.fill(Infinity); prevArc.fill(-1);
    var tx = G.XY[2 * t], ty = G.XY[2 * t + 1];
    function H(i) { var a = G.XY[2 * i] - tx, b = G.XY[2 * i + 1] - ty; return Math.sqrt(a * a + b * b) / (110 / 3.6) * 10; }
    function W(a) { var e = G.ARC[a] & 0x7fffffff, f = G.F[e]; if (f & 8) return -1; if (!edgeOk(G, e, mask)) return -1; var w = G.W[e]; if (avoidMountain && (f & 1)) w *= 8; return w; }
    var hk = new Float64Array(1 << 16), hv = new Int32Array(1 << 16), hn = 0;
    function push(k, v) {
      if (hn >= hk.length) { var a = new Float64Array(hk.length * 2); a.set(hk); hk = a; var c = new Int32Array(hv.length * 2); c.set(hv); hv = c; }
      var i = hn++;
      while (i > 0) { var pa = (i - 1) >> 1; if (hk[pa] <= k) break; hk[i] = hk[pa]; hv[i] = hv[pa]; i = pa; }
      hk[i] = k; hv[i] = v;
    }
    function pop() {
      var v = hv[0], k = hk[--hn], vv = hv[hn], i = 0;
      for (;;) { var c = 2 * i + 1; if (c >= hn) break; if (c + 1 < hn && hk[c + 1] < hk[c]) c++; if (hk[c] >= k) break; hk[i] = hk[c]; hv[i] = hv[c]; i = c; }
      hk[i] = k; hv[i] = vv; return v;
    }
    if (s === t) return null;
    for (var a0 = G.OFF[s]; a0 < G.OFF[s + 1]; a0++) {
      var w0 = W(a0); if (w0 < 0) continue;
      if (w0 < g[a0]) { g[a0] = w0; push(w0 + H(G.TGT[a0]), a0); }
    }
    var best = -1;
    while (hn) {
      var a = pop(), u = G.TGT[a], ga = g[a];
      if (u === t) { best = a; break; }
      var inB = arcEndBrg(G, a), eA = G.ARC[a] & 0x7fffffff, deg = G.OFF[u + 1] - G.OFF[u];
      for (var b = G.OFF[u]; b < G.OFF[u + 1]; b++) {
        var wb = W(b); if (wb < 0) continue;
        if ((G.ARC[b] & 0x7fffffff) === eA && deg > 1) continue;   /* 原路折返只在死巷 */
        var ng = ga + wb + turnCost(inB, arcStartBrg(G, b));
        if (ng < g[b]) { g[b] = ng; prevArc[b] = a; push(ng + H(G.TGT[b]), b); }
      }
    }
    if (best < 0) return null;
    var arcs = [];
    for (var x = best; x >= 0; x = prevArc[x]) arcs.push(x);
    arcs.reverse();
    var seq = [s];
    for (var k2 = 0; k2 < arcs.length; k2++) seq.push(G.TGT[arcs[k2]]);
    var sec = 0;
    for (k2 = 0; k2 < arcs.length; k2++) sec += G.W[G.ARC[arcs[k2]] & 0x7fffffff];
    return { sec: sec / 10, cost: g[best] / 10, arcs: arcs, nodes: seq };
  }
  /* 沿路線每 spacing 公尺挑一條可放導引點的邊（直路、非匝道），放在中點並附行進方位 */
  function vias(G, path, spacing) {
    spacing = spacing || 6000;
    var out = [], acc = 0, next = spacing;
    for (var i = 0; i < path.arcs.length; i++) {
      var a = path.nodes[i], b = path.nodes[i + 1], e = G.ARC[path.arcs[i]] & 0x7fffffff;
      var ax = G.XY[2 * a], ay = G.XY[2 * a + 1], bx = G.XY[2 * b], by = G.XY[2 * b + 1];
      acc += Math.sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay));
      if (acc >= next && (G.F[e] & 2)) {
        var m = tm2Inv((ax + bx) / 2, (ay + by) / 2);
        out.push({ lat: +m.lat.toFixed(6), lng: +m.lng.toFixed(6),
                   bearing: Math.round((Math.atan2(bx - ax, by - ay) / R + 360) % 360) });
        next = acc + spacing;
      }
    }
    return { vias: out, km: acc / 1000 };
  }
  /* 完整幾何：沿 A* arcs 串接每邊 shape（反向弧倒轉），
     每邊記路名／形狀長度／時間（W/10 秒，不含避山權重膨脹）／
     高度層／匝道旗標／在 geometry 的起訖 index／進出方位。
     App 直接用這份 geometry 產生 steps，不再送 OSRM。 */
  function bearingXY(ax, ay, bx, by) {
    return (Math.atan2(bx - ax, by - ay) / R + 360) % 360;
  }
  function edgeBearing(pts, fromStart) {
    /* 取頭／尾約 50 公尺的方位，避免短形狀段抖動 */
    var i, acc = 0;
    if (fromStart) {
      for (i = 1; i < pts.length; i++) {
        acc += Math.hypot(pts[i][0] - pts[i - 1][0],
                          pts[i][1] - pts[i - 1][1]);
        if (acc >= 50 || i === pts.length - 1)
          return bearingXY(pts[0][0], pts[0][1], pts[i][0], pts[i][1]);
      }
    } else {
      for (i = pts.length - 2; i >= 0; i--) {
        acc += Math.hypot(pts[i + 1][0] - pts[i][0],
                          pts[i + 1][1] - pts[i][1]);
        if (acc >= 50 || i === 0)
          return bearingXY(pts[i][0], pts[i][1],
                           pts[pts.length - 1][0],
                           pts[pts.length - 1][1]);
      }
    }
    return 0;
  }
  function planGeometry(G, path) {
    var geometry = [], edges = [], totalM = 0, totalSec = 0;
    for (var i = 0; i < path.arcs.length; i++) {
      /* path.arcs 是 CSR arc index，要經 G.ARC 換成邊號＋反向位元 */
      var arc = G.ARC[path.arcs[i]], e = arc & 0x7fffffff;
      var pts = edgeShape(G, e);
      if (arc & 0x80000000) pts = pts.slice().reverse();
      var dist = 0;
      for (var j = 1; j < pts.length; j++)
        dist += Math.hypot(pts[j][0] - pts[j - 1][0],
                           pts[j][1] - pts[j - 1][1]);
      var startIdx = geometry.length ? geometry.length - 1 : 0;
      for (var k = geometry.length ? 1 : 0; k < pts.length; k++) {
        var ll = tm2Inv(pts[k][0], pts[k][1]);
        geometry.push({ lat: ll.lat, lng: ll.lng });
      }
      var dur = G.W[e] / 10;
      edges.push({ name: G.names[G.NM[e]] || "",
                   distance: dist, duration: dur,
                   level: (G.F[e] >> 5) & 3,
                   ramp: !!(G.F[e] & 4),
                   mountain: !!(G.F[e] & 1),
                   startIdx: startIdx, endIdx: geometry.length - 1,
                   bearingIn: edgeBearing(pts, true),
                   bearingOut: edgeBearing(pts, false) });
      totalM += dist; totalSec += dur;
    }
    return { geometry: geometry, edges: edges,
             distance: totalM, duration: totalSec };
  }
  /* v9：行進中重新規劃時 from 帶 heading。人在單行車道（國道、
     分隔道路）上時，從目前車道往前的下一個節點起算，不會抓到
     對向車道的節點而多繞一個交流道 */
  function headStart(G, from, mask) {
    if (from.heading == null || isNaN(from.heading)) return null;
    var rd = roadAtF(G, from.lat, from.lng, from.heading, mask);
    if (!rd || !(G.F[rd.edge] & 16)) return null;
    var e = rd.edge, xy = tm2Fwd(from.lat, from.lng), pts = edgeShape(G, e);
    var bi = 0, bt = 0, bd = Infinity, len = 0, i;
    for (i = 0; i + 1 < pts.length; i++) {
      var vx = pts[i + 1][0] - pts[i][0], vy = pts[i + 1][1] - pts[i][1], L2 = vx * vx + vy * vy;
      len += Math.sqrt(L2);
      if (!L2) continue;
      var t = Math.max(0, Math.min(1, ((xy[0] - pts[i][0]) * vx + (xy[1] - pts[i][1]) * vy) / L2));
      var d = Math.hypot(xy[0] - pts[i][0] - t * vx, xy[1] - pts[i][1] - t * vy);
      if (d < bd) { bd = d; bi = i; bt = t; }
    }
    if (bd === Infinity) return null;
    var line = [[pts[bi][0] + (pts[bi + 1][0] - pts[bi][0]) * bt,
                 pts[bi][1] + (pts[bi + 1][1] - pts[bi][1]) * bt]].concat(pts.slice(bi + 1));
    var rest = 0;
    for (i = 1; i < line.length; i++)
      rest += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
    return { edge: e, node: G.EV[e], distM: bd, line: line, rest: rest,
             sec: len ? G.W[e] / 10 * rest / len : 0 };
  }
  function prependHead(G, geo, h) {
    if (h.rest < 1 || h.line.length < 2) return geo;
    var pre = h.line.map(function (p) {
      var ll = tm2Inv(p[0], p[1]); return { lat: ll.lat, lng: ll.lng };
    });
    var off = pre.length - 1, e = h.edge;
    geo.edges.forEach(function (x) { x.startIdx += off; x.endIdx += off; });
    geo.edges.unshift({ name: G.names[G.NM[e]] || "",
      distance: h.rest, duration: h.sec, level: (G.F[e] >> 5) & 3,
      ramp: !!(G.F[e] & 4), mountain: !!(G.F[e] & 1),
      startIdx: 0, endIdx: off,
      bearingIn: edgeBearing(h.line, true), bearingOut: edgeBearing(h.line, false) });
    geo.geometry = pre.concat(geo.geometry.slice(1));
    geo.distance += h.rest; geo.duration += h.sec;
    return geo;
  }
  function plan(G, from, to, opts) {
    opts = opts || {};
    if (opts.mode === "car" && !G.ACC) return null;   /* 舊路網（LKG4／LKG5）沒有汽車通行權 */
    var a = nearest(G, from.lat, from.lng, opts.mode), b = nearest(G, to.lat, to.lng, opts.mode);
    if (!a || !b) return null;
    var h = headStart(G, from, modeMask(opts.mode)), p = null;
    if (h && h.node !== b.node) {
      p = astar(G, h.node, b.node, opts.avoidMountain !== false, modeMask(opts.mode));
      if (p && p.arcs.length) a = { node: h.node, distM: h.distM };
      else { p = null; h = null; }
    } else h = null;
    if (!p) p = astar(G, a.node, b.node, opts.avoidMountain !== false, modeMask(opts.mode));
    if (!p) return null;
    var sp = opts.spacing || 6000, v = vias(G, p, sp);
    if (v.vias.length > 90) v = vias(G, p, Math.ceil(v.km * 1000 / 90));
    var geo = planGeometry(G, p);
    if (h) geo = prependHead(G, geo, h);
    function nodeLL(n) {
      var ll = tm2Inv(G.XY[2 * n], G.XY[2 * n + 1]);
      return { lat: ll.lat, lng: ll.lng };
    }
    return { vias: v.vias, lkKm: geo.distance / 1000,
             lkMin: geo.duration / 60,
             geometry: geo.geometry, edges: geo.edges,
             distance: geo.distance, duration: geo.duration,
             snapFromM: a.distM, snapToM: b.distM,
             snapFrom: h ? geo.geometry[0] : nodeLL(a.node), snapTo: nodeLL(b.node) };
  }
  /* 路口名稱：轉彎點 25 公尺內最近的路網節點，列出交會的其他路名（排除目前路名、空白、巷弄）
     回傳例：["中山路", "民族路"] → App 組成「中山路口」或「中山路／民族路口」 */
  function junctionNames(G, lat, lng, currentName, mode) {
    var mask = modeMask(mode);
    var n = nearest(G, lat, lng, mode);
    if (!n || n.distM > 25) return [];
    var seen = {}, out = [];
    for (var a = G.OFF[n.node]; a < G.OFF[n.node + 1]; a++) {
      var e = G.ARC[a] & 0x7fffffff, nm = G.names[G.NM[e]] || "";
      if (!edgeOk(G, e, mask)) continue;
      if (!nm || nm === currentName || seen[nm]) continue;
      if (/[巷弄]$/.test(nm) || (G.F[e] & 4)) continue;
      seen[nm] = 1; out.push(nm);
    }
    return out;
  }
  /* 岔路判斷：轉彎點 25 公尺內最近節點，除了要走的出口（方向最接近
     outBearing 的那條）之外，還有另一條可走的出口方向差在 35 度內（真正
     的分岔，例如一邊上匝道或高架）時，回傳
     { side: "left"|"right"（要走的這條在另一條的哪一邊）,
       otherName, otherRamp, otherLevel }；不是分岔回傳 null。
     這種地方即使同路名、小偏轉也要播「靠左／靠右」 */
  /* v7：從節點沿弧往前走 len 公尺的取樣點（每 STEP 公尺一點，TM2）；
     弧太短就接偏轉最小的下一條 */
  var FK_STEP = 20, FK_N = 10;
  function arcAhead(G, a0, mask) {
    var out = [], a = a0, px = null, py = null, acc = 0, want = FK_STEP;
    for (var hop = 0; hop < 12 && out.length < FK_N; hop++) {
      var ar = G.ARC[a], e = ar & 0x7fffffff, rev = !!(ar & 0x80000000);
      var pts = edgeShape(G, e); if (rev) pts = pts.slice().reverse();
      for (var i = 0; i < pts.length && out.length < FK_N; i++) {
        var x = pts[i][0], y = pts[i][1];
        if (px != null) {
          var L = Math.sqrt((x - px) * (x - px) + (y - py) * (y - py));
          while (L > 0 && acc + L >= want && out.length < FK_N) {
            var t = (want - acc) / L;
            out.push([px + (x - px) * t, py + (y - py) * t]); want += FK_STEP;
          }
          acc += L;
        }
        px = x; py = y;
      }
      if (out.length >= FK_N) break;
      var node = rev ? G.EU[e] : G.EV[e], ib = arcEndBrg(G, a), best = -1, bd = 60;
      for (var b = G.OFF[node]; b < G.OFF[node + 1]; b++) {
        var eb = G.ARC[b] & 0x7fffffff;
        if (eb === e || !edgeOk(G, eb, mask)) continue;
        var dd = Math.abs(((arcStartBrg(G, b) - ib) % 360 + 540) % 360 - 180);
        if (dd < bd) { bd = dd; best = b; }
      }
      if (best < 0) break;
      a = best;
    }
    return out;
  }
  /* 兩條路真正分開（≥6 公尺）的第一點，看哪條在左哪條在右；
     起點方向幾乎平行的匝道口只看方位會判反。判不出回 "" */
  function sideByShape(G, node, pm, po) {
    var x0 = G.XY[2 * node], y0 = G.XY[2 * node + 1];
    for (var i = 0; i < pm.length && i < po.length; i++) {
      var dx = pm[i][0] - po[i][0], dy = pm[i][1] - po[i][1];
      if (dx * dx + dy * dy < 36) continue;
      /* 前進方向 × 相對位移：正為左 */
      var fx = (pm[i][0] + po[i][0]) / 2 - x0, fy = (pm[i][1] + po[i][1]) / 2 - y0;
      return fx * dy - fy * dx > 0 ? "left" : "right";
    }
    return "";
  }
  /* ahead（可省略）：要走的路線往前約 200 公尺的 {lat,lng} 點，
     用來確認哪一條才是要走的 */
  function resampleAhead(ahead) {
    var out = [], px = null, py = null, acc = 0, want = FK_STEP;
    for (var i = 0; i < ahead.length && out.length < FK_N; i++) {
      var q = tm2Fwd(ahead[i].lat, ahead[i].lng);
      var x = q[0] !== undefined ? q[0] : q.x, y = q[1] !== undefined ? q[1] : q.y;
      if (px != null) {
        var L = Math.sqrt((x - px) * (x - px) + (y - py) * (y - py));
        while (L > 0 && acc + L >= want && out.length < FK_N) {
          var t = (want - acc) / L;
          out.push([px + (x - px) * t, py + (y - py) * t]); want += FK_STEP;
        }
        acc += L;
      }
      px = x; py = y;
    }
    return out;
  }
  function forkAt(G, lat, lng, inBearing, outBearing, mode, ahead) {
    var mask = modeMask(mode);
    var n = nearest(G, lat, lng, mode);
    if (!n || n.distM > 25) return null;
    function diff(a, b) { return ((a - b) % 360 + 540) % 360 - 180; }
    var mine = null, others = [];
    for (var a = G.OFF[n.node]; a < G.OFF[n.node + 1]; a++) {
      var e = G.ARC[a] & 0x7fffffff;
      if (G.F[e] & 8) continue;
      var b = arcStartBrg(G, a);
      if (inBearing != null && Math.abs(diff(b, inBearing)) >= 150) continue;  /* 回頭方向 */
      var d = diff(b, outBearing);
      if (Math.abs(d) > 35) continue;
      var item = { d: d, e: e, a: a, ok: edgeOk(G, e, mask) };
      /* 要走的那條只從可通行的邊挑；不可通行的（例如重機模式下的國道
         匝道）只當「另一條」，App 應該提醒別走錯 */
      if (item.ok && (!mine || Math.abs(d) < Math.abs(mine.d))) { if (mine) others.push(mine); mine = item; }
      else others.push(item);
    }
    if (!mine || !others.length) return null;
    var pre = ahead && ahead.length > 1 ? resampleAhead(ahead) : null;
    if (pre && pre.length) {
      var all = [mine].concat(others), bs = Infinity, bi = 0;
      all.forEach(function (it, i) {
        if (!it.ok) return;
        var pa = arcAhead(G, it.a, mask), m = Math.min(pa.length, pre.length), sum = 0;
        if (!m) return;
        for (var q = 0; q < m; q++) sum += Math.sqrt(Math.pow(pa[q][0] - pre[q][0], 2) + Math.pow(pa[q][1] - pre[q][1], 2));
        if (sum / m < bs - 0.5) { bs = sum / m; bi = i; }
      });
      mine = all[bi]; others = all.filter(function (x, i) { return i !== bi; });
    }
    var o = others[0];
    for (var k = 1; k < others.length; k++) if (Math.abs(others[k].d - mine.d) < Math.abs(o.d - mine.d)) o = others[k];
    var shaped = sideByShape(G, n.node, pre && pre.length ? pre : arcAhead(G, mine.a, mask),
                             arcAhead(G, o.a, o.ok ? mask : 3));
    return { side: shaped ? shaped : (o.d - mine.d) > 0 ? "left" : "right",
             otherName: G.names[G.NM[o.e]] || "", otherRamp: !!(G.F[o.e] & 4),
             otherLevel: (G.F[o.e] >> 5) & 3,
             otherForbidden: !o.ok };
  }
  /* v8：沒有路線時，沿目前道路往前走 maxM 公尺（巡航用）。
     每個路口選偏轉最小、同路名優先的可通行邊；最小偏轉超過 60°
     （丁字路口）就停。途中順著走會接上、或小角度岔出的禁行道路
     記在 forbid：kind "ahead"＝直走就會進去，"fork"＝旁邊岔出。
     回 { geometry, cum, edges:[{cum,name,level,ramp}], forbid, stop } 或 null */
  function aheadPath(G, lat, lng, heading, mode, maxM, prefName) {
    if (heading == null || isNaN(heading)) return null;
    var mask = modeMask(mode);
    var rd = roadAtF(G, lat, lng, heading, mask);
    if (!rd) return null;
    /* 上下層重疊：原本那條路優先，否則取平面；另一層放 alts 一起找測速 */
    var cand = [rd.edge].concat(rd.alts).sort(function (a, b) {
      function rank(x) { return (prefName && (G.names[G.NM[x]] || "") === prefName ? -10 : 0) + ((G.F[x] >> 5) & 3); }
      return rank(a) - rank(b);
    });
    var main = walkAhead(G, lat, lng, heading, mask, maxM, cand[0]);
    if (main) main.alts = cand.slice(1).map(function (x) {
      return walkAhead(G, lat, lng, heading, mask, maxM, x);
    }).filter(Boolean);
    return main;
  }
  function walkAhead(G, lat, lng, heading, mask, maxM, e) {
    var xy = tm2Fwd(lat, lng), pts = edgeShape(G, e);
    var bi = 0, bt = 0, bd = Infinity;
    for (var i = 0; i + 1 < pts.length; i++) {
      var vx = pts[i + 1][0] - pts[i][0], vy = pts[i + 1][1] - pts[i][1], L2 = vx * vx + vy * vy;
      if (!L2) continue;
      var t = Math.max(0, Math.min(1, ((xy[0] - pts[i][0]) * vx + (xy[1] - pts[i][1]) * vy) / L2));
      var d = Math.hypot(xy[0] - pts[i][0] - t * vx, xy[1] - pts[i][1] - t * vy);
      if (d < bd) { bd = d; bi = i; bt = t; }
    }
    if (bd === Infinity) return null;
    function brgAt(a, b) { return (Math.atan2(b[0] - a[0], b[1] - a[1]) / R + 360) % 360; }
    function dev(a, b) { return ((b - a) % 360 + 540) % 360 - 180; }
    var rev = !(G.F[e] & 16) && Math.abs(dev(heading, brgAt(pts[bi], pts[bi + 1]))) > 90;
    var start = [pts[bi][0] + (pts[bi + 1][0] - pts[bi][0]) * bt,
                 pts[bi][1] + (pts[bi + 1][1] - pts[bi][1]) * bt];
    var line = rev ? [start].concat(pts.slice(0, bi + 1).reverse())
                   : [start].concat(pts.slice(bi + 1));
    var geo = [], cum = [], edges = [], forbid = [], total = 0, last = null, seen = {}, stop = "len";
    function add(ps, ed) {
      edges.push({ cum: total, edge: ed, name: G.names[G.NM[ed]] || "",
                   level: (G.F[ed] >> 5) & 3, ramp: !!(G.F[ed] & 4) });
      for (var k = 0; k < ps.length; k++) {
        if (last) {
          var L = Math.hypot(ps[k][0] - last[0], ps[k][1] - last[1]);
          if (L < 0.05) continue;
          total += L;
        }
        var ll = tm2Inv(ps[k][0], ps[k][1]);
        geo.push({ lat: ll.lat, lng: ll.lng }); cum.push(total); last = ps[k];
      }
    }
    function base(n) { return n.replace(/[一二三四五六七八九十]+段$/, ""); }
    add(line, e); seen[e] = 1;
    for (var hop = 0; hop < 400 && total < maxM; hop++) {
      var node = rev ? G.EU[e] : G.EV[e];
      var ib = rev ? (G.BS[e] + 180) % 360 : G.BE[e];
      var myName = base(G.names[G.NM[e]] || ""), best = null, all = [];
      for (var a = G.OFF[node]; a < G.OFF[node + 1]; a++) {
        var ar = G.ARC[a], e2 = ar & 0x7fffffff;
        if (e2 === e) continue;
        var dv = dev(ib, arcStartBrg(G, a)), nm = G.names[G.NM[e2]] || "";
        var it = { a: a, e: e2, rev: !!(ar & 0x80000000), d: dv, name: nm,
                   ok: edgeOk(G, e2, mask) && !(G.F[e2] & 8), ramp: !!(G.F[e2] & 4),
                   score: Math.abs(dv) - (myName && base(nm) === myName ? 30 : 0) +
                     (!(G.F[e] & 4) && (G.F[e2] & 4) ? 15 : 0) };
        if (Math.abs(dv) > 60) {
          /* 要轉彎才會上去的禁行匝道（例：安招路右轉上岡山交流道） */
          if (!it.ok && it.ramp && !(G.F[e] & 4) && Math.abs(dv) <= 130)
            forbid.push({ s: total, node: node, name: nm, ramp: true, kind: "turn",
                          side: dv > 0 ? "right" : "left" });
          continue;
        }
        all.push(it);
        if (it.ok && (!best || it.score < best.score)) best = it;
      }
      for (var f = 0; f < all.length; f++) {
        if (all[f].ok) continue;
        var ahead = !best || (all[f].score < best.score && Math.abs(best.d) > 30);
        if (ahead || Math.abs(all[f].d) <= 40)
          forbid.push({ s: total, node: node, name: all[f].name, ramp: all[f].ramp,
                        kind: ahead ? "ahead" : "fork",
                        side: best ? (all[f].d > best.d ? "right" : "left") : "" });
      }
      if (!best) { stop = all.length ? "forbidden" : "end"; break; }
      if (seen[best.e]) { stop = "loop"; break; }
      seen[best.e] = 1;
      var ps = edgeShape(G, best.e); if (best.rev) ps = ps.slice().reverse();
      e = best.e; rev = best.rev;
      add(ps, e);
    }
    return geo.length > 1 ? { geometry: geo, cum: cum, edges: edges, forbid: forbid, stop: stop } : null;
  }
  root.LK = { aheadPath: aheadPath, loadGraph: loadGraph, plan: plan, nearest: nearest, roadAt: roadAt, junctionNames: junctionNames, forkAt: forkAt,
              edgeShape: edgeShape, tm2Fwd: tm2Fwd, tm2Inv: tm2Inv };
})(typeof window !== "undefined" ? window : globalThis);
