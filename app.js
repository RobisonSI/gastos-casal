import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const VERSAO = '1.0.0';
const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// ===================================================================
// Utilitários
// ===================================================================
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const fmt = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const brl = (v) => fmt.format(Number(v) || 0);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function parseValor(t) {
  let s = String(t ?? '').replace(/R\$|\s/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Math.round(Number(s) * 100) / 100;
  return Number.isFinite(n) && n > 0 ? n : null;
}
function hojeISO() {
  // data de hoje no fuso de São Paulo, formato AAAA-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}
const mesAtual = () => hojeISO().slice(0, 7);
function somaMes(mes, delta) {
  const [a, m] = mes.split('-').map(Number);
  const d = new Date(a, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
function nomeMes(mes) {
  const [a, m] = mes.split('-').map(Number);
  return cap(new Date(a, m - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }));
}
function nomeDia(iso) {
  const [a, m, d] = iso.split('-').map(Number);
  return cap(new Date(a, m - 1, d).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' }));
}
const CORES_PESSOA = ['#0f766e', '#c026d3', '#2563eb', '#ea580c'];
const corPessoa = (id) => CORES_PESSOA[Math.max(0, estado.membros.findIndex((m) => m.user_id === id)) % CORES_PESSOA.length];
const corCategoria = (nome) => estado.categorias.find((c) => c.nome === nome)?.cor || '#64748b';

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2800);
}
function erro(e) {
  console.error(e);
  toast('⚠️ ' + (e?.message || e || 'Erro inesperado'));
}

// ===================================================================
// Modal genérico (formulário ou lista de ações)
// ===================================================================
function abrirModal({ titulo, texto, campos = [], botoes }) {
  return new Promise((resolve) => {
    const dlg = $('#modal');
    const form = $('#modal-form');
    form.innerHTML = `
      <h3>${esc(titulo)}</h3>
      ${texto ? `<p>${esc(texto)}</p>` : ''}
      ${campos.map((c) => `
        <label>${esc(c.label)}
          ${c.tipo === 'select'
            ? `<select name="${c.nome}">${c.opcoes.map((o) => `<option value="${esc(o.valor)}" ${String(o.valor) === String(c.valor ?? '') ? 'selected' : ''}>${esc(o.texto)}</option>`).join('')}</select>`
            : `<input name="${c.nome}" type="${c.tipo || 'text'}" ${c.tipo === 'valor' ? 'inputmode="decimal"' : ''}
                 value="${esc(c.valor ?? '')}" placeholder="${esc(c.placeholder ?? '')}" ${c.obrigatorio ? 'required' : ''}>`}
        </label>`).join('')}
      <div class="botoes">
        ${botoes.map((b, i) => `<button class="btn ${b.classe || 'btn-secundario'}" value="${i}" ${b.validar === false ? 'formnovalidate' : ''}>${esc(b.texto)}</button>`).join('')}
      </div>`;
    form.querySelectorAll('input[type=valor]').forEach((i) => (i.type = 'text'));
    const fechar = (resultado) => { dlg.close(); resolve(resultado); };
    form.onsubmit = (ev) => {
      ev.preventDefault();
      const idx = Number(ev.submitter?.value ?? -1);
      const valores = Object.fromEntries(new FormData(form).entries());
      fechar({ acao: botoes[idx]?.id, valores });
    };
    dlg.oncancel = () => resolve({ acao: null });
    dlg.showModal();
    const primeiro = form.querySelector('input');
    if (primeiro && campos.length) setTimeout(() => primeiro.focus(), 50);
  });
}
const confirmar = async (titulo, texto, rotulo = 'Confirmar') =>
  (await abrirModal({ titulo, texto, botoes: [
    { id: 'ok', texto: rotulo, classe: 'btn-perigo' },
    { id: null, texto: 'Cancelar', validar: false },
  ] })).acao === 'ok';

// ===================================================================
// Estado
// ===================================================================
const estado = {
  usuario: null,
  mes: mesAtual(),
  aba: 'inicio',
  resumo: null,
  gastos: [],
  contas: [],
  pagas: new Set(),
  receitasFixas: [],
  receitasExtras: [],
  membros: [],
  categorias: [],
  alerta: 300,
};

// ===================================================================
// Carregamento de dados
// ===================================================================
const vigenteNoMes = (q, mes) => q.lte('desde_mes', mes).or(`ate_mes.is.null,ate_mes.gte.${mes}`);

async function carregarBase() {
  const [m, c, cfg] = await Promise.all([
    sb.from('membros').select('*').order('criado_em'),
    sb.from('categorias').select('*').order('ordem').order('nome'),
    sb.from('config').select('*'),
  ]);
  if (m.error) throw m.error;
  estado.membros = m.data;
  estado.categorias = c.data || [];
  const a = (cfg.data || []).find((x) => x.chave === 'alerta_saldo');
  estado.alerta = a ? Number(a.valor) : 300;
}

async function carregarMes() {
  const mes = estado.mes;
  const [r, g, cf, cp, rf, re] = await Promise.all([
    sb.rpc('resumo_mes', { p_mes: mes }),
    sb.from('gastos').select('*').eq('mes', mes).order('data', { ascending: false }).order('id', { ascending: false }),
    vigenteNoMes(sb.from('contas_fixas').select('*'), mes).order('dia_vencimento', { nullsFirst: false }).order('descricao'),
    sb.from('contas_pagas').select('conta_id').eq('mes', mes),
    vigenteNoMes(sb.from('receitas_fixas').select('*'), mes).order('descricao'),
    sb.from('receitas_extras').select('*').eq('mes', mes).order('id'),
  ]);
  for (const x of [r, g, cf, cp, rf, re]) if (x.error) throw x.error;
  estado.resumo = r.data;
  estado.gastos = g.data;
  estado.contas = cf.data;
  estado.pagas = new Set(cp.data.map((x) => x.conta_id));
  estado.receitasFixas = rf.data;
  estado.receitasExtras = re.data;
  renderizar();
}

let recarregarTimer;
function recarregarEmBreve(base = false) {
  clearTimeout(recarregarTimer);
  recarregarTimer = setTimeout(async () => {
    try { if (base) await carregarBase(); await carregarMes(); } catch (e) { erro(e); }
  }, 250);
}

// ===================================================================
// Renderização
// ===================================================================
function renderizar() {
  const r = estado.resumo || {};
  const atual = estado.mes === mesAtual();
  $('#mes-nome').textContent = nomeMes(estado.mes);
  $('#mes-hoje').hidden = atual;

  // --- saldo
  const saldo = Number(r.saldo || 0);
  $('#saldo-valor').textContent = brl(saldo);
  $('#saldo-card').classList.toggle('negativo', saldo < 0);
  $('#r-receitas').textContent = brl(r.receitas);
  $('#r-fixas').textContent = '− ' + brl(r.contas_fixas);
  $('#r-gastos').textContent = '− ' + brl(r.gastos);
  const uso = r.receitas > 0 ? Math.min(100, ((Number(r.contas_fixas) + Number(r.gastos)) / Number(r.receitas)) * 100) : 0;
  $('#barra-uso').style.width = uso + '%';
  const al = $('#alerta');
  if (r.receitas > 0 && saldo < estado.alerta) {
    al.hidden = false;
    al.textContent = saldo < 0
      ? `🚨 Saldo negativo! Os gastos passaram ${brl(-saldo)} do disponível.`
      : `⚠️ Atenção: saldo abaixo de ${brl(estado.alerta)}.`;
  } else al.hidden = true;
  if (!r.receitas && !estado.receitasFixas.length) {
    al.hidden = false;
    al.textContent = '👋 Comece cadastrando o salário em Receitas e as contas fixas em Contas.';
  }

  // --- gastos
  const lg = $('#lista-gastos');
  lg.dataset.vazio = 'Nenhum gasto lançado neste mês.';
  $('#qtd-gastos').textContent = estado.gastos.length ? `(${estado.gastos.length})` : '';
  let html = '';
  let diaAnterior = '';
  for (const g of estado.gastos) {
    if (g.data !== diaAnterior) { html += `<li class="dia">${esc(nomeDia(g.data))}</li>`; diaAnterior = g.data; }
    const ini = (g.autor_nome || '?').trim().charAt(0).toUpperCase();
    html += `<li data-gasto="${g.id}">
      <div class="avatar" style="background:${corPessoa(g.autor_id)}" title="${esc(g.autor_nome)}">${esc(ini)}</div>
      <div class="item-info">
        <div class="item-titulo">${esc(g.descricao)}</div>
        <div class="item-sub">
          <span class="chip" style="background:${corCategoria(g.categoria)}">${esc(g.categoria)}</span>
          ${g.parcelas > 1 ? `<span>parcela ${g.parcela}/${g.parcelas}</span>` : ''}
          ${g.origem === 'siri' ? '<span title="Lançado pela Siri">🎙️</span>' : ''}
        </div>
      </div>
      <div class="item-valor">${brl(g.valor)}</div>
    </li>`;
  }
  lg.innerHTML = html;

  // --- contas fixas
  const lc = $('#lista-contas');
  lc.dataset.vazio = 'Nenhuma conta fixa. Cadastre internet, água, energia, financiamentos…';
  lc.innerHTML = estado.contas.map((c) => {
    const paga = estado.pagas.has(c.id);
    const fim = c.ate_mes ? ` · até ${nomeMes(c.ate_mes)}` : '';
    return `<li data-conta="${c.id}" class="${paga ? 'paga' : ''}">
      <div class="check ${paga ? 'ok' : ''}" data-pagar="${c.id}" role="checkbox" aria-checked="${paga}">${paga ? '✓' : ''}</div>
      <div class="item-info">
        <div class="item-titulo">${esc(c.descricao)}</div>
        <div class="item-sub">${c.dia_vencimento ? `vence dia ${c.dia_vencimento}` : 'sem vencimento'}${esc(fim)}</div>
      </div>
      <div class="item-valor">${brl(c.valor)}</div>
    </li>`;
  }).join('');
  const totalPagas = estado.contas.filter((c) => estado.pagas.has(c.id)).reduce((s, c) => s + Number(c.valor), 0);
  $('#c-total').textContent = brl(r.contas_fixas);
  $('#c-pagas').innerHTML = `${estado.contas.filter((c) => estado.pagas.has(c.id)).length} de ${estado.contas.length} <small style="font-weight:400">(${brl(totalPagas)})</small>`;

  // --- receitas
  const lrf = $('#lista-receitas-fixas');
  lrf.dataset.vazio = 'Cadastre aqui o salário.';
  lrf.innerHTML = estado.receitasFixas.map((x) => `<li data-receita-fixa="${x.id}">
      <div class="item-info"><div class="item-titulo">${esc(x.descricao)}</div>
      <div class="item-sub">desde ${esc(nomeMes(x.desde_mes))}${x.ate_mes ? ' · até ' + esc(nomeMes(x.ate_mes)) : ''}</div></div>
      <div class="item-valor">${brl(x.valor)}</div></li>`).join('');
  const lre = $('#lista-receitas-extras');
  lre.dataset.vazio = 'Nenhuma receita extra neste mês.';
  lre.innerHTML = estado.receitasExtras.map((x) => `<li data-receita-extra="${x.id}">
      <div class="item-info"><div class="item-titulo">${esc(x.descricao)}</div></div>
      <div class="item-valor">${brl(x.valor)}</div></li>`).join('');

  renderizarRelatorio();
  renderizarAjustes();
}

function renderizarRelatorio() {
  const r = estado.resumo || {};
  $('#rel-resumo').innerHTML = `
    <h3>Resumo de ${esc(nomeMes(estado.mes))}</h3>
    <div class="rel-linha"><span>Receitas fixas</span><b>${brl(r.receitas_fixas)}</b></div>
    <div class="rel-linha"><span>Receitas extras</span><b>${brl(r.receitas_extras)}</b></div>
    <div class="rel-linha"><span>Contas fixas</span><b>− ${brl(r.contas_fixas)}</b></div>
    <div class="rel-linha"><span>Gastos do dia a dia</span><b>− ${brl(r.gastos)}</b></div>
    <div class="rel-linha total"><span>Saldo</span><span>${brl(r.saldo)}</span></div>`;

  const cats = r.por_categoria || [];
  const max = Math.max(1, ...cats.map((c) => Number(c.total)));
  const totalG = Number(r.gastos) || 1;
  $('#rel-categorias').innerHTML = cats.length
    ? cats.map((c) => `<div class="barra-cat">
        <div class="rotulo"><span>${esc(c.categoria)}</span><span><b>${brl(c.total)}</b> · ${Math.round((c.total / totalG) * 100)}%</span></div>
        <div class="trilho"><div class="preench" style="width:${(c.total / max) * 100}%;background:${c.cor}"></div></div>
      </div>`).join('')
    : '<p class="dica">Sem gastos neste mês.</p>';

  const porPessoa = {};
  for (const g of estado.gastos) porPessoa[g.autor_nome || '—'] = (porPessoa[g.autor_nome || '—'] || 0) + Number(g.valor);
  const pessoas = Object.entries(porPessoa).sort((a, b) => b[1] - a[1]);
  $('#rel-pessoas').innerHTML = pessoas.length
    ? pessoas.map(([n, v]) => `<div class="rel-linha"><span>${esc(n)}</span><b>${brl(v)}</b></div>`).join('')
    : '<p class="dica">Sem gastos neste mês.</p>';
}

function renderizarAjustes() {
  const eu = estado.membros.find((m) => m.user_id === estado.usuario?.id);
  if (document.activeElement !== $('#meu-nome')) $('#meu-nome').value = eu?.nome || '';
  if (document.activeElement !== $('#alerta-valor')) $('#alerta-valor').value = String(estado.alerta).replace('.', ',');
  $('#url-lancar').textContent = `${SUPABASE_URL}/rest/v1/rpc/lancar_gasto_atalho`;
  $('#url-saldo').textContent = `${SUPABASE_URL}/rest/v1/rpc/saldo_atalho`;
  $('#chave-publica').textContent = SUPABASE_ANON_KEY;
  $('#lista-categorias').innerHTML = estado.categorias.map((c) => `<li data-categoria="${c.id}">
      <span class="bolinha" style="background:${c.cor}"></span>
      <div class="item-info"><div class="item-titulo">${esc(c.nome)}</div>
      <div class="item-sub">${esc(c.palavras_chave.join(', ') || '—')}</div></div></li>`).join('');
  $('#versao').textContent = `Gastos do Casal · versão ${VERSAO}`;
}

// ===================================================================
// Ações: gastos
// ===================================================================
function prepararFormGasto() {
  const sel = $('#form-gasto [name=parcelas]');
  sel.innerHTML = '<option value="1">À vista</option>' +
    Array.from({ length: 23 }, (_, i) => `<option value="${i + 2}">${i + 2}x</option>`).join('');
  $('#form-gasto [name=data]').value = hojeISO();
}

$('#form-gasto').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const valor = parseValor(f.valor.value);
  if (!valor) return toast('Informe um valor válido. Ex.: 45,90');
  const btn = f.querySelector('button');
  btn.disabled = true;
  try {
    const parcelas = Number(f.parcelas.value);
    const { error } = await sb.rpc('registrar_gasto', {
      p_valor: valor, p_descricao: f.descricao.value.trim(), p_parcelas: parcelas, p_data: f.data.value || null,
    });
    if (error) throw error;
    toast(`✅ ${brl(valor)} lançado${parcelas > 1 ? ` em ${parcelas}x` : ''}`);
    f.valor.value = ''; f.descricao.value = ''; f.parcelas.value = '1'; f.data.value = hojeISO();
    f.valor.blur(); f.descricao.blur();
    await carregarMes();
  } catch (e) { erro(e); } finally { btn.disabled = false; }
});

async function acoesGasto(id) {
  const g = estado.gastos.find((x) => x.id === id);
  if (!g) return;
  const botoes = [{ id: 'editar', texto: 'Editar', classe: 'btn-secundario' }];
  if (g.parcelas > 1) botoes.push({ id: 'excluir-todas', texto: `Excluir as ${g.parcelas} parcelas`, classe: 'btn-perigo' });
  botoes.push({ id: 'excluir', texto: g.parcelas > 1 ? 'Excluir só esta parcela' : 'Excluir', classe: 'btn-perigo' });
  botoes.push({ id: null, texto: 'Cancelar', validar: false });
  const { acao } = await abrirModal({
    titulo: `${g.descricao} — ${brl(g.valor)}`,
    texto: `${g.categoria} · lançado por ${g.autor_nome || '—'}${g.origem === 'siri' ? ' (Siri)' : ''}`,
    botoes,
  });
  try {
    if (acao === 'excluir') {
      const { error } = await sb.from('gastos').delete().eq('id', id);
      if (error) throw error;
      toast('Gasto excluído');
    } else if (acao === 'excluir-todas') {
      if (!(await confirmar('Excluir parcelas', `Isso remove as ${g.parcelas} parcelas de "${g.descricao}" em todos os meses.`, 'Excluir todas'))) return;
      const { error } = await sb.from('gastos').delete().eq('grupo', g.grupo);
      if (error) throw error;
      toast('Parcelas excluídas');
    } else if (acao === 'editar') {
      const r = await abrirModal({
        titulo: 'Editar gasto',
        campos: [
          { nome: 'valor', label: 'Valor', tipo: 'valor', valor: String(g.valor).replace('.', ','), obrigatorio: true },
          { nome: 'descricao', label: 'Descrição', valor: g.descricao, obrigatorio: true },
          { nome: 'categoria', label: 'Categoria', tipo: 'select', valor: g.categoria,
            opcoes: estado.categorias.map((c) => ({ valor: c.nome, texto: c.nome })) },
          { nome: 'data', label: 'Data', tipo: 'date', valor: g.data, obrigatorio: true },
        ],
        botoes: [{ id: 'salvar', texto: 'Salvar', classe: 'btn-primario' }, { id: null, texto: 'Cancelar', validar: false }],
      });
      if (r.acao !== 'salvar') return;
      const valor = parseValor(r.valores.valor);
      if (!valor) return toast('Valor inválido');
      const { error } = await sb.from('gastos').update({
        valor, descricao: r.valores.descricao.trim(), categoria: r.valores.categoria, data: r.valores.data,
      }).eq('id', id);
      if (error) throw error;
      toast('Gasto atualizado');
    } else return;
    await carregarMes();
  } catch (e) { erro(e); }
}

// ===================================================================
// Ações: contas fixas
// ===================================================================
async function alternarPaga(id) {
  try {
    if (estado.pagas.has(id)) {
      const { error } = await sb.from('contas_pagas').delete().eq('conta_id', id).eq('mes', estado.mes);
      if (error) throw error;
      estado.pagas.delete(id);
    } else {
      const { error } = await sb.from('contas_pagas').insert({ conta_id: id, mes: estado.mes });
      if (error) throw error;
      estado.pagas.add(id);
    }
    renderizar();
  } catch (e) { erro(e); }
}

const camposConta = (c = {}) => [
  { nome: 'descricao', label: 'Descrição', valor: c.descricao, placeholder: 'Ex.: Internet, Financiamento casa', obrigatorio: true },
  { nome: 'valor', label: 'Valor mensal', tipo: 'valor', valor: c.valor ? String(c.valor).replace('.', ',') : '', placeholder: '0,00', obrigatorio: true },
  { nome: 'dia', label: 'Dia do vencimento (opcional)', tipo: 'number', valor: c.dia_vencimento ?? '' },
  { nome: 'ate', label: 'Último mês (opcional — ex.: última parcela do financiamento)', tipo: 'month', valor: c.ate_mes ?? '' },
];

async function novaConta() {
  const r = await abrirModal({
    titulo: 'Nova conta fixa', campos: camposConta(),
    botoes: [{ id: 'salvar', texto: 'Salvar', classe: 'btn-primario' }, { id: null, texto: 'Cancelar', validar: false }],
  });
  if (r.acao !== 'salvar') return;
  const valor = parseValor(r.valores.valor);
  if (!valor) return toast('Valor inválido');
  try {
    const { error } = await sb.from('contas_fixas').insert({
      descricao: r.valores.descricao.trim(), valor,
      dia_vencimento: r.valores.dia ? Number(r.valores.dia) : null,
      desde_mes: estado.mes, ate_mes: r.valores.ate || null,
    });
    if (error) throw error;
    toast('Conta cadastrada');
    await carregarMes();
  } catch (e) { erro(e); }
}

async function acoesConta(id) {
  const c = estado.contas.find((x) => x.id === id);
  if (!c) return;
  const r = await abrirModal({
    titulo: 'Editar conta fixa', campos: camposConta(c),
    texto: 'Mudar o valor afeta todos os meses. Se o valor mudou daqui pra frente, use "Encerrar" e cadastre a conta de novo com o valor novo.',
    botoes: [
      { id: 'salvar', texto: 'Salvar', classe: 'btn-primario' },
      { id: 'encerrar', texto: 'Encerrar (último mês = este)', classe: 'btn-secundario', validar: false },
      { id: 'excluir', texto: 'Excluir de todos os meses', classe: 'btn-perigo', validar: false },
      { id: null, texto: 'Cancelar', validar: false },
    ],
  });
  try {
    if (r.acao === 'salvar') {
      const valor = parseValor(r.valores.valor);
      if (!valor) return toast('Valor inválido');
      const { error } = await sb.from('contas_fixas').update({
        descricao: r.valores.descricao.trim(), valor,
        dia_vencimento: r.valores.dia ? Number(r.valores.dia) : null, ate_mes: r.valores.ate || null,
      }).eq('id', id);
      if (error) throw error;
    } else if (r.acao === 'encerrar') {
      const { error } = await sb.from('contas_fixas').update({ ate_mes: estado.mes }).eq('id', id);
      if (error) throw error;
      toast(`Encerrada: vale até ${nomeMes(estado.mes)}`);
    } else if (r.acao === 'excluir') {
      if (!(await confirmar('Excluir conta', 'Ela some de TODOS os meses, inclusive os anteriores. Para só parar de contar daqui pra frente, use "Encerrar".', 'Excluir'))) return;
      const { error } = await sb.from('contas_fixas').delete().eq('id', id);
      if (error) throw error;
    } else return;
    await carregarMes();
  } catch (e) { erro(e); }
}

// ===================================================================
// Ações: receitas
// ===================================================================
async function novaReceitaFixa() {
  const r = await abrirModal({
    titulo: 'Nova receita fixa',
    campos: [
      { nome: 'descricao', label: 'Descrição', placeholder: 'Ex.: Salário Robison', obrigatorio: true },
      { nome: 'valor', label: 'Valor mensal (líquido)', tipo: 'valor', placeholder: '0,00', obrigatorio: true },
    ],
    botoes: [{ id: 'salvar', texto: 'Salvar', classe: 'btn-primario' }, { id: null, texto: 'Cancelar', validar: false }],
  });
  if (r.acao !== 'salvar') return;
  const valor = parseValor(r.valores.valor);
  if (!valor) return toast('Valor inválido');
  try {
    const { error } = await sb.from('receitas_fixas').insert({ descricao: r.valores.descricao.trim(), valor, desde_mes: estado.mes });
    if (error) throw error;
    await carregarMes();
  } catch (e) { erro(e); }
}

async function acoesReceitaFixa(id) {
  const x = estado.receitasFixas.find((i) => i.id === id);
  if (!x) return;
  const r = await abrirModal({
    titulo: 'Receita fixa',
    texto: 'Se o salário mudou, use "Encerrar" e cadastre o novo valor — assim os meses antigos continuam certos.',
    campos: [
      { nome: 'descricao', label: 'Descrição', valor: x.descricao, obrigatorio: true },
      { nome: 'valor', label: 'Valor mensal', tipo: 'valor', valor: String(x.valor).replace('.', ','), obrigatorio: true },
    ],
    botoes: [
      { id: 'salvar', texto: 'Salvar (vale para todos os meses)', classe: 'btn-primario' },
      { id: 'encerrar', texto: 'Encerrar (último mês = este)', classe: 'btn-secundario', validar: false },
      { id: 'excluir', texto: 'Excluir', classe: 'btn-perigo', validar: false },
      { id: null, texto: 'Cancelar', validar: false },
    ],
  });
  try {
    if (r.acao === 'salvar') {
      const valor = parseValor(r.valores.valor);
      if (!valor) return toast('Valor inválido');
      const { error } = await sb.from('receitas_fixas').update({ descricao: r.valores.descricao.trim(), valor }).eq('id', id);
      if (error) throw error;
    } else if (r.acao === 'encerrar') {
      const { error } = await sb.from('receitas_fixas').update({ ate_mes: estado.mes }).eq('id', id);
      if (error) throw error;
    } else if (r.acao === 'excluir') {
      if (!(await confirmar('Excluir receita', 'Ela some de todos os meses.', 'Excluir'))) return;
      const { error } = await sb.from('receitas_fixas').delete().eq('id', id);
      if (error) throw error;
    } else return;
    await carregarMes();
  } catch (e) { erro(e); }
}

async function novaReceitaExtra() {
  const r = await abrirModal({
    titulo: `Receita extra — ${nomeMes(estado.mes)}`,
    campos: [
      { nome: 'descricao', label: 'Descrição', placeholder: 'Ex.: 13º salário', obrigatorio: true },
      { nome: 'valor', label: 'Valor', tipo: 'valor', placeholder: '0,00', obrigatorio: true },
    ],
    botoes: [{ id: 'salvar', texto: 'Salvar', classe: 'btn-primario' }, { id: null, texto: 'Cancelar', validar: false }],
  });
  if (r.acao !== 'salvar') return;
  const valor = parseValor(r.valores.valor);
  if (!valor) return toast('Valor inválido');
  try {
    const { error } = await sb.from('receitas_extras').insert({ descricao: r.valores.descricao.trim(), valor, mes: estado.mes });
    if (error) throw error;
    await carregarMes();
  } catch (e) { erro(e); }
}

async function acoesReceitaExtra(id) {
  const x = estado.receitasExtras.find((i) => i.id === id);
  if (!x) return;
  if (!(await confirmar('Excluir receita extra', `${x.descricao} — ${brl(x.valor)}`, 'Excluir'))) return;
  try {
    const { error } = await sb.from('receitas_extras').delete().eq('id', id);
    if (error) throw error;
    await carregarMes();
  } catch (e) { erro(e); }
}

// ===================================================================
// Ações: categorias e ajustes
// ===================================================================
async function editarCategoria(id) {
  const c = id ? estado.categorias.find((x) => x.id === id) : { nome: '', palavras_chave: [], cor: '#64748b' };
  const botoes = [{ id: 'salvar', texto: 'Salvar', classe: 'btn-primario' }];
  if (id && c.nome !== 'Outros') botoes.push({ id: 'excluir', texto: 'Excluir categoria', classe: 'btn-perigo', validar: false });
  botoes.push({ id: null, texto: 'Cancelar', validar: false });
  const r = await abrirModal({
    titulo: id ? 'Editar categoria' : 'Nova categoria',
    texto: 'Palavras-chave separadas por vírgula. Sem acento tudo bem.',
    campos: [
      { nome: 'nome', label: 'Nome', valor: c.nome, obrigatorio: true },
      { nome: 'palavras', label: 'Palavras-chave', valor: c.palavras_chave.join(', '), placeholder: 'mercado, padaria, açougue' },
      { nome: 'cor', label: 'Cor', tipo: 'color', valor: c.cor },
    ],
    botoes,
  });
  try {
    if (r.acao === 'salvar') {
      const dados = {
        nome: r.valores.nome.trim(), cor: r.valores.cor,
        palavras_chave: r.valores.palavras.split(',').map((p) => p.trim().toLowerCase()).filter(Boolean),
      };
      const q = id ? sb.from('categorias').update(dados).eq('id', id) : sb.from('categorias').insert(dados);
      const { error } = await q;
      if (error) throw error;
    } else if (r.acao === 'excluir') {
      if (!(await confirmar('Excluir categoria', 'Os gastos já lançados mantêm o nome antigo.', 'Excluir'))) return;
      const { error } = await sb.from('categorias').delete().eq('id', id);
      if (error) throw error;
    } else return;
    await carregarBase();
    renderizar();
  } catch (e) { erro(e); }
}

async function carregarToken() {
  const { data, error } = await sb.rpc('meu_token');
  if (error) return erro(error);
  $('#meu-token').textContent = data;
}

// ===================================================================
// Exportação
// ===================================================================
async function exportarCSV() {
  const r = estado.resumo || {};
  const num = (v) => String(Number(v || 0).toFixed(2)).replace('.', ',');
  const linhas = [
    [`Gastos do Casal — ${nomeMes(estado.mes)}`],
    [],
    ['Receitas', num(r.receitas)], ['Contas fixas', num(r.contas_fixas)], ['Gastos', num(r.gastos)], ['Saldo', num(r.saldo)],
    [],
    ['CONTAS FIXAS', 'Valor', 'Vencimento', 'Paga?'],
    ...estado.contas.map((c) => [c.descricao, num(c.valor), c.dia_vencimento ?? '', estado.pagas.has(c.id) ? 'sim' : 'não']),
    [],
    ['GASTOS', 'Data', 'Categoria', 'Valor', 'Parcela', 'Quem', 'Origem'],
    ...[...estado.gastos].reverse().map((g) => [g.descricao, g.data.split('-').reverse().join('/'), g.categoria, num(g.valor),
      g.parcelas > 1 ? `${g.parcela}/${g.parcelas}` : '', g.autor_nome || '', g.origem]),
  ];
  const csv = '﻿' + linhas.map((l) => l.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\r\n');
  const nome = `gastos-${estado.mes}.csv`;
  const arquivo = new File([csv], nome, { type: 'text/csv' });
  try {
    if (navigator.canShare?.({ files: [arquivo] })) {
      await navigator.share({ files: [arquivo], title: nome });
      return;
    }
  } catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(arquivo);
  a.download = nome;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ===================================================================
// Navegação e eventos
// ===================================================================
function irPara(aba) {
  estado.aba = aba;
  $$('.aba').forEach((s) => (s.hidden = s.id !== `aba-${aba}`));
  $$('.abas button').forEach((b) => b.classList.toggle('ativa', b.dataset.aba === aba));
  if (aba === 'ajustes') carregarToken();
  window.scrollTo(0, 0);
}
$$('.abas button').forEach((b) => b.addEventListener('click', () => irPara(b.dataset.aba)));

function mudarMes(delta) {
  estado.mes = delta === 0 ? mesAtual() : somaMes(estado.mes, delta);
  $('#mes-nome').textContent = nomeMes(estado.mes);
  carregarMes().catch(erro);
}
$('#mes-ant').addEventListener('click', () => mudarMes(-1));
$('#mes-prox').addEventListener('click', () => mudarMes(1));
$('#mes-hoje').addEventListener('click', () => mudarMes(0));

// cliques nas listas (delegação)
document.addEventListener('click', (ev) => {
  const el = ev.target;
  const pagar = el.closest('[data-pagar]');
  if (pagar) { ev.stopPropagation(); return alternarPaga(Number(pagar.dataset.pagar)); }
  const li = el.closest('li[data-gasto],li[data-conta],li[data-receita-fixa],li[data-receita-extra],li[data-categoria]');
  if (li) {
    if (li.dataset.gasto) return acoesGasto(Number(li.dataset.gasto));
    if (li.dataset.conta) return acoesConta(Number(li.dataset.conta));
    if (li.dataset.receitaFixa) return acoesReceitaFixa(Number(li.dataset.receitaFixa));
    if (li.dataset.receitaExtra) return acoesReceitaExtra(Number(li.dataset.receitaExtra));
    if (li.dataset.categoria) return editarCategoria(Number(li.dataset.categoria));
  }
  const copiar = el.closest('[data-copiar]');
  if (copiar) {
    const texto = $('#' + copiar.dataset.copiar).textContent;
    navigator.clipboard.writeText(texto).then(() => toast('Copiado!'), () => toast('Não consegui copiar — selecione e copie manualmente.'));
  }
});

$('#add-conta').addEventListener('click', novaConta);
$('#add-receita-fixa').addEventListener('click', novaReceitaFixa);
$('#add-receita-extra').addEventListener('click', novaReceitaExtra);
$('#add-categoria').addEventListener('click', () => editarCategoria(null));
$('#exportar-csv').addEventListener('click', exportarCSV);
$('#imprimir').addEventListener('click', () => window.print());

$('#salvar-nome').addEventListener('click', async () => {
  const nome = $('#meu-nome').value.trim();
  if (!nome) return;
  const { error } = await sb.from('membros').update({ nome }).eq('user_id', estado.usuario.id);
  if (error) return erro(error);
  toast('Nome salvo');
  recarregarEmBreve(true);
});
$('#salvar-alerta').addEventListener('click', async () => {
  const v = parseValor($('#alerta-valor').value) ?? 0;
  const { error } = await sb.from('config').upsert({ chave: 'alerta_saldo', valor: String(v) });
  if (error) return erro(error);
  estado.alerta = v;
  toast('Alerta salvo');
  renderizar();
});
$('#novo-token').addEventListener('click', async () => {
  if (!(await confirmar('Gerar novo token', 'O atalho atual da Siri vai parar de funcionar até você colar o novo token nele.', 'Gerar'))) return;
  const { data, error } = await sb.rpc('gerar_novo_token');
  if (error) return erro(error);
  $('#meu-token').textContent = data;
  toast('Novo token gerado');
});
$('#sair').addEventListener('click', async () => {
  if (!(await confirmar('Sair', 'Você vai precisar do e-mail e senha para entrar de novo.', 'Sair'))) return;
  await sb.auth.signOut();
  location.reload();
});

// ===================================================================
// Login e inicialização
// ===================================================================
$('#form-login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  $('#login-erro').textContent = '';
  const { error } = await sb.auth.signInWithPassword({ email: f.email.value.trim(), password: f.senha.value });
  if (error) $('#login-erro').textContent = 'E-mail ou senha incorretos.';
});

let canal;
function assinarTempoReal() {
  if (canal) sb.removeChannel(canal);
  canal = sb.channel('tudo');
  for (const t of ['gastos', 'contas_fixas', 'contas_pagas', 'receitas_fixas', 'receitas_extras']) {
    canal.on('postgres_changes', { event: '*', schema: 'public', table: t }, () => recarregarEmBreve());
  }
  for (const t of ['config', 'categorias', 'membros']) {
    canal.on('postgres_changes', { event: '*', schema: 'public', table: t }, () => recarregarEmBreve(true));
  }
  canal.subscribe();
}

let iniciado = false;
async function iniciar(sessao) {
  if (!sessao) {
    iniciado = false;
    $('#tela-app').hidden = true;
    $('#tela-login').hidden = false;
    return;
  }
  if (iniciado) return;
  iniciado = true;
  estado.usuario = sessao.user;
  $('#tela-login').hidden = true;
  $('#tela-app').hidden = false;
  prepararFormGasto();
  try {
    await carregarBase();
    if (!estado.membros.some((m) => m.user_id === estado.usuario.id)) {
      toast('Seu usuário ainda não foi cadastrado na tabela "membros". Veja o guia, passo 1.');
      return;
    }
    await carregarMes();
    assinarTempoReal();
  } catch (e) { erro(e); }
}

sb.auth.onAuthStateChange((_ev, sessao) => { setTimeout(() => iniciar(sessao), 0); });

// Ao voltar para o app (iPhone pausa o app em segundo plano), atualiza tudo
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && iniciado) {
    if ($('#form-gasto [name=data]').value < hojeISO() && !$('#form-gasto [name=valor]').value) $('#form-gasto [name=data]').value = hojeISO();
    recarregarEmBreve(true);
    assinarTempoReal();
  }
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
