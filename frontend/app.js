"use strict";
const $ = (s, r = document) => r.querySelector(s);
const api = async (url, opt = {}) => {
  const r = await fetch(url, opt);
  if (!r.ok) { let m = r.statusText; try { m = (await r.json()).detail || m; } catch (e) {} throw new Error(m); }
  return r.json();
};
const J = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
function toast(msg, err) { const t = $("#toast"); t.textContent = msg; t.className = err ? "err" : ""; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, err ? 7000 : 3000); }
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); console.error(e); } };

const state = { job: null, schema: null, settings: null, landmarks: [], calPts: [], calImg: null, run: null, result: null, speed: 1 };

// ---------- tabs ----------
function showTab(name) {
  document.querySelectorAll("#tabs button").forEach(b => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t.id === "tab-" + name));
  if (name === "calib") initCalib();
  if (name === "analysis") { renderSettings(); loadRuns(); }
  if (name === "result") loadRunsSelect();
}
document.querySelectorAll("#tabs button").forEach(b => b.onclick = () => showTab(b.dataset.tab));

// ---------- video's ----------
async function loadJobs() {
  const jobs = await api("/api/jobs");
  const el = $("#joblist"); el.innerHTML = "";
  if (!jobs.length) el.innerHTML = '<div class="hint">Nog geen video\'s.</div>';
  for (const j of jobs) {
    const d = document.createElement("div"); d.className = "job" + (state.job?.id === j.id ? " sel" : "");
    d.innerHTML = `<div class="grow"><b>${esc(j.name)}</b><br><span class="hint">${j.video.width}×${j.video.height} · ${j.video.fps.toFixed(1)} fps · ${j.video.duration_s.toFixed(1)} s · ${j.runs} analyse(s)</span></div>
      <span class="badge ok">${j.calibrated ? "handmatig gekalibreerd" : "automatisch"}</span>
      <button data-a="sel" class="primary">Kies</button><button data-a="del" class="danger">Verwijder</button>`;
    d.querySelector('[data-a=sel]').onclick = () => selectJob(j);
    d.querySelector('[data-a=del]').onclick = guard(async () => { if (confirm("Video en alle analyses verwijderen?")) { await api("/api/jobs/" + j.id, { method: "DELETE" }); if (state.job?.id === j.id) { state.job = null; $("#current").textContent = "geen video gekozen"; } loadJobs(); } });
    el.appendChild(d);
  }
}
function selectJob(j) { state.job = j; $("#current").textContent = "▶ " + j.name; loadJobs(); showTab("calib"); }
$("#upload").onclick = guard(async () => {
  const f = $("#file").files[0]; if (!f) throw new Error("Kies eerst een bestand.");
  const fd = new FormData(); fd.append("file", f);
  const bar = $("#up-prog"); bar.hidden = false; bar.value = 0;
  const job = await new Promise((res, rej) => {
    const x = new XMLHttpRequest(); x.open("POST", "/api/jobs");
    x.upload.onprogress = e => bar.value = 100 * e.loaded / e.total;
    x.onload = () => x.status < 300 ? res(JSON.parse(x.responseText)) : rej(new Error(JSON.parse(x.responseText).detail || x.statusText));
    x.onerror = () => rej(new Error("Upload mislukt")); x.send(fd);
  });
  bar.hidden = true; toast("Geüpload: " + job.name); await loadJobs(); selectJob(job);
});
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// ---------- kalibratie ----------
const cv = $("#cal-canvas"), cx = cv.getContext("2d");
async function initCalib() {
  if (!state.schema) await loadSchema();
  if (!state.job) { $("#cal-info").textContent = "Kies eerst een video."; return; }
  const v = state.job.video; $("#cal-t").max = Math.max(0.1, v.duration_s - 0.1);
  const c = await api(`/api/jobs/${state.job.id}/calibration`);
  state.calPts = c ? c.points_px.map((p, i) => ({ x: p[0], y: p[1], lm: c.landmarks[i] })) : [];
  $("#cal-info").textContent = c ? `Handmatige kalibratie opgeslagen (RMS-fout ${c.rms_error_m ?? "?"} m)` : "Geen handmatige kalibratie: de automatische schatting wordt gebruikt.";
  await loadCalFrame(+$("#cal-t").value);
}
async function loadCalFrame(t) {
  const img = new Image(); img.src = `/api/jobs/${state.job.id}/frame?t=${t}`;
  await new Promise((r, e) => { img.onload = r; img.onerror = () => e(new Error("Frame laden mislukt")); });
  state.calImg = img; drawCal(); renderCalPts();
}
function drawCal() {
  const img = state.calImg; if (!img) return;
  cv.width = img.naturalWidth; cv.height = img.naturalHeight; cx.drawImage(img, 0, 0);
  const crop = state.settings?.crop;
  if (crop?.length === 4 && $("#cal-crop").checked) { cx.strokeStyle = "#f0b429"; cx.lineWidth = 3; cx.setLineDash([12, 8]); cx.strokeRect(...crop); cx.setLineDash([]); }
  const r = Math.max(6, cv.width / 90); cx.font = `bold ${r * 2}px sans-serif`;
  state.calPts.forEach((p, i) => { cx.fillStyle = "#3fb6a8"; cx.strokeStyle = "#04201c"; cx.lineWidth = 2; cx.beginPath(); cx.arc(p.x, p.y, r, 0, 7); cx.fill(); cx.stroke(); cx.fillStyle = "#fff"; cx.fillText(i + 1, p.x + r + 3, p.y - r); });
}
cv.onclick = e => {
  const b = cv.getBoundingClientRect(); const x = (e.clientX - b.left) * cv.width / b.width, y = (e.clientY - b.top) * cv.height / b.height;
  const used = new Set(state.calPts.map(p => p.lm)); const lm = state.landmarks.find(l => !used.has(l));
  if (!lm) return toast("Alle veldpunten zijn al gebruikt.", true);
  state.calPts.push({ x, y, lm }); drawCal(); renderCalPts();
};
function renderCalPts() {
  const el = $("#cal-points"); el.innerHTML = "";
  state.calPts.forEach((p, i) => {
    const d = document.createElement("div"); d.className = "pt";
    d.innerHTML = `<span class="n">${i + 1}</span><select>${state.landmarks.map(l => `<option ${l === p.lm ? "selected" : ""}>${esc(l)}</option>`).join("")}</select><button title="verwijder">✕</button>`;
    d.querySelector("select").onchange = e => p.lm = e.target.value;
    d.querySelector("button").onclick = () => { state.calPts.splice(i, 1); drawCal(); renderCalPts(); };
    el.appendChild(d);
  });
}
$("#cal-t").oninput = e => { $("#cal-tl").textContent = (+e.target.value).toFixed(1) + " s"; };
$("#cal-t").onchange = guard(e => loadCalFrame(+e.target.value));
$("#cal-crop").onchange = drawCal;
$("#cal-clear").onclick = () => { state.calPts = []; drawCal(); renderCalPts(); };
$("#cal-auto").onclick = guard(async () => { await api(`/api/jobs/${state.job.id}/calibration`, { method: "DELETE" }); state.calPts = []; drawCal(); renderCalPts(); $("#cal-info").textContent = "Handmatige kalibratie verwijderd: de automatische schatting wordt gebruikt."; loadJobs(); });
$("#cal-save").onclick = guard(async () => {
  if (!state.job) throw new Error("Kies eerst een video.");
  const body = { points_px: state.calPts.map(p => [p.x, p.y]), landmarks: state.calPts.map(p => p.lm), t: +$("#cal-t").value };
  const r = await api(`/api/jobs/${state.job.id}/calibration`, J("PUT", body));
  $("#cal-info").innerHTML = `Opgeslagen. RMS-fout: <b>${r.rms_error_m} m</b>` + r.warnings.map(w => `<div class="warn">${esc(w)}</div>`).join("");
  toast("Kalibratie opgeslagen"); loadJobs();
});

// ---------- instellingen & analyse ----------
async function loadSchema() {
  const s = await api("/api/settings/schema"); state.schema = s.schema; state.settings = s.defaults; state.landmarks = s.landmarks;
}
function renderSettings() {
  if (!state.schema) return;
  const groups = {}; state.schema.forEach(f => (groups[f.group] ??= []).push(f));
  const el = $("#settings-form"); el.innerHTML = "";
  for (const [g, fs] of Object.entries(groups)) {
    const fs_ = document.createElement("fieldset"); fs_.innerHTML = `<legend>${g}</legend>`;
    fs.forEach(f => fs_.appendChild(fieldEl(f, state.settings, v => state.settings[f.name] = v)));
    el.appendChild(fs_);
  }
}
function fieldEl(f, obj, onchange) {
  const d = document.createElement("div"); d.className = "fld"; const v = obj[f.name]; let inp;
  if (f.type === "bool") { inp = Object.assign(document.createElement("input"), { type: "checkbox", checked: !!v }); inp.onchange = () => onchange(inp.checked); }
  else if (f.choices) { inp = document.createElement("select"); f.choices.forEach(c => inp.add(new Option(c, c, false, c === v))); inp.onchange = () => onchange(inp.value); }
  else if (f.type === "int" || f.type === "float") { inp = Object.assign(document.createElement("input"), { type: "number", value: v }); ["min", "max", "step"].forEach(k => f[k] !== undefined && (inp[k] = f[k])); if (f.type === "float" && !f.step) inp.step = "any"; inp.onchange = () => onchange(f.type === "int" ? parseInt(inp.value) : parseFloat(inp.value)); }
  else if (f.type === "list") { inp = Object.assign(document.createElement("input"), { type: "text", value: JSON.stringify(v) }); inp.onchange = () => { try { const x = JSON.parse(inp.value || "[]"); if (!Array.isArray(x)) throw 0; onchange(x); inp.style.borderColor = ""; } catch (e) { inp.style.borderColor = "#ef5350"; toast("Ongeldige lijst, gebruik JSON zoals [1,2,3]", true); } }; }
  else { inp = Object.assign(document.createElement("input"), { type: "text", value: v }); inp.onchange = () => onchange(inp.value); }
  const lab = document.createElement("label");
  if (f.type === "bool") { lab.appendChild(inp); lab.append(" " + f.label); } else { lab.append(f.label); lab.appendChild(inp); }
  d.appendChild(lab); if (f.help) { const h = document.createElement("div"); h.className = "hint"; h.textContent = f.help; d.appendChild(h); }
  return d;
}
$("#an-save-defaults").onclick = guard(async () => { state.settings = await api("/api/settings/defaults", J("PUT", state.settings)); toast("Instellingen bewaard"); renderSettings(); });
$("#an-reset").onclick = () => { state.settings = Object.fromEntries(state.schema.map(f => [f.name, f.default])); renderSettings(); };
let pollTimer = null;
$("#an-start").onclick = guard(async () => {
  if (!state.job) throw new Error("Kies eerst een video.");
  const r = await api(`/api/jobs/${state.job.id}/analyze`, J("POST", { settings: state.settings, label: $("#an-label").value }));
  state.run = r.run; poll(r.run);
});
$("#an-stop").onclick = guard(async () => { await api(`/api/jobs/${state.job.id}/stop`, { method: "POST" }); toast("Stopverzoek verstuurd"); });
function poll(run) {
  clearInterval(pollTimer); $("#an-progress").hidden = false; $("#an-start").disabled = true;
  const tick = guard(async () => {
    const s = await api(`/api/jobs/${state.job.id}/runs/${run}/status`);
    $("#an-bar").value = s.total ? 100 * s.processed / s.total : 0;
    const extra = s.fps ? ` · ${s.fps} fps · nog ± ${Math.round(s.eta_s || 0)} s` : "";
    $("#an-msg").innerHTML = `<b>${s.state}</b> — ${esc(s.message || "")}${extra}`;
    if (["done", "stopped", "error"].includes(s.state)) {
      clearInterval(pollTimer); $("#an-start").disabled = false; loadRuns();
      if (s.state === "error") toast(s.message, true);
      if (s.state === "done") { toast("Analyse klaar"); state.run = run; showTab("result"); }
    }
  }); tick(); pollTimer = setInterval(tick, 1000);
}
async function loadRuns() {
  if (!state.job) return $("#runs").innerHTML = '<div class="hint">Kies eerst een video.</div>';
  const runs = await api(`/api/jobs/${state.job.id}/runs`);
  const run = runs.find(r => ["starting", "loading_model", "running"].includes(r.status.state));
  if (run && !pollTimer) poll(run.id);
  $("#runs").innerHTML = `<table><tr><th>Analyse</th><th>Status</th><th>Model</th><th>Stride</th><th>imgsz</th><th>conf</th><th>Duur</th><th></th></tr>${runs.map(r =>
    `<tr><td>${esc(r.label || "")} <span class="hint">${r.id}</span></td><td>${r.status.state || ""}</td><td>${esc(r.settings.model || "")}</td><td>${r.settings.frame_stride}</td><td>${r.settings.imgsz}</td><td>${r.settings.conf}</td><td>${r.status.elapsed_s ?? ""} s</td>
     <td>${r.has_result ? `<button data-r="${r.id}" class="primary">Bekijk</button> ` : ""}<button data-d="${r.id}" class="danger">✕</button></td></tr>`).join("")}</table>`;
  document.querySelectorAll("#runs [data-r]").forEach(b => b.onclick = () => { state.run = b.dataset.r; showTab("result"); });
  document.querySelectorAll("#runs [data-d]").forEach(b => b.onclick = guard(async () => { await api(`/api/jobs/${state.job.id}/runs/${b.dataset.d}`, { method: "DELETE" }); loadRuns(); }));
}
$("#runs-compare").onclick = guard(async () => {
  const runs = (await api(`/api/jobs/${state.job.id}/runs`)).filter(r => r.has_result); const rows = [];
  for (const r of runs) { const res = await api(`/api/jobs/${state.job.id}/runs/${r.id}/result`); rows.push([r, res]); }
  $("#compare").innerHTML = `<h2>Vergelijking</h2><table><tr><th>Analyse</th><th>Model</th><th>stride</th><th>imgsz</th><th>conf</th><th>Spelers (tracks)</th><th>Max tegelijk</th><th>Fragmentatie</th><th>Gem. spelers/frame</th><th>Onbetrouwbaar %</th><th>Gem. conf.</th><th>Duur</th><th>Verw. fps</th></tr>${rows.map(([r, x]) =>
    `<tr><td>${esc(r.label || "")} <span class="hint">${r.id}</span></td><td>${esc(r.settings.model)}</td><td>${r.settings.frame_stride}</td><td>${r.settings.imgsz}</td><td>${r.settings.conf}</td><td>${x.stats.tracks_players}</td><td>${x.stats.max_players_in_frame}</td><td>${x.stats.id_fragmentation ?? "-"}</td><td>${x.stats.avg_players_per_frame}</td><td>${x.stats.unreliable_position_pct}</td><td>${x.stats.avg_confidence}</td><td>${x.processing.elapsed_s} s</td><td>${x.processing.fps}</td></tr>`).join("")}</table>
    <div class="hint">Fragmentatie = aantal track-ID's gedeeld door max. gelijktijdige spelers; dicht bij 1 is goed, hoog betekent veel ID-wisselingen.</div>`;
});

// ---------- resultaat & viewer ----------
const vid = $("#vid"), ov = $("#vid-ov"), ovx = ov.getContext("2d"), td = $("#td"), tdx = td.getContext("2d");
const PAD = 1.8, CL = 18, CW = 9;
async function loadRunsSelect() {
  if (!state.schema) await loadSchema();
  if (!state.job) { $("#res-run").innerHTML = ""; return; }
  const runs = (await api(`/api/jobs/${state.job.id}/runs`)).filter(r => r.has_result);
  const sel = $("#res-run"); sel.innerHTML = runs.map(r => `<option value="${r.id}">${esc(r.label || r.id)} (${r.settings.model}, stride ${r.settings.frame_stride})</option>`).join("");
  if (!runs.length) { $("#res-warn").innerHTML = '<div class="warn">Nog geen afgeronde analyse voor deze video.</div>'; return; }
  if (!runs.some(r => r.id === state.run)) state.run = runs[0].id;
  sel.value = state.run; await loadResult();
}
$("#res-run").onchange = e => { state.run = e.target.value; guard(loadResult)(); };
$("#res-reload").onclick = guard(loadResult);
async function loadResult() {
  const res = await api(`/api/jobs/${state.job.id}/runs/${state.run}/result`);
  state.runSettings = (await api(`/api/jobs/${state.job.id}/runs`)).find(r => r.id === state.run).settings;
  res.frames.forEach(f => { f._m = new Map(f.players.map(p => [p.id, p])); });
  state.result = res;
  if (vid.dataset.job !== state.job.id) { vid.src = `/api/jobs/${state.job.id}/video`; vid.dataset.job = state.job.id; }
  $("#res-warn").innerHTML = res.warnings.map(w => `<div class="warn">${esc(w)}</div>`).join("");
  $("#td-note").textContent = !res.calibration ? "(geen kalibratie → geen veldposities)" : res.calibration.source === "auto" ? "(veld automatisch geschat, ± 1–2 m)" : `(handmatig, kalibratiefout ${res.calibration.rms_error_m} m)`;
  renderDash(); renderTeamForm(); renderSpeeds(); sizeCanvases(); $("#c-seek").max = state.job.video.duration_s;
}
const VIEW_FIELDS = ["auto_calibrate", "person_height_m", "fov_deg", "court_margin_m", "filter_outside_court", "min_track_frames", "team_names", "team_colors", "team_shirt_colors", "max_interp_gap_s"];
function renderTeamForm() {
  const el = $("#res-teams"); el.innerHTML = "";
  const fs = document.createElement("fieldset"); fs.innerHTML = "<legend>Teams, filtering & weergave (direct toepasbaar, zonder opnieuw analyseren)</legend>";
  VIEW_FIELDS.forEach(n => fs.appendChild(fieldEl(state.schema.find(f => f.name === n), state.runSettings, v => state.runSettings[n] = v)));
  const b = Object.assign(document.createElement("button"), { textContent: "Toepassen", className: "primary" });
  b.onclick = guard(async () => { await api(`/api/jobs/${state.job.id}/runs/${state.run}/settings`, J("PUT", state.runSettings)); await loadResult(); toast("Toegepast"); });
  fs.appendChild(b); el.appendChild(fs);
}
function renderDash() {
  const r = state.result, st = r.stats, p = r.processing, v = r.video, tn = r.team_names;
  const card = (b, s) => `<div class="card"><b>${b}</b><span>${s}</span></div>`;
  $("#dash").innerHTML = `<h2>Testdashboard</h2><div class="cards">
    ${card(`${v.width}×${v.height}`, `video · ${v.fps.toFixed(1)} fps · ${v.duration_s.toFixed(1)} s`)}
    ${card(st.tracks_players, `spelers (track-ID's) · ${st.tracks_filtered} weggefilterd`)}
    ${card(`${st.players_team[0]} / ${st.players_team[1]}`, `${esc(tn[0])} / ${esc(tn[1])}`)}
    ${card(st.avg_players_per_frame, `gem. spelers per frame (max ${st.max_players_in_frame})`)}
    ${card(st.id_fragmentation ?? "–", "ID-fragmentatie (1 = ideaal)")}
    ${card(st.avg_confidence, "gem. detectie-confidence")}
    ${card(r.calibration ? (r.calibration.source === "auto" ? "automatisch" : "handmatig") : "geen", r.calibration?.source === "auto" ? `veldschatting · cam.hoogte ${r.calibration.diag.camera_height_m} m · kanteling ${r.calibration.diag.tilt_deg}°` : "veldkalibratie")}
    ${card(st.unreliable_position_pct + "%", "posities onbetrouwbaar (niet getoond)")}
    ${card(p.elapsed_s + " s", `verwerkingsduur · ${p.fps} fps · ${p.device} · ${esc(p.model)}`)}
    ${card("n.v.t.", "baldetectie (Fase 3)")}${card("n.v.t.", "acties (Fase 3)")}</div>
    <h3>Spelers</h3><table><tr><th>ID</th><th>Team</th><th>Team-zekerheid</th><th>Shirt</th><th>Frames</th><th>Eerst gezien</th></tr>${r.tracks.map(t => `<tr><td>${t.id}</td><td>${t.team < 0 ? "?" : `<span class="sw" style="background:${r.team_colors[t.team]}"></span>${esc(tn[t.team])}`}</td><td>${Math.round(t.team_confidence * 100)}%</td><td>${t.shirt_hex ? `<span class="sw" style="background:${t.shirt_hex}"></span>${t.shirt_hex}` : "-"}</td><td>${t.frames}</td><td>${t.first_t.toFixed(1)} s</td></tr>`).join("")}</table>`;
}
function renderSpeeds() {
  const el = $("#speeds"); el.innerHTML = "";
  [0.25, 0.5, 1, 2].forEach(s => { const b = Object.assign(document.createElement("button"), { textContent: s + "×", className: s === state.speed ? "on" : "" }); b.onclick = () => { state.speed = s; vid.playbackRate = s; renderSpeeds(); }; el.appendChild(b); });
}
function sizeCanvases() {
  const r = vid.getBoundingClientRect(); ov.width = Math.max(2, r.width); ov.height = Math.max(2, r.height);
  ov.style.width = r.width + "px"; ov.style.height = r.height + "px"; ov.style.left = (vid.offsetLeft) + "px";
  const w = td.clientWidth || 800; td.width = w * devicePixelRatio; td.height = w * (CW + 2 * PAD) / (CL + 2 * PAD) * devicePixelRatio;
  td.style.height = (td.height / devicePixelRatio) + "px";
}
addEventListener("resize", sizeCanvases); vid.addEventListener("loadedmetadata", sizeCanvases);

// controls (de video is de master-klok; de animatie leest alleen vid.currentTime → altijd exact synchroon)
$("#c-play").onclick = () => vid.paused ? vid.play() : vid.pause();
vid.onplay = () => $("#c-play").textContent = "⏸"; vid.onpause = () => $("#c-play").textContent = "▶";
$("#c-back5").onclick = () => vid.currentTime = Math.max(0, vid.currentTime - 5);
$("#c-fwd5").onclick = () => vid.currentTime = Math.min(vid.duration, vid.currentTime + 5);
const fdt = () => 1 / (state.job?.video.fps || 30);
$("#c-fb").onclick = () => { vid.pause(); vid.currentTime = Math.max(0, vid.currentTime - fdt()); };
$("#c-ff").onclick = () => { vid.pause(); vid.currentTime = Math.min(vid.duration, vid.currentTime + fdt()); };
$("#c-seek").oninput = e => vid.currentTime = +e.target.value;
$("#c-time").onchange = e => vid.currentTime = +e.target.value;
document.addEventListener("keydown", e => { if (!$("#tab-result").classList.contains("active") || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return; if (e.code === "Space") { e.preventDefault(); $("#c-play").click(); } if (e.code === "ArrowLeft") $("#c-fb").click(); if (e.code === "ArrowRight") $("#c-ff").click(); });

function frameIndexAt(t) { // binair zoeken: laatste frame met f.t <= t
  const F = state.result.frames; let lo = 0, hi = F.length - 1, a = 0;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (F[m].t <= t) { a = m; lo = m + 1; } else hi = m - 1; } return a;
}
function playersAt(t) { // geïnterpoleerde posities; gaten > max_interp_gap_s worden niet opgevuld
  const R = state.result, F = R.frames, i = frameIndexAt(t), a = F[i], b = F[i + 1], gap = state.runSettings.max_interp_gap_s;
  const out = [];
  for (const p of a.players) {
    if (!p.court) continue;
    const q = b?._m.get(p.id); let x = p.court[0], y = p.court[1];
    if (q?.court && b.t - a.t <= Math.max(gap, 0.001) + 1e-6) { const k = (t - a.t) / (b.t - a.t); x += (q.court[0] - x) * k; y += (q.court[1] - y) * k; }
    else if (t - a.t > 1.5 * (F.length > 1 ? F[1].t - F[0].t : 0.1)) continue; // geen vervolgdetectie: even vasthouden, daarna verbergen
    out.push({ id: p.id, team: p.team, x, y });
  } return out;
}
const trailPts = new Map();
function drawTopdown() {
  const R = state.result, W = td.width, H = td.height, S = W / (CL + 2 * PAD);
  const X = x => (x + PAD) * S, Y = y => (y + PAD) * S;
  tdx.fillStyle = "#0f2a3a"; tdx.fillRect(0, 0, W, H);
  tdx.fillStyle = "#c9884a"; tdx.fillRect(X(0), Y(0), CL * S, CW * S);
  tdx.fillStyle = "#b97c43"; tdx.fillRect(X(6), Y(0), 6 * S, CW * S); // vrije zone tussen aanvalslijnen (subtiel)
  tdx.fillStyle = "#c9884a"; tdx.fillRect(X(0), Y(0), 6 * S, CW * S); tdx.fillRect(X(12), Y(0), 6 * S, CW * S);
  tdx.strokeStyle = "#fff"; tdx.lineWidth = Math.max(2, S * .05);
  tdx.strokeRect(X(0), Y(0), CL * S, CW * S);
  [6, 12].forEach(x => { tdx.beginPath(); tdx.moveTo(X(x), Y(0)); tdx.lineTo(X(x), Y(CW)); tdx.stroke(); });
  tdx.strokeStyle = "#e8eef4"; tdx.lineWidth = Math.max(3, S * .09); tdx.beginPath(); tdx.moveTo(X(9), Y(-.5)); tdx.lineTo(X(9), Y(CW + .5)); tdx.stroke(); // net
  const t = vid.currentTime; let shown = 0, hidden = 0;
  if (R.frames.length) {
    const pl = playersAt(t), seen = new Set();
    const all = R.frames[frameIndexAt(t)].players.length; hidden = all - pl.length;
    for (const p of pl) {
      seen.add(p.id); const col = R.team_colors[p.team] || "#bbb";
      let tr = trailPts.get(p.id); if (!tr) trailPts.set(p.id, tr = []);
      if (!tr.length || t < tr[tr.length - 1].t || Math.hypot(tr[tr.length - 1].x - p.x, tr[tr.length - 1].y - p.y) > .05) tr.push({ t, x: p.x, y: p.y });
      while (tr.length && (t - tr[0].t > 1.5 || tr[0].t > t)) tr.shift();
      if ($("#trails").checked && tr.length > 1) { tdx.strokeStyle = col + "99"; tdx.lineWidth = S * .12; tdx.beginPath(); tr.forEach((q, i) => i ? tdx.lineTo(X(q.x), Y(q.y)) : tdx.moveTo(X(q.x), Y(q.y))); tdx.stroke(); }
      tdx.fillStyle = col; tdx.strokeStyle = "#fff"; tdx.lineWidth = S * .06; tdx.beginPath(); tdx.arc(X(p.x), Y(p.y), S * .36, 0, 7); tdx.fill(); tdx.stroke();
      tdx.fillStyle = "#fff"; tdx.font = `bold ${S * .38}px sans-serif`; tdx.textAlign = "center"; tdx.textBaseline = "middle"; tdx.fillText(p.id, X(p.x), Y(p.y) + 1);
      shown++;
    }
    for (const id of [...trailPts.keys()]) if (!seen.has(id)) trailPts.delete(id);
  }
  tdx.fillStyle = "#9fb3c5"; tdx.font = `${S * .45}px sans-serif`; tdx.textAlign = "left"; tdx.textBaseline = "top";
  tdx.fillText(`${shown} spelers getoond` + (hidden > 0 ? ` · ${hidden} zonder betrouwbare veldpositie (niet getoond)` : ""), X(0), 6);
  if (!R.calibration) { tdx.fillStyle = "#ffe3a1"; tdx.textAlign = "center"; tdx.font = `bold ${S * .7}px sans-serif`; tdx.fillText("Geen kalibratie — kalibreer het veld in stap 2", W / 2, H / 2); }
}
function inv3(m) { const [a, b, c, d, e, f, g, h, i] = m.flat(); const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C;
  return [[A / det, -(b * i - c * h) / det, (b * f - c * e) / det], [B / det, (a * i - c * g) / det, -(a * f - c * d) / det], [C / det, -(a * h - b * g) / det, (a * e - b * d) / det]]; }
const proj = (M, x, y) => { const w = M[2][0] * x + M[2][1] * y + M[2][2]; return [(M[0][0] * x + M[0][1] * y + M[0][2]) / w, (M[1][0] * x + M[1][1] * y + M[1][2]) / w]; };
function drawOverlay() {
  ovx.clearRect(0, 0, ov.width, ov.height); if (!$("#dbg").checked && !$("#dbg-court").checked) return;
  const R = state.result, vw = vid.videoWidth, vh = vid.videoHeight; if (!vw) return;
  const k = Math.min(ov.width / vw, ov.height / vh), ox = (ov.width - vw * k) / 2, oy = (ov.height - vh * k) / 2;
  const P = (x, y) => [ox + x * k, oy + y * k];
  if ($("#dbg-court").checked && R.calibration) {
    const Hi = inv3(R.calibration.H); ovx.strokeStyle = "#ffee58"; ovx.lineWidth = 2;
    const cf = R.frames[frameIndexAt(vid.currentTime)], Gi = cf.cam ? inv3([cf.cam.slice(0, 3), cf.cam.slice(3, 6), cf.cam.slice(6, 9)]) : null;
    const line = pts => { ovx.beginPath(); pts.forEach(([x, y], i) => { let [u, v] = proj(Hi, x, y); if (Gi) [u, v] = proj(Gi, u, v); const [a, b] = P(u, v); i ? ovx.lineTo(a, b) : ovx.moveTo(a, b); }); ovx.stroke(); };
    line([[0, 0], [18, 0], [18, 9], [0, 9], [0, 0]]); line([[9, 0], [9, 9]]); line([[6, 0], [6, 9]]); line([[12, 0], [12, 9]]);
    ovx.fillStyle = "#ffee58"; if (!Gi) R.calibration.points_px.forEach(([x, y]) => { const [a, b] = P(x, y); ovx.beginPath(); ovx.arc(a, b, 4, 0, 7); ovx.fill(); });
  }
  if ($("#dbg").checked) {
    if (R.crop) { ovx.strokeStyle = "#f0b42988"; ovx.setLineDash([6, 6]); ovx.strokeRect(...P(R.crop[0], R.crop[1]), R.crop[2] * k, R.crop[3] * k); ovx.setLineDash([]); }
    const f = R.frames[frameIndexAt(vid.currentTime)]; if (!f || Math.abs(f.t - vid.currentTime) > 0.5) return;
    ovx.font = "bold 13px sans-serif";
    for (const p of f.players) {
      const col = R.team_colors[p.team] || "#bbb"; const [x1, y1] = P(p.bbox[0], p.bbox[1]); const [x2, y2] = P(p.bbox[2], p.bbox[3]);
      ovx.strokeStyle = p.reliable ? col : "#f0b429"; ovx.lineWidth = 2; ovx.setLineDash(p.reliable ? [] : [5, 4]); ovx.strokeRect(x1, y1, x2 - x1, y2 - y1); ovx.setLineDash([]);
      ovx.fillStyle = col; ovx.fillRect(x1, y1 - 16, 78, 16); ovx.fillStyle = "#fff"; ovx.fillText(`#${p.id} ${(p.conf * 100) | 0}%`, x1 + 3, y1 - 3);
      const [fx, fy] = P(p.foot[0], p.foot[1]); ovx.fillStyle = "#fff"; ovx.beginPath(); ovx.arc(fx, fy, 3, 0, 7); ovx.fill();
      if (p.court) { ovx.fillStyle = "#fff"; ovx.fillText(`${p.court[0].toFixed(1)},${p.court[1].toFixed(1)}m`, x1, y2 + 13); }
    }
  }
}
function loop() {
  if (state.result && $("#tab-result").classList.contains("active")) {
    drawTopdown(); drawOverlay();
    if (document.activeElement !== $("#c-seek")) $("#c-seek").value = vid.currentTime;
    if (document.activeElement !== $("#c-time")) $("#c-time").value = vid.currentTime.toFixed(2);
  }
  requestAnimationFrame(loop);
}
vid.addEventListener("seeked", () => trailPts.clear());
loop();

// ---------- start ----------
(async () => { try { await loadSchema(); await loadJobs(); } catch (e) { toast("Backend niet bereikbaar: " + e.message, true); } })();
