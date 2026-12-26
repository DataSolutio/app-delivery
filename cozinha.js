/* PedeAÍ · painel da cozinha
   - Login da equipe (Supabase Auth) e pedidos em tempo real (Realtime), filtrados pelo restaurante.
   - A segurança real está no banco (RLS): mesmo que alguém abra esta página, só vê o que a conta permite.
   - TODO texto vindo de pedidos é inserido com textContent (nunca innerHTML): o cliente digita esses campos. */
(function () {
  "use strict";
  const CFG = Object.assign({ restaurante: "demo", apiUrl: "", anonKey: "" }, window.PEDEAI_CONFIG || {});
  { const r = (new URLSearchParams(location.search).get("r") || "").toLowerCase(); if (/^[a-z0-9-]{1,60}$/.test(r)) CFG.restaurante = r; }
  const DEMO = new URLSearchParams(location.search).has("demo") || !(CFG.apiUrl && CFG.anonKey && window.supabase);

  const $ = (s, e) => (e || document).querySelector(s);
  const reais = v => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const num = n => "#" + String(n).padStart(4, "0");
  const el = (tag, cls, txt) => { const n = document.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; };
  const FINAIS = ["entregue", "cancelado"];

  const COLUNAS = [
    { status: "recebido", titulo: "Novos" },
    { status: "em_preparo", titulo: "Em preparo" },
    { status: "pronto", titulo: "Prontos" },
    { status: "saiu_entrega", titulo: "Saiu para entrega" }
  ];
  function proximo(o) {
    if (o.status === "recebido") return { status: "em_preparo", rotulo: "Iniciar preparo" };
    if (o.status === "em_preparo") return { status: "pronto", rotulo: "Marcar como pronto" };
    if (o.status === "pronto") return o.tipo_entrega === "entrega"
      ? { status: "saiu_entrega", rotulo: "Saiu para entrega" } : { status: "entregue", rotulo: "Entregue ao cliente" };
    if (o.status === "saiu_entrega") return { status: "entregue", rotulo: "Entregue" };
    return null;
  }

  let sb = null, usuario = null, restId = null, restNome = "", canal = null;
  const pedidos = new Map();   /* id → pedido (com order_items) */
  const novos = new Set();     /* ids ainda não "vistos": destacados e com alerta */
  let primeiraCarga = true, somLigado = true, audioCtx = null;

  /* ---------------------------------------------------------------- som e título */
  document.addEventListener("click", function () {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === "suspended") audioCtx.resume();
    } catch (e) { }
  });
  function alertaSonoro() {
    if (!somLigado || !audioCtx) return;
    [660, 880, 660].forEach(function (f, i) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain(), t = audioCtx.currentTime + i * 0.18;
      o.type = "sine"; o.frequency.value = f; o.connect(g); g.connect(audioCtx.destination);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      o.start(t); o.stop(t + 0.17);
    });
  }
  $("#btnSom").addEventListener("click", function () {
    somLigado = !somLigado;
    this.textContent = somLigado ? "🔔 Som: ligado" : "🔕 Som: desligado";
  });
  function marcarNovo(id) {
    novos.add(id);
    if (!$("#cardapio").hidden) $("#abaPedidos").dataset.novo = "1";
    alertaSonoro();
    try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch (e) { }
  }

  /* ---------------------------------------------------------------- tela */
  function minutos(o) { return Math.max(0, Math.floor((Date.now() - new Date(o.criado_em).getTime()) / 60000)); }
  function aviso(msg) { const a = $("#aviso"); a.textContent = msg || ""; a.hidden = !msg; if (msg) setTimeout(() => { a.hidden = true; }, 6000); }

  function linha(rot, val, cls) {
    const p = el("p", "cartao__linha" + (cls ? " " + cls : ""));
    p.appendChild(el("span", "cartao__rot", rot));
    p.appendChild(el("span", null, val));
    return p;
  }
  function pagamentoTexto(o) {
    const nome = { dinheiro: "Dinheiro", pix: "Pix", cartao: "Cartão" }[o.pagamento] || o.pagamento;
    return o.pagamento === "dinheiro" && o.troco_para ? nome + " · troco para " + reais(o.troco_para) : nome;
  }
  function enderecoTexto(e) {
    if (!e) return "";
    return [e.rua + ", " + e.numero, e.bairro, e.complemento, e.cep ? "CEP " + e.cep : ""].filter(Boolean).join(" · ");
  }

  /* ---------------------------------------------------------------- itens do pedido em blocos */
  const nomes = new Map();   /* "grupo:ref_id" → nome do cardápio */
  async function carregarNomes() {
    if (DEMO) { DEMO_MENU.forEach(i => nomes.set(i.grupo + ":" + i.ref_id, i.nome)); return; }
    const { data } = await sb.from("menu_items").select("grupo, ref_id, nome").eq("restaurant_id", restId);
    (data || []).forEach(i => nomes.set(i.grupo + ":" + i.ref_id, i.nome));
  }
  const nomeDe = (grupo, id) => nomes.get(grupo + ":" + id) || String(id).replace(/-/g, " ");
  const listaDe = (grupo, mapa) => Object.entries(mapa || {}).map(([id, q]) => nomeDe(grupo, id).toLowerCase() + (q > 1 ? " ×" + q : ""));
  const TIPOS = { pizza: "Pizza", xis: "Xis", lanche: "Hambúrguer", massa: "Massa" };
  const variasCategorias = () => categoriasRest().length > 1;

  /* "Calabresa + bacon, sem cebola" → nome, extras e retiradas. Usa os campos mais/menos quando o pedido os tem. */
  function lerSabor(rotulo, dados) {
    const t = String(rotulo || "");
    const i = t.search(/ \+ |, sem /);
    const nome = (i < 0 ? t : t.slice(0, i)) || "Personalizada";
    if (dados && (dados.mais || dados.menos)) return { nome: nome, mais: dados.mais || [], menos: dados.menos || [], cortado: false };
    const resto = i < 0 ? "" : t.slice(i);
    const j = resto.indexOf(", sem ");
    const mais = resto.startsWith(" + ") ? resto.slice(3, j < 0 ? undefined : j) : "";
    const menos = j < 0 ? "" : resto.slice(j + 6);
    const partes = x => x ? x.split(", ").filter(Boolean) : [];
    return { nome: nome, mais: partes(mais), menos: partes(menos), cortado: t.length >= 60 };   /* o servidor corta o rótulo em 60 */
  }

  /* Transforma o item gravado em uma estrutura única, usada pelo cartão e pela comanda. null = sem config (mostra o texto) */
  function estrutura(it) {
    const c = it.config;
    if (!c) return null;
    const tipo = it.tipo || (c.tamanho ? "pizza" : c.pao ? "lanche" : c.molho ? "massa" : "xis");
    const r = { tipo: tipo, qtd: it.qtd || 1, tamanho: "", titulo: "", partes: [], borda: "" };
    if (tipo === "pizza") {
      r.tamanho = c.tamanho;
      const setores = c.setores || [{ sabor: c.sabor, ingredientes: c.ingredientes, mais: c.mais, menos: c.menos }];
      r.titulo = setores.length > 1 ? setores.length + " sabores" : "1 sabor";
      r.partes = setores.map(s => Object.assign(lerSabor(s.sabor, s), { ings: listaDe("pizza.ingrediente", s.ingredientes) }));
      r.borda = (c.borda || []).map(id => nomeDe("pizza.borda", id)).join(" + ");
    } else if (tipo === "xis") {
      const s = lerSabor(c.sabor || "Xis prensado", c);
      r.titulo = s.nome;
      r.partes = [Object.assign(s, { nome: "", ings: listaDe("xis.ingrediente", c.camadas) })];
    } else if (tipo === "lanche") {
      r.titulo = nomeDe("lanche.pao", c.pao);
      r.partes = [{ nome: "", mais: [], menos: [], ings: listaDe("lanche.ingrediente", c.camadas) }];
    } else if (tipo === "massa") {
      r.titulo = nomeDe("massa.tipo", c.tipo_massa) + " ao " + nomeDe("massa.molho", c.molho).toLowerCase();
      r.partes = [{ nome: "", mais: [], menos: [], ings: listaDe("massa.ingrediente", c.ingredientes)
        .concat(listaDe("massa.finalizacao", c.finalizacoes).map(n => n + " (finalização)")) }];
    } else return null;
    return r;
  }

  /* fatias numeradas, na mesma posição do app do cliente: a 1ª começa no topo, sentido horário */
  function desenhoFatias(k) {
    const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg");
    const add = (tag, attrs) => { const n = document.createElementNS(NS, tag); Object.keys(attrs).forEach(a => n.setAttribute(a, attrs[a])); svg.appendChild(n); return n; };
    svg.setAttribute("viewBox", "-32 -32 64 64"); svg.setAttribute("class", "fatias"); svg.setAttribute("aria-hidden", "true");
    add("circle", { r: 30 });
    for (let i = 0; i < k; i++) {
      const a = -Math.PI / 2 + i * 2 * Math.PI / k, m = a + Math.PI / k;
      add("line", { x1: 0, y1: 0, x2: 30 * Math.cos(a), y2: 30 * Math.sin(a) });
      add("text", { x: 16 * Math.cos(m), y: 16 * Math.sin(m) }).textContent = String(i + 1);
    }
    return svg;
  }

  function blocoItem(it, compacto) {
    const e = estrutura(it);
    const li = el("li", "pedido-item");
    if (!e) { li.textContent = it.descricao + (it.qtd > 1 ? " ×" + it.qtd : ""); return li; }
    li.classList.add("cat-" + e.tipo);
    const cab = el("div", "pedido-item__cab");
    if (e.qtd > 1) cab.appendChild(el("span", "pedido-item__tam", e.qtd + "×"));
    if (e.tamanho) cab.appendChild(el("span", "pedido-item__tam", e.tamanho));
    const tit = el("div", "pedido-item__tit");
    tit.appendChild(el("span", "pedido-item__tipo", TIPOS[e.tipo]));
    tit.appendChild(el("strong", null, e.titulo));
    cab.appendChild(tit);
    if (!compacto && e.partes.length > 1) cab.appendChild(desenhoFatias(e.partes.length));
    li.appendChild(cab);
    if (compacto) {
      if (e.tipo === "pizza") li.appendChild(el("div", "parte__ings", e.partes.map(p => p.nome).join(" · ")));
      return li;
    }
    e.partes.forEach(function (p, i) {
      const linha = el("div", "parte");
      if (e.partes.length > 1) linha.appendChild(el("span", "parte__num", String(i + 1)));
      const corpo = el("div");
      if (p.nome) corpo.appendChild(el("div", "parte__nome", p.nome));
      p.menos.forEach(x => corpo.appendChild(el("span", "mod mod--sem", "Sem " + x)));
      p.mais.forEach(x => corpo.appendChild(el("span", "mod mod--mais", "+ " + x)));
      if (p.cortado) corpo.appendChild(el("span", "mod mod--sem", "Nome cortado: confira os ingredientes"));
      if (e.tipo === "pizza") corpo.appendChild(el("div", "parte__ings", p.ings.join(", ") || "só molho"));
      else {
        const u = el("ul", "parte__lista");
        (p.ings.length ? p.ings : ["só o pão"]).forEach(x => u.appendChild(el("li", null, x)));
        corpo.appendChild(u);
      }
      linha.appendChild(corpo); li.appendChild(linha);
    });
    if (e.borda) li.appendChild(el("div", "borda-aviso", "Borda: " + e.borda));
    return li;
  }

  const tiposDoPedido = o => [...new Set((o.order_items || []).map(it => (estrutura(it) || {}).tipo).filter(Boolean))];
  function resumoPedido(o) {
    const n = {};
    (o.order_items || []).forEach(it => { const t = (estrutura(it) || {}).tipo || "item"; n[t] = (n[t] || 0) + (it.qtd || 1); });
    const PL = { pizza: ["pizza", "pizzas"], xis: ["xis", "xis"], lanche: ["hambúrguer", "hambúrgueres"], massa: ["massa", "massas"], item: ["item", "itens"] };
    const total = Object.values(n).reduce((a, b) => a + b, 0);
    return total > 1 ? Object.entries(n).map(([t, q]) => q + " " + PL[t][q > 1 ? 1 : 0]).join(" · ") : "";
  }

  function cartao(o) {
    const min = minutos(o);
    const c = el("article", "cartao cartao--" + o.status);
    if (novos.has(o.id)) c.classList.add("novo");
    if (["recebido", "em_preparo"].includes(o.status)) c.classList.add(min >= 25 ? "atraso" : min >= 15 ? "atencao" : "ok");

    if (variasCategorias()) {
      const tipos = tiposDoPedido(o);
      if (tipos.length) {
        const faixa = el("div", "cartao__faixa");
        tipos.forEach(t => faixa.appendChild(el("span", "cat-" + t, TIPOS[t])));
        c.appendChild(faixa);
      }
    }

    const cab = el("div", "cartao__cab");
    cab.appendChild(el("strong", "cartao__num", num(o.numero)));
    cab.appendChild(el("span", "selo selo--" + o.tipo_entrega, o.tipo_entrega === "entrega" ? "Entrega" : "Retirada"));
    cab.appendChild(el("span", "cartao__tempo", min < 1 ? "agora" : "há " + min + " min"));
    c.appendChild(cab);

    const cli = el("p", "cartao__cliente");
    cli.appendChild(el("span", null, o.cliente_nome + " · "));
    const tel = el("a", null, o.cliente_telefone);
    tel.href = "tel:" + String(o.cliente_telefone).replace(/\D/g, "");
    cli.appendChild(tel);
    c.appendChild(cli);
    if (o.tipo_entrega === "entrega") c.appendChild(linha("Entregar em", enderecoTexto(o.endereco)));

    const compacto = ["pronto", "saiu_entrega"].includes(o.status);
    const resumo = resumoPedido(o);
    if (resumo) c.appendChild(el("p", "cartao__resumo", resumo));
    const ul = el("ul", "cartao__itens" + (variasCategorias() ? " cartao__itens--cores" : ""));
    (o.order_items || []).forEach(it => ul.appendChild(blocoItem(it, compacto)));
    c.appendChild(ul);
    c.appendChild(linha("Pagamento", pagamentoTexto(o) + " · " + reais(o.total), "cartao__pag"));

    const acoes = el("div", "cartao__acoes");
    if (novos.has(o.id)) {
      const v = el("button", "btn btn--visto", "Visto, parar alerta"); v.type = "button";
      v.addEventListener("click", () => { novos.delete(o.id); render(); });
      acoes.appendChild(v);
    }
    const prox = proximo(o);
    if (prox) {
      const b = el("button", "btn btn--principal", prox.rotulo);
      b.type = "button"; b.addEventListener("click", () => mudarStatus(o, prox.status));
      acoes.appendChild(b);
    }
    const imp = el("button", "btn", "Imprimir"); imp.type = "button";
    imp.addEventListener("click", () => imprimir(o));
    acoes.appendChild(imp);
    if (["recebido", "em_preparo"].includes(o.status)) {
      const x = el("button", "btn btn--perigo", "Cancelar"); x.type = "button";
      x.addEventListener("click", () => { if (confirm("Cancelar o pedido " + num(o.numero) + "?")) mudarStatus(o, "cancelado"); });
      acoes.appendChild(x);
    }
    c.appendChild(acoes);
    return c;
  }

  function render() {
    const quadro = $("#quadro");
    quadro.replaceChildren();
    const lista = [...pedidos.values()].sort((a, b) => new Date(a.criado_em) - new Date(b.criado_em));
    COLUNAS.forEach(function (col) {
      const doStatus = lista.filter(o => o.status === col.status);
      const sec = el("section", "coluna");
      const h = el("h2", "coluna__titulo", col.titulo);
      h.appendChild(el("span", "coluna__qtd", String(doStatus.length)));
      sec.appendChild(h);
      if (!doStatus.length) sec.appendChild(el("p", "coluna__vazia", "Nenhum pedido"));
      doStatus.forEach(o => sec.appendChild(cartao(o)));
      quadro.appendChild(sec);
    });
    $("#contagem").textContent = lista.length + " em aberto";
    document.title = (novos.size ? "(" + novos.size + ") Novo pedido · " : "") + "PedeAÍ · Cozinha";
  }
  /* Atualiza os "há X min" e os alertas de atraso */
  setInterval(function () { if (!$("#painel").hidden) render(); }, 30000);
  /* O som repete enquanto houver pedido novo que ninguém marcou como visto */
  setInterval(function () { if (novos.size && !$("#painel").hidden) alertaSonoro(); }, 20000);


  /* ---------------------------------------------------------------- loja e cardápio (edição pelo dono)
     Quem pode gravar é o banco (RLS + permissões de coluna): sem permissão, a atualização volta vazia. */
  const ROTULOS = [
    ["pizza.tamanho", "Pizza · Tamanhos"], ["pizza.ingrediente", "Pizza · Ingredientes"], ["pizza.borda", "Pizza · Borda"],
    ["lanche.base", "Hambúrguer · Base"], ["lanche.pao", "Hambúrguer · Pães"], ["lanche.ingrediente", "Hambúrguer · Ingredientes"],
    ["xis.base", "Xis · Base"], ["xis.ingrediente", "Xis · Ingredientes"],
    ["massa.base", "Massas · Base"], ["massa.molho", "Massas · Molhos"], ["massa.tipo", "Massas · Tipos de massa"],
    ["massa.ingrediente", "Massas · Ingredientes"], ["massa.finalizacao", "Massas · Finalizações"]
  ];
  const SEM_PRECO = ["massa.molho", "massa.tipo"];   /* pizza.borda tem preço: editável na aba Cardápio */                 /* o servidor não cobra por estes */
  const COM_MAX = ["lanche.ingrediente", "xis.ingrediente", "massa.ingrediente", "pizza.tamanho"];     /* o app do cliente respeita o limite só nestes */
  let itensMenu = [], cardapioCarregado = false, catAtual = "todas", lojaAberta = true;
  const fechados = new Set();          /* produtos recolhidos na barra lateral */
  const resumos = new Map();           /* grupo → função que reescreve o "14 itens · 2 fora do ar" */
  const movel = window.matchMedia("(max-width: 700px)");
  const DEMO_MENU = [
    { grupo: "pizza.tamanho", ref_id: "G", nome: "Pizza G", preco: 49.9, max_qtd: 1, ativo: true },
    { grupo: "pizza.ingrediente", ref_id: "mucarela", nome: "Muçarela", preco: 5, max_qtd: 2, ativo: true },
    { grupo: "pizza.ingrediente", ref_id: "calabresa", nome: "Calabresa", preco: 6, max_qtd: 2, ativo: true },
    { grupo: "pizza.ingrediente", ref_id: "cebola", nome: "Cebola", preco: 2, max_qtd: 2, ativo: true },
    { grupo: "pizza.ingrediente", ref_id: "azeitona", nome: "Azeitona", preco: 3, max_qtd: 2, ativo: true },
    { grupo: "pizza.ingrediente", ref_id: "oregano", nome: "Orégano", preco: 0, max_qtd: 2, ativo: true },
    { grupo: "pizza.ingrediente", ref_id: "bacon", nome: "Bacon", preco: 6, max_qtd: 2, ativo: true },
    { grupo: "lanche.ingrediente", ref_id: "carne", nome: "Carne", preco: 10, max_qtd: 3, ativo: true },
    { grupo: "lanche.ingrediente", ref_id: "ovo", nome: "Ovo", preco: 3, max_qtd: 2, ativo: false }
  ];
  const semAcento = s => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const erroGravar = erro => erro ? "Não foi possível salvar. Verifique a conexão e tente de novo." : "Sem permissão: apenas o dono do restaurante altera o cardápio.";

  function trocarAba(nome) {
    const card = nome === "cardapio", conf = nome === "config";
    $("#quadro").hidden = card || conf; $("#cardapio").hidden = !card; $("#config").hidden = !conf;
    document.querySelectorAll(".aba").forEach(function (b) {
      const ativa = b.dataset.aba === nome;
      b.classList.toggle("aba--ativa", ativa); b.setAttribute("aria-pressed", String(ativa));
    });
    if (!card) delete $("#abaPedidos").dataset.novo;
    if (card && !cardapioCarregado) carregarCardapio();
    if (conf) renderConfig();
  }
  document.querySelectorAll(".aba").forEach(b => b.addEventListener("click", () => trocarAba(b.dataset.aba)));

  $("#dicaBtn").addEventListener("click", function () {
    const dica = $("#cardapioDica");
    dica.hidden = !dica.hidden; this.setAttribute("aria-expanded", String(!dica.hidden));
  });

  /* ---- Loja: aberto/fechado (chave no topo, vale em qualquer aba) e taxa de entrega ---- */
  function pintarLoja() {
    $("#topoAberto").checked = lojaAberta;
    $("#topoAbertoTxt").textContent = lojaAberta ? "Aberto" : "Fechado";
    $("#faixaFechado").hidden = lojaAberta;
  }
  async function carregarLoja() {
    if (DEMO) { lojaAberta = true; pintarLoja(); return; }
    const { data } = await sb.from("restaurants").select("aberto").eq("id", restId).maybeSingle();
    if (!data) return;
    lojaAberta = !!data.aberto;
    pintarLoja();
  }
  async function salvarLoja(campos, desfazer, msg) {
    if (msg) { msg.textContent = "Salvando…"; msg.classList.remove("item__msg--erro"); }
    if (DEMO) { if (msg) msg.textContent = "Salvo (demonstração)"; return; }
    const { data, error } = await sb.from("restaurants").update(campos).eq("id", restId).select("id");
    if (error || !data || !data.length) {
      desfazer();
      if (msg) { msg.textContent = "Não salvou"; msg.classList.add("item__msg--erro"); }
      aviso(erroGravar(error));
      return;
    }
    if (msg) { msg.textContent = "Salvo ✓"; setTimeout(() => { msg.textContent = ""; }, 2000); }
  }
  $("#topoAberto").addEventListener("change", function () {
    const novo = this.checked;
    if (!novo && !confirm("Fechar o restaurante? Os clientes não conseguirão fazer novos pedidos até você abrir de novo.")) { this.checked = true; return; }
    lojaAberta = novo; pintarLoja();
    salvarLoja({ aberto: novo }, function () { lojaAberta = !novo; pintarLoja(); }, null);
  });

  /* ---- Cardápio ---- */
  async function carregarCardapio() {
    if (DEMO) {
      itensMenu = DEMO_MENU.map(i => Object.assign({}, i));
      saboresMenu = DEMO_SABORES.map(x => Object.assign({}, x, { ings: Object.assign({}, x.ings), opc: x.opc.slice() })); saboresErro = "";
    } else {
      const { data, error } = await sb.from("menu_items").select("grupo, ref_id, nome, preco, max_qtd, ativo").eq("restaurant_id", restId);
      if (error || !data) { aviso("Não foi possível carregar o cardápio."); return; }
      itensMenu = data.map(i => Object.assign({}, i, { preco: Number(i.preco) }));
      await carregarSabores();
    }
    const g = ROTULOS.find(x => itensMenu.some(i => i.grupo === x[0]));
    catAtual = g ? g[0] : "todas";
    cardapioCarregado = true; renderCardapio();
  }

  function listaGrupos() {
    const grupos = ROTULOS.filter(g => grupoLiberado(g[0]) && itensMenu.some(i => i.grupo === g[0]));
    itensMenu.forEach(i => { if (grupoLiberado(i.grupo) && !grupos.some(g => g[0] === i.grupo)) grupos.push([i.grupo, "Outros · " + i.grupo]); });
    const iPizza = grupos.findIndex(g => g[0] === "pizza.ingrediente");
    if (iPizza >= 0) grupos.splice(iPizza + 1, 0, ["pizza.sabores", "Pizza · Sabores"]);   /* não é uma tabela de itens: tem tela própria */
    return grupos;
  }

  /* Barra lateral: categorias agrupadas por produto; no celular vira uma fileira de botões */
  function renderCategorias() {
    const nav = $("#cardapioCats");
    nav.replaceChildren();
    const buscando = !!$("#cardapioBusca").value.trim();
    function botao(id, texto, itens) {
      const ativa = !buscando && catAtual === id;
      const b = el("button", "cat" + (ativa ? " cat--ativa" : ""));
      b.type = "button"; b.setAttribute("aria-pressed", String(ativa));
      b.appendChild(el("span", null, texto));
      const fora = itens.filter(i => !i.ativo).length;
      const q = el("span", "cat__qtd", fora ? (itens.length - fora) + "/" + itens.length : String(itens.length));
      if (fora) q.title = fora + (fora > 1 ? " itens fora do ar" : " item fora do ar");
      b.appendChild(q);
      b.addEventListener("click", function () { catAtual = id; $("#cardapioBusca").value = ""; renderCardapio(); });
      return b;
    }
    nav.appendChild(botao("todas", "Todas", itensMenu.concat(saboresMenu)));
    const porProduto = new Map();
    listaGrupos().forEach(function (g) {
      const partes = g[1].split(" · "), prod = partes[0], sub = partes[1] || partes[0];
      if (!porProduto.has(prod)) porProduto.set(prod, []);
      porProduto.get(prod).push(botao(g[0], sub, itensDoGrupo(g[0])));
    });
    porProduto.forEach(function (botoes, prod) {
      if (movel.matches) { botoes.forEach(b => nav.appendChild(b)); return; }
      const d = el("details", "cats__grupo");
      d.open = !fechados.has(prod);
      d.appendChild(el("summary", "cats__prod", prod));
      botoes.forEach(b => d.appendChild(b));
      d.addEventListener("toggle", function () { if (d.open) fechados.delete(prod); else fechados.add(prod); });
      nav.appendChild(d);
    });
  }
  movel.addEventListener("change", () => { if (cardapioCarregado) renderCardapio(); });

  function renderCardapio() {
    renderCategorias();
    resumos.clear();
    const busca = semAcento($("#cardapioBusca").value.trim());
    const lista = $("#cardapioLista");
    lista.replaceChildren();
    let achou = false;
    listaGrupos().forEach(function (g) {
      if (!busca && catAtual !== "todas" && catAtual !== g[0]) return;
      if (g[0] === "pizza.sabores") {
        if (busca && !saboresMenu.some(x => semAcento(x.nome).includes(busca))) return;
        achou = true; lista.appendChild(secaoSabores(busca)); return;
      }
      const itens = itensMenu.filter(i => i.grupo === g[0] && (!busca || semAcento(i.nome).includes(busca)));
      if (!itens.length) return;
      achou = true;
      itens.sort((a, b) => g[0] === "pizza.tamanho" ? a.preco - b.preco : a.nome.localeCompare(b.nome, "pt-BR"));
      lista.appendChild(secaoGrupo(g, itens));
    });
    if (!achou) lista.appendChild(el("p", "coluna__vazia", itensMenu.length ? "Nenhum item encontrado." : "Nenhum item cadastrado para este restaurante."));
  }
  $("#cardapioBusca").addEventListener("input", renderCardapio);

  /* ================================================================ sabores prontos da pizza
     Ficam na tabela pizza_sabores (um conjunto por restaurante). O app do cliente lê a lista pública;
     aqui o dono vê, edita, liga/desliga, cria e exclui. Cada sabor = ingredientes do cardápio de pizza (1 ou 2 porções)
     + opcionais sugeridos. O preço do sabor é o tamanho + a soma dos ingredientes, então não existe preço próprio. */
  let saboresMenu = [], saboresErro = "";
  const DEMO_SABORES = [
    { id: "d1", nome: "Calabresa", ings: { mucarela: 1, calabresa: 1, cebola: 1, azeitona: 1 }, opc: ["oregano"], ativo: true, ordem: 1 },
    { id: "d2", nome: "Muçarela", ings: { mucarela: 1, oregano: 1 }, opc: [], ativo: true, ordem: 2 },
    { id: "d3", nome: "Bacon", ings: { mucarela: 1, bacon: 1 }, opc: ["azeitona"], ativo: false, ordem: 3 }
  ];
  const itensDoGrupo = id => (id === "pizza.sabores" ? saboresMenu : itensMenu.filter(i => i.grupo === id));
  const ingsPizza = () => itensMenu.filter(i => i.grupo === "pizza.ingrediente").sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  const itemIng = id => itensMenu.find(x => x.grupo === "pizza.ingrediente" && x.ref_id === id);
  const nomeIngPizza = id => { const i = itemIng(id); return i ? i.nome : id; };
  const resumoIngs = ings => Object.entries(ings || {}).map(([id, q]) => nomeIngPizza(id).toLowerCase() + (q > 1 ? " ×" + q : "")).join(", ");
  const erroSabor = e => {
    const t = ((e && e.code) || "") + " " + ((e && e.message) || "");
    if (/row-level security|permission denied|42501/i.test(t)) return "Apenas o dono do restaurante pode alterar os sabores.";
    if (/23505|duplicate key/i.test(t)) return "Já existe um sabor com esse nome.";
    return (e && e.message) || "Não foi possível salvar. Verifique a conexão e tente de novo.";
  };
  async function carregarSabores() {
    const r = await sb.from("pizza_sabores").select("id, nome, ings, opc, ativo, ordem").eq("restaurant_id", restId).order("ordem").order("nome");
    if (r.error) { saboresMenu = []; saboresErro = "Não foi possível carregar os sabores. Se acabou de atualizar o sistema, rode o sabores.sql no Supabase."; return; }
    saboresMenu = r.data.map(x => Object.assign({}, x, { ings: x.ings || {}, opc: x.opc || [] })); saboresErro = "";
  }
  /* confere o formulário de um sabor; devolve a mensagem de erro ou "" */
  function validarSabor(f, outros) {
    const nome = f.nome.trim();
    if (nome.length < 1 || nome.length > 40) return "Dê um nome ao sabor (até 40 letras).";
    if (outros.some(x => x.nome.trim().toLowerCase() === nome.toLowerCase())) return "Já existe um sabor com esse nome.";
    if (!Object.keys(f.ings).length) return "Escolha ao menos um ingrediente.";
    return "";
  }
  async function salvarSabor(s, campos) {
    if (!DEMO) {
      const { data, error } = await sb.from("pizza_sabores").update(campos).eq("id", s.id).eq("restaurant_id", restId).select("id");
      if (error || !data || !data.length) { aviso(error ? erroSabor(error) : "Sem permissão: apenas o dono do restaurante altera os sabores."); return false; }
    }
    Object.assign(s, campos);
    return true;
  }
  async function excluirSabor(s) {
    if (!confirm("Excluir o sabor “" + s.nome + "”? Os pedidos já feitos não mudam.")) return;
    if (!DEMO) {
      const { data, error } = await sb.from("pizza_sabores").delete().eq("id", s.id).eq("restaurant_id", restId).select("id");
      if (error || !data || !data.length) { aviso(error ? erroSabor(error) : "Sem permissão: apenas o dono do restaurante exclui sabores."); return; }
    }
    saboresMenu = saboresMenu.filter(x => x !== s);
    renderCardapio();
  }

  function secaoSabores(busca) {
    const sec = el("section", "cardapio__grupo");
    const cab = el("div", "cardapio__cab");
    cab.appendChild(el("h2", "cardapio__titulo", "Pizza · Sabores"));
    const resumo = el("span", "cardapio__resumo");
    const pinta = () => {
      const fora = saboresMenu.filter(x => !x.ativo).length;
      resumo.textContent = saboresMenu.length + (saboresMenu.length === 1 ? " sabor" : " sabores") + (fora ? " · " + fora + " fora do ar" : "");
    };
    pinta(); cab.appendChild(resumo);
    const lote = el("div", "cardapio__lote"), novo = el("button", "btn-mini", "+ Novo sabor");
    novo.type = "button"; novo.addEventListener("click", () => abrirEditorSabor(null, sec));
    lote.appendChild(novo); cab.appendChild(lote);
    sec.appendChild(cab);
    sec.appendChild(el("p", "cfg__sub", "São os sabores prontos que o cliente escolhe na pizza. Cada um usa ingredientes do cardápio, então o preço é o do tamanho mais o dos ingredientes. Um sabor com ingrediente fora do ar não aparece para o cliente."));
    if (saboresErro) sec.appendChild(el("p", "cfg__msg cfg__msg--erro", saboresErro));
    const lista = el("div", "sabores-lista");
    const vis = saboresMenu.filter(x => !busca || semAcento(x.nome).includes(busca));
    if (!vis.length && !saboresErro) lista.appendChild(el("p", "coluna__vazia", busca ? "Nenhum sabor encontrado." : "Nenhum sabor ainda. Toque em “+ Novo sabor”."));
    vis.forEach(x => lista.appendChild(linhaSabor(x, sec, pinta)));
    sec.appendChild(lista);
    return sec;
  }
  function linhaSabor(s, sec, pintaResumo) {
    const li = el("div", "sabor-linha" + (s.ativo ? "" : " item--off"));
    const txt = el("div", "sabor-linha__txt");
    txt.appendChild(el("strong", null, s.nome));
    txt.appendChild(el("small", null, resumoIngs(s.ings)));
    if (s.opc.length) txt.appendChild(el("small", null, "Opcionais: " + s.opc.map(id => nomeIngPizza(id).toLowerCase()).join(", ")));
    const fora = Object.keys(s.ings).filter(id => { const i = itemIng(id); return !i || !i.ativo; });
    if (fora.length) txt.appendChild(el("small", "cfg__msg--erro", "Fora do ar: " + fora.map(id => nomeIngPizza(id).toLowerCase()).join(", ") + ". O sabor não aparece para o cliente."));
    li.appendChild(txt);

    const sw = el("label", "sw"), cb = el("input", "sw__in");
    cb.type = "checkbox"; cb.setAttribute("role", "switch"); cb.checked = s.ativo; cb.setAttribute("aria-label", "No ar: " + s.nome);
    const sTxt = el("span", "sw__txt", s.ativo ? "No ar" : "Fora do ar");
    sw.appendChild(cb); sw.appendChild(el("span", "sw__trilho")); sw.appendChild(sTxt);
    cb.addEventListener("change", async () => {
      const ok = await salvarSabor(s, { ativo: cb.checked });
      if (!ok) cb.checked = !cb.checked;
      sTxt.textContent = cb.checked ? "No ar" : "Fora do ar";
      li.classList.toggle("item--off", !cb.checked);
      pintaResumo(); renderCategorias();
    });
    li.appendChild(sw);
    const ed = el("button", "btn-mini", "Editar"), ex = el("button", "btn-mini btn-mini--perigo", "Excluir");
    ed.type = ex.type = "button";
    ed.addEventListener("click", () => abrirEditorSabor(s, sec));
    ex.addEventListener("click", () => excluirSabor(s));
    li.appendChild(ed); li.appendChild(ex);
    return li;
  }
  /* formulário de criar/editar sabor, aberto no topo da seção */
  function abrirEditorSabor(s, sec) {
    const antigo = $(".sabor-editor", sec);
    if (antigo) antigo.remove();
    const f = { nome: s ? s.nome : "", ings: Object.assign({}, s ? s.ings : {}), opc: (s ? s.opc : []).slice() };
    const box = el("div", "sabor-editor");
    box.appendChild(el("h3", "sabor-editor__titulo", s ? "Editar sabor" : "Novo sabor"));
    const ln = el("label", "cfg__campo"); ln.appendChild(el("span", "cfg__rot", "Nome do sabor"));
    const inp = el("input"); inp.type = "text"; inp.maxLength = 40; inp.value = f.nome; inp.placeholder = "Ex.: Frango com Catupiry";
    inp.addEventListener("input", () => { f.nome = inp.value; });
    ln.appendChild(inp); box.appendChild(ln);

    const ingsBox = el("div", "sabor-editor__bloco"), opcBox = el("div", "sabor-editor__bloco"), dica = el("p", "cfg__dica");
    const ingredientes = ingsPizza();
    function pinta() {
      ingsBox.replaceChildren();
      ingsBox.appendChild(el("span", "cfg__rot", "Ingredientes do sabor (0 = não leva, 1 ou 2 porções)"));
      const g = el("div", "sabor-ings");
      ingredientes.forEach(it => {
        const q = f.ings[it.ref_id] || 0, l = el("div", "sabor-ing" + (q ? " sabor-ing--on" : ""));
        l.appendChild(el("span", "sabor-ing__nome", it.nome + (it.ativo ? "" : " (fora do ar)")));
        const bs = el("div", "sabor-ing__qtd");
        [0, 1, 2].forEach(n => {
          const b = el("button", "mini-qtd" + (n === q ? " mini-qtd--on" : ""), String(n)); b.type = "button";
          b.setAttribute("aria-pressed", String(n === q)); b.setAttribute("aria-label", it.nome + ": " + n + (n === 1 ? " porção" : " porções"));
          b.addEventListener("click", () => {
            if (n) { f.ings[it.ref_id] = n; f.opc = f.opc.filter(x => x !== it.ref_id); } else delete f.ings[it.ref_id];
            pinta();
          });
          bs.appendChild(b);
        });
        l.appendChild(bs); g.appendChild(l);
      });
      ingsBox.appendChild(g);
      opcBox.replaceChildren();
      opcBox.appendChild(el("span", "cfg__rot", "Opcionais (sugestões de acréscimo para o cliente)"));
      const o = el("div", "cfg__opcoes");
      ingredientes.filter(it => !f.ings[it.ref_id]).forEach(it => {
        const l = el("label", "cfg__check"), cb = el("input");
        cb.type = "checkbox"; cb.checked = f.opc.includes(it.ref_id);
        cb.addEventListener("change", () => { f.opc = cb.checked ? f.opc.filter(x => x !== it.ref_id).concat(it.ref_id) : f.opc.filter(x => x !== it.ref_id); });
        l.appendChild(cb); l.appendChild(el("span", null, it.nome)); o.appendChild(l);
      });
      opcBox.appendChild(o);
      const soma = Object.entries(f.ings).reduce((t, [id, q]) => t + q * ((itemIng(id) || { preco: 0 }).preco), 0);
      dica.textContent = "Os ingredientes somam " + reais(soma) + ". O cliente paga o tamanho da pizza mais esse valor.";
    }
    box.appendChild(ingsBox); box.appendChild(opcBox); box.appendChild(dica);
    if (!ingredientes.length) box.appendChild(el("p", "cfg__msg cfg__msg--erro", "Não há ingredientes de pizza no cardápio deste restaurante."));
    pinta();

    const erro = el("p", "cfg__msg cfg__msg--erro", ""); erro.hidden = true; erro.setAttribute("role", "alert");
    const rod = el("div", "cfg__rodape"), salvar = el("button", "cfg__salvar", s ? "Salvar alterações" : "Criar sabor"), cancelar = el("button", "cfg__sec", "Cancelar");
    salvar.type = cancelar.type = "button";
    cancelar.addEventListener("click", () => box.remove());
    salvar.addEventListener("click", async () => {
      const msg = validarSabor(f, saboresMenu.filter(x => x !== s));
      if (msg) { erro.textContent = msg; erro.hidden = false; return; }
      erro.hidden = true; salvar.disabled = true;
      const campos = { nome: f.nome.trim(), ings: f.ings, opc: f.opc };
      if (s) {
        const ok = await salvarSabor(s, campos);
        salvar.disabled = false;
        if (!ok) return;
      } else if (DEMO) {
        saboresMenu.push(Object.assign({ id: "d" + Date.now(), ativo: true, ordem: saboresMenu.length + 1 }, campos));
      } else {
        const ordem = saboresMenu.reduce((m, x) => Math.max(m, x.ordem || 0), 0) + 1;
        const { data, error } = await sb.from("pizza_sabores").insert(Object.assign({ restaurant_id: restId, ordem: ordem }, campos)).select("id, nome, ings, opc, ativo, ordem").single();
        salvar.disabled = false;
        if (error || !data) { erro.textContent = erroSabor(error); erro.hidden = false; return; }
        saboresMenu.push(Object.assign({}, data, { ings: data.ings || {}, opc: data.opc || [] }));
      }
      renderCardapio();
    });
    rod.appendChild(salvar); rod.appendChild(cancelar); box.appendChild(erro); box.appendChild(rod);
    const lista = $(".sabores-lista", sec);
    sec.insertBefore(box, lista);
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
    inp.focus();
  }

  function secaoGrupo(g, itens) {
    const sec = el("section", "cardapio__grupo");
    const cab = el("div", "cardapio__cab");
    cab.appendChild(el("h2", "cardapio__titulo", g[1]));
    const resumo = el("span", "cardapio__resumo");
    const pinta = function () {
      const fora = itens.filter(i => !i.ativo).length;
      resumo.textContent = itens.length + (itens.length > 1 ? " itens" : " item") + (fora ? " · " + fora + " fora do ar" : "");
    };
    pinta(); resumos.set(g[0], pinta);
    cab.appendChild(resumo);
    const lote = el("div", "cardapio__lote");
    const liga = el("button", "btn-mini", "Ligar todos"), desliga = el("button", "btn-mini btn-mini--perigo", "Desligar todos");
    liga.type = desliga.type = "button";
    liga.addEventListener("click", () => ligarTodos(g, itens, true));
    desliga.addEventListener("click", () => ligarTodos(g, itens, false));
    lote.appendChild(liga); lote.appendChild(desliga);
    cab.appendChild(lote);
    sec.appendChild(cab);

    const cabCols = el("div", "item item--cab", null);
    ["Item", SEM_PRECO.includes(g[0]) ? "" : "Preço", COM_MAX.includes(g[0]) ? (g[0] === "pizza.tamanho" ? "Sabores" : "Máx.") : "", "Disponível", ""].forEach(t => cabCols.appendChild(el("span", null, t)));
    cabCols.setAttribute("aria-hidden", "true");
    sec.appendChild(cabCols);
    itens.forEach(i => sec.appendChild(linhaItem(i)));
    return sec;
  }

  function linhaItem(it) {
    const li = el("div", "item" + (it.ativo ? "" : " item--off"));
    const c = { li: li, msg: el("span", "item__msg"), t: 0 };
    li.appendChild(el("strong", "item__nome", it.nome));

    if (!SEM_PRECO.includes(it.grupo)) {
      const lp = el("label", "item__campo", "R$ ");
      c.ip = el("input"); c.ip.type = "number"; c.ip.min = "0"; c.ip.max = "9999"; c.ip.step = "0.1"; c.ip.inputMode = "decimal";
      c.ip.value = it.preco.toFixed(2); c.ip.setAttribute("aria-label", "Preço: " + it.nome);
      lp.appendChild(c.ip); li.appendChild(lp);
      c.ip.addEventListener("change", function () {
        const v = Math.round(Number(c.ip.value) * 100) / 100;
        if (c.ip.value === "" || !Number.isFinite(v) || v < 0 || v > 9999) { reverter(it, c); aviso("Informe um preço entre 0 e 9999."); return; }
        salvarItem(it, { preco: v }, c);
      });
    } else li.appendChild(el("span", "item__vazio"));

    if (COM_MAX.includes(it.grupo)) {
      const lm = el("label", "item__campo", it.grupo === "pizza.tamanho" ? "Sabores " : "Máx. ");
      c.mx = el("input"); c.mx.type = "number"; c.mx.min = "1"; c.mx.max = "10"; c.mx.step = "1"; c.mx.inputMode = "numeric";
      c.mx.value = String(it.max_qtd); c.mx.setAttribute("aria-label", (it.grupo === "pizza.tamanho" ? "Quantidade de sabores: " : "Quantidade máxima: ") + it.nome);
      lm.appendChild(c.mx); li.appendChild(lm);
      c.mx.addEventListener("change", function () {
        const v = Number(c.mx.value);
        if (!Number.isInteger(v) || v < 1 || v > 10) { reverter(it, c); aviso("O máximo deve ser um número de 1 a 10."); return; }
        salvarItem(it, { max_qtd: v }, c);
      });
    } else li.appendChild(el("span", "item__vazio"));

    const sw = el("label", "sw");
    c.cb = el("input", "sw__in"); c.cb.type = "checkbox"; c.cb.setAttribute("role", "switch"); c.cb.checked = it.ativo;
    c.cb.setAttribute("aria-label", "Disponível: " + it.nome);
    c.txt = el("span", "sw__txt", it.ativo ? "No ar" : "Fora do ar");
    sw.appendChild(c.cb); sw.appendChild(el("span", "sw__trilho")); sw.appendChild(c.txt);
    li.appendChild(sw);
    c.cb.addEventListener("change", () => salvarItem(it, { ativo: c.cb.checked }, c));

    li.appendChild(c.msg);
    return li;
  }

  function pintarItem(it, c) {
    c.cb.checked = it.ativo;
    c.txt.textContent = it.ativo ? "No ar" : "Fora do ar";
    c.li.classList.toggle("item--off", !it.ativo);
  }
  function reverter(it, c) {
    if (c.ip) c.ip.value = it.preco.toFixed(2);
    if (c.mx) c.mx.value = String(it.max_qtd);
    pintarItem(it, c);
  }
  function status(c, txt, erro) {
    c.msg.textContent = txt; c.msg.classList.toggle("item__msg--erro", !!erro);
    clearTimeout(c.t);
    if (!erro && txt) c.t = setTimeout(() => { c.msg.textContent = ""; }, 2000);
  }
  function atualizarContagens(grupo) {
    renderCategorias();
    const f = resumos.get(grupo); if (f) f();
  }
  async function salvarItem(it, campos, c) {
    const antes = {};
    Object.keys(campos).forEach(k => { antes[k] = it[k]; });
    Object.assign(it, campos);
    pintarItem(it, c);
    status(c, "Salvando…");
    if (DEMO) { status(c, "Salvo (demonstração)"); atualizarContagens(it.grupo); return; }
    const { data, error } = await sb.from("menu_items").update(campos)
      .eq("restaurant_id", restId).eq("grupo", it.grupo).eq("ref_id", it.ref_id).select("ref_id");
    if (error || !data || !data.length) {
      Object.assign(it, antes); reverter(it, c);
      status(c, "Não salvou", true); atualizarContagens(it.grupo);
      aviso(erroGravar(error));
      return;
    }
    status(c, "Salvo ✓"); atualizarContagens(it.grupo);
  }

  /* Liga ou desliga de uma vez os itens que estão na tela, dentro da categoria */
  async function ligarTodos(g, itens, ativo) {
    const alvo = itens.filter(i => i.ativo !== ativo);
    if (!alvo.length) return;
    if (!ativo && !confirm("Tirar do ar " + alvo.length + (alvo.length > 1 ? " itens" : " item") + " de “" + g[1] + "”?")) return;
    const antes = alvo.map(i => i.ativo);
    alvo.forEach(i => { i.ativo = ativo; });
    if (!DEMO) {
      const { data, error } = await sb.from("menu_items").update({ ativo: ativo })
        .eq("restaurant_id", restId).eq("grupo", g[0]).in("ref_id", alvo.map(i => i.ref_id)).select("ref_id");
      if (error || !data || data.length !== alvo.length) {
        if (data && data.length) { cardapioCarregado = false; aviso("Algumas alterações não foram salvas. O cardápio foi recarregado."); carregarCardapio(); return; }
        alvo.forEach((i, k) => { i.ativo = antes[k]; });
        renderCardapio(); aviso(erroGravar(error)); return;
      }
    }
    renderCardapio();
  }

  /* ================================================================ configuração do restaurante
     Primeiro acesso (assistente em passos) e aba Configurações.
     Quem grava é a função salvar_configuracao do banco, que só aceita o dono do restaurante. */
  let rest = null;
  const CATEGORIAS = [
    ["pizza", "🍕", "Pizzaria", "Pizzas por tamanho e sabor, com borda recheada"],
    ["hamburguer", "🍔", "Hamburgueria", "Lanches montados camada por camada"],
    ["massa", "🍝", "Massas", "Massas montadas em 4 etapas"],
    ["xis", "🥪", "Xis", "Xis montado camada por camada e prensado"]
  ];
  const EM_BREVE = [["🍟", "Porções"]];
  const PAGAMENTOS = [["dinheiro", "Dinheiro"], ["pix", "Pix"], ["cartao", "Cartão de crédito"]];
  const DIAS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
  const PALETAS = [
    ["Uva e lima", "#6A2CD8", "#C8F04A"], ["Tomate", "#C62828", "#FFC83D"], ["Brasa", "#D84315", "#FFD54F"], ["Floresta", "#1B7F4B", "#F2E14B"],
    ["Oceano", "#1565C0", "#FFB74D"], ["Café", "#6D4C41", "#F6C177"], ["Grafite", "#37474F", "#FF8A65"], ["Rosa", "#C2185B", "#FFE082"]
  ];
  const CAT_DO_GRUPO = { pizza: "pizza", lanche: "hamburguer", massa: "massa", xis: "xis" };
  const categoriasRest = () => (rest && rest.categorias && rest.categorias.length ? rest.categorias : ["pizza", "hamburguer", "massa"]);
  const grupoLiberado = grupo => { const c = CAT_DO_GRUPO[String(grupo).split(".")[0]]; return !c || categoriasRest().includes(c); };

  const hexRgb = hex => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const lumin = hex => { const c = hexRgb(hex).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const contrasteBranco = hex => 1.05 / (lumin(hex) + 0.05);
  const corTexto = hex => (contrasteBranco(hex) >= 3 ? "#ffffff" : "#1a1a1a");
  const soDigitos = v => String(v || "").replace(/\D/g, "");

  function demoRest() {
    return { id: "demo", slug: "demo", nome: "Restaurante Demo", configurado: true, categorias: ["pizza", "hamburguer", "massa"], pagamentos: ["dinheiro", "pix", "cartao"],
      taxa_entrega: 8.9, horario: null, usar_horario: false, cor_principal: "#6A2CD8", cor_destaque: "#C8F04A", logo_url: null };
  }
  async function carregarRestauranteCfg() {
    if (DEMO) { if (!rest) rest = demoRest(); return; }
    const { data } = await sb.from("restaurants").select("*").eq("id", restId).maybeSingle();
    if (data) rest = data;
  }
  function formInicial() {
    const r = rest || {};
    return {
      nome: r.nome || "", slug: r.slug || "", telefone: r.telefone || "", endereco: r.endereco || "",
      responsavel_nome: r.responsavel_nome || "", responsavel_whatsapp: r.responsavel_whatsapp || "",
      categorias: (r.categorias || []).slice(),
      pagamentos: (r.pagamentos && r.pagamentos.length ? r.pagamentos : ["dinheiro", "pix", "cartao"]).slice(),
      taxa_entrega: r.taxa_entrega != null ? Number(r.taxa_entrega) : 0,
      horario: r.horario ? JSON.parse(JSON.stringify(r.horario)) : Array.from({ length: 7 }, () => ({ aberto: true, abre: "18:00", fecha: "23:00" })),
      usar_horario: !!r.usar_horario,
      cor_principal: r.cor_principal || "#6A2CD8", cor_destaque: r.cor_destaque || "#C8F04A",
      logo_url: r.logo_url || "", logoBlob: null, logoPrev: "", logoRemovida: false, _slugOk: null, _slugInfo: null
    };
  }

  /* ---- campos do formulário ---- */
  function campo(f, chave, rotulo, opc) {
    opc = opc || {};
    const l = el("label", "cfg__campo" + (opc.larga ? " cfg__campo--larga" : ""));
    l.appendChild(el("span", "cfg__rot", rotulo));
    const i = el("input"); i.type = opc.tipo || "text"; i.value = f[chave] != null ? f[chave] : "";
    if (opc.max) i.maxLength = opc.max;
    if (opc.ph) i.placeholder = opc.ph;
    if (opc.inputmode) i.inputMode = opc.inputmode;
    if (opc.min != null) i.min = opc.min;
    if (opc.maxn != null) i.max = opc.maxn;
    if (opc.step) i.step = opc.step;
    i.addEventListener("input", () => { f[chave] = i.value; });
    l.appendChild(i);
    if (opc.dica) l.appendChild(el("small", "cfg__dica", opc.dica));
    return l;
  }
  async function checarSlug(f, info) {
    const s = f.slug;
    const msg = (txt, ok) => { if (info) { info.textContent = txt; info.className = "cfg__dica " + (ok ? "cfg__dica--ok" : "cfg__dica--erro"); } };
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s) || s.length < 3 || s.length > 40) { f._slugOk = false; msg("Use de 3 a 40 letras minúsculas, números e hífens.", false); return false; }
    if (DEMO) { f._slugOk = true; msg("Disponível (demonstração).", true); return true; }
    const { data, error } = await sb.rpc("slug_disponivel", { p_slug: s, p_restaurante: restId });
    if (error) { f._slugOk = null; msg("Não foi possível conferir agora. Tente de novo.", false); return false; }
    f._slugOk = !!data;
    msg(data ? "Este link está disponível." : "Este link já está em uso. Escolha outro.", !!data);
    return !!data;
  }
  function secDados(f, modo) {
    const box = el("div", "cfg__grade");
    box.appendChild(campo(f, "nome", "Nome do restaurante", { max: 80, ph: "Ex.: Pizzaria do Zé", larga: true }));
    const l = el("label", "cfg__campo cfg__campo--larga");
    l.appendChild(el("span", "cfg__rot", "Endereço do link do seu cardápio"));
    const linha = el("div", "cfg__slug");
    linha.appendChild(el("span", "cfg__slug__base", location.host + "/pedido.html?r="));
    const i = el("input"); i.type = "text"; i.value = f.slug; i.maxLength = 40; i.placeholder = "pizzaria-do-ze"; i.readOnly = modo === "config";
    linha.appendChild(i); l.appendChild(linha);
    const info = el("small", "cfg__dica", modo === "config"
      ? "O link não muda depois do primeiro acesso, para não quebrar os que você já divulgou."
      : "É o link que você divulga aos clientes. Use letras minúsculas, números e hífens.");
    l.appendChild(info); f._slugInfo = info;
    if (modo !== "config") {
      i.addEventListener("input", () => { i.value = i.value.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+/, ""); f.slug = i.value; f._slugOk = null; });
      i.addEventListener("blur", () => { if (f.slug) checarSlug(f, info); });
    }
    box.appendChild(l);
    box.appendChild(campo(f, "telefone", "Telefone do restaurante", { tipo: "tel", inputmode: "tel", ph: "(54) 3333-0000", max: 20 }));
    box.appendChild(campo(f, "endereco", "Endereço", { max: 200, ph: "Rua, número, bairro e cidade" }));
    box.appendChild(campo(f, "responsavel_nome", "Seu nome (responsável)", { max: 80 }));
    box.appendChild(campo(f, "responsavel_whatsapp", "Seu WhatsApp", { tipo: "tel", inputmode: "tel", ph: "(54) 99999-0000", max: 20, dica: "Só nós vemos. Usamos para falar com você sobre o seu restaurante." }));
    return box;
  }
  function secCategorias(f) {
    const box = el("div", "cfg__cats");
    CATEGORIAS.forEach(c => {
      const l = el("label", "cat-card"), cb = el("input");
      cb.type = "checkbox"; cb.checked = f.categorias.includes(c[0]);
      l.classList.toggle("cat-card--on", cb.checked);
      cb.addEventListener("change", () => {
        f.categorias = cb.checked ? f.categorias.filter(x => x !== c[0]).concat(c[0]) : f.categorias.filter(x => x !== c[0]);
        l.classList.toggle("cat-card--on", cb.checked);
      });
      l.appendChild(cb); l.appendChild(el("span", "cat-card__ico", c[1]));
      const t = el("span", "cat-card__txt"); t.appendChild(el("strong", null, c[2])); t.appendChild(el("small", null, c[3]));
      l.appendChild(t); box.appendChild(l);
    });
    EM_BREVE.forEach(c => {
      const l = el("div", "cat-card cat-card--breve");
      l.appendChild(el("span", "cat-card__ico", c[0]));
      const t = el("span", "cat-card__txt"); t.appendChild(el("strong", null, c[1])); t.appendChild(el("small", null, "em breve"));
      l.appendChild(t); box.appendChild(l);
    });
    return box;
  }
  function secHorario(f) {
    const box = el("div", "cfg__horario");
    f.horario.forEach((d, i) => {
      const linha = el("div", "dia"), nome = el("label", "dia__nome"), cb = el("input");
      cb.type = "checkbox"; cb.checked = d.aberto; nome.appendChild(cb); nome.appendChild(el("span", null, DIAS[i]));
      const abre = el("input"), fecha = el("input");
      abre.type = fecha.type = "time"; abre.value = d.abre; fecha.value = d.fecha;
      abre.setAttribute("aria-label", "Abre " + DIAS[i]); fecha.setAttribute("aria-label", "Fecha " + DIAS[i]);
      const aplica = () => { abre.disabled = fecha.disabled = !d.aberto; linha.classList.toggle("dia--fechado", !d.aberto); };
      cb.addEventListener("change", () => { d.aberto = cb.checked; aplica(); });
      abre.addEventListener("input", () => { d.abre = abre.value || d.abre; });
      fecha.addEventListener("input", () => { d.fecha = fecha.value || d.fecha; });
      aplica();
      linha.appendChild(nome); linha.appendChild(abre); linha.appendChild(el("span", "dia__as", "às")); linha.appendChild(fecha);
      linha._refs = { abre: abre, fecha: fecha };
      box.appendChild(linha);
    });
    const copiar = el("button", "cfg__link", "Usar o horário de segunda em todos os dias"); copiar.type = "button";
    copiar.addEventListener("click", () => {
      const base = f.horario[1];
      f.horario.forEach((d, i) => { d.abre = base.abre; d.fecha = base.fecha; d.aberto = base.aberto; });
      const novo = secHorario(f); box.replaceWith(novo);
    });
    box.appendChild(copiar);
    const usar = el("label", "cfg__check"), cu = el("input");
    cu.type = "checkbox"; cu.checked = f.usar_horario;
    cu.addEventListener("change", () => { f.usar_horario = cu.checked; });
    usar.appendChild(cu);
    const t = el("span", null); t.appendChild(el("strong", null, "Receber pedidos só dentro do horário (automático)"));
    t.appendChild(el("small", null, "Desligado: o horário só aparece para o cliente, e quem abre e fecha é a chave “Aberto” do topo. Ligado: fora do horário o app não aceita pedidos. A chave do topo continua valendo."));
    usar.appendChild(t); box.appendChild(usar);
    return box;
  }
  function secPagamento(f) {
    const box = el("div", "cfg__grade");
    const g = el("div", "cfg__campo cfg__campo--larga");
    g.appendChild(el("span", "cfg__rot", "Formas de pagamento aceitas"));
    const lista = el("div", "cfg__opcoes");
    PAGAMENTOS.forEach(p => {
      const l = el("label", "cfg__check"), cb = el("input");
      cb.type = "checkbox"; cb.checked = f.pagamentos.includes(p[0]);
      cb.addEventListener("change", () => { f.pagamentos = cb.checked ? f.pagamentos.filter(x => x !== p[0]).concat(p[0]) : f.pagamentos.filter(x => x !== p[0]); });
      l.appendChild(cb); l.appendChild(el("span", null, p[1])); lista.appendChild(l);
    });
    g.appendChild(lista); box.appendChild(g);
    box.appendChild(campo(f, "taxa_entrega", "Taxa de entrega (R$)", { tipo: "number", inputmode: "decimal", min: 0, maxn: 999, step: "0.5", dica: "Cobrada quando o cliente escolhe entrega. Retirada no local não paga taxa." }));
    return box;
  }

  /* ---- logo e cores ---- */
  async function prepararLogo(file) {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error("Use uma imagem PNG, JPG ou WebP.");
    if (file.size > 8 * 1024 * 1024) throw new Error("A imagem é grande demais (máximo de 8 MB).");
    const bmp = await createImageBitmap(file);
    const esc = Math.min(1, 512 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bmp.width * esc)); c.height = Math.max(1, Math.round(bmp.height * esc));
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, "image/webp", 0.9));
    if (!blob) throw new Error("Não foi possível preparar a imagem.");
    if (blob.size > 2 * 1024 * 1024) throw new Error("A imagem ainda ficou grande demais. Use uma mais simples.");
    return blob;
  }
  async function subirLogo(blob) {
    const caminho = restId + "/logo-" + Date.now() + ".webp";
    const { error } = await sb.storage.from("logos").upload(caminho, blob, { contentType: "image/webp", cacheControl: "31536000" });
    if (error) throw new Error("Não foi possível enviar a logo: " + error.message);
    return sb.storage.from("logos").getPublicUrl(caminho).data.publicUrl;
  }
  function apagarLogoAntiga(url) {
    const i = url ? url.indexOf("/logos/") : -1;
    if (i < 0 || DEMO) return;
    sb.storage.from("logos").remove([decodeURIComponent(url.slice(i + 7))]).then(function () { }, function () { });
  }
  function secVisual(f) {
    const raiz = el("div", "cfg__visual");

    /* logo */
    const lg = el("div", "cfg__logo");
    const prev = el("div", "cfg__logo__prev");
    const arq = el("input"); arq.type = "file"; arq.accept = "image/png,image/jpeg,image/webp"; arq.hidden = true;
    const msgLogo = el("small", "cfg__dica", "PNG, JPG ou WebP. A imagem é reduzida para no máximo 512 px antes de ser enviada.");
    const btns = el("div", "cfg__logo__btns");
    const bEsc = el("button", "cfg__sec", "Escolher imagem"), bRem = el("button", "cfg__sec", "Remover logo");
    bEsc.type = bRem.type = "button";
    function pintaLogo() {
      prev.replaceChildren();
      const src = f.logoPrev || (f.logoRemovida ? "" : f.logo_url);
      if (src) { const im = el("img"); im.src = src; im.alt = "Logo do restaurante"; prev.appendChild(im); }
      else prev.appendChild(el("span", null, "sem logo"));
      bRem.hidden = !src;
    }
    bEsc.addEventListener("click", () => arq.click());
    bRem.addEventListener("click", () => { f.logoBlob = null; f.logoPrev = ""; f.logoRemovida = true; msgLogo.className = "cfg__dica"; pintaLogo(); pintaPrevia(); });
    arq.addEventListener("change", async () => {
      const file = arq.files && arq.files[0]; arq.value = "";
      if (!file) return;
      try {
        f.logoBlob = await prepararLogo(file); f.logoRemovida = false;
        if (f.logoPrev) URL.revokeObjectURL(f.logoPrev);
        f.logoPrev = URL.createObjectURL(f.logoBlob);
        msgLogo.textContent = "Logo pronta. Ela será enviada quando você salvar."; msgLogo.className = "cfg__dica cfg__dica--ok";
        pintaLogo(); pintaPrevia();
      } catch (e) { msgLogo.textContent = e.message; msgLogo.className = "cfg__dica cfg__dica--erro"; }
    });
    btns.appendChild(bEsc); btns.appendChild(bRem);
    const lcol = el("div", "cfg__logo__col"); lcol.appendChild(el("span", "cfg__rot", "Logo do restaurante")); lcol.appendChild(btns); lcol.appendChild(msgLogo);
    lg.appendChild(prev); lg.appendChild(lcol); lg.appendChild(arq); raiz.appendChild(lg);

    /* paletas e cores */
    const pal = el("div", "cfg__campo cfg__campo--larga"); pal.appendChild(el("span", "cfg__rot", "Paleta de cores"));
    const grade = el("div", "paletas");
    const c1 = el("input"), c2 = el("input"), aviso1 = el("small", "cfg__dica");
    PALETAS.forEach(p => {
      const b = el("button", "paleta"); b.type = "button"; b.title = p[0]; b.setAttribute("aria-label", "Paleta " + p[0]);
      const a = el("span", "paleta__a"), c = el("span", "paleta__b"); a.style.background = p[1]; c.style.background = p[2];
      b.appendChild(a); b.appendChild(c); b.appendChild(el("span", "paleta__nome", p[0]));
      b.addEventListener("click", () => { f.cor_principal = p[1]; f.cor_destaque = p[2]; c1.value = p[1].toLowerCase(); c2.value = p[2].toLowerCase(); pintaPrevia(); });
      grade.appendChild(b);
    });
    pal.appendChild(grade); raiz.appendChild(pal);
    const cores = el("div", "cfg__grade");
    const mk = (input, chave, rotulo) => {
      const l = el("label", "cfg__campo"); l.appendChild(el("span", "cfg__rot", rotulo));
      input.type = "color"; input.value = f[chave].toLowerCase();
      input.addEventListener("input", () => { f[chave] = input.value; pintaPrevia(); });
      l.appendChild(input); return l;
    };
    const lp = mk(c1, "cor_principal", "Cor principal (botões e destaques)"); lp.appendChild(aviso1);
    cores.appendChild(lp); cores.appendChild(mk(c2, "cor_destaque", "Cor de apoio (selos e detalhes)"));
    raiz.appendChild(cores);

    /* prévia ao vivo */
    const previa = el("div", "previa"), barra = el("div", "previa__barra"), corpo = el("div", "previa__corpo");
    previa.appendChild(barra); previa.appendChild(corpo);
    function pintaPrevia() {
      barra.style.background = f.cor_principal; barra.style.color = corTexto(f.cor_principal);
      barra.replaceChildren();
      const src = f.logoPrev || (f.logoRemovida ? "" : f.logo_url);
      if (src) { const im = el("img"); im.src = src; im.alt = ""; barra.appendChild(im); }
      barra.appendChild(el("strong", null, f.nome || "Seu restaurante"));
      corpo.replaceChildren();
      corpo.appendChild(el("p", null, "Assim o seu cardápio aparece para os clientes."));
      const b = el("span", "previa__btn", "Montar pedido"); b.style.background = f.cor_principal; b.style.color = corTexto(f.cor_principal);
      const s = el("span", "previa__selo", "Novo"); s.style.background = f.cor_destaque;
      corpo.appendChild(b); corpo.appendChild(s);
      const fraca = contrasteBranco(f.cor_principal) < 3;
      aviso1.textContent = fraca ? "Essa cor é clara demais para botões com texto branco. Escolha uma mais escura." : "";
      aviso1.className = "cfg__dica" + (fraca ? " cfg__dica--erro" : "");
    }
    raiz.appendChild(previa);
    pintaLogo(); pintaPrevia();
    return raiz;
  }

  /* ---- validação e envio ---- */
  function validar(f, chaves) {
    const tem = k => chaves.includes(k);
    if (tem("nome") && f.nome.trim().length < 2) return "Informe o nome do restaurante.";
    if (tem("slug") && (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(f.slug) || f.slug.length < 3 || f.slug.length > 40)) return "O endereço do link deve ter de 3 a 40 letras minúsculas, números e hífens.";
    if (tem("telefone") && f.telefone.trim() && !/^\d{10,11}$/.test(soDigitos(f.telefone))) return "Informe o telefone do restaurante com DDD.";
    if (tem("responsavel_whatsapp") && !/^\d{10,11}$/.test(soDigitos(f.responsavel_whatsapp))) return "Informe o seu WhatsApp com DDD.";
    if (tem("categorias") && !f.categorias.length) return "Marque ao menos uma categoria do que você vende.";
    if (tem("pagamentos") && !f.pagamentos.length) return "Marque ao menos uma forma de pagamento.";
    if (tem("taxa_entrega")) { const v = Number(String(f.taxa_entrega).replace(",", ".")); if (!Number.isFinite(v) || v < 0 || v > 999) return "A taxa de entrega deve ficar entre 0 e 999."; }
    if (tem("horario") && f.usar_horario && !f.horario.some(d => d.aberto)) return "Marque ao menos um dia aberto para seguir o horário automaticamente.";
    if (tem("cor_principal") && contrasteBranco(f.cor_principal) < 3) return "A cor principal é clara demais. Escolha uma mais escura.";
    return "";
  }
  async function enviarConfig(f, chaves, concluir) {
    const dados = {};
    chaves.forEach(k => { if (k !== "logo_url") dados[k] = f[k]; });
    if (dados.taxa_entrega != null) dados.taxa_entrega = Number(String(dados.taxa_entrega).replace(",", "."));
    if (dados.slug) dados.slug = f.slug;
    const logoAntiga = rest && rest.logo_url;
    try {
      if (chaves.includes("logo_url")) {
        if (f.logoBlob) dados.logo_url = DEMO ? f.logoPrev : await subirLogo(f.logoBlob);
        else if (f.logoRemovida) dados.logo_url = "";
      }
    } catch (e) { return { ok: false, msg: e.message }; }
    if (DEMO) {
      rest = Object.assign({}, rest, dados, dados.logo_url === "" ? { logo_url: null } : {}, concluir ? { configurado: true } : {});
    } else {
      const { error } = await sb.rpc("salvar_configuracao", { p_restaurante: restId, p_dados: dados, p_concluir: !!concluir });
      if (error) return { ok: false, msg: error.message };
      await carregarRestauranteCfg();
    }
    if (chaves.includes("logo_url") && (f.logoBlob || f.logoRemovida)) { apagarLogoAntiga(logoAntiga); f.logo_url = (rest && rest.logo_url) || ""; f.logoBlob = null; f.logoRemovida = false; }
    if (rest && rest.nome) { restNome = rest.nome; $("#nomeRest").textContent = "· " + rest.nome; }
    return { ok: true };
  }

  /* ---- aba Configurações ---- */
  function renderConfig() {
    const raiz = $("#config");
    raiz.replaceChildren();
    const f = formInicial();
    const link = location.origin + "/pedido.html?r=" + (rest && rest.slug ? rest.slug : "");
    const topo = el("div", "cfg__bloco cfg__bloco--link");
    topo.appendChild(el("span", "cfg__rot", "Link do seu cardápio para os clientes"));
    const lin = el("div", "cfg__linklinha"), a = el("a", "cfg__url", link); a.href = link; a.target = "_blank"; a.rel = "noopener";
    const cp = el("button", "cfg__sec", "Copiar"); cp.type = "button";
    cp.addEventListener("click", async () => { try { await navigator.clipboard.writeText(link); cp.textContent = "Copiado ✓"; } catch (e) { cp.textContent = "Selecione e copie"; } setTimeout(() => { cp.textContent = "Copiar"; }, 2000); });
    lin.appendChild(a); lin.appendChild(cp); topo.appendChild(lin); raiz.appendChild(topo);
    const blocos = [
      ["Dados do restaurante", "Nome e contatos.", () => secDados(f, "config"), ["nome", "telefone", "endereco", "responsavel_nome", "responsavel_whatsapp"]],
      ["O que você vende", "Só as categorias marcadas aparecem no app dos clientes e no seu cardápio. Marcar uma categoria nova cria o cardápio dela com os preços padrão; desmarcar só esconde, sem apagar nada.", () => secCategorias(f), ["categorias"]],
      ["Horário de funcionamento", "Os clientes veem o horário no topo do cardápio.", () => secHorario(f), ["horario", "usar_horario"]],
      ["Pagamento e entrega", "Formas de pagamento aceitas e taxa de entrega.", () => secPagamento(f), ["pagamentos", "taxa_entrega"]],
      ["Visual do seu cardápio", "Logo e cores que os clientes veem no app.", () => secVisual(f), ["logo_url", "cor_principal", "cor_destaque"]]
    ];
    blocos.forEach(([titulo, sub, build, chaves]) => {
      const sec = el("section", "cfg__bloco");
      sec.appendChild(el("h2", "cfg__titulo", titulo)); sec.appendChild(el("p", "cfg__sub", sub));
      sec.appendChild(build());
      const rod = el("div", "cfg__rodape"), btn = el("button", "cfg__salvar", "Salvar"), msg = el("span", "cfg__msg");
      btn.type = "button"; msg.setAttribute("role", "status");
      btn.addEventListener("click", async () => {
        const erro = validar(f, chaves);
        if (erro) { msg.textContent = erro; msg.className = "cfg__msg cfg__msg--erro"; return; }
        btn.disabled = true; msg.textContent = "Salvando…"; msg.className = "cfg__msg";
        const antes = categoriasRest().slice();
        const r = await enviarConfig(f, chaves, false);
        btn.disabled = false;
        if (!r.ok) { msg.textContent = r.msg; msg.className = "cfg__msg cfg__msg--erro"; return; }
        msg.textContent = DEMO ? "Salvo (demonstração)" : "Salvo ✓"; msg.className = "cfg__msg cfg__msg--ok";
        if (chaves.includes("categorias")) {
          cardapioCarregado = false; itensMenu = [];
          const nova = categoriasRest().filter(c => !antes.includes(c));
          if (nova.length) aviso("Categoria liberada! Confira os preços dela na aba Cardápio.");
        }
        setTimeout(() => { msg.textContent = ""; }, 4000);
      });
      rod.appendChild(btn); rod.appendChild(msg); sec.appendChild(rod); raiz.appendChild(sec);
    });
  }

  /* ---- primeiro acesso: assistente em passos ---- */
  function abrirAssistente() {
    $("#login").hidden = true; $("#painel").hidden = true;
    const raiz = $("#assistente");
    raiz.hidden = false;
    const f = formInicial();
    let passo = 0;
    const PASSOS = [
      { t: "Você e o restaurante", s: "Conte um pouco sobre o seu negócio.", build: () => secDados(f, "assistente"), chaves: ["nome", "slug", "telefone", "endereco", "responsavel_nome", "responsavel_whatsapp"] },
      { t: "O que você vende?", s: "Só as categorias marcadas ficam liberadas para os seus clientes. Dá para mudar depois, em Configurações.", build: () => secCategorias(f), chaves: ["categorias"] },
      { t: "Funcionamento, pagamento e entrega", s: "Quando você abre, como recebe e quanto cobra pela entrega.", build: () => { const d = el("div"); d.appendChild(secHorario(f)); d.appendChild(secPagamento(f)); return d; }, chaves: ["horario", "usar_horario", "pagamentos", "taxa_entrega"] },
      { t: "Logo e cores", s: "Deixe o cardápio com a cara do seu restaurante. Se preferir, faça isso depois.", build: () => secVisual(f), chaves: ["logo_url", "cor_principal", "cor_destaque"], ultimo: true }
    ];
    function desenhar() {
      const p = PASSOS[passo];
      raiz.replaceChildren();
      const card = el("div", "assistente__card");
      const cab = el("div", "assistente__cab");
      cab.appendChild(el("div", "assistente__marca", "PedeAÍ"));
      const sair = el("button", "cfg__link", "Sair"); sair.type = "button";
      sair.addEventListener("click", async () => { if (!DEMO) { await sb.auth.signOut(); } rest = null; if (DEMO) { location.search = "?demo"; return; } mostrarLogin(""); });
      cab.appendChild(sair); card.appendChild(cab);
      if (passo === 0) card.appendChild(el("p", "assistente__boas", "Bem-vindo! Vamos configurar o seu restaurante em 4 passos rápidos."));
      const trilho = el("ol", "assistente__passos");
      PASSOS.forEach((x, i) => trilho.appendChild(el("li", i < passo ? "feito" : i === passo ? "atual" : "", String(i + 1))));
      card.appendChild(trilho);
      card.appendChild(el("h1", "assistente__titulo", p.t));
      card.appendChild(el("p", "cfg__sub", p.s));
      card.appendChild(p.build());
      const erro = el("p", "cfg__msg cfg__msg--erro assistente__erro", ""); erro.hidden = true; erro.setAttribute("role", "alert");
      card.appendChild(erro);
      const rod = el("div", "assistente__rodape");
      const voltar = el("button", "cfg__sec", "Voltar"); voltar.type = "button"; voltar.hidden = passo === 0;
      voltar.addEventListener("click", () => { passo--; desenhar(); });
      const seguir = el("button", "cfg__salvar", p.ultimo ? "Concluir e abrir o painel" : "Continuar"); seguir.type = "button";
      const mostrar = txt => { erro.textContent = txt; erro.hidden = !txt; };
      seguir.addEventListener("click", async () => {
        mostrar("");
        const msg = validar(f, p.chaves);
        if (msg) return mostrar(msg);
        seguir.disabled = true;
        if (p.chaves.includes("slug") && f._slugOk !== true && !(await checarSlug(f, f._slugInfo))) { seguir.disabled = false; return mostrar("Escolha outro endereço de link."); }
        const r = await enviarConfig(f, p.chaves, !!p.ultimo);
        if (!r.ok) { seguir.disabled = false; return mostrar(r.msg); }
        if (!p.ultimo) { passo++; desenhar(); window.scrollTo(0, 0); return; }
        raiz.hidden = true;
        if (DEMO) { abrirPainel(rest.nome); trocarAba("cardapio"); aviso("Assistente concluído (demonstração)."); return; }
        await entrar(usuario);
        trocarAba("cardapio");
        aviso("Tudo pronto! Confira os preços do seu cardápio.");
      });
      rod.appendChild(voltar); rod.appendChild(seguir); card.appendChild(rod);
      raiz.appendChild(card);
    }
    desenhar();
  }

  /* ---------------------------------------------------------------- impressão (cupom 80 mm) */
  function imprimir(o) {
    const d = new Date(o.criado_em), L = "--------------------------------";
    const t = [restNome.toUpperCase(), "PEDIDO " + num(o.numero), d.toLocaleString("pt-BR"), L,
      o.tipo_entrega === "entrega" ? "ENTREGA" : "RETIRADA NO LOCAL",
      o.cliente_nome, "Tel: " + o.cliente_telefone];
    if (o.tipo_entrega === "entrega") t.push(enderecoTexto(o.endereco));
    t.push(L);
    (o.order_items || []).forEach(function (it) {
      const e = estrutura(it);
      if (!e) { t.push("* " + it.descricao + (it.qtd > 1 ? " x" + it.qtd : ""), ""); return; }
      t.push("* " + (e.qtd > 1 ? e.qtd + "x " : "") + TIPOS[e.tipo].toUpperCase() + (e.tamanho ? " " + e.tamanho : "") + " - " + e.titulo.toUpperCase());
      e.partes.forEach(function (p, i) {
        if (p.nome) t.push((e.partes.length > 1 ? (i + 1) + ") " : "  ") + p.nome.toUpperCase());
        p.menos.forEach(x => t.push("   >> SEM " + x.toUpperCase()));
        p.mais.forEach(x => t.push("   >> MAIS " + x.toUpperCase()));
        if (p.cortado) t.push("   !! NOME CORTADO: CONFIRA OS INGREDIENTES");
        t.push("   " + (p.ings.join(", ") || (e.tipo === "pizza" ? "só molho" : "só o pão")));
      });
      if (e.borda) t.push("  BORDA: " + e.borda.toUpperCase());
      t.push("");
    });
    t.push(L, "TOTAL: " + reais(o.total), "Pagamento: " + pagamentoTexto(o));
    $("#ticket").textContent = t.join("\n");
    document.body.classList.add("imprimindo");
    window.print();
  }
  window.addEventListener("afterprint", () => document.body.classList.remove("imprimindo"));

  /* ---------------------------------------------------------------- dados */
  async function mudarStatus(o, novo) {
    const antigo = o.status;
    o.status = novo; novos.delete(o.id);
    if (FINAIS.includes(novo)) pedidos.delete(o.id);
    render();
    if (DEMO) return;
    const { error } = await sb.from("orders").update({ status: novo }).eq("id", o.id);
    if (error) {
      o.status = antigo; pedidos.set(o.id, o); render();
      aviso("Não foi possível atualizar o pedido " + num(o.numero) + ". Verifique a conexão e tente de novo.");
      return;
    }
    sb.from("order_events").insert({ order_id: o.id, status: novo, por: usuario.id }).then(function () { });
  }

  async function carregar() {
    const desde = new Date(Date.now() - 18 * 3600e3).toISOString();
    const { data, error } = await sb.from("orders").select("*, order_items(*)")
      .eq("restaurant_id", restId).gte("criado_em", desde).not("status", "in", "(entregue,cancelado)").order("criado_em");
    if (error) { aviso("Não foi possível carregar os pedidos."); return; }
    const antes = new Set(pedidos.keys());
    pedidos.clear();
    data.forEach(o => pedidos.set(o.id, o));
    novos.forEach(id => { const o = pedidos.get(id); if (!o || o.status !== "recebido") novos.delete(id); });
    data.forEach(o => { if (!primeiraCarga && !antes.has(o.id)) marcarNovo(o.id); });
    primeiraCarga = false;
    render();
  }

  async function aoMudar(p) {
    if (p.eventType === "DELETE") return;
    const id = p.new.id;
    if (FINAIS.includes(p.new.status)) { pedidos.delete(id); novos.delete(id); render(); return; }
    if (p.new.status !== "recebido") novos.delete(id);
    if (pedidos.has(id)) { Object.assign(pedidos.get(id), p.new); render(); return; }
    /* Pedido novo: o evento não traz os itens, então busca o pedido completo */
    const { data } = await sb.from("orders").select("*, order_items(*)").eq("id", id).single();
    if (data) { pedidos.set(id, data); marcarNovo(id); render(); }
  }

  function abrirPainel(nome) {
    restNome = nome; $("#nomeRest").textContent = "· " + nome;
    $("#login").hidden = true; $("#assistente").hidden = true; $("#painel").hidden = false;
  }

  async function entrar(user) {
    usuario = user;
    const { data: ms, error } = await sb.from("restaurant_members")
      .select("restaurant_id, papel, restaurants(slug, nome)").eq("user_id", user.id);
    if (error || !ms || !ms.length) {
      await sb.auth.signOut();
      mostrarLogin("Esta conta não está vinculada a nenhum restaurante.");
      return;
    }
    const m = ms.find(x => x.restaurants && x.restaurants.slug === CFG.restaurante) || ms[0];
    restId = m.restaurant_id;
    rest = null;
    await carregarRestauranteCfg();
    if (rest && rest.configurado === false) {          /* primeiro acesso: o dono preenche o assistente antes de usar o painel */
      if (m.papel === "dono") { abrirAssistente(); return; }
      await sb.auth.signOut();
      mostrarLogin("O dono do restaurante ainda precisa concluir a configuração inicial.");
      return;
    }
    abrirPainel((rest && rest.nome) || (m.restaurants ? m.restaurants.nome : ""));
    await carregarLoja();
    await carregarNomes();
    await carregar();
    if (canal) sb.removeChannel(canal);
    canal = sb.channel("cozinha-" + restId)
      .on("postgres_changes", { event: "*", schema: "public", table: "orders", filter: "restaurant_id=eq." + restId }, aoMudar)
      .subscribe(function (st) {
        $("#conexao").dataset.estado = st === "SUBSCRIBED" ? "ok" : "off";
        if (st === "SUBSCRIBED") carregar(); /* recupera o que chegou durante uma queda */
      });
  }

  function mostrarLogin(msg) {
    $("#painel").hidden = true; $("#assistente").hidden = true; $("#login").hidden = false;
    const e = $("#loginErro"); e.textContent = msg || ""; e.hidden = !msg;
    $("#loginBtn").disabled = false; $("#loginBtn").textContent = "Entrar";
  }

  /* ---------------------------------------------------------------- demonstração */
  function semearDemo() {
    const agora = Date.now();
    const mk = (n, min, st, tipo, nome, itens, pag, extra) => ({
      id: "demo-" + n, numero: n, status: st, tipo_entrega: tipo, criado_em: new Date(agora - min * 60000).toISOString(),
      cliente_nome: nome, cliente_telefone: "(54) 99999-00" + (10 + n), pagamento: pag, total: itens.reduce((s, i) => s + i[1], 0) + (tipo === "entrega" ? 8.9 : 0),
      troco_para: null, endereco: tipo === "entrega" ? { rua: "Rua das Flores", numero: String(100 + n), bairro: "Centro", cep: "99470000", complemento: "" } : null,
      order_items: itens.map(i => ({ descricao: i[0], qtd: 1, tipo: i[2] && i[2].tipo, config: i[2] && i[2].config })), ...(extra || {})
    });
    const P = (tamanho, setores, borda) => ({ tipo: "pizza", config: { tamanho: tamanho, setores: setores, borda: borda } });
    const S = (sabor, ...ids) => ({ sabor: sabor, ingredientes: Object.fromEntries(ids.map(i => [i, 1])) });
    [mk(1, 22, "em_preparo", "entrega", "Ana Souza", [["Pizza G", 61.9, P("G", [S("Calabresa, sem cebola", "mucarela", "calabresa"), S("Bacon + azeitona", "mucarela", "bacon", "azeitona")], ["catupiry"])]], "pix"),
    mk(2, 9, "recebido", "retirada", "Carlos Lima", [["Espaguete ao bolonhesa", 37, { tipo: "massa", config: { tipo_massa: "espaguete", molho: "bolonhesa", ingredientes: { frango: 1 }, finalizacoes: { cheddar: 1 } } }],
      ["Xis Salada", 32, { tipo: "xis", config: { sabor: "Xis Salada + bacon, sem ovo", camadas: { carne: 1, queijo: 1, alface: 1, tomate: 1, bacon: 1 } } }]], "dinheiro", { troco_para: 100 }),
    mk(3, 3, "recebido", "entrega", "Marina Alves", [["Pizza GG", 88.9, P("GG", [S("Calabresa", "mucarela", "calabresa", "azeitona", "cebola", "oregano"), S("Portuguesa", "mucarela", "presunto", "azeitona", "cebola", "ovo", "oregano"), S("Marguerita", "mucarela", "manjericao", "oregano"), S("Napolitana", "mucarela", "parmesao", "tomate", "oregano")], ["cheddar", "catupiry"])]], "cartao"),
    mk(4, 30, "pronto", "retirada", "João Pedro", [["Lanche no australiano", 33.9, { tipo: "lanche", config: { pao: "australiano", camadas: { carne: 1, picles: 1 } } }]], "pix")
    ].forEach(o => pedidos.set(o.id, o));
    let n = 5;
    setInterval(function () {
      if (n > 9) return;
      const o = mk(n, 0, "recebido", n % 2 ? "entrega" : "retirada", "Cliente " + n, [["Pizza G: muçarela, tomate, manjericão", 56.9]], "pix");
      pedidos.set(o.id, o); marcarNovo(o.id); render(); n++;
    }, 25000);
  }

  /* ---------------------------------------------------------------- início */
  async function iniciar() {
    $("#sair").hidden = DEMO;
    if (DEMO) { $("#modoDemo").hidden = false; $("#conexao").dataset.estado = "ok"; semearDemo(); rest = demoRest(); abrirPainel("Restaurante Demo"); carregarLoja(); carregarNomes(); render(); if (new URLSearchParams(location.search).has("assistente")) abrirAssistente(); return; }
    sb = window.supabase.createClient(CFG.apiUrl, CFG.anonKey, { auth: { storageKey: "pedeai-equipe" } });
    $("#formLogin").addEventListener("submit", async function (e) {
      e.preventDefault();
      $("#loginBtn").disabled = true; $("#loginBtn").textContent = "Entrando…";
      const { data, error } = await sb.auth.signInWithPassword({ email: $("#loginEmail").value.trim(), password: $("#loginSenha").value });
      if (error || !data.user) { mostrarLogin("E-mail ou senha incorretos."); return; }
      try { await entrar(data.user); } catch (err) { console.error(err); if ($("#painel").hidden) mostrarLogin("Não foi possível abrir o painel. Tente novamente."); }
    });
    $("#sair").addEventListener("click", async function () {
      if (canal) sb.removeChannel(canal);
      await sb.auth.signOut(); pedidos.clear(); novos.clear(); primeiraCarga = true;
      cardapioCarregado = false; itensMenu = []; trocarAba("pedidos"); mostrarLogin("");
    });
    document.addEventListener("visibilitychange", function () { if (!document.hidden && restId) carregar(); });
    setInterval(function () { if (restId && !document.hidden) carregar(); }, 60000); /* rede de segurança do Realtime */
    /* Se algo falhar ao conectar (rede, sessão vencida, projeto pausado), nunca deixa a tela em branco: mostra o login */
    const semTela = () => $("#painel").hidden && $("#assistente").hidden && $("#login").hidden;
    try {
      const { data } = await sb.auth.getSession();
      if (data.session) await entrar(data.session.user); else mostrarLogin("");
    } catch (e) {
      console.error("Painel: falha ao iniciar", e);
      if (semTela()) mostrarLogin("Não foi possível conectar agora. Verifique a internet e entre novamente.");
    }
  }
  iniciar();
})();
