/* PedeAÍ · carrega o cardápio e os dados do restaurante e só então inicia o app.js.
   - cardapio_publico: preço, limite e disponibilidade dos itens;
   - restaurantes_publicos: nome, logo, cores, categorias que vende, formas de pagamento e horário.
   Se algo falhar, o app usa os valores embutidos (cores padrão, todas as categorias). */
(function () {
  "use strict";
  var CFG = window.PEDEAI_CONFIG || {};
  var q = new URLSearchParams(location.search);
  var slug = (q.get("r") || CFG.restaurante || "").toLowerCase();
  var DIAS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

  function iniciar() {
    var s = document.createElement("script");
    s.src = "app.js";
    document.body.appendChild(s);
  }

  /* ---------------- horário de funcionamento (fuso de Brasília) ---------------- */
  function agora() {
    try {
      var partes = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
      var v = function (t) { for (var i = 0; i < partes.length; i++) if (partes[i].type === t) return partes[i].value; return ""; };
      return { dia: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(v("weekday")), min: Number(v("hour")) * 60 + Number(v("minute")) };
    } catch (e) { var d = new Date(); return { dia: d.getDay(), min: d.getHours() * 60 + d.getMinutes() }; }
  }
  function minutos(s) { var p = String(s).split(":"); return Number(p[0]) * 60 + Number(p[1]); }
  function dentro(h, a) {
    var hoje = h[a.dia], ontem = h[(a.dia + 6) % 7];
    if (hoje && hoje.aberto) { var x = minutos(hoje.abre), f = minutos(hoje.fecha); if (x < f ? (a.min >= x && a.min < f) : a.min >= x) return true; }
    if (ontem && ontem.aberto) { var x2 = minutos(ontem.abre), f2 = minutos(ontem.fecha); if (f2 <= x2 && a.min < f2) return true; }
    return false;
  }
  function proxima(h, a) {
    for (var d = 0; d < 8; d++) {
      var dia = (a.dia + d) % 7, it = h[dia];
      if (!it || !it.aberto) continue;
      if (d === 0 && minutos(it.abre) <= a.min) continue;
      return (d === 0 ? "hoje" : d === 1 ? "amanhã" : DIAS[dia]) + " às " + it.abre;
    }
    return "";
  }
  /* { fechado: boolean, texto: string } para a faixa do topo */
  window.pedeaiHorario = function (r) {
    if (r.aberto === false) return { fechado: true, texto: "fechado no momento" };
    var h = r.horario;
    if (!Array.isArray(h) || h.length !== 7) return { fechado: false, texto: "" };
    var a = agora();
    if (r.usar_horario && !dentro(h, a)) { var p = proxima(h, a); return { fechado: true, texto: "fora do horário" + (p ? " · abre " + p : "") }; }
    var hoje = h[a.dia];
    return { fechado: false, texto: hoje && hoje.aberto ? "hoje " + hoje.abre + " às " + hoje.fecha : "" };
  };

  /* ---------------- cores: tema do restaurante ---------------- */
  function rgb(hex) { var n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  function hslDe(hex) {
    var c = rgb(hex).map(function (v) { return v / 255; }), mx = Math.max(c[0], c[1], c[2]), mn = Math.min(c[0], c[1], c[2]), l = (mx + mn) / 2, h = 0, s = 0;
    if (mx !== mn) {
      var d = mx - mn;
      s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      h = mx === c[0] ? (c[1] - c[2]) / d + (c[1] < c[2] ? 6 : 0) : mx === c[1] ? (c[2] - c[0]) / d + 2 : (c[0] - c[1]) / d + 4;
      h *= 60;
    }
    return { h: h, s: s * 100, l: l * 100 };
  }
  function hsl(h, s, l) { return "hsl(" + Math.round(h) + " " + Math.round(s) + "% " + Math.round(l) + "%)"; }
  function luminancia(hex) {
    var c = rgb(hex).map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  var HEX = /^#[0-9a-fA-F]{6}$/;
  function aplicarTema(principal, destaque) {
    var st = document.documentElement.style;
    if (principal && HEX.test(principal)) {
      var c = hslDe(principal), sat = Math.min(c.s, 80);
      st.setProperty("--uva", principal);
      st.setProperty("--uva-press", hsl(c.h, c.s, Math.max(8, c.l * 0.78)));
      st.setProperty("--uva-soft", hsl(c.h, Math.min(c.s, 90), 93));
      st.setProperty("--on-uva", 1.05 / (luminancia(principal) + 0.05) >= 3 ? "#ffffff" : "#1a1a1a");
      st.setProperty("--focus", principal);
      st.setProperty("--paper", hsl(c.h, Math.min(c.s, 70), 97.5));
      st.setProperty("--paper-2", hsl(c.h, Math.min(c.s, 55), 94.5));
      st.setProperty("--paper-3", hsl(c.h, Math.min(c.s, 45), 90));
      st.setProperty("--line", hsl(c.h, Math.min(c.s, 40), 91));
      st.setProperty("--line-2", hsl(c.h, Math.min(c.s, 35), 83));
      st.setProperty("--ink", hsl(c.h, Math.min(c.s, 40), 12));
      st.setProperty("--ink-2", hsl(c.h, Math.min(c.s, 22), 31));
      st.setProperty("--ink-3", hsl(c.h, Math.min(c.s, 14), 50));
      st.setProperty("--noite", hsl(c.h, Math.min(c.s, 55), 9));
      st.setProperty("--noite-2", hsl(c.h, Math.min(c.s, 50), 14));
      st.setProperty("--noite-3", hsl(c.h, Math.min(c.s, 42), 21));
      st.setProperty("--on-noite", hsl(c.h, sat, 96));
      st.setProperty("--on-noite-2", hsl(c.h, Math.min(c.s, 22), 76));
    }
    if (destaque && HEX.test(destaque)) {
      var d = hslDe(destaque);
      st.setProperty("--lima", destaque);
      st.setProperty("--lima-soft", hsl(d.h, Math.min(d.s, 85), 90));
    }
  }

  /* ---------------- marca: logo e nome no topo ---------------- */
  function aplicarMarca(r) {
    var marca = document.querySelector(".marca");
    if (!marca || !r.nome) return;
    var nome = document.createElement("span");
    nome.className = "marca__nome"; nome.textContent = r.nome;
    if (r.logo_url) {
      marca.replaceChildren();
      var img = document.createElement("img");
      img.className = "marca__logo"; img.alt = ""; img.src = r.logo_url;
      marca.appendChild(img);
    } else {
      Array.prototype.slice.call(marca.childNodes).forEach(function (n) { if (n.nodeType === 3 || (n.classList && n.classList.contains("ai"))) marca.removeChild(n); });
    }
    marca.appendChild(nome);
    document.title = r.nome + " · Faça seu pedido";
  }

  /* nome do restaurante no cabeçalho de cada card (Pizza, Massas, Hamburger, Xis) */
  function aplicarNomeNosCards(r) {
    if (!r.nome) return;
    Array.prototype.slice.call(document.querySelectorAll(".app__casa")).forEach(function (e) { e.textContent = r.nome; });
  }

  /* ---------------- categorias que o restaurante vende ---------------- */
  function aplicarCategorias(cats) {
    var ordem = [["pizza", "slidePizza"], ["massa", "slideMassa"], ["hamburguer", "slideLanche"], ["xis", "slideXis"]];
    var tabs = document.querySelectorAll("#carrosselNav .carrossel-tab"), dots = document.querySelectorAll("#carrosselDots .carrossel-dot");
    var visiveis = 0, primeiro = -1;
    ordem.forEach(function (par, i) {
      var ok = cats.indexOf(par[0]) >= 0, slide = document.getElementById(par[1]);
      [slide, tabs[i], dots[i]].forEach(function (e) {
        if (!e) return;
        /* "important" é necessário: o style.css força display:flex !important nos slides do carrossel */
        if (ok) e.style.removeProperty("display"); else e.style.setProperty("display", "none", "important");
      });
      if (ok) { visiveis++; if (primeiro < 0) primeiro = i; }
    });
    tabs.forEach(function (t, i) { t.classList.toggle("carrossel-tab--active", i === primeiro); t.setAttribute("aria-selected", i === primeiro ? "true" : "false"); });
    dots.forEach(function (d, i) { d.classList.toggle("carrossel-dot--active", i === primeiro); });
    if (visiveis <= 1) {
      var nav = document.getElementById("carrosselNav"), pontos = document.getElementById("carrosselDots");
      if (nav) nav.style.display = "none";
      if (pontos) pontos.style.display = "none";
    }
  }

  /* ---------------- formas de pagamento aceitas ---------------- */
  function aplicarPagamentos(lista) {
    var primeiro = null;
    ["dinheiro", "pix", "cartao"].forEach(function (v) {
      var radio = document.querySelector('input[name="pagamento"][value="' + v + '"]');
      if (!radio) return;
      var ok = lista.indexOf(v) >= 0, rotulo = radio.closest("label");
      if (rotulo) rotulo.style.display = ok ? "" : "none";
      radio.disabled = !ok;
      if (ok && !primeiro) primeiro = v;
    });
    if (primeiro) window.PEDEAI_PAGAMENTO_PADRAO = primeiro;
  }

  function aplicarRestaurante(r) {
    window.PEDEAI_RESTAURANTE = r;
    aplicarTema(r.cor_principal, r.cor_destaque);
    aplicarMarca(r);
    aplicarNomeNosCards(r);
    if (Array.isArray(r.categorias) && r.categorias.length) aplicarCategorias(r.categorias);
    if (Array.isArray(r.pagamentos) && r.pagamentos.length) aplicarPagamentos(r.pagamentos);
  }

  if (window.PEDEAI_DEMO === true || CFG.modo !== "producao" || !CFG.apiUrl || !CFG.anonKey || !/^[a-z0-9-]{1,60}$/.test(slug)) {
    iniciar();
    return;
  }

  var ctl = new AbortController();
  var limite = setTimeout(function () { ctl.abort(); }, 4000); /* não deixa o cliente esperando */
  var base = CFG.apiUrl.replace(/\/$/, "") + "/rest/v1/";
  function buscar(caminho) {
    return fetch(base + caminho + "&slug=eq." + encodeURIComponent(slug), {
      headers: { apikey: CFG.anonKey, Authorization: "Bearer " + CFG.anonKey },
      signal: ctl.signal
    }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
  }
  Promise.all([
    buscar("cardapio_publico?select=grupo,ref_id,preco,max_qtd"),
    buscar("restaurantes_publicos?select=*"),
    buscar("sabores_publicos?select=id,nome,ings,opc&order=ordem.asc,nome.asc")
  ]).then(function (res) {
    if (Array.isArray(res[2])) window.PEDEAI_SABORES = res[2];   /* lista vazia = o restaurante não tem sabores prontos; erro = usa os padrões */
    if (Array.isArray(res[0]) && res[0].length) window.PEDEAI_CARDAPIO = res[0];
    if (Array.isArray(res[1]) && res[1][0]) { try { aplicarRestaurante(res[1][0]); } catch (e) { } }
  }).then(function () { clearTimeout(limite); iniciar(); });
})();