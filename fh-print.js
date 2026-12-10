/* =====================================================================
   Ficha para imprimir — mesmo modelo do Apêndice C do Livro de Regras,
   já preenchida, com a cor e a fonte do módulo do personagem.
   Abre numa aba nova com o botão "Imprimir / Salvar PDF".
   Usa as funções da ferramenta de fichas (derived, allSkills, MODULES…).
   ===================================================================== */
(function () {
  const T = {
    generico: { ac: "#0f4a3a", ac2: "#c9a24d", fh: "'Libre Baskerville',Georgia,serif", mark: "♠", g: "Libre+Baskerville:wght@400;700" },
    slasher: { ac: "#a50d16", ac2: "#1c1b19", fh: "'Special Elite','Courier New',monospace", mark: "●", g: "Special+Elite" },
    cosmico: { ac: "#3d6b52", ac2: "#8a6a1f", fh: "'IM Fell English',Georgia,serif", mark: "✠", g: "IM+Fell+English" },
    cyberpunk: { ac: "#d81b5a", ac2: "#0a8fa0", fh: "Orbitron,'Segoe UI',sans-serif", mark: "▮", g: "Orbitron:wght@500;700" },
    fantasia: { ac: "#5b4325", ac2: "#a3262a", fh: "'Cinzel',Georgia,serif", mark: "◆", g: "Cinzel:wght@500;700" },
    jjk: { ac: "#5b2fd6", ac2: "#1f8fc9", fh: "'Shippori Mincho B1','Noto Serif JP',serif", mark: "呪", g: "Shippori+Mincho+B1:wght@600;800" },
    witcher: { ac: "#8e1a1a", ac2: "#a68449", fh: "'Cinzel',Georgia,serif", mark: "⚔", g: "Cinzel:wght@500;700" }
  };
  const e = s => String(s ?? "").replace(/[&<>"]/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[m]));
  const safe = (fn, d) => { try { const v = fn(); return v == null ? d : v; } catch (x) { return d; } };
  const dots = (n, max) => `<span class="dots">${Array.from({ length: max }, (_, i) => `<i class="${i < n ? "on" : ""}"></i>`).join("")}</span>`;
  const img = id => { try { return id && window.FHI && window.FHI.url(id) || ""; } catch (x) { return ""; } };

  // cartões das escolhas do módulo (raça, classe, clã, origem…), lidos dos painéis da ficha
  function moduleCards(c, d) {
    const out = [];
    const html = [safe(() => d.ea ? tecSheetPanel(c, d) : "", ""), safe(() => c.modulo === "fantasia" ? fanSheetPanel(c) : "", ""), safe(() => MOPT[c.modulo] ? moSheetPanel(c) : "", "")].join("");
    if (!html) return out;
    const box = document.createElement("div"); box.innerHTML = html;
    box.querySelectorAll(".card").forEach(cd => {
      const b = cd.querySelector("b"); if (!b) return;
      const smalls = [...cd.querySelectorAll("small")].map(s => s.textContent.trim()).filter(Boolean);
      const label = smalls.find(s => s.length < 40 && s === s.toUpperCase()) || (cd.querySelector("small.muted") || {}).textContent || "";
      const txt = smalls.filter(s => s !== label).join(" ");
      out.push({ t: b.textContent.trim(), l: (label || "").trim(), d: txt });
    });
    return out;
  }

  function build(c, data) {
    const d = derived(c), m = MODULES[c.modulo] || { nome: c.modulo };
    const th = T[c.modulo] || T.generico;
    const arm = safe(() => Math.max(c.armor || 0, impDef(c)), c.armor || 0);
    const def = 5 + arm + (!arm && safe(() => isCls(c, "selvagem"), false) ? 2 : 0);
    const cur = c.cur || {};
    const lim = safe(() => dorLim(c), 4);
    const fmt = (a, b) => a == null ? (b ?? "") : (b != null && b !== a ? `${a} / ${b}` : String(a));
    const sk = allSkills(c);
    const skRow = s => { const l = lvl(c, s.nome); return `<div class="fs-row ${l ? "" : "dim"}"><span>${e(s.nome)}</span><span class="die">${l ? e(dieName(l)) : ""}</span>${dots(l, 6)}</div>`; };
    const habs = ((c.hab && c.hab.picks) || []).filter(Boolean).map(id => safe(() => HAB(id), null)).filter(Boolean);
    const specs = (c.specs || []).filter(s => s.pericia);
    const inv = c.inv || [];
    const armas = inv.filter(x => safe(() => isArma(x), !!x.dano));
    const eqs = inv.filter(x => !safe(() => isArma(x), !!x.dano));
    const mods = moduleCards(c, d);
    const extras = [];
    (c.mag || []).forEach(x => x && x.nome && extras.push(["Magia", x.nome]));
    (c.tec || []).forEach(x => x && x.nome && extras.push([safe(() => isRestr(c), false) ? "Técnica Física" : "Técnica", x.nome]));
    (c.implants || []).forEach(x => { const im = safe(() => IMP(x.id), null); if (im) extras.push(["Implante", im.nome]); });
    (c.comp || []).forEach(x => x && x.nome && extras.push(["Invocação/parceiro", x.nome]));
    const pat = safe(() => patOn(c) ? PATS[+c.patamar][0] : "", "");
    const portrait = img(c.retrato);
    const field = (lab, val, cls) => `<div class="fs-field ${cls || ""}"><small>${e(lab)}</small><span>${e(val)}</span></div>`;
    const line = (txt, sub, pic) => `<div class="fs-line">${pic ? `<img src="${pic}" alt="">` : ""}<b>${e(txt)}</b>${sub ? ` <em>${e(sub)}</em>` : ""}</div>`;
    const lines = (arr, min) => arr.join("") + Array.from({ length: Math.max(0, min - arr.length) }, () => '<div class="fs-line"></div>').join("");

    const der = [
      ["Ações", d.acoes], ["Vida", fmt(cur.vida, d.vida)], ["Defesa", def + (arm ? ` (armadura +${arm})` : "")],
      ["Bônus corpo a corpo", d.bonus ? "+d" + d.bonus : "—"],
      [d.trackNome || "Sanidade", c.modulo === "slasher" ? "Medo" : fmt(cur.track, d.track)],
      [d.pmNome || "PM", fmt(cur.sorte, d.sorte)], ["Sorte", fmt(cur.luck, d.luck)],
      ["Carga (Espaços)", safe(() => invLoad(c) + " / " + d.carga, d.carga)], ["Crédito (PC)", cur.pr ?? d.recursos],
      ["XP", `${c.xpTotal || 0} (livre ${safe(() => xpFree(c), 0)})`]
    ];
    if (d.extra) der.push([d.extra.nome, fmt(cur.extra, d.extra.max)]);

    return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(c.nome || "Ficha")} — Full House</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=${th.g}&family=Lora:ital,wght@0,400;0,600;1,400&family=Poppins:wght@500;600;700&display=swap" rel="stylesheet">
<style>
:root{--ac:${th.ac};--ac2:${th.ac2};--fh:${th.fh};--ink:#1c1b19;--muted:#5f5b52;--rule:#d8cfb9;--paper:#f4efe3;--card:#fffdf8;--label:Poppins,'Helvetica Neue',Arial,sans-serif;--body:Lora,Georgia,serif;color-scheme:light only}
*{box-sizing:border-box}
html{background:#d9d2c2}
body{margin:0;font:12px/1.35 var(--body);color:var(--ink)}
.bar{position:sticky;top:0;z-index:2;display:flex;gap:10px;justify-content:center;flex-wrap:wrap;padding:10px;background:#1c1b19}
.bar button{font:600 15px var(--label);min-height:44px;padding:0 20px;border-radius:10px;border:0;cursor:pointer;background:var(--ac);color:#fff}
.bar button.g{background:#3a3833}
.page{width:210mm;min-height:297mm;margin:16px auto;background:var(--paper);padding:10mm;box-shadow:0 6px 30px rgba(0,0,0,.25);position:relative;overflow:hidden}
.page::before{content:"${th.mark}";position:absolute;right:-8mm;bottom:-22mm;font-size:120mm;line-height:1;color:var(--ac);opacity:.05;font-family:var(--fh)}
.fsheet{position:relative;border:2px solid var(--ac);border-radius:10px;padding:12px 14px;background:var(--card)}
.hd{display:flex;gap:14px;align-items:stretch;margin-bottom:6px}
.hd .pt{width:30mm;height:38mm;flex:none;border:1.5px solid var(--ac);border-radius:8px;overflow:hidden;background:#efe8d6;display:flex;align-items:center;justify-content:center;color:var(--ac);font:700 34px var(--fh)}
.hd .pt img{width:100%;height:100%;object-fit:cover}
.hd .main{flex:1;min-width:0;display:flex;flex-direction:column}
.band{display:flex;justify-content:space-between;align-items:baseline;gap:10px;border-bottom:2px solid var(--ac);padding-bottom:4px;margin-bottom:6px}
.band h1{font:700 26px/1.05 var(--fh);margin:0;color:var(--ac);overflow-wrap:anywhere}
.band .md{font:600 10px var(--label);letter-spacing:.18em;text-transform:uppercase;color:var(--ac2);white-space:nowrap}
.fs-top{display:grid;grid-template-columns:2fr 1fr;gap:6px 12px}
h4{font:700 10px var(--label);letter-spacing:.14em;text-transform:uppercase;color:var(--ac);margin:10px 0 4px;display:flex;align-items:center;gap:8px}
h4::after{content:"";flex:1;height:1px;background:var(--rule)}
h4 small{color:var(--muted);letter-spacing:0;text-transform:none;font-weight:500}
.fs-field{display:flex;flex-direction:column;min-width:0}
.fs-field small{color:var(--muted);font:500 8.5px var(--label);text-transform:uppercase;letter-spacing:.08em}
.fs-field span{border-bottom:1px solid var(--ink);min-height:18px;font-size:13px;font-weight:600;padding-top:1px;overflow-wrap:anywhere}
.fs-cols{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.fs-attrs{display:grid;grid-template-columns:repeat(4,1fr);gap:5px}
.fs-attr{border:1px solid var(--ac);border-radius:6px;padding:3px;text-align:center;display:flex;flex-direction:column}
.fs-attr b{font:700 11px var(--label);color:var(--ac)}
.fs-attr small{font-size:8.5px;color:var(--muted)}
.fs-attr .v{font:700 20px/1.1 var(--fh)}
.fs-attr .v em{font:500 9px var(--label);color:var(--muted);font-style:normal;margin-left:3px}
.fs-der{display:grid;grid-template-columns:1fr 1fr;gap:5px 10px}
.fs-row{display:flex;align-items:center;gap:6px;border-bottom:1px dotted var(--rule);padding:1.5px 0}
.fs-row span:first-child{flex:1;min-width:0}
.fs-row .die{font:600 9px var(--label);color:var(--ac2);width:34px;text-align:right}
.fs-row.dim span:first-child{color:var(--muted)}
.fs-track{display:flex;justify-content:space-between;align-items:center}
.fs-track small{font:500 9px var(--label);text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
.dots{display:inline-flex;gap:3px}
.dots i{width:9px;height:9px;border-radius:50%;border:1.2px solid var(--ac);display:inline-block}
.dots i.on{background:var(--ac)}
.fs-line{border-bottom:1px solid var(--rule);min-height:17px;padding:1px 0;display:flex;align-items:center;gap:6px;font-size:11.5px}
.fs-line b{font-weight:600}
.fs-line em{color:var(--muted);font-size:10.5px}
.fs-line img{width:15px;height:15px;object-fit:cover;border-radius:3px}
.mc{border:1px solid var(--rule);border-left:3px solid var(--ac);border-radius:4px;padding:3px 7px;margin-bottom:4px}
.mc b{font:700 11.5px var(--fh);color:var(--ink)}
.mc small{display:block;font:500 8px var(--label);text-transform:uppercase;letter-spacing:.12em;color:var(--ac2)}
.mc p{margin:1px 0 0;font-size:10px;color:var(--muted)}
.notes{white-space:pre-wrap;font-size:11px;border-bottom:1px solid var(--rule);min-height:34px;padding:2px 0}
.fhdata{font:3px/1.1 'Courier New',Courier,monospace;font-variant-ligatures:none;color:var(--paper);white-space:nowrap;overflow:hidden;margin-top:2mm;user-select:all}
.foot{display:flex;justify-content:space-between;margin-top:6px;font:500 8.5px var(--label);letter-spacing:.14em;text-transform:uppercase;color:var(--muted)}
@page{size:A4;margin:0}
@media print{html,body{background:var(--paper)}.bar{display:none}.page{margin:0;box-shadow:none;width:auto;min-height:0}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}.mc,.fs-attr,.fs-row,.fs-line{break-inside:avoid}}
@media screen and (max-width:820px){.page{transform-origin:top left;margin:8px}}
</style></head><body>
<div class="bar"><button onclick="window.print()">Imprimir / Salvar PDF</button><button class="g" onclick="window.close()">Fechar</button></div>
<div class="page"><div class="fsheet">
  <div class="hd"><div class="pt">${portrait ? `<img src="${portrait}" alt="">` : e((c.nome || "?").charAt(0).toUpperCase())}</div>
    <div class="main"><div class="band"><h1>${e(c.nome || "Sem nome")}</h1><span class="md">${e(m.nome)} ${th.mark}${pat ? " · " + e(pat) : ""}</span></div>
      <div class="fs-top">${field("Conceito", c.conceito)}${field("Jogador", c.jogador)}${field("Aparência", c.aparencia)}${field("Módulo", m.nome)}</div></div></div>
  <div class="fs-cols">
    <div>
      <h4>Atributos</h4><div class="fs-attrs">${ATTRS.map(([k, n]) => `<div class="fs-attr"><b>${k}</b><small>${e(n)}</small><span class="v">${c.attrs[k]}<em>d${DICE[c.attrs[k]]}</em></span></div>`).join("")}</div>
      <h4>Derivados</h4><div class="fs-der">${der.map(([a, b]) => field(a, b)).join("")}</div>
      <h4>Vida e Dor</h4><div class="fs-track"><small>Dor (PD) — a cada ${lim}, −1 Vida</small>${dots(cur.dor || 0, lim)}</div>
      <h4>Habilidades</h4>${lines(habs.map(h => line(h.nome)), 3)}
      <h4>Especializações</h4>${lines(specs.map(s => line(s.nome, s.pericia)), 3)}
    </div>
    <div>
      <h4>Perícias <small>(0 a 6)</small></h4><div class="fs-skills">${sk.filter(s => !s.mod).map(skRow).join("")}</div>
      ${sk.some(s => s.mod) ? `<h4>${e(m.nome)}</h4><div class="fs-skills">${sk.filter(s => s.mod).map(skRow).join("")}</div>` : ""}
      <h4>Módulo</h4>${mods.length ? mods.map(x => `<div class="mc">${x.l ? `<small>${e(x.l)}</small>` : ""}<b>${e(x.t)}</b>${x.d ? `<p>${e(x.d.length > 180 ? x.d.slice(0, 177) + "…" : x.d)}</p>` : ""}</div>`).join("") : lines([], 3)}
    </div>
  </div>
  <div class="fs-cols">
    <div><h4>Armas</h4>${lines(armas.map(x => line(x.nome, [x.dano, x.prop].filter(Boolean).join(" · "), img(x.img))), 4)}</div>
    <div><h4>Equipamento</h4>${lines(eqs.map(x => line(x.nome, x.prop, img(x.img))), 4)}${c.equip ? `<div class="notes">${e(c.equip)}</div>` : ""}</div>
  </div>
  <h4>Magias, Técnicas, Feitiços ou Implantes · Notas</h4>
  ${extras.length ? lines(extras.map(([k, v]) => line(v, k)), 0) : ""}
  <div class="notes">${e(c.notas || "")}</div>
  <div class="foot"><span>Full House · este PDF pode ser importado de volta no site</span><span>${e(m.nome)} ${th.mark}</span></div>
</div>
<div class="fhdata" aria-hidden="true">${data.lines.map(l => `<div>${l}</div>`).join("")}</div>
</div>
<script type="application/json" id="fh-ficha">${data.json.replace(/</g, "\\u003c")}</script>
<script>
(function(){var p=document.querySelector('.page');function fit(){if(innerWidth<820){var s=(innerWidth-16)/p.offsetWidth;p.style.transform='scale('+s+')';p.style.marginBottom=(-(1-s)*p.offsetHeight+8)+'px'}else{p.style.transform='';p.style.marginBottom=''}}addEventListener('resize',fit);fit();addEventListener('beforeprint',function(){p.style.transform='';p.style.marginBottom=''});addEventListener('afterprint',fit);})();
</script>
</body></html>`;
  }

  /* ---- dados da ficha escondidos no PDF (texto minúsculo da cor do papel) ----
     Linhas "FHV1|total|z~" e "FH|n|base64~". z=1: comprimido (deflate-raw). */
  const b64 = u8 => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = t => Uint8Array.from(atob(t), ch => ch.charCodeAt(0));
  async function pipe(u8, Stream, mode) { const st = new Blob([u8]).stream().pipeThrough(new Stream(mode)); return new Uint8Array(await new Response(st).arrayBuffer()); }
  async function encode(c) {
    const copy = Object.assign({}, c); delete copy.log;
    const json = JSON.stringify(copy);
    let u8 = new TextEncoder().encode(json), z = 0;
    if (typeof CompressionStream === "function") { try { u8 = await pipe(u8, CompressionStream, "deflate-raw"); z = 1; } catch (x) { u8 = new TextEncoder().encode(json); z = 0; } }
    const t = b64(u8), parts = t.match(/.{1,110}/g) || [];
    return { json, lines: [`FHV1|${parts.length}|${z}~`].concat(parts.map((p, i) => `FH|${i}|${p}~`)) };
  }
  async function decodeText(text) {
    const flat = String(text).replace(/\s+/g, "");
    const h = /FHV1\|(\d+)\|(\d)~/.exec(flat); if (!h) return null;
    const n = +h[1], z = h[2] === "1", got = [];
    const re = /FH\|(\d+)\|([A-Za-z0-9+\/=]+)~/g; let m;
    while ((m = re.exec(flat))) got[+m[1]] = m[2];
    for (let i = 0; i < n; i++) if (!got[i]) throw new Error("dados incompletos no PDF");
    let u8 = unb64(got.slice(0, n).join(""));
    if (z) u8 = await pipe(u8, DecompressionStream, "deflate-raw");
    return new TextDecoder().decode(u8);
  }
  async function pdfText(file) {
    const lib = await import("https://cdn.jsdelivr.net/npm/pdfjs-dist@4/legacy/build/pdf.min.mjs");
    lib.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4/legacy/build/pdf.worker.min.mjs";
    const pdf = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    let out = "";
    for (let p = 1; p <= pdf.numPages; p++) { const tc = await (await pdf.getPage(p)).getTextContent(); out += tc.items.map(i => i.str || "").join("") + "\n"; }
    return out;
  }
  window.fhDecodeText = decodeText;
  // Importar: aceita o PDF (ou a página .html) gerado pelo botão Imprimir
  document.addEventListener("change", async ev => {
    const t = ev.target; if (!t || t.id !== "impFile" || !t.files || !t.files[0]) return;
    const f = t.files[0], isPdf = /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name), isHtml = /html/i.test(f.type) || /\.html?$/i.test(f.name);
    if (!isPdf && !isHtml) return; // .json/.txt: a ferramenta cuida
    ev.stopPropagation();
    const err = document.getElementById("impErr"), ta = document.getElementById("impText");
    err.textContent = "Lendo a ficha…";
    try {
      let json = null;
      if (isHtml) {
        const txt = await f.text();
        const m = /<script type="application\/json" id="fh-ficha">([\s\S]*?)<\/script>/.exec(txt);
        json = m ? m[1] : await decodeText(txt);
      } else json = await decodeText(await pdfText(f));
      if (!json) throw new Error("sem dados");
      JSON.parse(json);
      ta.value = json; err.textContent = "";
      const btn = document.querySelector('[data-act="doImport"]'); if (btn) btn.click();
    } catch (x) {
      console.error(x);
      err.textContent = /fetch|import|Failed/i.test(String(x && x.message)) ? "Sem internet para ler o PDF. Tente de novo conectado." :
        "Esse PDF não tem os dados da ficha. Só dá para importar PDFs gerados pelo botão Imprimir desta versão do site.";
    }
  }, true);

  window.fhPrint = async function (c) {
    if (!c) return;
    const w = window.open("", "_blank"); // abre já, no clique (senão o navegador bloqueia)
    let html;
    try { html = build(c, await encode(c)); } catch (err) { console.error(err); if (w) w.close(); alert("Não foi possível montar a ficha para imprimir."); return; }
    if (!w) {
      // popup bloqueado: baixa o arquivo
      const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([html], { type: "text/html" }));
      a.download = (c.nome || "ficha").replace(/[^\p{L}\p{N} _-]/gu, "").trim() + ".html"; document.body.appendChild(a); a.click(); a.remove();
      return;
    }
    w.document.open(); w.document.write(html); w.document.close();
  };

  document.addEventListener("click", ev => {
    const b = ev.target.closest("[data-fhprint]"); if (!b) return;
    ev.preventDefault(); ev.stopPropagation();
    window.fhPrint(typeof C === "function" ? C() : null);
  }, true);
})();
