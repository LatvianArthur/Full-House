/* =====================================================================
   Full House — Mesa (versão online)
   Login, campanhas compartilhadas e sincronização com o Firebase.

   As ferramentas (fichas.html, ameacas.html, modulos.html, minigames.html)
   continuam salvando no localStorage, como antes. Esta página escuta essas
   gravações (evento "storage"), envia ao Firestore o que mudou e traz de volta
   o que outras pessoas mudaram. Por isso as ferramentas não precisaram mudar.
   ===================================================================== */
import * as CFG from "./firebase-config.js?v=20261207a";
const firebaseConfig = CFG.firebaseConfig;

const FB = "https://www.gstatic.com/firebasejs/10.12.2/";
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const VERSION = "20261207a";
const rawSeen = {}; // último valor de cada chave que esta página já processou
const lsGet = k => { try { return localStorage.getItem(k) } catch (e) { return null } };
const lsSet = (k, v) => { rawSeen[k] = v; try { localStorage.setItem(k, v) } catch (e) { toast("Este navegador bloqueou o armazenamento local.", true) } };
const lsDel = k => { rawSeen[k] = null; try { localStorage.removeItem(k) } catch (e) { } };
const parse = (s, d) => { try { const v = JSON.parse(s); return v ?? d } catch (e) { return d } };

const K = {
  fichas: "sistemaModular.fichas.v1",
  ameacas: "sistemaModular.ameacas.v1",
  modulos: "fullhouse.modulos.v1",
  mini: "fullhouse.minigames",
  view: "fullhouse.mesa.ultima",
  camp: "fullhouse.mesa.campanha"
};

/* ---------------- telas, toast ---------------- */
function screen(id) { document.querySelectorAll(".screen").forEach(s => s.classList.toggle("on", s.id === "s-" + id)) }
let toastT;
function toast(msg, bad) {
  const t = $("#toast"); t.textContent = msg; t.classList.toggle("bad", !!bad); t.classList.add("on");
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("on"), bad ? 6000 : 3000);
}

/* ---------------- uma aba por vez ----------------
   Todas as abas do mesmo site dividem o mesmo localStorage. Duas abas abertas
   misturariam os dados, então só uma pode estar ativa (Web Locks API). */
let dormant = false;
function holdLock(steal) {
  if (!navigator.locks) return Promise.resolve(true);
  return new Promise(res => {
    navigator.locks.request("fullhouse-mesa", steal ? { steal: true } : { ifAvailable: true }, lock => {
      if (!lock) { res(false); return; }
      res(true);
      return new Promise(() => { }); // segura enquanto a aba estiver aberta
    }).catch(() => goDormant());
  });
}
function goDormant() {
  if (dormant) return;
  try { flushAll(); } catch (e) { }
  dormant = true;
  try { unsubs.forEach(u => u()); unsubs = []; for (const k in channels) delete channels[k]; resetFrames(); } catch (e) { }
  $("#tabGuard").hidden = false;
}
$("#takeOver").onclick = async () => { await holdLock(true); location.reload(); };
if (!(await holdLock(false))) { $("#tabGuard").hidden = false; screen("loading"); $("#loadingMsg").textContent = "Aberto em outra aba."; throw new Error("outra aba ativa"); }

/* ---------------- configuração ---------------- */
const configured = firebaseConfig && firebaseConfig.apiKey && !/^COLE/i.test(firebaseConfig.apiKey);
if (!configured) { screen("setup"); throw new Error("firebase-config.js não preenchido"); }

const [{ initializeApp }, A, F] = await Promise.all([
  import(FB + "firebase-app.js"), import(FB + "firebase-auth.js"), import(FB + "firebase-firestore.js")
]);
const app = initializeApp(firebaseConfig);
const auth = A.getAuth(app);
auth.languageCode = "pt";
let db;
try { db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) }) }
catch (e) { db = F.getFirestore(app) }
const { doc, collection, query, where, onSnapshot, setDoc, updateDoc, deleteDoc, getDoc, getDocs, serverTimestamp, arrayUnion, arrayRemove, deleteField, writeBatch } = F;

/* ---------------- estado ---------------- */
let me = null;            // {uid, nome, email}
let camp = null;          // {id, ...dados}
let isGM = false;
let unsubs = [];          // listeners da campanha
let campsUnsub = null;    // listener da lista de campanhas
const channels = {};      // por chave do localStorage
let revealed = {};        // revelados/{id} -> dados
let party = [];           // fichas do grupo (só nomes) para a aba Campanha
let miniPending = null, miniT;
let images = {};          // imagens/{id} -> dataURL
let combat = null;        // combate/estado (público)
let initEntries = {};     // iniciativa/{fichaId} -> carta enviada pelo jogador
let lastPub = "", lastTurnKey = "";
const invite = (() => { const p = new URLSearchParams(location.search); const c = p.get("c"), k = p.get("k"); return c && k ? { c, k } : null })();

/* =====================================================================
   SINCRONIZAÇÃO
   Cada chave do localStorage vira um "canal" dividido em unidades
   (uma ficha, uma ameaça, um módulo). Só o que mudou é enviado.
   ===================================================================== */
let inflight = 0;
function syncState() {
  const pend = Object.values(channels).some(c => Object.keys(c.pending).length) || miniPending;
  const el = $("#sync");
  el.classList.toggle("offline", !navigator.onLine);
  el.classList.toggle("saving", navigator.onLine && (pend || inflight > 0));
  $("#syncTxt").textContent = !navigator.onLine ? "Offline — salvo no aparelho" : (pend || inflight > 0) ? "Salvando…" : "Salvo";
}
addEventListener("online", syncState); addEventListener("offline", syncState);
function track(p, what) {
  inflight++; syncState();
  return Promise.resolve(p).catch(err => {
    console.error(err);
    toast(err && err.code === "permission-denied" ? `Sem permissão para salvar ${what || "isso"}.` : `Não foi possível salvar ${what || ""}. Tente de novo.`, true);
  }).finally(() => { inflight--; syncState(); });
}

class Channel {
  constructor(key, o) {
    Object.assign(this, o); this.key = key;
    this.remote = {}; this.meta = {}; this.seen = {}; this.pending = {}; this.busy = {};
    this.ready = false; this.stale = false; this.timer = null;
    channels[key] = this;
  }
  split(s) { try { return s ? this.splitRaw(JSON.parse(s)) : {} } catch (e) { return {} } }
  write() { const prev = lsGet(this.key); const v = this.join(this.remote, prev); if (v != null && v !== prev) lsSet(this.key, v); }
  markSeen() { this.seen = this.split(lsGet(this.key)); this.stale = false; refreshStale(); }
  frameLoaded() { const f = frameOf(this.view); return f && f.dataset.loaded === "1"; }

  // a ferramenta gravou no localStorage
  onLocal(val) {
    if (!this.ready) return;
    const units = this.split(val);
    if (this.onLocalExtra) this.onLocalExtra(val);
    if (!this.canWrite()) { this.seen = units; return; }
    for (const id in units) if (units[id] !== this.seen[id]) { this.remote[id] = units[id]; this.queue(id, units[id]); }
    for (const id in this.seen) if (!(id in units)) { delete this.remote[id]; this.queue(id, null); }
    this.seen = units;
    // a ferramenta pode estar com uma cópia velha de algo que outra pessoa mudou: corrige o armazenamento
    const ids = new Set([...Object.keys(this.remote), ...Object.keys(units)]);
    for (const id of ids) if (this.remote[id] !== units[id]) { this.write(); break; }
  }
  queue(id, json) {
    this.pending[id] = json; syncState();
    clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 700);
  }
  flush() {
    clearTimeout(this.timer);
    const p = this.pending; this.pending = {};
    const jobs = Object.entries(p).map(([id, json]) => {
      this.busy[id] = (this.busy[id] || 0) + 1;
      const job = json === null ? this.del(id) : this.push(id, json);
      return track(job, this.label(id, json)).finally(() => { this.busy[id]--; });
    });
    syncState();
    return Promise.all(jobs);
  }
  // mudanças vindas do Firestore: [{id, json|null, meta}]
  applyRemote(changes) {
    let changed = false;
    for (const c of changes) {
      if (c.id in this.pending || this.busy[c.id] > 0) continue;
      if (c.meta) this.meta[c.id] = c.meta;
      if (c.json == null) { if (c.id in this.remote) { delete this.remote[c.id]; changed = true; } }
      else if (this.remote[c.id] !== c.json) { this.remote[c.id] = c.json; changed = true; }
    }
    if (!changed || !this.ready) return changed;
    this.write();
    if (!this.frameLoaded()) { this.markSeen(); return true; }
    const ids = new Set([...Object.keys(this.remote), ...Object.keys(this.seen)]);
    this.stale = [...ids].some(id => this.remote[id] !== this.seen[id]);
    refreshStale();
    return true;
  }
}

/* ---- espera o primeiro retrato do servidor (não só do cache do aparelho) ---- */
function listen(ref, onData) {
  return new Promise(resolve => {
    let done = false, lastCache = null;
    const finish = () => { if (!done) { done = true; resolve(); } };
    const un = onSnapshot(ref, { includeMetadataChanges: true }, snap => {
      onData(snap);
      if (!snap.metadata.fromCache) finish(); else lastCache = snap;
    }, err => { console.error(err); toast("Erro ao ler dados da campanha: " + (err.code || err.message), true); finish(); });
    unsubs.push(un);
    // sem internet: segue com o que está no aparelho, se houver algo
    setTimeout(() => { if (!done && lastCache && (lastCache.size ?? (lastCache.exists && lastCache.exists() ? 1 : 0)) > 0) finish(); }, 8000);
    setTimeout(finish, 20000);
  });
}
const docChanges = (snap, toChange) => snap.docChanges().filter(ch => !ch.doc.metadata.hasPendingWrites)
  .map(ch => ch.type === "removed" ? { id: ch.doc.id, json: null } : toChange(ch.doc));

/* ---------------- canais da campanha ---------------- */
function makeChannels() {
  const cid = camp.id, C = (...p) => doc(db, "campanhas", cid, ...p);

  // FICHAS — uma ficha por documento
  const fichas = new Channel(K.fichas, {
    view: "fichas", who: "Fichas atualizadas por outra pessoa.",
    canWrite: () => true,
    splitRaw: o => { const u = {}; (o.chars || []).forEach(c => { if (c && c.id) u[c.id] = JSON.stringify(c) }); return u; },
    join(remote, prev) {
      const p = parse(prev, null) || { chars: [], current: lsGet("fullhouse.atual." + cid) };
      const order = (p.chars || []).map(c => c.id);
      const ids = Object.keys(remote);
      const sorted = order.filter(id => id in remote).concat(ids.filter(id => !order.includes(id)).sort((a, b) => (this.meta[a]?.t || 0) - (this.meta[b]?.t || 0)));
      const chars = sorted.map(id => parse(remote[id], null)).filter(Boolean);
      const current = chars.some(c => c.id === p.current) ? p.current : (chars[0]?.id || null);
      return JSON.stringify({ chars, current });
    },
    onLocalExtra(val) { const o = parse(val, null); if (o && o.current) lsSet("fullhouse.atual." + cid, o.current); },
    label: (id, json) => { const c = parse(json, {}); return "a ficha " + (c.nome ? "“" + c.nome + "”" : ""); },
    push(id, json) {
      const c = parse(json, {}), m = this.meta[id] || (this.meta[id] = { dono: me.uid, donoNome: me.nome, t: Date.now() });
      return setDoc(C("fichas", id), { dono: m.dono, donoNome: m.donoNome, nome: c.nome || "", json, atualizada: serverTimestamp() });
    },
    del: id => deleteDoc(C("fichas", id))
  });
  const fq = isGM ? collection(db, "campanhas", cid, "fichas") : query(collection(db, "campanhas", cid, "fichas"), where("dono", "==", me.uid));
  const pF = listen(fq, snap => { fichas.applyRemote(docChanges(snap, d => {
    const x = d.data(); return { id: d.id, json: x.json, meta: { dono: x.dono, donoNome: x.donoNome, t: x.atualizada?.toMillis?.() || 0 } };
  })); try { const f = frameOf("ameacas"); f && f.contentWindow && f.contentWindow.fhRender && f.contentWindow.fhRender(); } catch (e) { } });

  // MÓDULOS — um mapa no documento dados/modulos
  const modulos = new Channel(K.modulos, {
    view: "modulos", who: "O mestre mudou os módulos.",
    canWrite: () => isGM,
    splitRaw: a => { const u = {}; (Array.isArray(a) ? a : []).forEach(m => { if (m && m.id) u[m.id] = JSON.stringify(m) }); return u; },
    join(remote, prev) {
      const order = (parse(prev, []) || []).map(m => m && m.id).concat(this.order || []);
      const ids = Object.keys(remote), seen = new Set(), out = [];
      for (const id of order.concat(ids)) if (id in remote && !seen.has(id)) { seen.add(id); const m = parse(remote[id], null); if (m) out.push(m); }
      return JSON.stringify(out);
    },
    label: (id, json) => "o módulo " + (parse(json, {}).nome || ""),
    push: (id, json) => setDoc(C("dados", "modulos"), { m: { [id]: json }, ordem: arrayUnion(id) }, { merge: true }),
    del: id => updateDoc(C("dados", "modulos"), { ["m." + id]: deleteField(), ordem: arrayRemove(id) })
  });
  const pM = listen(C("dados", "modulos"), snap => {
    const m = snap.exists() ? (snap.data().m || {}) : {};
    if (snap.metadata.hasPendingWrites) return;
    modulos.order = snap.exists() ? (snap.data().ordem || []) : [];
    const ch = Object.keys(m).map(id => ({ id, json: m[id] }));
    Object.keys(modulos.remote).forEach(id => { if (!(id in m)) ch.push({ id, json: null }) });
    if (modulos.applyRemote(ch) && modulos.ready) markFrameStale("fichas", "O mestre mudou os módulos.");
  });

  const waits = [pF, pM];

  if (isGM) {
    // AMEAÇAS — cada ameaça em bestiario/{id}; encontros e combate em dados/ameacas
    const ameacas = new Channel(K.ameacas, {
      view: "ameacas", who: "Ameaças atualizadas em outro aparelho.",
      canWrite: () => true,
      splitRaw(o) {
        const u = {}; this.order = [];
        (o.threats || []).forEach(t => { if (t && t.id) { u["t:" + t.id] = JSON.stringify(t); this.order.push("t:" + t.id); } });
        const rest = Object.assign({}, o); delete rest.threats; u._rest = JSON.stringify(rest);
        return u;
      },
      join(remote, prev) {
        const ids = Object.keys(remote).filter(id => id.startsWith("t:"));
        if (!ids.length && !remote._rest) return null; // campanha nova: a ferramenta cria as ameaças prontas
        const order = ((parse(prev, {}) || {}).threats || []).map(t => "t:" + t.id);
        const sorted = order.filter(id => id in remote).concat(ids.filter(id => !order.includes(id)).sort((a, b) => (this.meta[a]?.o ?? 0) - (this.meta[b]?.o ?? 0)));
        const rest = parse(remote._rest, {}) || {};
        return JSON.stringify(Object.assign(rest, { threats: sorted.map(id => parse(remote[id], null)).filter(Boolean) }));
      },
      label: (id, json) => id === "_rest" ? "os encontros" : "a ameaça " + (parse(json, {}).nome || ""),
      push(id, json) {
        if (id === "_rest") return setDoc(C("dados", "ameacas"), { json });
        const t = parse(json, {}), tid = id.slice(2);
        const o = this.meta[id]?.o ?? (this.meta[id] = { o: Math.max(0, (this.order || []).indexOf(id)) }).o;
        const jobs = [setDoc(C("bestiario", tid), { json, nome: t.nome || "", nivel: t.nivel || "", modulo: t.modulo || "", ordem: o })];
        if (revealed[tid]) jobs.push(setDoc(C("revelados", tid), publicCopy(t, revealed[tid]), { merge: true }));
        return Promise.all(jobs);
      },
      del(id) {
        if (id === "_rest") return deleteDoc(C("dados", "ameacas"));
        const tid = id.slice(2);
        return Promise.all([deleteDoc(C("bestiario", tid)), revealed[tid] ? deleteDoc(C("revelados", tid)) : null]);
      }
    });
    waits.push(listen(collection(db, "campanhas", cid, "bestiario"), snap => {
      ameacas.applyRemote(docChanges(snap, d => ({ id: "t:" + d.id, json: d.data().json, meta: { o: d.data().ordem ?? 0 } })));
      if (curView() === "bestiario") renderBestiario();
    }));
    waits.push(listen(C("dados", "ameacas"), snap => {
      if (snap.metadata.hasPendingWrites) return;
      ameacas.applyRemote([{ id: "_rest", json: snap.exists() ? snap.data().json : null }]);
    }));
  }

  // Bestiário revelado (mestre vê todos, jogadores só os revelados)
  const rq = isGM ? collection(db, "campanhas", cid, "revelados") : query(collection(db, "campanhas", cid, "revelados"), where("revelada", "==", true));
  unsubs.push(onSnapshot(rq, snap => {
    snap.docChanges().forEach(ch => { if (ch.type === "removed") delete revealed[ch.doc.id]; else revealed[ch.doc.id] = ch.doc.data(); });
    if (curView() === "bestiario") renderBestiario();
  }, err => console.error(err)));

  // Fichas do grupo (aba Campanha)
  unsubs.push(onSnapshot(collection(db, "campanhas", cid, "fichas"), snap => {
    party = snap.docs.map(d => ({ id: d.id, nome: d.data().nome, dono: d.data().dono, donoNome: d.data().donoNome, retrato: (parse(d.data().json, {}) || {}).retrato || null }));
    if (curView() === "mesa") renderMesa();
    if (curView() === "inicio") renderHome();
  }, err => console.error(err)));

  // Tabletop: transmissão de tela do mestre
  unsubs.push(onSnapshot(C("tela", "estado"), snap => { tt.estado = snap.exists() ? snap.data() : null; tabletopChanged(); }, err => console.error(err)));

  // Combate: estado público e cartas dos jogadores
  unsubs.push(onSnapshot(C("combate", "estado"), snap => {
    if (isGM) return;
    combat = snap.exists() ? snap.data() : null;
    combatChanged();
  }, err => console.error(err)));
  unsubs.push(onSnapshot(collection(db, "campanhas", cid, "iniciativa"), snap => {
    snap.docChanges().forEach(ch => { if (ch.type === "removed") delete initEntries[ch.doc.id]; else initEntries[ch.doc.id] = ch.doc.data(); });
    if (isGM) { mergeInitiative(); publishCombat(); }
    else combatChanged();
  }, err => console.error(err)));

  // Imagens da campanha (retratos, itens, banner)
  waits.push(listen(collection(db, "campanhas", cid, "imagens"), snap => {
    snap.docChanges().forEach(ch => { if (ch.type === "removed") delete images[ch.doc.id]; else images[ch.doc.id] = ch.doc.data().data; });
    notifyImages();
  }));

  return Promise.all(waits);
}

function flushAll() { return Promise.all([...Object.values(channels).map(c => c.flush()), flushMini()]); }
addEventListener("pagehide", () => { flushAll(); if (tt.stream) stopTabletop(true); });
document.addEventListener("visibilitychange", () => { if (document.hidden) flushAll(); });

// gravações das ferramentas (iframes) chegam aqui: pela ponte (fh-bridge.js)
// e, como reserva, pelo evento "storage". Repetições não geram envio duplicado.
function onToolWrite(key, val) {
  if (dormant || !key) return;
  rawSeen[key] = val;
  const ch = channels[key]; if (ch) ch.onLocal(val);
  if (key === K.ameacas && isGM) { mergeInitiative(); publishCombat(); }
  if (key === K.mini && val !== lastMini) { lastMini = val; queueMini(val); }
}
let lastMini = null;
addEventListener("storage", e => { if (e.storageArea === localStorage) onToolWrite(e.key, e.newValue); });
// Rede de segurança: se algum navegador não avisar uma gravação, ela é percebida aqui.
setInterval(() => {
  if (dormant || !camp) return;
  for (const k of [K.fichas, K.ameacas, K.modulos, K.mini]) {
    const v = lsGet(k);
    if (v !== (rawSeen[k] ?? null) && (k in channels || k === K.mini)) onToolWrite(k, v);
  }
}, 1500);

/* ---- mini-games: estado pessoal em users/{uid} ---- */
function queueMini(v) { if (!me) return; miniPending = v; syncState(); clearTimeout(miniT); miniT = setTimeout(flushMini, 1200); }
function flushMini() {
  clearTimeout(miniT); if (miniPending == null || !me) return Promise.resolve();
  const v = miniPending; miniPending = null;
  return track(setDoc(doc(db, "users", me.uid), { minigames: v }, { merge: true }), "os mini-games");
}

/* =====================================================================
   NAVEGAÇÃO E IFRAMES
   ===================================================================== */
const VIEWS = ["inicio", "fichas", "ameacas", "bestiario", "combate", "tabletop", "minigames", "modulos", "regras", "mesa"];
const GM_ONLY = ["ameacas", "modulos"];
const frameOf = v => document.querySelector("#v-" + v + " iframe");
const curView = () => document.querySelector(".view.on")?.id.slice(2);
const staleFrames = {};

function resetFrames() {
  document.querySelectorAll(".view iframe").forEach(f => { f.removeAttribute("src"); f.dataset.loaded = "0"; });
  for (const k in staleFrames) delete staleFrames[k];
}
document.querySelectorAll(".view iframe").forEach(f => f.addEventListener("load", () => {
  if (!f.getAttribute("src")) return;
  f.dataset.loaded = "1";
  const v = f.closest(".view").id.slice(2);
  delete staleFrames[v];
  Object.values(channels).forEach(c => { if (c.view === v) c.markSeen(); });
  refreshStale();
}));
function loadFrame(f) { f.dataset.loaded = "0"; f.src = f.dataset.src; }

function markFrameStale(v, msg) {
  const f = frameOf(v); if (!f || f.dataset.loaded !== "1") return;
  staleFrames[v] = msg; refreshStale();
}
function refreshStale() {
  // ferramentas escondidas e desatualizadas: recarregam sozinhas quando abertas
  const v = curView();
  for (const c of Object.values(channels)) if (c.stale) staleFrames[c.view] = c.who;
  for (const k of Object.keys(staleFrames)) {
    if (k !== v) { const f = frameOf(k); if (f) { f.removeAttribute("src"); f.dataset.loaded = "0"; } delete staleFrames[k]; Object.values(channels).forEach(c => { if (c.view === k) c.stale = false; }); }
  }
  const msg = staleFrames[v];
  $("#stale").hidden = !msg; if (msg) $("#staleTxt").textContent = msg;
}
$("#staleBtn").onclick = async () => {
  const v = curView(), f = frameOf(v); if (!f) return;
  await new Promise(r => setTimeout(r, 400)); // deixa a ferramenta terminar de salvar
  await flushAll();
  Object.values(channels).forEach(c => { if (c.view === v) { c.write(); c.stale = false; } });
  delete staleFrames[v]; $("#stale").hidden = true;
  loadFrame(f);
};

function show() {
  if (!camp) return;
  let v = (location.hash || "").slice(1);
  if (!VIEWS.includes(v)) v = lsGet(K.view) || "inicio";
  if (!VIEWS.includes(v) || (!isGM && GM_ONLY.includes(v))) v = "inicio";
  for (const id of VIEWS) {
    const el = $("#v-" + id), on = id === v;
    el.classList.toggle("on", on);
    const f = el.querySelector("iframe");
    if (on && f && !f.getAttribute("src")) loadFrame(f);
  }
  document.querySelectorAll(".nav-a[data-v]").forEach(a => a.classList.toggle("on", a.dataset.v === v));
  lsSet(K.view, v);
  if (v === "inicio") renderHome();
  if (v === "bestiario") renderBestiario();
  if (v === "combate") renderCombate();
  if (v === "tabletop") { tt.miniClosed = false; renderTabletop(); }
  placeVideo();
  if (v === "mesa") renderMesa();
  refreshStale();
}
addEventListener("hashchange", show);

/* =====================================================================
   LOGIN
   ===================================================================== */
let signup = false, signupDone = null;
function setMode(s) {
  signup = s;
  $("#loginTitle").textContent = s ? "Criar conta" : "Entrar na mesa";
  $("#loginBtn").textContent = s ? "Criar conta" : "Entrar";
  $("#nameFld").hidden = !s; $("#lfName").required = s;
  $("#lfPass").autocomplete = s ? "new-password" : "current-password";
  $("#toggleMode").textContent = s ? "Já tenho conta" : "Ainda não tenho conta";
  $("#loginErr").textContent = "";
}
const AUTH_ERR = {
  "auth/invalid-credential": "E-mail ou senha incorretos.", "auth/wrong-password": "E-mail ou senha incorretos.",
  "auth/user-not-found": "Não existe conta com esse e-mail.", "auth/email-already-in-use": "Já existe uma conta com esse e-mail. Use “Já tenho conta”.",
  "auth/weak-password": "A senha precisa de pelo menos 6 caracteres.", "auth/invalid-email": "E-mail inválido.",
  "auth/too-many-requests": "Muitas tentativas. Espere um pouco e tente de novo.", "auth/popup-closed-by-user": "Janela do Google fechada antes de terminar.",
  "auth/unauthorized-domain": "Este endereço ainda não foi autorizado no Firebase (Authentication → Configurações → Domínios autorizados).",
  "auth/operation-not-allowed": "Esse tipo de login não está ativado no Firebase (Authentication → Método de login).",
  "auth/network-request-failed": "Sem conexão com a internet."
};
const authMsg = e => AUTH_ERR[e && e.code] || ("Erro: " + (e && (e.code || e.message)));
$("#toggleMode").onclick = () => setMode(!signup);
$("#loginForm").onsubmit = async ev => {
  ev.preventDefault();
  const email = $("#lfEmail").value.trim(), pass = $("#lfPass").value, btn = $("#loginBtn");
  btn.disabled = true; $("#loginErr").textContent = "";
  try {
    if (signup) {
      let done; signupDone = new Promise(r => done = r);
      try {
        const cred = await A.createUserWithEmailAndPassword(auth, email, pass);
        await A.updateProfile(cred.user, { displayName: $("#lfName").value.trim() });
      } finally { done(); }
    } else await A.signInWithEmailAndPassword(auth, email, pass);
  } catch (e) { $("#loginErr").textContent = authMsg(e); }
  btn.disabled = false;
};
$("#googleBtn").onclick = async () => {
  $("#loginErr").textContent = "";
  try { await A.signInWithPopup(auth, new A.GoogleAuthProvider()); }
  catch (e) { $("#loginErr").textContent = authMsg(e); }
};
$("#forgotBtn").onclick = async () => {
  const email = $("#lfEmail").value.trim();
  if (!email) { $("#loginErr").textContent = "Digite seu e-mail acima e toque de novo em “Esqueci a senha”."; return; }
  try { await A.sendPasswordResetEmail(auth, email); toast("Enviamos um link para redefinir a senha. Veja seu e-mail (e o spam)."); }
  catch (e) { $("#loginErr").textContent = authMsg(e); }
};

async function logout() {
  await leaveCamp();
  if (campsUnsub) { campsUnsub(); campsUnsub = null; }
  [K.fichas, K.ameacas, K.modulos, K.mini, K.camp].forEach(lsDel);
  me = null; await A.signOut(auth);
}
$("#logoutBtn1").onclick = logout;

let loggedFor = null;
async function afterLogin(u) {
  if (loggedFor === u.uid && me) return;
  loggedFor = u.uid;
  me = { uid: u.uid, email: u.email || "", nome: (u.displayName || (u.email || "Jogador").split("@")[0]).trim() };
  // perfil + mini-games pessoais
  try {
    const ref = doc(db, "users", me.uid), s = await getDoc(ref);
    if (s.exists() && s.data().minigames) lsSet(K.mini, s.data().minigames); else lsDel(K.mini);
    await setDoc(ref, { nome: me.nome, email: me.email }, { merge: true });
  } catch (e) { console.error(e); }
}

A.onAuthStateChanged(auth, async u => {
  if (!u) { me = null; loggedFor = null; camp = null; const inv = !!(invite && invite.c); setMode(inv); $("#inviteHint").hidden = !inv; screen("login"); return; }
  $("#loadingMsg").textContent = "Abrindo a mesa…"; screen("loading");
  if (signupDone) { await signupDone; signupDone = null; }
  await afterLogin(auth.currentUser || u);
  if (invite && invite.c) {
    const ok = await joinCamp(invite.c, invite.k);
    history.replaceState(null, "", location.pathname + location.hash);
    invite.c = null;
    if (ok) return;
  }
  const last = lsGet(K.camp);
  if (last && await enterCamp(last, true)) return;
  openPicker();
});

/* =====================================================================
   CAMPANHAS
   ===================================================================== */
const token = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), b => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");
const inviteLink = c => location.origin + location.pathname + "?c=" + encodeURIComponent(c.id) + "&k=" + encodeURIComponent(c.convite || "");

function openPicker() {
  screen("picker");
  $("#whoami").textContent = "Conectado como " + me.nome + (me.email ? " (" + me.email + ")" : "");
  if (campsUnsub) return;
  $("#campList").innerHTML = '<p class="muted small">Carregando…</p>';
  campsUnsub = onSnapshot(query(collection(db, "campanhas"), where("membros", "array-contains", me.uid)), snap => {
    const L = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.nome || "").localeCompare(b.nome || ""));
    $("#campList").innerHTML = L.length ? L.map(c => `<button class="camp" data-c="${esc(c.id)}" type="button"><span><b>${esc(c.nome)}</b><br><small class="muted">${(c.membros || []).length} na mesa</small></span><span class="tag ${c.mestre === me.uid ? "gm" : ""}">${c.mestre === me.uid ? "Mestre" : "Jogador"}</span></button>`).join("")
      : '<p class="muted">Você ainda não está em nenhuma campanha. Crie uma ou entre com o convite do mestre.</p>';
    document.querySelectorAll(".camp").forEach(b => b.onclick = () => enterCamp(b.dataset.c));
    L.filter(c => c.banner).forEach(c => pickerBanner(c));
  }, err => { console.error(err); $("#campList").innerHTML = '<p class="err">Não foi possível ler as campanhas. Confira se as regras do Firestore foram publicadas.</p>'; });
}

const bannerCache = {};
async function pickerBanner(c) {
  const key = c.id + "/" + c.banner;
  if (!(key in bannerCache)) {
    bannerCache[key] = null;
    try { const s = await getDoc(doc(db, "campanhas", c.id, "imagens", c.banner)); bannerCache[key] = s.exists() ? s.data().data : null; } catch (e) { }
  }
  const el = document.querySelector(`.camp[data-c="${CSS.escape(c.id)}"]`), u = bannerCache[key];
  if (el && u) { el.classList.add("bn"); el.style.backgroundImage = `url('${u}')`; }
}
$("#createForm").onsubmit = async ev => {
  ev.preventDefault();
  const nome = $("#cfName").value.trim(); if (!nome) return;
  const ref = doc(collection(db, "campanhas"));
  try {
    await setDoc(ref, { nome, mestre: me.uid, membros: [me.uid], nomes: { [me.uid]: me.nome }, convite: token(), criada: serverTimestamp() });
    $("#cfName").value = "";
    await enterCamp(ref.id);
  } catch (e) { console.error(e); toast("Não foi possível criar a campanha: " + (e.code || e.message), true); }
};

$("#joinForm").onsubmit = async ev => {
  ev.preventDefault();
  const raw = $("#jfCode").value.trim(); let c, k;
  try { const u = new URL(raw); c = u.searchParams.get("c"); k = u.searchParams.get("k"); } catch (e) { [c, k] = raw.split("."); }
  if (!c || !k) { $("#joinErr").textContent = "Convite incompleto. Peça o link de novo ao mestre."; return; }
  $("#joinErr").textContent = "";
  if (await joinCamp(c, k)) $("#jfCode").value = "";
};

async function joinCamp(c, k) {
  try {
    // se já é membro, a leitura funciona e não precisa entrar de novo
    try { const s = await getDoc(doc(db, "campanhas", c)); if (s.exists() && (s.data().membros || []).includes(me.uid)) return enterCamp(c); } catch (e) { }
    await updateDoc(doc(db, "campanhas", c), { membros: arrayUnion(me.uid), ["nomes." + me.uid]: me.nome, ultimoConvite: k });
    toast("Você entrou na campanha!");
    return enterCamp(c);
  } catch (e) {
    console.error(e);
    const msg = "Convite inválido ou desativado. Peça um link novo ao mestre.";
    if ($("#s-picker").classList.contains("on")) $("#joinErr").textContent = msg; else toast(msg, true);
    return false;
  }
}

async function leaveCamp() {
  if (!camp) return;
  await flushAll();
  unsubs.forEach(u => { try { u() } catch (e) { } }); unsubs = [];
  for (const k in channels) delete channels[k];
  resetFrames();
  [K.fichas, K.ameacas, K.modulos].forEach(lsDel);
  stopTabletop(true);
  revealed = {}; party = []; images = {}; combat = null; initEntries = {}; lastPub = ""; lastTurnKey = ""; camp = null; isGM = false; $("#navComb").classList.remove("live");
  document.body.classList.remove("is-gm");
}

let campDocUnsub = null;
async function enterCamp(cid, quiet) {
  await leaveCamp();
  $("#loadingMsg").textContent = "Sincronizando a campanha…"; screen("loading");
  try {
    const s = await getDoc(doc(db, "campanhas", cid));
    if (!s.exists() || !(s.data().membros || []).includes(me.uid)) throw new Error("not-member");
    camp = { id: cid, ...s.data() };
  } catch (e) {
    lsDel(K.camp);
    if (!quiet) toast("Não foi possível abrir essa campanha.", true);
    openPicker(); return false;
  }
  isGM = camp.mestre === me.uid;
  document.body.classList.toggle("is-gm", isGM);
  lsSet(K.camp, cid);
  $("#campName").textContent = camp.nome;

  // dados da própria campanha (nome, membros, convite) ao vivo
  unsubs.push(onSnapshot(doc(db, "campanhas", cid), snap => {
    if (!snap.exists() || !(snap.data().membros || []).includes(me.uid)) {
      toast("Você não faz mais parte desta campanha.", true); lsDel(K.camp); leaveCamp().then(openPicker); return;
    }
    camp = { id: cid, ...snap.data() }; $("#campName").textContent = camp.nome;
    if (curView() === "mesa") renderMesa();
  }, err => {
    if (err.code === "permission-denied" && camp) { toast("Você não faz mais parte desta campanha.", true); lsDel(K.camp); leaveCamp().then(openPicker); }
  }));

  [K.fichas, K.ameacas, K.modulos].forEach(lsDel);
  await makeChannels();
  if (!camp) return false;
  for (const c of Object.values(channels)) { c.ready = true; c.write(); c.markSeen(); }
  if (isGM) { mergeInitiative(); publishCombat(); }
  resetFrames();
  screen("app"); syncState(); show();
  return true;
}
$("#campBtn").onclick = async () => { await leaveCamp(); lsDel(K.camp); openPicker(); };

/* =====================================================================
   COMBATE COM OS JOGADORES
   O mestre conduz o combate na ferramenta de Ameaças. O site publica um resumo
   (ordem de Iniciativa, rodada, vez) em combate/estado, e cada jogador envia a
   própria carta em iniciativa/{fichaId}. As cartas entram no combate do mestre.
   ===================================================================== */
const CV = ["A", "K", "Q", "J", "10", "9", "8", "7", "6", "5", "4", "3", "2"], CS = ["♠", "♥", "♦", "♣"];
const cardOf = (v, s) => ({ v, s, rank: CV.indexOf(v) * 4 + CS.indexOf(s) });
const cardFace = (cd, big) => cd ? `<span class="cardf ${"♥♦".includes(cd.s) ? "red" : ""} ${big ? "big" : ""}">${esc(cd.v)}${esc(cd.s)}</span>` : "";

function gmCombat() { const st = parse(lsGet(K.ameacas), null); return st && st.combat ? { st, c: st.combat } : null; }

function mergeInitiative() {
  const ch = channels[K.ameacas]; if (!isGM || !ch || !ch.ready) return;
  const g = gmCombat(); if (!g) return;
  const { st, c } = g; let changed = false;
  if (!c.id) { c.id = token(); changed = true; } // combate iniciado antes desta versão
  c.pjs = c.pjs || []; c.log = c.log || [];
  const fm = channels[K.fichas] ? channels[K.fichas].meta : {};
  for (const e of Object.values(initEntries)) {
    if (e.combate !== c.id || !e.fichaId) continue;
    if (fm[e.fichaId] && fm[e.fichaId].dono !== e.dono) continue;
    let pi = c.pjs.findIndex(p => p.ficha === e.fichaId);
    if (pi < 0) { c.pjs.push({ nome: e.nome || "Jogador", ficha: e.fichaId, dono: e.dono, donoNome: e.donoNome || "" }); pi = c.pjs.length - 1; c.log.unshift(`${e.nome} entrou no combate`); changed = true; }
    else if (e.nome && c.pjs[pi].nome !== e.nome) { c.pjs[pi].nome = e.nome; changed = true; }
    if (e.round === c.round && e.card && !c.init.some(it => it.ref === "p:" + pi)) {
      const cur = c.init[c.turn];
      c.init.push({ label: c.pjs[pi].nome, card: e.card, ref: "p:" + pi, npc: false });
      c.init.sort((a, b) => a.card.rank - b.card.rank);
      if (cur) c.turn = c.init.indexOf(cur);
      c.log.unshift(`${c.pjs[pi].nome} comprou ${e.card.v}${e.card.s}`);
      changed = true;
    }
  }
  if (!changed) return;
  c.log = c.log.slice(0, 80);
  const v = JSON.stringify(st); lsSet(K.ameacas, v); ch.onLocal(v);
  try { const f = frameOf("ameacas"); if (f && f.dataset.loaded === "1" && f.contentWindow.fhReload) { f.contentWindow.fhReload(); ch.markSeen(); } } catch (e) { }
}

function publishCombat() {
  if (!isGM || !camp) return;
  const g = gmCombat(), c = g && g.c;
  const pub = c ? {
    ativo: true, id: c.id || "", enc: c.enc || "", round: c.round || 0, turn: c.turn ?? -1,
    init: (c.init || []).map(it => { const pj = it.ref && it.ref.startsWith("p:") ? (c.pjs || [])[+it.ref.slice(2)] : null; return { label: it.label, card: it.card, npc: !!it.npc, ficha: pj && pj.ficha || null }; }),
    esperando: (c.pjs || []).map((p, i) => [p, i]).filter(([p, i]) => p.ficha && !(c.init || []).some(it => it.ref === "p:" + i)).map(([p]) => ({ nome: p.nome, ficha: p.ficha }))
  } : { ativo: false, id: "" };
  combat = pub; combatChanged();
  const key = JSON.stringify(pub); if (key === lastPub) return; lastPub = key;
  track(setDoc(doc(db, "campanhas", camp.id, "combate", "estado"), Object.assign({}, pub, { at: serverTimestamp() })), "o combate");
  // cartas de combates que já acabaram
  Object.entries(initEntries).forEach(([id, e]) => { if (e.combate !== pub.id) { delete initEntries[id]; deleteDoc(doc(db, "campanhas", camp.id, "iniciativa", id)).catch(() => { }); } });
}

function combatChanged() {
  $("#navComb").classList.toggle("live", !!(combat && combat.ativo));
  if (combat && combat.ativo && !isGM) {
    const it = (combat.init || [])[combat.turn], mine = it && it.ficha && myFichas().some(f => f.id === it.ficha);
    const key = combat.id + ":" + combat.round + ":" + combat.turn;
    if (mine && key !== lastTurnKey) toast(`Sua vez: ${it.label}!`);
    lastTurnKey = key;
  }
  if (curView() === "combate") renderCombate();
}
function myFichas() {
  const ch = channels[K.fichas]; if (!ch) return [];
  return Object.entries(ch.remote).filter(([id]) => !ch.meta[id] || ch.meta[id].dono === me.uid).map(([id, j]) => Object.assign({ id }, parse(j, {}) || {}));
}
function fichaImg(fid) { const f = party.find(x => x.id === fid); return f && f.retrato && images[f.retrato] || null; }

async function sendCard(fid, card) {
  const f = myFichas().find(x => x.id === fid); if (!f || !combat || !combat.ativo) return;
  const data = { fichaId: fid, dono: me.uid, donoNome: me.nome, nome: f.nome || "Sem nome", combate: combat.id, round: combat.round, card, at: serverTimestamp() };
  initEntries[fid] = data; renderCombate();
  await track(setDoc(doc(db, "campanhas", camp.id, "iniciativa", fid), data), "a carta");
  toast(`${f.nome || "Ficha"}: ${card.v}${card.s}`);
}
function drawCard() {
  const used = new Set((combat.init || []).map(it => it.card && it.card.v + it.card.s));
  Object.values(initEntries).forEach(e => { if (e.combate === combat.id && e.round === combat.round && e.card) used.add(e.card.v + e.card.s); });
  const free = []; CV.forEach(v => CS.forEach(s => { if (!used.has(v + s)) free.push(cardOf(v, s)); }));
  const pool = free.length ? free : CV.flatMap(v => CS.map(s => cardOf(v, s)));
  const r = crypto.getRandomValues(new Uint32Array(1))[0] % pool.length;
  return pool[r];
}

function renderCombate() {
  const page = $("#combPage");
  if (isGM && !renderCombate.busy) { renderCombate.busy = true; try { mergeInitiative(); publishCombat(); } finally { renderCombate.busy = false; } }
  if (!combat || !combat.ativo) {
    page.innerHTML = `<div class="inner"><h1>Combate</h1><div class="empty">${isGM ? 'Nenhum combate em andamento. Monte um encontro em <a class="gold" href="#ameacas">Ameaças</a> e clique em “Iniciar combate”. Os jogadores entram por esta aba.' : "Nenhum combate agora. Quando o mestre iniciar, ele aparece aqui e você entra com a sua ficha."}</div></div>`;
    return;
  }
  const mineIds = new Set(myFichas().map(f => f.id));
  const cur = (combat.init || [])[combat.turn];
  const order = (combat.init || []).map((it, i) => {
    const img = it.ficha && fichaImg(it.ficha);
    return `<div class="oi ${i === combat.turn ? "on" : ""} ${it.ficha && mineIds.has(it.ficha) ? "mine" : ""}">${cardFace(it.card)}${it.ficha ? (img ? `<img src="${img}" alt="">` : `<span class="ph">${esc((it.label || "?").charAt(0))}</span>`) : ""}<span class="lab"><b>${esc(it.label)}</b>${it.npc ? "" : "<small>Jogador</small>"}</span>${i === combat.turn ? '<span class="tag gm">Vez</span>' : ""}</div>`;
  }).join("");
  const wait = (combat.esperando || []).map(w => esc(w.nome)).join(", ");
  let mine = "";
  if (!isGM) {
    const F = myFichas();
    mine = `<div class="sect"><h2>Sua iniciativa</h2>${F.length ? F.map(f => {
      const inOrder = (combat.init || []).find(it => it.ficha === f.id);
      const e = initEntries[f.id], sent = e && e.combate === combat.id && e.round === combat.round;
      const img = f.retrato && images[f.retrato];
      const joined = inOrder || (combat.esperando || []).some(w => w.ficha === f.id);
      let act;
      if (inOrder) act = `${cardFace(inOrder.card, true)}<span class="muted small">Você está na ordem desta rodada.</span>`;
      else if (sent) act = `${cardFace(e.card, true)}<span class="muted small">Carta enviada. Aguardando o mestre…</span>`;
      else act = `<button class="btn primary" data-draw="${esc(f.id)}" type="button">${joined ? "Comprar carta da rodada " + combat.round : "Entrar no combate e comprar carta"}</button>
        <span class="pick"><select data-pv="${esc(f.id)}" aria-label="Valor da carta">${CV.map(v => `<option>${v}</option>`).join("")}</select><select data-ps="${esc(f.id)}" aria-label="Naipe">${CS.map(x => `<option>${x}</option>`).join("")}</select><button class="btn small" data-pick="${esc(f.id)}" type="button">Usar esta carta</button></span>`;
      return `<div class="mine-f"><span class="who">${img ? `<img src="${img}" alt="">` : `<span class="ph">${esc((f.nome || "?").charAt(0))}</span>`}<b>${esc(f.nome || "Sem nome")}</b></span>${act}</div>`;
    }).join("") : '<p class="muted small">Você ainda não tem ficha nesta campanha. Crie uma na aba <a class="gold" href="#fichas">Fichas</a>.</p>'}
    <p class="muted small">Compre pelo site ou, se estiver usando um baralho de verdade, escolha a carta que tirou.</p></div>`;
  }
  const myTurn = !isGM && cur && cur.ficha && mineIds.has(cur.ficha);
  page.innerHTML = `<div class="inner"><h1>${esc(combat.enc || "Combate")}</h1>
    <p class="lead">Rodada ${combat.round}. ${isGM ? 'Você conduz o combate em <a class="gold" href="#ameacas">Ameaças → Combate</a>; as cartas dos jogadores entram lá sozinhas.' : "A ordem atualiza sozinha conforme o mestre avança."}</p>
    ${myTurn ? `<div class="yourturn">Sua vez: ${esc(cur.label)}</div>` : ""}
    ${mine}
    <div class="sect"><h2>Ordem de Iniciativa</h2>${order ? `<div class="order">${order}</div>` : '<p class="muted small">As cartas desta rodada ainda não foram compradas.</p>'}
    ${wait ? `<p class="muted small" style="margin-top:10px">Aguardando carta: ${wait}</p>` : ""}
    <p class="muted small" style="margin-top:10px">Ás age primeiro. Empate: ♠ &gt; ♥ &gt; ♦ &gt; ♣.</p></div></div>`;
  page.querySelectorAll("[data-draw]").forEach(b => b.onclick = () => sendCard(b.dataset.draw, drawCard()));
  page.querySelectorAll("[data-pick]").forEach(b => b.onclick = () => {
    const id = b.dataset.pick, v = page.querySelector(`[data-pv="${CSS.escape(id)}"]`).value, x = page.querySelector(`[data-ps="${CSS.escape(id)}"]`).value;
    sendCard(id, cardOf(v, x));
  });
}

/* =====================================================================
   TABLETOP — transmissão da tela do mestre (WebRTC)
   O vídeo vai direto do computador do mestre para cada jogador (ponto a ponto).
   O Firestore só serve para os dois lados combinarem a conexão (tela/estado e
   tela/{uid}). Nada de vídeo passa pelo Firebase.
   ===================================================================== */
const ICE = Array.isArray(CFG.iceServers) && CFG.iceServers.length ? CFG.iceServers
  : [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
const tt = { estado: null, stream: null, sessao: null, peers: {}, viewerUnsub: null, gmUnsub: null, pc: null, req: null, remote: null, muted: true, status: "" };
const canShare = () => !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
const ttRef = id => doc(db, "campanhas", camp.id, "tela", id);

function gatherDone(pc, ms = 3000) {
  return new Promise(res => {
    if (pc.iceGatheringState === "complete") return res();
    const t = setTimeout(res, ms);
    pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") { clearTimeout(t); res(); } });
  });
}

/* ---- mestre ---- */
async function startTabletop() {
  if (!isGM || !camp) return;
  if (!canShare()) { toast("Este navegador não transmite tela. Use Chrome, Edge ou Firefox no computador.", true); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 24, max: 30 }, width: { max: 1920 }, height: { max: 1080 } }, audio: true }); }
  catch (e) { if (e && e.name !== "NotAllowedError") toast("Não foi possível capturar a tela: " + (e.message || e.name), true); return; }
  tt.stream = stream; tt.sessao = token();
  stream.getVideoTracks()[0].addEventListener("ended", () => stopTabletop());
  await track(setDoc(ttRef("estado"), { ativo: true, sessao: tt.sessao, at: serverTimestamp() }), "a transmissão");
  tt.gmUnsub = onSnapshot(collection(db, "campanhas", camp.id, "tela"), snap => {
    snap.docChanges().forEach(ch => {
      const id = ch.doc.id; if (id === "estado") return;
      const d = ch.type === "removed" ? null : ch.doc.data();
      gmViewer(id, d);
    });
    if (curView() === "tabletop") renderTabletop();
  }, err => console.error(err));
  renderTabletop(); tabletopChanged();
}
async function gmViewer(uid, d) {
  const P = tt.peers[uid];
  if (!d || d.sessao !== tt.sessao) { if (P) { P.pc.close(); delete tt.peers[uid]; } return; }
  if (P && P.req === d.req) {
    if (d.answer && !P.answered) { P.answered = true; try { await P.pc.setRemoteDescription({ type: "answer", sdp: d.answer }); } catch (e) { console.error(e); } }
    return;
  }
  if (P) P.pc.close();
  const pc = new RTCPeerConnection({ iceServers: ICE });
  const Q = tt.peers[uid] = { pc, req: d.req, nome: d.nome || "Jogador", answered: false };
  pc.onconnectionstatechange = () => { if (curView() === "tabletop") renderTabletop(); };
  tt.stream.getTracks().forEach(t => {
    const sender = pc.addTrack(t, tt.stream);
    if (t.kind === "video") { try { const p = sender.getParameters(); p.encodings = p.encodings && p.encodings.length ? p.encodings : [{}]; p.encodings[0].maxBitrate = 2500000; sender.setParameters(p).catch(() => { }); } catch (e) { } }
  });
  await pc.setLocalDescription(await pc.createOffer());
  await gatherDone(pc);
  if (tt.peers[uid] !== Q) return;
  track(updateDoc(ttRef(uid), { offer: pc.localDescription.sdp, offerFor: d.req }), "a conexão");
}
async function stopTabletop(silent) {
  if (tt.gmUnsub) { tt.gmUnsub(); tt.gmUnsub = null; }
  const wasGM = !!tt.stream;
  if (tt.stream) { tt.stream.getTracks().forEach(t => t.stop()); tt.stream = null; }
  Object.values(tt.peers).forEach(P => P.pc.close()); tt.peers = {};
  leaveViewer();
  if (wasGM && camp) {
    const cid = camp.id;
    tt.sessao = null;
    setDoc(doc(db, "campanhas", cid, "tela", "estado"), { ativo: false, sessao: "", at: serverTimestamp() }).catch(() => { });
    getDocs(collection(db, "campanhas", cid, "tela")).then(s => s.docs.forEach(d => { if (d.id !== "estado") deleteDoc(d.ref).catch(() => { }); })).catch(() => { });
  }
  if (!silent && curView() === "tabletop") renderTabletop();
}

/* ---- jogador ---- */
async function joinViewer() {
  if (isGM || !camp || !tt.estado || !tt.estado.ativo) return;
  if (tt.pc && tt.req && tt.joinedSessao === tt.estado.sessao) return;
  leaveViewer();
  const req = token(); tt.req = req; tt.joinedSessao = tt.estado.sessao; tt.status = "Conectando…";
  const pc = tt.pc = new RTCPeerConnection({ iceServers: ICE });
  tt.remote = new MediaStream();
  pc.ontrack = e => { e.streams[0] ? e.streams[0].getTracks().forEach(t => { if (!tt.remote.getTracks().includes(t)) tt.remote.addTrack(t); }) : tt.remote.addTrack(e.track); attachVideo(); };
  pc.onconnectionstatechange = () => {
    tt.status = { connected: "", connecting: "Conectando…", failed: "A conexão falhou. Tente “Reconectar”.", disconnected: "Conexão instável…" }[pc.connectionState] ?? tt.status;
    updateTTStatus();
  };
  await track(setDoc(ttRef(me.uid), { sessao: tt.estado.sessao, nome: me.nome, req, offer: null, offerFor: null, answer: null, at: serverTimestamp() }), "o pedido de conexão");
  let answered = false;
  tt.viewerUnsub = onSnapshot(ttRef(me.uid), async snap => {
    const d = snap.exists() ? snap.data() : null;
    if (!d || answered || tt.req !== req || d.offerFor !== req || !d.offer) return;
    answered = true;
    try {
      await pc.setRemoteDescription({ type: "offer", sdp: d.offer });
      await pc.setLocalDescription(await pc.createAnswer());
      await gatherDone(pc);
      if (tt.req === req) track(updateDoc(ttRef(me.uid), { answer: pc.localDescription.sdp }), "a conexão");
    } catch (e) { console.error(e); tt.status = "A conexão falhou. Tente “Reconectar”."; updateTTStatus(); }
  }, err => console.error(err));
  updateTTStatus();
}
function leaveViewer() {
  if (tt.viewerUnsub) { tt.viewerUnsub(); tt.viewerUnsub = null; }
  if (tt.pc) { tt.pc.close(); tt.pc = null; }
  if (tt.req && camp && me && !isGM) deleteDoc(ttRef(me.uid)).catch(() => { });
  tt.req = null; tt.remote = null; tt.joinedSessao = null; tt.status = "";
  if (tt.video && !isGM) { if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => { }); tt.video.srcObject = null; }
  if ($("#ttMini")) $("#ttMini").hidden = true;
}
/* Um único <video> que muda de lugar: no palco da aba Tabletop ou na janelinha
   flutuante (mini player) quando o jogador vai para outra aba do site. */
function ttVideo() {
  if (!tt.video) {
    const v = tt.video = document.createElement("video");
    v.autoplay = true; v.playsInline = true; v.muted = true; v.setAttribute("playsinline", ""); v.setAttribute("autopictureinpicture", "");
    v.addEventListener("leavepictureinpicture", () => placeVideo());
  }
  return tt.video;
}
const inSysPip = () => !!(document.pictureInPictureElement || (tt.video && tt.video.webkitPresentationMode === "picture-in-picture"));
function placeVideo() {
  const v = ttVideo();
  const src = isGM ? tt.stream : tt.remote;
  if (v.srcObject !== (src || null)) v.srcObject = src || null;
  v.muted = isGM ? true : tt.muted;
  const slot = $("#ttSlot"), here = curView() === "tabletop";
  const miniOk = !isGM && !here && src && !tt.miniClosed && tt.estado && tt.estado.ativo;
  const mini = $("#ttMini");
  if (here && slot) { if (v.parentNode !== slot) slot.appendChild(v); mini.hidden = true; }
  else if (miniOk && !inSysPip()) { if (v.parentNode !== $("#ttMiniSlot")) $("#ttMiniSlot").appendChild(v); mini.hidden = false; }
  else { mini.hidden = true; if (!inSysPip() && v.parentNode && !here) v.remove(); }
  if (src) v.play && v.play().catch(() => { });
}
const attachVideo = placeVideo;
async function sysPip() {
  const v = ttVideo();
  try {
    if (document.pictureInPictureElement) { await document.exitPictureInPicture(); return; }
    if (v.requestPictureInPicture && document.pictureInPictureEnabled) { if (!v.isConnected) $("#ttMiniSlot").appendChild(v); await v.requestPictureInPicture(); $("#ttMini").hidden = true; return; }
    if (v.webkitSupportsPresentationMode && v.webkitSupportsPresentationMode("picture-in-picture")) { if (!v.isConnected) $("#ttMiniSlot").appendChild(v); v.webkitSetPresentationMode("picture-in-picture"); $("#ttMini").hidden = true; return; }
    toast("Este navegador não tem Picture-in-Picture. Use a janelinha do site.", true);
  } catch (e) { toast("Não foi possível abrir o Picture-in-Picture: " + (e.message || e.name), true); }
}
const pipSupported = () => !!(document.pictureInPictureEnabled || (document.createElement("video").webkitSupportsPresentationMode));
// janelinha flutuante: arrastar, abrir aba, PiP do sistema, fechar
(() => {
  const box = $("#ttMini"); if (!box) return;
  $("#ttMiniGo").onclick = () => { location.hash = "#tabletop"; };
  $("#ttMiniPip").onclick = sysPip;
  $("#ttMiniPip").hidden = !pipSupported();
  $("#ttMiniX").onclick = () => { tt.miniClosed = true; placeVideo(); toast("Janelinha fechada. A transmissão continua na aba Tabletop."); };
  let drag = null;
  box.addEventListener("pointerdown", ev => { if (ev.target.closest("button")) return; const r = box.getBoundingClientRect(); drag = { dx: ev.clientX - r.left, dy: ev.clientY - r.top }; box.setPointerCapture(ev.pointerId); });
  box.addEventListener("pointermove", ev => {
    if (!drag) return;
    const x = Math.min(innerWidth - box.offsetWidth - 4, Math.max(4, ev.clientX - drag.dx)), y = Math.min(innerHeight - box.offsetHeight - 4, Math.max(4, ev.clientY - drag.dy));
    box.style.left = x + "px"; box.style.top = y + "px"; box.style.bottom = "auto";
  });
  box.addEventListener("pointerup", () => { drag = null; });
})();
function updateTTStatus() { const el = $("#ttStatus"); if (el) { el.textContent = tt.status; el.hidden = !tt.status; } }

function tabletopChanged() {
  // transmissão que ficou "no ar" porque o mestre fechou o navegador
  if (isGM && tt.estado && tt.estado.ativo && tt.estado.sessao !== tt.sessao) {
    tt.estado = Object.assign({}, tt.estado, { ativo: false });
    setDoc(ttRef("estado"), { ativo: false, sessao: "", at: serverTimestamp() }).catch(() => { });
  }
  const live = !!(tt.estado && tt.estado.ativo);
  $("#navTT").classList.toggle("live", live);
  if (!isGM) {
    if (!live) leaveViewer();
    else if (tt.pc && tt.joinedSessao !== tt.estado.sessao) leaveViewer(); // nova transmissão
    if (live && curView() === "tabletop") joinViewer();
  }
  if (curView() === "tabletop") renderTabletop(); else placeVideo();
}

function renderTabletop() {
  const page = $("#ttPage"); if (!camp) return;
  const live = !!(tt.estado && tt.estado.ativo);
  let body;
  if (isGM) {
    if (tt.stream) {
      const peers = Object.values(tt.peers);
      const st = s => ({ connected: "assistindo", connecting: "conectando…", new: "conectando…", failed: "falhou", disconnected: "instável", closed: "saiu" }[s] || s);
      body = `<div class="ttstage"><div class="ttslot" id="ttSlot"></div></div>
        <div class="btnrow"><button class="btn danger" id="ttStop" type="button">Parar transmissão</button></div>
        <div class="sect" style="margin-top:16px"><h2>Quem está assistindo</h2>${peers.length ? `<ul class="mlist">${peers.map(P => `<li><b>${esc(P.nome)}</b><small class="muted">${esc(st(P.pc.connectionState))}</small></li>`).join("")}</ul>` : '<p class="muted small">Ninguém ainda. Os jogadores conectam quando abrem a aba Tabletop.</p>'}</div>`;
    } else {
      body = canShare()
        ? `<div class="empty">Escolha a janela ou a aba do seu tabletop (Owlbear Rodeo, Roll20, um mapa, o que for) e os jogadores veem ao vivo aqui.<div class="btnrow center-row" style="margin-top:16px"><button class="btn primary" id="ttStart" type="button">Transmitir minha tela</button></div></div>
           <p class="muted small" style="margin-top:12px">Dica: para transmitir o som junto, escolha uma <b>aba</b> do Chrome/Edge e marque “Compartilhar áudio da aba”.</p>`
        : `<div class="empty">Transmitir tela só funciona no computador (Chrome, Edge ou Firefox). Celulares e tablets não permitem.<br>Os jogadores podem assistir de qualquer aparelho.</div>`;
    }
  } else {
    body = live
      ? `<div class="ttstage"><div class="ttslot" id="ttSlot"></div><p class="ttstatus" id="ttStatus" hidden></p></div>
         <div class="btnrow"><button class="btn" id="ttSound" type="button">${tt.muted ? "Ativar som" : "Silenciar"}</button><button class="btn" id="ttFull" type="button">Tela cheia</button>${pipSupported() ? '<button class="btn" id="ttPip" type="button">Picture-in-Picture</button>' : ""}<button class="btn ghost" id="ttRe" type="button">Reconectar</button></div>
         <p class="muted small">Ao trocar de aba no site, a transmissão continua numa janelinha que dá para arrastar. Para continuar vendo fora do navegador, use Picture-in-Picture.</p>`
      : `<div class="empty">O mestre não está transmitindo agora. Quando ele começar, a tela aparece aqui sozinha.</div>`;
  }
  page.innerHTML = `<div class="inner"><h1>Tabletop</h1><p class="lead">${isGM ? "Transmita a tela do seu computador para a mesa." : "A tela do mestre, ao vivo."}</p>${body}</div>`;
  attachVideo(); updateTTStatus();
  const on = (id, fn) => { const el = $("#" + id); if (el) el.onclick = fn; };
  on("ttStart", startTabletop);
  on("ttStop", () => stopTabletop());
  on("ttSound", () => { tt.muted = !tt.muted; attachVideo(); $("#ttSound").textContent = tt.muted ? "Ativar som" : "Silenciar"; });
  on("ttFull", () => { const v = ttVideo(); const st = $(".ttstage"); (st.requestFullscreen ? st.requestFullscreen() : v.webkitEnterFullscreen ? v.webkitEnterFullscreen() : null); });
  on("ttPip", sysPip);
  on("ttRe", () => { leaveViewer(); joinViewer(); });
  if (!isGM && live) joinViewer();
}

/* =====================================================================
   IMAGENS
   Guardadas comprimidas (JPEG) direto no Firestore, em campanhas/{id}/imagens.
   Assim não precisa do Firebase Storage, que exige o plano pago.
   ===================================================================== */
const IMG = { retrato: [600, 750], item: [320, 320], banner: [1600, 640] };
const MAX_CHARS = 700000; // bem abaixo do limite de 1 MB por documento
function notifyImages() {
  document.querySelectorAll(".view iframe").forEach(f => { try { f.contentWindow && f.contentWindow.fhHydrate && f.contentWindow.fhHydrate(); } catch (e) { } });
  const v = curView();
  if (v === "inicio") renderHome();
  if (v === "mesa") renderMesa();
}
function loadImage(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), im = new Image();
    im.onload = () => { URL.revokeObjectURL(url); res(im); };
    im.onerror = () => { URL.revokeObjectURL(url); rej(new Error("imagem inválida")); };
    im.src = url;
  });
}
async function compress(file, kind) {
  const im = await loadImage(file);
  const [mw, mh] = IMG[kind] || IMG.retrato;
  let scale = Math.min(1, mw / im.naturalWidth, mh / im.naturalHeight), out = "";
  for (let tries = 0; tries < 6; tries++) {
    const w = Math.max(1, Math.round(im.naturalWidth * scale)), h = Math.max(1, Math.round(im.naturalHeight * scale));
    const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
    const g = cv.getContext("2d"); g.fillStyle = "#1a1517"; g.fillRect(0, 0, w, h); g.drawImage(im, 0, 0, w, h);
    for (const q of [0.85, 0.75, 0.65, 0.55]) { out = cv.toDataURL("image/jpeg", q); if (out.length <= MAX_CHARS) return out; }
    scale *= 0.75;
  }
  return out;
}
function pickFile() {
  return new Promise(res => {
    const inp = document.createElement("input"); inp.type = "file"; inp.accept = "image/*";
    inp.style.display = "none"; document.body.appendChild(inp);
    let done = false; const fin = v => { if (done) return; done = true; inp.remove(); res(v); };
    inp.onchange = () => fin(inp.files && inp.files[0] || null);
    addEventListener("focus", () => setTimeout(() => { if (!inp.files || !inp.files.length) fin(null); }, 1500), { once: true });
    inp.click();
  });
}
async function uploadImage(kind) {
  if (!camp) return null;
  const file = await pickFile(); if (!file) return null;
  if (!/^image\//.test(file.type) && !/\.(jpe?g|png|webp|gif|heic|heif|bmp)$/i.test(file.name)) { toast("Escolha um arquivo de imagem.", true); return null; }
  toast("Enviando imagem…");
  let data;
  try { data = await compress(file, kind); } catch (e) { toast("Não foi possível ler essa imagem. Tente JPG ou PNG.", true); return null; }
  const ref = doc(collection(db, "campanhas", camp.id, "imagens"));
  images[ref.id] = data;
  let ok = true;
  await track(setDoc(ref, { data, dono: me.uid, tipo: kind, criada: serverTimestamp() }).catch(e => { ok = false; throw e; }), "a imagem");
  if (!ok) { delete images[ref.id]; return null; }
  toast("Imagem salva.");
  return ref.id;
}
function dropImage(id) {
  if (!id || !camp) return;
  deleteDoc(doc(db, "campanhas", camp.id, "imagens", id)).catch(() => { }); // se não for sua, fica (sem problema)
}
// Abre a imagem atual (trocar/remover) ou, se não houver, o seletor de arquivo.
// Resolve com {id}, {removed:true} ou null.
function imgEdit(cur, kind) {
  if (!cur || !images[cur]) return uploadImage(kind).then(id => id ? { id } : null);
  return new Promise(res => {
    const box = $("#imgBox"); $("#imgBig").src = images[cur]; box.hidden = false;
    const close = v => { box.hidden = true; $("#imgSwap").onclick = $("#imgDel").onclick = $("#imgClose").onclick = box.onclick = null; res(v); };
    $("#imgClose").onclick = () => close(null);
    box.onclick = e => { if (e.target === box) close(null); };
    $("#imgDel").onclick = () => { dropImage(cur); close({ removed: true }); };
    $("#imgSwap").onclick = async () => { const id = await uploadImage(kind); if (id) { dropImage(cur); close({ id }); } };
    $("#imgClose").focus();
  });
}
addEventListener("keydown", e => { if (e.key === "Escape" && !$("#imgBox").hidden) $("#imgClose").click(); });
window.FH = { url: id => images[id] || null, edit: (cur, kind) => imgEdit(cur, kind), local: (k, v) => onToolWrite(k, v), openFicha: id => openFicha(id) };

/* ---- abrir uma ficha específica (mestre abrindo a ficha de um jogador) ---- */
async function openFicha(id) {
  await flushAll();
  const ch = channels[K.fichas]; if (ch) ch.write();
  const o = parse(lsGet(K.fichas), null);
  if (o && (o.chars || []).some(c => c.id === id)) { o.current = id; lsSet(K.fichas, JSON.stringify(o)); lsSet("fullhouse.atual." + camp.id, id); if (ch) ch.markSeen(); }
  else { toast("Essa ficha ainda não chegou. Tente de novo em instantes.", true); return; }
  const f = frameOf("fichas"); if (f) { f.removeAttribute("src"); f.dataset.loaded = "0"; }
  if (location.hash === "#fichas") show(); else location.hash = "#fichas";
}
function partyCards(list) {
  return `<div class="party">${list.map(f => {
    const img = f.retrato && images[f.retrato];
    const canOpen = isGM || f.dono === me.uid;
    return `<${canOpen ? `button type="button" data-open="${esc(f.id)}"` : "div"} class="pc">
      ${img ? `<img src="${img}" alt="">` : `<span class="pc-ph" aria-hidden="true">${esc((f.nome || "?").trim().charAt(0).toUpperCase() || "?")}</span>`}
      <span class="pc-t"><b>${esc(f.nome || "Sem nome")}</b><small>${f.dono === camp.mestre ? "Mestre" : esc(f.donoNome || "Jogador")}</small></span>
    </${canOpen ? "button" : "div"}>`;
  }).join("")}</div>`;
}
function bindParty(root) { root.querySelectorAll("[data-open]").forEach(b => b.onclick = () => openFicha(b.dataset.open)); }

/* =====================================================================
   INÍCIO
   ===================================================================== */
const SUIT = {
  h: '<path fill="#c2352f" d="M50 88 12 50C-2 36 6 12 27 12c10 0 18 6 23 14 5-8 13-14 23-14 21 0 29 24 15 38Z"/>',
  s: '<path fill="#e0a24a" d="M50 8C38 28 10 40 10 62c0 13 10 21 21 21 7 0 12-3 15-7-2 9-6 14-12 16h32c-6-2-10-7-12-16 3 4 8 7 15 7 11 0 21-8 21-21C90 40 62 28 50 8Z"/>',
  d: '<path fill="#c2352f" d="M50 6 86 50 50 94 14 50Z"/>',
  c: '<path fill="#e0a24a" d="M50 10a17 17 0 0 0-15 25 17 17 0 1 0 8 30c-1 9-5 17-11 21h36c-6-4-10-12-11-21a17 17 0 1 0 8-30 17 17 0 0 0-15-25Z"/>'
};
function card(href, rank, suit, sym, red, title, text, go) {
  return `<a class="card" href="#${href}"><span class="pip tl ${red ? "red" : ""}">${rank}<small>${sym}</small></span><span class="pip br ${red ? "red" : ""}">${rank}<small>${sym}</small></span><svg class="suit" viewBox="0 0 100 100" aria-hidden="true">${SUIT[suit]}</svg><h2>${title}</h2><p>${text}</p><span class="go">${go}</span></a>`;
}
function renderHome() {
  const cards = isGM ? [
    card("fichas", "A", "h", "♥", 1, "Fichas", "Os personagens do grupo. Você vê e edita as fichas de todos os jogadores.", "Abrir fichas"),
    card("ameacas", "K", "s", "♠", 0, "Ameaças", "Inimigos, encontros e o rastreador de combate. Só você vê.", "Abrir ameaças"),
    card("bestiario", "Q", "d", "♦", 1, "Bestiário", "Escolha quais criaturas os jogadores já conhecem e o que eles sabem delas.", "Abrir bestiário"),
    card("modulos", "J", "c", "♣", 0, "Módulos", "Crie o cenário: perícias, Crédito, regra extra. Aparece para todos nas fichas.", "Abrir módulos")
  ] : [
    card("fichas", "A", "h", "♥", 1, "Sua ficha", "Seu personagem, salvo na campanha. O mestre vê o que você muda.", "Abrir fichas"),
    card("bestiario", "K", "s", "♠", 0, "Bestiário", "As criaturas que o grupo já encontrou, com o que o mestre revelou.", "Abrir bestiário"),
    card("minigames", "Q", "d", "♦", 1, "Mini-games", "Testes de perícia como desafios rápidos: torre, fechadura, vinte e um e mais.", "Abrir mini-games"),
    card("regras", "J", "c", "♣", 0, "Livro de Regras", "O Full House completo, para consultar durante a sessão.", "Abrir regras")
  ];
  const bn = camp.banner && images[camp.banner];
  $("#homePage").innerHTML = `<div class="inner">
    ${bn ? `<div class="hero" style="background-image:url('${bn}')"><div class="ht"><h1>${esc(camp.nome)}</h1></div></div>` : `<h1>${esc(camp.nome)}</h1>`}
    ${!bn && isGM ? `<a class="link add-banner" href="#mesa">+ Adicionar um banner à campanha</a>` : ""}
    <p class="lead">${isGM ? "Você é o mestre desta mesa." : "Mestre: " + esc((camp.nomes || {})[camp.mestre] || "—") + "."} Tudo o que você muda é salvo na sua conta e aparece em qualquer aparelho.</p>
    <div class="cards">${cards.join("")}</div>
    ${isGM ? `<div class="note"><h3>Personagens da mesa</h3>${party.length ? partyCards(party) : '<p>Nenhuma ficha salva ainda. Quando os jogadores criarem as fichas deles pelo site, elas aparecem aqui.</p>'}</div>` : ""}
    <div class="note"><h3>Trazendo dados da versão antiga</h3>
      <ol><li>Abra a Mesa antiga no Claude, entre na ferramenta (Fichas, Ameaças ou Módulos) e use <b>Exportar</b>.</li>
      <li>Aqui, abra a mesma ferramenta e use <b>Importar</b>, colando o texto.</li>
      <li>Pronto: os dados passam a ser salvos nesta campanha.</li></ol></div>
  </div>`;
  bindParty($("#homePage"));
}

/* =====================================================================
   BESTIÁRIO
   ===================================================================== */
const TIER = { figurante: "Figurante", capanga: "Capanga", profissional: "Profissional", elite: "Elite", chefe: "Chefe", criatura: "Criatura" };
const MODN = { generico: "Genérico", cyberpunk: "Cyberpunk", slasher: "Slasher", cosmico: "Horror Cósmico", fantasia: "Fantasia", jjk: "Jujutsu Kaizen", witcher: "The Witcher" };
const ATTR = ["FOR", "CON", "AGI", "TAM", "CRE", "INT", "POD"];
const LVL = ["Sem treino", "Iniciante", "Competente", "Experiente", "Especialista", "Mestre", "Lendário"];
const tierName = n => TIER[n] || (n ? n[0].toUpperCase() + n.slice(1) : "—");
function modName(id) {
  if (MODN[id]) return MODN[id];
  const m = parse(channels[K.modulos]?.remote[id], null); return m?.nome || id || "—";
}
function publicCopy(t, r) {
  const mostrar = !!(r && r.mostrar);
  return {
    nome: t.nome || "", nivel: t.nivel || "", modulo: t.modulo || "", raca: t.raca || "",
    ficha: mostrar ? {
      attrs: t.attrs || {}, skills: t.skills || {}, specs: t.specs || {}, armor: +t.armor || 0,
      ataques: (t.ataques || []).map(a => ({ nome: a.nome || "", pericia: a.pericia || "", dano: a.dano || "", alcance: a.alcance || "", prop: a.prop || "" }))
    } : null,
    atualizada: serverTimestamp()
  };
}
function beastBody(p) {
  let h = "";
  if (p.ficha) {
    const a = p.ficha.attrs || {};
    h += `<div class="attrs">${ATTR.map(k => `<div><b>${esc(a[k] ?? "–")}</b><small>${k}</small></div>`).join("")}</div>`;
    if (p.ficha.armor) h += `<p class="atk"><b>Armadura</b> ${esc(p.ficha.armor)}</p>`;
    (p.ficha.ataques || []).forEach(x => { h += `<p class="atk"><b>${esc(x.nome)}</b>${x.pericia ? " · " + esc(x.pericia) : ""}${x.dano ? " · " + esc(x.dano) : ""}${x.alcance ? " · " + esc(x.alcance) : ""}${x.prop ? " · " + esc(x.prop) : ""}</p>`; });
    const sk = Object.entries(p.ficha.skills || {}).filter(([, l]) => +l > 0);
    if (sk.length) h += `<p class="skills">${sk.map(([k, l]) => esc(k) + " " + esc(LVL[+l] || l) + (p.ficha.specs?.[k] ? " (" + esc(p.ficha.specs[k]) + ")" : "")).join(" · ")}</p>`;
  }
  if (p.notas) h += `<p class="notes">${esc(p.notas)}</p>`;
  return h;
}
let bFilter = { q: "", mod: "", only: false };
function renderBestiario() {
  const page = $("#bestPage");
  if (!isGM) {
    const L = Object.entries(revealed).filter(([, r]) => r.revelada).map(([id, r]) => ({ id, ...r })).sort((a, b) => a.nome.localeCompare(b.nome));
    page.innerHTML = `<div class="inner"><h1>Bestiário</h1><p class="lead">Criaturas e inimigos que o grupo já conhece. O mestre decide o que aparece aqui.</p>
      ${L.length ? `<div class="bgrid">${L.map(p => `<article class="beast rev"><h3>${esc(p.nome)}</h3><div class="meta"><span class="tag">${esc(tierName(p.nivel))}</span><span class="tag">${esc(modName(p.modulo))}</span>${p.raca ? `<span class="tag">${esc(p.raca)}</span>` : ""}</div>${beastBody(p) || '<p class="muted small">Ainda não se sabe muito sobre isso.</p>'}</article>`).join("")}</div>`
        : '<div class="empty">O mestre ainda não revelou nenhuma criatura.</div>'}</div>`;
    return;
  }
  const ch = channels[K.ameacas];
  const all = Object.entries(ch ? ch.remote : {}).filter(([id]) => id.startsWith("t:")).map(([id, j]) => parse(j, null)).filter(Boolean);
  const mods = [...new Set(all.map(t => t.modulo))].sort((a, b) => modName(a).localeCompare(modName(b)));
  const q = bFilter.q.toLowerCase();
  const L = all.filter(t => (!q || (t.nome || "").toLowerCase().includes(q)) && (!bFilter.mod || t.modulo === bFilter.mod) && (!bFilter.only || revealed[t.id]?.revelada))
    .sort((a, b) => (+!!revealed[b.id]?.revelada) - (+!!revealed[a.id]?.revelada) || (a.nome || "").localeCompare(b.nome || ""));
  const nRev = all.filter(t => revealed[t.id]?.revelada).length;
  const focus = document.activeElement && document.activeElement.id === "bq";
  page.innerHTML = `<div class="inner"><h1>Bestiário</h1>
    <p class="lead">Ligue <b>Revelado</b> para os jogadores verem a criatura. Táticas e regras ficam só com você. ${nRev} de ${all.length} revelada${nRev === 1 ? "" : "s"}. As ameaças em si são criadas e editadas na aba <a class="gold" href="#ameacas">Ameaças</a>.</p>
    <div class="btools"><input id="bq" type="search" placeholder="Buscar pelo nome" value="${esc(bFilter.q)}" aria-label="Buscar ameaça">
      <select id="bmod" aria-label="Filtrar por módulo"><option value="">Todos os módulos</option>${mods.map(m => `<option value="${esc(m)}" ${m === bFilter.mod ? "selected" : ""}>${esc(modName(m))}</option>`).join("")}</select>
      <label class="chk"><input type="checkbox" id="bonly" ${bFilter.only ? "checked" : ""}> Só reveladas</label></div>
    ${L.length ? `<div class="bgrid">${L.map(t => {
      const r = revealed[t.id] || {}, on = !!r.revelada;
      const preview = Object.assign(publicCopy(t, r), { notas: r.notas || "" });
      return `<article class="beast ${on ? "rev" : ""}" data-t="${esc(t.id)}">
        <div class="bhead"><div><h3>${esc(t.nome)}</h3><div class="meta"><span class="tag">${esc(tierName(t.nivel))}</span><span class="tag">${esc(modName(t.modulo))}</span></div></div>
        <label class="switch"><input type="checkbox" class="rv" ${on ? "checked" : ""}><span class="tr"></span>Revelado</label></div>
        ${on ? `<p class="muted small" style="margin:4px 0">Os jogadores veem:</p>${beastBody(preview) || '<p class="muted small">Só o nome e o nível.</p>'}` : ""}
        <details class="gmx"><summary>O que os jogadores sabem</summary>
          <label class="fld"><span>Notas para os jogadores</span><textarea class="nt" placeholder="Ex.: Viram uma dessas no porão. Fogo parece afastá-la.">${esc(r.notas || "")}</textarea></label>
          <label class="chk"><input type="checkbox" class="ms" ${r.mostrar ? "checked" : ""}> Mostrar atributos, perícias e ataques</label>
          <div class="btnrow"><button class="btn small sv" type="button">Salvar</button></div>
          ${t.tatica || t.regras ? `<p class="secret">${t.tatica ? "<b>Tática (só você):</b> " + esc(t.tatica) + "\n" : ""}${t.regras ? "<b>Regras (só você):</b> " + esc(t.regras) : ""}</p>` : ""}
        </details></article>`;
    }).join("")}</div>` : `<div class="empty">${all.length ? "Nada encontrado com esse filtro." : "Nenhuma ameaça ainda. Abra a aba Ameaças para criar."}</div>`}</div>`;
  const bq = $("#bq");
  bq.oninput = () => { bFilter.q = bq.value; renderBestiario(); };
  if (focus) { bq.focus(); bq.setSelectionRange(bq.value.length, bq.value.length); }
  $("#bmod").onchange = e => { bFilter.mod = e.target.value; renderBestiario(); };
  $("#bonly").onchange = e => { bFilter.only = e.target.checked; renderBestiario(); };
  page.querySelectorAll(".beast").forEach(el => {
    const t = all.find(x => x.id === el.dataset.t);
    const save = revelada => {
      const r = { notas: el.querySelector(".nt").value, mostrar: el.querySelector(".ms").checked };
      const data = Object.assign(publicCopy(t, r), r, { revelada });
      revealed[t.id] = Object.assign({}, revealed[t.id], data);
      return track(setDoc(doc(db, "campanhas", camp.id, "revelados", t.id), data), "o bestiário").then(renderBestiario);
    };
    el.querySelector(".rv").onchange = e => save(e.target.checked).then(() => toast(e.target.checked ? `“${t.nome}” agora aparece para os jogadores.` : `“${t.nome}” foi escondida.`));
    el.querySelector(".sv").onclick = () => save(!!revealed[t.id]?.revelada).then(() => toast("Salvo."));
  });
}

/* =====================================================================
   CAMPANHA (membros, convite)
   ===================================================================== */
function renderMesa() {
  const nomes = camp.nomes || {}, link = inviteLink(camp);
  const members = (camp.membros || []).slice().sort((a, b) => (b === camp.mestre) - (a === camp.mestre));
  const fichasDe = uid => party.filter(f => f.dono === uid).map(f => f.nome || "Sem nome");
  $("#mesaPage").innerHTML = `<div class="inner"><h1>Campanha</h1><p class="lead">Quem está na mesa, convites e configurações.</p>
    ${isGM ? `<div class="sect"><h2>Banner</h2>
      <div class="banner-prev ${camp.banner && images[camp.banner] ? "has" : ""}" ${camp.banner && images[camp.banner] ? `style="background-image:url('${images[camp.banner]}')"` : ""}>${camp.banner && images[camp.banner] ? "" : "Sem banner"}</div>
      <p class="muted small">Aparece no início da campanha e na lista de campanhas. Imagens largas (paisagem) ficam melhores.</p>
      <div class="btnrow"><button class="btn small" id="bnSet" type="button">${camp.banner ? "Trocar banner" : "Enviar banner"}</button>${camp.banner ? '<button class="btn small danger" id="bnDel" type="button">Remover</button>' : ""}</div></div>` : ""}
    ${isGM ? `<div class="sect"><h2>Nome</h2><div class="invite"><input id="mName" value="${esc(camp.nome)}" maxlength="60" aria-label="Nome da campanha"><button class="btn" id="mNameSave" type="button">Salvar</button></div></div>` : ""}
    ${isGM ? `<div class="sect"><h2>Convidar jogadores</h2>
      ${camp.convite ? `<p class="muted small">Mande este link. Quem abrir e entrar com uma conta vira jogador desta campanha.</p>
      <div class="invite"><input id="invLink" readonly value="${esc(link)}" aria-label="Link de convite"><button class="btn primary" id="invCopy" type="button">Copiar</button>${navigator.share ? '<button class="btn" id="invShare" type="button">Compartilhar</button>' : ""}</div>
      <p class="muted small">Código para colar à mão: <code>${esc(camp.id + "." + camp.convite)}</code></p>` : `<p class="muted small">Os convites estão desativados.</p>`}
      <div class="btnrow"><button class="btn small" id="invNew" type="button">Gerar link novo</button>${camp.convite ? '<button class="btn small ghost" id="invOff" type="button">Desativar convites</button>' : ""}</div>
      <p class="muted small">Gerar um link novo faz o antigo parar de funcionar. Quem já entrou continua na mesa.</p></div>` : ""}
    <div class="sect"><h2>Na mesa</h2><ul class="mlist">${members.map(uid => {
      const fs = fichasDe(uid), avs = party.filter(f => f.dono === uid && f.retrato && images[f.retrato]);
      return `<li><span class="who"><b>${esc(nomes[uid] || "Jogador")}${uid === me.uid ? " (você)" : ""}</b><small>${uid === camp.mestre ? "Mestre" : "Jogador"}${fs.length ? " · " + fs.map(esc).join(", ") : ""}</small>${avs.length ? `<span class="avs">${avs.map(f => `<img class="av" src="${images[f.retrato]}" alt="${esc(f.nome || "")}" title="${esc(f.nome || "")}">`).join("")}</span>` : ""}</span>
      ${isGM && uid !== camp.mestre ? `<button class="btn small danger" data-rm="${esc(uid)}" type="button">Remover</button>` : ""}</li>`;
    }).join("")}</ul></div>
    <div class="sect"><h2>Fichas do grupo</h2>${party.length ? partyCards(party) + `<p class="muted small" style="margin-top:10px">${isGM ? "Toque numa ficha para abrir. As mudanças dos jogadores chegam sozinhas." : "Você abre e edita só as suas fichas."}</p>` : '<p class="muted small">Nenhuma ficha salva ainda.</p>'}</div>
    <div class="sect"><h2>Sua conta</h2><p class="muted small">${esc(me.nome)}${me.email ? " · " + esc(me.email) : ""}</p>
      <div class="btnrow"><button class="btn small" id="mSwitch" type="button">Trocar de campanha</button><button class="btn small ghost" id="mLogout" type="button">Sair da conta</button>
      ${isGM ? '<button class="btn small danger" id="mDelete" type="button">Apagar campanha</button>' : '<button class="btn small danger" id="mLeave" type="button">Sair da campanha</button>'}</div>
      <p class="muted small" style="margin-top:12px">Versão do site: ${VERSION}</p></div>
  </div>`;
  bindParty($("#mesaPage"));
  const cref = doc(db, "campanhas", camp.id), on = (id, fn) => { const el = $("#" + id); if (el) el.onclick = fn; };
  on("bnSet", async () => {
    const id = await uploadImage("banner"); if (!id) return;
    const old = camp.banner;
    await track(updateDoc(cref, { banner: id }), "o banner");
    if (old) dropImage(old);
  });
  on("bnDel", async () => { const old = camp.banner; await track(updateDoc(cref, { banner: deleteField() }), "o banner"); dropImage(old); });
  on("mNameSave", () => { const n = $("#mName").value.trim(); if (n) track(updateDoc(cref, { nome: n }), "o nome").then(() => toast("Nome salvo.")); });
  on("invCopy", async () => { try { await navigator.clipboard.writeText(link); toast("Link copiado."); } catch (e) { $("#invLink").select(); toast("Selecione e copie o link."); } });
  on("invShare", () => navigator.share({ title: "Full House — " + camp.nome, text: "Entre na campanha " + camp.nome + " no Full House:", url: link }).catch(() => { }));
  on("invNew", () => track(updateDoc(cref, { convite: token() }), "o convite").then(() => toast("Link novo gerado.")));
  on("invOff", () => track(updateDoc(cref, { convite: "" }), "o convite").then(() => toast("Convites desativados.")));
  on("mSwitch", () => $("#campBtn").click());
  on("mLogout", logout);
  on("mLeave", async () => {
    if (!confirm("Sair da campanha “" + camp.nome + "”? Suas fichas continuam com o mestre.")) return;
    const id = camp.id, uid = me.uid;
    await leaveCamp(); lsDel(K.camp);
    await track(updateDoc(doc(db, "campanhas", id), { membros: arrayRemove(uid), ["nomes." + uid]: deleteField() }), "a saída");
    openPicker();
  });
  on("mDelete", async () => {
    const n = prompt("Isso apaga a campanha, todas as fichas, ameaças e módulos dela para todos. Digite o nome da campanha para confirmar:");
    if (n == null) return;
    if (n.trim() !== camp.nome) { toast("O nome não confere. Nada foi apagado.", true); return; }
    const id = camp.id;
    await leaveCamp(); lsDel(K.camp);
    $("#loadingMsg").textContent = "Apagando a campanha…"; screen("loading");
    try {
      for (const sub of ["fichas", "bestiario", "revelados", "dados", "imagens", "combate", "iniciativa"]) {
        const s = await getDocs(collection(db, "campanhas", id, sub));
        for (let i = 0; i < s.docs.length; i += 400) { const b = writeBatch(db); s.docs.slice(i, i + 400).forEach(d => b.delete(d.ref)); await b.commit(); }
      }
      await deleteDoc(doc(db, "campanhas", id));
      toast("Campanha apagada.");
    } catch (e) { console.error(e); toast("Não foi possível apagar tudo: " + (e.code || e.message), true); }
    openPicker();
  });
  document.querySelectorAll("[data-rm]").forEach(b => b.onclick = () => {
    const uid = b.dataset.rm;
    if (!confirm("Remover " + (nomes[uid] || "este jogador") + " da campanha? As fichas dele continuam aqui.")) return;
    track(updateDoc(cref, { membros: arrayRemove(uid), ["nomes." + uid]: deleteField() }), "a remoção");
  });
}
