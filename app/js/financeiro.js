// financeiro.js — lucro por lote, por cliente e consolidado.
// Fórmulas em business-rules.md §4/§7. Toda receita sai de v_pedido_financeiro
// (pedido pago, líquido de taxa) — lote, mês, cliente e consolidado batem entre si.

import { db, list, insert, update, softDelete, listView } from './db.js';
import {
  el, renderInto, loadingState, emptyState, errorState, fmtMoney, fmtData, hojeISO,
  openModal, closeModal, toast, submitOnce, onClickOnce, confirmar, parseDecimal,
} from './ui.js';
import { listarClientes } from './clientes.js';
import { graficoTendencia } from './chart.js';
import { initConciliacao, pedidosFinanceiro } from './conciliacao.js';

export const lucroPorLote = () => listView('v_lucro_por_lote');

// Antes somava receita de pedido não pago (o total por cliente não batia com
// o do lote). Agora usa a mesma receita da view: só pago, líquido de taxa.
export async function lucroPorCliente(pedidos) {
  const data = pedidos || await pedidosFinanceiro();
  const porCliente = new Map();
  for (const p of data) {
    const c = porCliente.get(p.cliente_id) ||
      { id: p.cliente_id, nome: p.cliente?.nome || '—', receita: 0, custo: 0, pedidos: 0, naoRastreado: false };
    c.receita += Number(p.receita);
    c.custo += Number(p.custo);
    c.pedidos += 1;
    if (p.pagamento === 'pago' && p.custo_nao_rastreado) c.naoRastreado = true; // sem lote → custo desconhecido (0)
    porCliente.set(p.cliente_id, c);
  }
  return [...porCliente.values()]
    .map((c) => ({ ...c, lucro: c.receita - c.custo }))
    .sort((a, b) => b.lucro - a.lucro);
}

// ---- Lançamentos avulsos (despesa/receita solta ligada a um cliente) ----
export const listarLancamentos = () => list('lancamentos', {
  order: 'data', ascending: false, select: '*, cliente:cliente_id(nome)',
});

export async function salvarLancamento(lancamento) {
  const { id, ...resto } = lancamento;
  return id ? update('lancamentos', id, resto) : insert('lancamentos', resto);
}

// Map<cliente_id, {nome, receita, despesa}> — só ativos. Usado pra incorporar
// o avulso ao lucro exibido em cardCliente sem misturar as duas fontes de
// dado (pedidos x lancamentos) dentro de lucroPorCliente().
export async function lancamentosPorCliente() {
  const { data, error } = await db.from('lancamentos')
    .select('cliente_id, tipo, valor, cliente:cliente_id(nome)').eq('is_active', true);
  if (error) throw new Error(error.message);
  const porCliente = new Map();
  for (const l of data) {
    const c = porCliente.get(l.cliente_id) || { nome: l.cliente?.nome || '—', receita: 0, despesa: 0 };
    c[l.tipo] += Number(l.valor);
    porCliente.set(l.cliente_id, c);
  }
  return porCliente;
}

// Mescla lucroPorCliente() (base) com lancamentosPorCliente() (avulsos) num
// único número de lucro por cliente — inclui clientes que só têm avulso,
// sem pedido nenhum. Fica na camada de tela pra não misturar as duas fontes
// de dado dentro das funções de agregação.
export async function lucroPorClienteComAvulsos(pedidos) {
  const [base, avulsos] = await Promise.all([lucroPorCliente(pedidos), lancamentosPorCliente()]);
  const restantes = new Map(avulsos);
  const combinado = base.map((c) => {
    const a = restantes.get(c.id);
    restantes.delete(c.id);
    if (!a) return c;
    return { ...c, avulso: a.receita - a.despesa, lucro: c.lucro + a.receita - a.despesa };
  });
  for (const [id, a] of restantes) {
    combinado.push({
      id, nome: a.nome, receita: 0, custo: 0, pedidos: 0, naoRastreado: false,
      avulso: a.receita - a.despesa, lucro: a.receita - a.despesa,
    });
  }
  return combinado.sort((x, y) => y.lucro - x.lucro);
}

export async function consolidado(pedidosPre) {
  const [lotes, viewLotes, pedidos, lancamentos] = await Promise.all([
    list('compras', { select: 'custo_total' }),
    lucroPorLote(),
    pedidosPre || pedidosFinanceiro(),
    list('lancamentos', { select: 'tipo, valor' }),
  ]);
  const avulsos = lancamentos.reduce(
    (s, l) => s + (l.tipo === 'receita' ? Number(l.valor) : -Number(l.valor)), 0);
  return {
    investido: lotes.reduce((s, l) => s + Number(l.custo_total), 0),
    // pago: valor menos taxa; parcial: o líquido que já entrou
    recebido: pedidos.reduce((s, p) =>
      s + (p.pagamento === 'pago' ? Number(p.receita) : Number(p.recebido_liquido)), 0),
    // só o que falta de pendente/parcial; bonificado é brinde, não entra
    a_receber: pedidos.reduce((s, p) => s + Number(p.saldo), 0),
    lucro_total: viewLotes.reduce((s, l) => s + Number(l.lucro), 0) + avulsos,
  };
}

// ---- Dashboard: tendência mensal + KPIs avançados ----
export async function tendenciaMensal() {
  const data = await listView('v_financeiro_mensal');
  return data.map((m) => ({
    mes: m.mes, receita: Number(m.receita), custo: Number(m.custo),
    lucro: Number(m.receita) - Number(m.custo), pedidos_pagos: m.pedidos_pagos,
  }));
}

// Ticket médio e margem usam o histórico completo (mesma base do consolidado);
// variação compara os 2 últimos meses com dado (não necessariamente o mês
// corrente — se ainda não há venda este mês, compara os últimos que existem).
export async function kpisAvancados() {
  const [cons, mensal] = await Promise.all([consolidado(), tendenciaMensal()]);
  const totalPedidosPagos = mensal.reduce((s, m) => s + Number(m.pedidos_pagos), 0);
  const ticketMedio = totalPedidosPagos ? cons.recebido / totalPedidosPagos : 0;
  const margem = cons.recebido ? (cons.lucro_total / cons.recebido) * 100 : 0;
  let variacao = null;
  if (mensal.length >= 2) {
    const [atual, anterior] = mensal.slice(-2).reverse();
    variacao = anterior.lucro !== 0 ? ((atual.lucro - anterior.lucro) / Math.abs(anterior.lucro)) * 100 : null;
  }
  return { ticketMedio, margem, variacao };
}

// ---- Indicações do mês (business-rules.md §4) ----
// Qualquer venda paga de cliente indicado conta (recorrência inclusa),
// pela data do pedido. A cadeia multinível sai da FK indicado_por: o
// indicador direto recebe como "direta" e os acima dele como "indireta".
// Bonificar é decisão manual (a regra muda por campanha) — aqui é só
// visibilidade, incluindo quem já recebeu pedido bonificado no mês.
export async function indicacoesDoMes(mesISO) {
  const inicio = `${mesISO}-01`;
  const [ano, mes] = mesISO.split('-').map(Number);
  const fim = `${mesISO}-${String(new Date(ano, mes, 0).getDate()).padStart(2, '0')}`;
  const [clientes, { data: vendas, error }, { data: brindes, error: e2 }] = await Promise.all([
    list('clientes', { select: 'id, nome, indicado_por' }),
    db.from('pedidos').select('valor, cliente_id')
      .eq('is_active', true).eq('pagamento', 'pago').gte('data', inicio).lte('data', fim),
    db.from('pedidos').select('cliente_id')
      .eq('is_active', true).eq('pagamento', 'bonificado').gte('data', inicio).lte('data', fim),
  ]);
  if (error) throw new Error(error.message);
  if (e2) throw new Error(e2.message);
  const porId = new Map(clientes.map((c) => [c.id, c]));
  const jaBonificados = new Set(brindes.map((b) => b.cliente_id));
  const stats = new Map();
  for (const v of vendas) {
    const comprador = porId.get(v.cliente_id);
    if (!comprador?.indicado_por) continue;
    const visitados = new Set([comprador.id]); // trava contra ciclo na cadeia
    let nivel = 1;
    let indicadorId = comprador.indicado_por;
    while (indicadorId && !visitados.has(indicadorId)) {
      visitados.add(indicadorId);
      const indicador = porId.get(indicadorId);
      if (!indicador) break;
      const s = stats.get(indicadorId) || {
        nome: indicador.nome,
        diretas: { qtd: 0, total: 0, nomes: new Set() },
        indiretas: { qtd: 0, total: 0, nomes: new Set() },
      };
      const alvo = nivel === 1 ? s.diretas : s.indiretas;
      alvo.qtd += 1;
      alvo.total += Number(v.valor);
      alvo.nomes.add(comprador.nome);
      stats.set(indicadorId, s);
      indicadorId = indicador.indicado_por;
      nivel += 1;
    }
  }
  return [...stats.entries()]
    .map(([id, s]) => ({ ...s, bonificado: jaBonificados.has(id) }))
    .sort((a, b) => (b.diretas.total + b.indiretas.total) - (a.diretas.total + a.indiretas.total));
}

// ---- Tela Financeiro ----
const corLucro = (v) => `color: var(${v >= 0 ? '--success' : '--danger'})`;

function cardLote(lote) {
  const vendidas = lote.qtd - lote.qtd_disp;
  return el('div', { class: 'list-item' },
    el('div', { class: 'info' },
      el('div', { class: 'title' }, lote.referencia || 'Lote sem referência'),
      el('div', { class: 'sub' },
        `${vendidas}/${lote.qtd} vendidas · receita ${fmtMoney(lote.receita)} · custo ${fmtMoney(lote.custo_total)}`),
      lote.qtd_disp > 0 ? el('div', { class: 'sub' }, 'lucro parcial — lote não esgotado') : null),
    el('div', { class: 'actions' },
      el('div', { class: 'title', style: corLucro(lote.lucro) }, fmtMoney(lote.lucro))));
}

function cardIndicador(i) {
  const linha = (rotulo, n) =>
    `${rotulo}: ${n.qtd} venda(s) · ${fmtMoney(n.total)} — ${[...n.nomes].join(', ')}`;
  return el('div', { class: 'list-item' },
    el('div', { class: 'info' },
      el('div', { class: 'title' }, i.nome),
      i.diretas.qtd ? el('div', { class: 'sub' }, linha('diretas', i.diretas)) : null,
      i.indiretas.qtd ? el('div', { class: 'sub' }, linha('indiretas', i.indiretas)) : null,
      i.bonificado
        ? el('div', { class: 'badges' }, el('span', { class: 'badge badge-purple' }, 'bonificado ✓'))
        : null),
    el('div', { class: 'actions' },
      el('div', { class: 'title', style: 'color: var(--primary)' },
        fmtMoney(i.diretas.total + i.indiretas.total))));
}

function cardCliente(c) {
  return el('div', { class: 'list-item' },
    el('div', { class: 'info' },
      el('div', { class: 'title' }, c.nome),
      el('div', { class: 'sub' },
        `${c.pedidos} pedido(s) · receita ${fmtMoney(c.receita)} · custo ${fmtMoney(c.custo)}`),
      el('div', { class: 'badges' },
        c.naoRastreado ? el('span', { class: 'badge badge-gray' }, 'custo não rastreado') : null,
        c.avulso ? el('span', { class: 'badge badge-gray' }, `avulsos ${fmtMoney(c.avulso)}`) : null)),
    el('div', { class: 'actions' },
      el('div', { class: 'title', style: corLucro(c.lucro) }, fmtMoney(c.lucro))));
}

const badgeTipoLancamento = {
  receita: ['badge-green', 'Receita'],
  despesa: ['badge-red', 'Despesa'],
};

function cardLancamento(l, onEdit) {
  const [cls, label] = badgeTipoLancamento[l.tipo];
  const sinal = l.tipo === 'receita' ? 1 : -1;
  return el('div', { class: 'list-item' },
    el('div', { class: 'info' },
      el('div', { class: 'title' }, l.cliente?.nome || '—'),
      el('div', { class: 'sub' }, `${fmtData(l.data)}${l.descricao ? ` · ${l.descricao}` : ''}`),
      el('div', { class: 'badges' }, el('span', { class: `badge ${cls}` }, label))),
    el('div', { class: 'actions' },
      el('div', { class: 'title', style: corLucro(sinal) }, fmtMoney(l.valor)),
      el('button', { class: 'btn btn-outline btn-sm', onclick: () => onEdit(l) }, 'Editar')));
}

export function initFinanceiro() {
  const listaLotes = document.getElementById('lista-fin-lotes');
  const listaClientes = document.getElementById('lista-fin-clientes');
  const listaLancamentos = document.getElementById('lista-fin-lancamentos');
  const listaIndicacoes = document.getElementById('lista-fin-indicacoes');
  const mesIndicacoes = document.getElementById('fin-mes-indicacoes');
  mesIndicacoes.value = hojeISO().slice(0, 7); // mês corrente

  const form = document.getElementById('form-lancamento');
  const campos = {
    id: document.getElementById('lancamento-id'),
    cliente: document.getElementById('lancamento-cliente'),
    tipo: document.getElementById('lancamento-tipo'),
    data: document.getElementById('lancamento-data'),
    valor: document.getElementById('lancamento-valor'),
    descricao: document.getElementById('lancamento-descricao'),
  };
  const btnRemover = document.getElementById('btn-remover-lancamento');

  async function abrirModalLancamento(lancamento) {
    form.reset();
    const clientes = await listarClientes();
    renderInto(campos.cliente, clientes.map((c) => el('option', { value: c.id }, c.nome)));
    campos.id.value = lancamento?.id || '';
    if (lancamento) campos.cliente.value = lancamento.cliente_id;
    campos.tipo.value = lancamento?.tipo || 'despesa';
    campos.data.value = lancamento?.data || hojeISO();
    campos.valor.value = lancamento?.valor ?? '';
    campos.descricao.value = lancamento?.descricao || '';
    document.getElementById('modal-lancamento-titulo').textContent =
      lancamento ? 'Editar lançamento' : 'Novo lançamento';
    btnRemover.classList.toggle('hidden', !lancamento);
    openModal('modal-lancamento');
  }
  document.getElementById('btn-novo-lancamento').addEventListener('click', () => abrirModalLancamento(null));

  submitOnce(form, async () => {
    try {
      await salvarLancamento({
        id: campos.id.value || undefined,
        cliente_id: campos.cliente.value,
        tipo: campos.tipo.value,
        data: campos.data.value,
        valor: parseDecimal(campos.valor.value),
        descricao: campos.descricao.value.trim() || null,
      });
      closeModal('modal-lancamento');
      toast('Salvo.');
      refresh();
    } catch {
      toast('Não consegui salvar. Confere a conexão e tenta de novo.');
    }
  });

  onClickOnce(btnRemover, async () => {
    if (!await confirmar('Remover este lançamento?', { rotulo: 'Remover' })) return;
    try {
      await softDelete('lancamentos', campos.id.value);
      closeModal('modal-lancamento');
      toast('Removido.');
      refresh();
    } catch {
      toast('Não consegui remover. Tenta de novo.');
    }
  });

  async function renderIndicacoes() {
    loadingState(listaIndicacoes);
    try {
      const indicadores = await indicacoesDoMes(mesIndicacoes.value || hojeISO().slice(0, 7));
      if (indicadores.length) renderInto(listaIndicacoes, indicadores.map(cardIndicador));
      else emptyState(listaIndicacoes, '🤝', 'Nenhuma venda de indicado neste mês.');
    } catch {
      errorState(listaIndicacoes);
    }
  }
  mesIndicacoes.addEventListener('change', renderIndicacoes);

  const graficoContainer = document.getElementById('fin-grafico-tendencia');
  // baixa/pagamento mudam receita, a receber e lucro: recarrega a tela toda
  const refreshConciliacao = initConciliacao({ onMudanca: () => refresh() });

  async function refresh() {
    loadingState(listaLotes);
    loadingState(listaClientes);
    loadingState(listaLancamentos);
    loadingState(graficoContainer);
    renderIndicacoes();
    refreshConciliacao();
    try {
      const pedidos = await pedidosFinanceiro();
      const [cons, lotes, clientes, lancamentos, kpis, mensal] = await Promise.all([
        consolidado(pedidos), lucroPorLote(), lucroPorClienteComAvulsos(pedidos), listarLancamentos(),
        kpisAvancados(), tendenciaMensal(),
      ]);
      document.getElementById('fin-investido').textContent = fmtMoney(cons.investido);
      document.getElementById('fin-recebido').textContent = fmtMoney(cons.recebido);
      document.getElementById('fin-areceber').textContent = fmtMoney(cons.a_receber);
      const lucroEl = document.getElementById('fin-lucro');
      lucroEl.textContent = fmtMoney(cons.lucro_total);
      lucroEl.style = corLucro(cons.lucro_total);

      document.getElementById('fin-ticket-medio').textContent = fmtMoney(kpis.ticketMedio);
      document.getElementById('fin-margem').textContent = `${kpis.margem.toFixed(1)}%`;
      const variacaoEl = document.getElementById('fin-variacao');
      if (kpis.variacao == null) {
        variacaoEl.textContent = '—';
        variacaoEl.className = 'value';
      } else {
        const seta = kpis.variacao >= 0 ? '↑' : '↓';
        variacaoEl.textContent = `${seta} ${Math.abs(kpis.variacao).toFixed(1)}%`;
        variacaoEl.className = `value kpi-delta ${kpis.variacao >= 0 ? 'up' : 'down'}`;
      }

      renderInto(graficoContainer, graficoTendencia(mensal.slice(-12)));

      if (lotes.length) renderInto(listaLotes, lotes.map(cardLote));
      else emptyState(listaLotes, '📦', 'Nenhum lote ainda.');
      if (clientes.length) renderInto(listaClientes, clientes.map(cardCliente));
      else emptyState(listaClientes, '👤', 'Nenhum pedido ainda.');
      if (lancamentos.length) renderInto(listaLancamentos, lancamentos.map((l) => cardLancamento(l, abrirModalLancamento)));
      else emptyState(listaLancamentos, '💸', 'Nenhum lançamento avulso ainda.');
    } catch {
      errorState(listaLotes);
      errorState(listaClientes);
      errorState(listaLancamentos);
      errorState(graficoContainer);
    }
  }

  return refresh;
}
