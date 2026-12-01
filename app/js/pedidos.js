// pedidos.js — vendas: cadastro em uma folha, detalhe, entrega (com quem
// entregou), recebimento manual e a tela Vendas. Estoque em
// business-rules.md §2: sem transação no client (single-user) — valida,
// grava o pedido e ajusta compras.qtd_disp; erro no ajuste desfaz o pedido.

import { db, insert, update, softDelete } from './db.js';
import { carregarBase, carregarLotes, carregarExtrato, filaDoExtrato, lotesComEstoque } from './dados.js';
import { situacaoCliente, abrirCliente, clienteCasaBusca } from './clientes.js';
import {
  el, renderInto, loadingState, errorState, fmtCurto, fmtData, fmtDiaSemana, hojeISO,
  toast, confirmar, parseDecimal, fmtEntrada, topo, secao, linha, parar, icone, abrirFolha,
  fecharFolha, mudou, segmentado, st, botaoAsync, primeiroNome, nomeMes,
} from './ui.js';

// ---- Dados ----
async function ajustarEstoque(compraId, delta) {
  if (!compraId || !delta) return;
  const { data, error } = await db.from('compras').select('qtd_disp').eq('id', compraId).single();
  if (error) throw new Error(error.message);
  const { error: e2 } = await db.from('compras').update({ qtd_disp: data.qtd_disp + delta }).eq('id', compraId);
  if (e2) throw new Error(e2.message);
}

// Livre para este pedido = qtd_disp do lote + o que o próprio pedido já ocupa nele.
async function validarEstoque(compraId, qtdNecessaria, anterior) {
  const { data, error } = await db.from('compras').select('qtd_disp').eq('id', compraId).single();
  if (error) throw new Error(error.message);
  const devolucao = anterior?.compra_id === compraId ? anterior.qtd : 0;
  return data.qtd_disp + devolucao >= qtdNecessaria;
}

// anterior = estado salvo do pedido em edição ({compra_id, qtd}) ou null.
export async function salvarPedido(pedido, anterior) {
  if (pedido.compra_id && !(await validarEstoque(pedido.compra_id, pedido.qtd, anterior))) {
    throw new Error('estoque_insuficiente');
  }
  const { id, ...resto } = pedido;
  const salvo = id ? await update('pedidos', id, resto) : await insert('pedidos', resto);
  if (!id) {
    // Venda nova encerra negociação e perdido. Best-effort: falhar aqui não desfaz a venda.
    try {
      await update('clientes', pedido.cliente_id, { negociacao_em: null, perdido_em: null });
    } catch { /* corrige na próxima venda */ }
  }
  const aplicados = [];
  try {
    if (anterior?.compra_id === pedido.compra_id) {
      const delta = (anterior?.qtd || 0) - pedido.qtd;
      await ajustarEstoque(pedido.compra_id, delta);
      aplicados.push([pedido.compra_id, delta]);
    } else {
      await ajustarEstoque(anterior?.compra_id, anterior?.qtd || 0);
      aplicados.push([anterior?.compra_id, anterior?.qtd || 0]);
      await ajustarEstoque(pedido.compra_id, -pedido.qtd);
      aplicados.push([pedido.compra_id, -pedido.qtd]);
    }
  } catch {
    // Reverte estoque e pedido: retry cego depois de falha parcial duplicaria pedido e débito.
    try {
      for (const [cid, delta] of aplicados.reverse()) await ajustarEstoque(cid, -delta);
      if (id) await update('pedidos', id, { compra_id: anterior?.compra_id ?? null, qtd: anterior?.qtd ?? pedido.qtd });
      else await softDelete('pedidos', salvo.id);
    } catch { /* reversão parcial — a mensagem manda conferir o lote */ }
    throw new Error('estoque_falhou');
  }
  return salvo;
}

// Remove a venda, devolve o estoque e tira as baixas dela (senão viram
// "baixa em pedido inválido" nos alertas da conciliação).
export async function removerPedido(pedido) {
  await softDelete('pedidos', pedido.id);
  await ajustarEstoque(pedido.compra_id, pedido.qtd);
  const { error } = await db.from('recebimentos').update({ is_active: false })
    .eq('pedido_id', pedido.id).eq('is_active', true);
  if (error) throw new Error(error.message);
}

async function registrarRecebimentoManual(pedidoId, valor, forma) {
  return insert('recebimentos', { pedido_id: pedidoId, valor_bruto: valor, data: hojeISO(), forma, taxa: 0 });
}

// ---- Apresentação ----
const ENTREGADOR = { lucas: 'Lucas', maysa: 'Maysa' };
const lembrarEntregador = (v) => { try { localStorage.setItem('monjaro.entregador', v); } catch { /* sem storage */ } };
const ultimoEntregador = () => { try { return localStorage.getItem('monjaro.entregador') || 'lucas'; } catch { return 'lucas'; } };

export function statusPedido(p) {
  const pag = {
    pago: ['ok', 'Pago'],
    pendente: ['bad', 'Não pagou'],
    parcial: ['warn', `Falta ${fmtCurto(p.saldo || p.valor)}`],
    bonificado: ['muted', 'Brinde'],
  }[p.pagamento] || ['muted', p.pagamento];
  const ent = p.entrega === 'entregue' ? ['muted', 'entregue'] : ['warn', 'a entregar'];
  return [st(pag[0], pag[1]), st('muted', ' · '), st(ent[0], ent[1])];
}

export function linhaPedido(p, { onclick, acao, comNome = false } = {}) {
  return linha({
    titulo: comNome ? (p.cliente?.nome || '—') : `${fmtData(p.data)} · ${p.qtd} un`,
    sub: comNome ? [`${fmtData(p.data)} · ${p.qtd} un · `, ...statusPedido(p)] : statusPedido(p),
    fim: acao ? null : el('div', { class: 'fim' }, el('div', { class: 'v' }, fmtCurto(p.valor))),
    acao,
    onclick,
  });
}

// ---- Entregar ----
export function marcarEntregue(p) {
  const escolher = async (quem) => {
    const antes = { entrega: p.entrega, entregue_por: p.entregue_por ?? null };
    try {
      await update('pedidos', p.id, { entrega: 'entregue', entregue_por: quem });
      lembrarEntregador(quem);
      fecharFolha();
      mudou();
      toast(`Entrega de ${primeiroNome(p.cliente?.nome)} marcada (${ENTREGADOR[quem]}).`, {
        acao: { fn: async () => { await update('pedidos', p.id, antes); mudou(); } },
      });
    } catch {
      toast('Não consegui salvar. Tenta de novo.');
    }
  };
  abrirFolha({
    titulo: 'Quem entregou?',
    corpo: [
      el('div', { class: 'dica' }, `${p.cliente?.nome || '—'} · ${p.qtd} un · venda de ${fmtData(p.data)}`),
      el('div', { class: 'dois' },
        botaoAsync({ class: 'btn btn-outline' }, 'Lucas', () => escolher('lucas')),
        botaoAsync({ class: 'btn btn-outline' }, 'Maysa', () => escolher('maysa'))),
    ],
  });
}

// ---- Recebi (dinheiro, outro banco) ----
export function abrirRecebimento(p) {
  let forma = 'dinheiro';
  let valor = Number(p.saldo) || Number(p.valor);
  const desenhar = () => {
    const viaMP = forma === 'mp';
    abrirFolha({
      titulo: `Recebi de ${primeiroNome(p.cliente?.nome)}`,
      corpo: [
        el('label', { class: 'campo' }, el('span', {}, 'Quanto'),
          el('input', {
            class: 'entrada dinheiro', id: 'rc-valor', inputmode: 'decimal', value: fmtEntrada(valor), autocomplete: 'off',
            oninput: (e) => { valor = parseDecimal(e.target.value); const b = document.getElementById('rc-ok'); if (b && !viaMP) b.textContent = `Confirmar ${fmtCurto(valor)}`; },
          })),
        el('div', { class: 'campo' }, el('span', {}, 'Como'),
          segmentado([['dinheiro', 'Dinheiro'], ['transferencia', 'Outro banco'], ['mp', 'Pix/cartão MP']], forma, (v) => { forma = v; desenhar(); }, 'Forma')),
        el('div', { class: 'dica' }, viaMP
          ? 'Pix e cartão do Mercado Pago não se lançam aqui: o pagamento aparece na conferência e você liga à venda por lá.'
          : `Falta receber ${fmtCurto(p.saldo)} de ${fmtCurto(p.valor)}. Pode ser parcial.`),
      ],
      rodape: [viaMP
        ? el('button', { class: 'btn btn-primary', type: 'button', onclick: async () => { const { abrirConferencia } = await import('./conciliacao.js'); abrirConferencia(); } }, 'Abrir conferência')
        : botaoAsync({ class: 'btn btn-primary', id: 'rc-ok' }, `Confirmar ${fmtCurto(valor)}`, async () => {
          if (!(valor > 0)) return toast('Informe o valor.');
          const pagamentoAntes = p.pagamento;
          try {
            const r = await registrarRecebimentoManual(p.id, valor, forma);
            fecharFolha();
            mudou();
            toast(`${fmtCurto(valor)} de ${primeiroNome(p.cliente?.nome)} registrado.`, {
              acao: {
                fn: async () => {
                  await softDelete('recebimentos', r.id);
                  // o banco só promove status (pendente→parcial→pago); o desfazer volta à mão
                  await update('pedidos', p.id, { pagamento: pagamentoAntes });
                  mudou();
                },
              },
            });
          } catch {
            toast('Não consegui registrar. Confere a conexão e tenta de novo.');
          }
        })],
    });
  };
  desenhar();
}

// ---- Detalhe da venda ----
export async function abrirPedido(id) {
  let base;
  try {
    base = await carregarBase();
  } catch {
    toast('Não consegui abrir a venda. Tenta de novo.');
    return;
  }
  const p = base.pedidos.find((x) => x.id === id);
  if (!p) { toast('Venda não encontrada.'); return; }
  const comprovante = p.pagamento === 'bonificado' ? '—'
    : p.sem_comprovante > 0 ? st('warn', 'esperando conferência')
      : p.recebido_bruto > 0 ? st('ok', 'conferido') : '—';
  abrirFolha({
    titulo: p.cliente?.nome || 'Venda',
    extra: el('button', { class: 'link', type: 'button', onclick: () => abrirVenda({ pedido: p }) }, 'Editar'),
    corpo: [
      el('div', { class: 'grupo destaque' },
        el('span', { class: 'k' }, `${fmtDiaSemana(p.data)} · ${p.qtd} un`),
        el('span', { class: 'grande' }, fmtCurto(p.valor)),
        el('span', {}, statusPedido(p))),
      (p.entrega !== 'entregue' || p.saldo > 0) ? el('div', { class: 'dois' },
        p.entrega !== 'entregue' ? el('button', { class: 'btn btn-outline', type: 'button', onclick: () => marcarEntregue(p) }, 'Entreguei') : null,
        p.saldo > 0 ? el('button', { class: 'btn btn-outline', type: 'button', onclick: () => abrirRecebimento(p) }, 'Recebi') : null) : null,
      el('div', { class: 'grupo' },
        el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Saiu do'), el('span', {}, p.lote?.referencia || (p.lote ? `lote de ${fmtData(p.lote.data)}` : 'sem lote'))),
        p.entrega === 'entregue' ? el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Entregue por'), el('span', {}, ENTREGADOR[p.entregue_por] || 'não informado')) : null,
        el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Recebido'), el('span', { class: 'num' }, fmtCurto(p.recebido_bruto))),
        p.taxa > 0 ? el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Taxas'), el('span', { class: 'num' }, fmtCurto(p.taxa))) : null,
        el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Comprovante'), el('span', {}, comprovante)),
        p.dose ? el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Dose'), el('span', {}, p.dose)) : null),
      p.cliente?.generico ? null
        : el('button', { class: 'link', type: 'button', onclick: () => abrirCliente(p.cliente_id) }, 'Ver cliente'),
    ],
  });
}

// ---- Nova venda / editar venda ----
const PAGAMENTOS = [['pago', 'Pagou'], ['pendente', 'Vai pagar'], ['parcial', 'Parte'], ['bonificado', 'Brinde']];

export async function abrirVenda({ clienteId = null, pedido = null } = {}) {
  let base;
  let lotes;
  try {
    [base, lotes] = await Promise.all([carregarBase(), carregarLotes()]);
  } catch {
    toast('Não consegui abrir a venda. Confere a conexão.');
    return;
  }
  const editando = !!pedido;
  const precoUnit = (cid) => {
    const p = base.pedidos.find((x) => x.cliente_id === cid && x.qtd > 0 && Number(x.valor) > 0);
    return p ? Number(p.valor) / p.qtd : null;
  };
  const f = editando ? {
    cliente: pedido.cliente_id, qtd: pedido.qtd, valor: Number(pedido.valor), valorEditado: true,
    pag: pedido.pagamento, forma: 'pix', parcial: 0, formaParcial: 'dinheiro',
    ent: pedido.entrega === 'entregue' ? 'entregue' : 'aguardando',
    entregador: pedido.entregue_por || ultimoEntregador(),
    lote: pedido.compra_id, data: pedido.data, dose: pedido.dose || '', busca: '',
  } : {
    cliente: clienteId, qtd: 1, valor: (clienteId && precoUnit(clienteId)) || 0, valorEditado: false,
    pag: 'pago', forma: 'pix', parcial: 0, formaParcial: 'dinheiro', ent: 'entregue', entregador: ultimoEntregador(),
    lote: lotesComEstoque(lotes)[0]?.id || null, data: hojeISO(), dose: '', busca: '',
  };
  // Lotes que a venda pode usar: com estoque (e o lote atual, em edição).
  const opcoesLote = () => [...lotesComEstoque(lotes).filter((l) => l.id !== f.lote), ...lotes.filter((l) => l.id === f.lote)]
    .sort((a, b) => a.data.localeCompare(b.data));
  const nomeLote = (l) => l?.referencia || (l ? `lote de ${fmtData(l.data)}` : 'sem lote');
  const livreNoLote = (l) => (l ? l.qtd_disp + (editando && pedido.compra_id === l.id ? pedido.qtd : 0) : 0);

  const escolherCliente = () => {
    const termo = f.busca.trim().toLowerCase();
    const situacoes = base.clientes.filter((c) => !c.generico).map((c) => ({ c, s: situacaoCliente(c, base) }));
    const recentes = (x) => base.ultimoPedido.get(x.c.id)?.data || '';
    let lista = termo
      ? situacoes.filter((x) => clienteCasaBusca(x.c, termo))
      : [...situacoes.filter((x) => x.s.k === 'chamar'), ...situacoes.filter((x) => x.s.k !== 'chamar' && x.s.k !== 'perdido').sort((a, b) => recentes(b).localeCompare(recentes(a)))];
    lista = lista.slice(0, 8);
    const generico = base.clientes.find((c) => c.generico);
    const mostrarGenerico = generico && (!termo || 'não identificado nao identificado'.includes(termo));
    return el('div', { class: 'campo' }, el('span', {}, 'Cliente'),
      el('div', { class: 'busca-wrap' }, icone('busca', 18), el('input', {
        class: 'busca', id: 'nv-busca', type: 'search', placeholder: 'Nome, telefone, anotação…', autocomplete: 'off', value: f.busca,
        oninput: (e) => { f.busca = e.target.value; const pos = e.target.selectionStart; desenhar(); const i = document.getElementById('nv-busca'); i.focus(); i.setSelectionRange(pos, pos); },
      })),
      el('div', { class: 'grupo' },
        lista.map(({ c, s }) => linha({ ponto: s.ponto, titulo: c.nome, sub: st(s.cls, s.texto), onclick: () => escolher(c.id) })),
        mostrarGenerico ? linha({ ponto: 'off', titulo: 'Não identificado', sub: 'não se sabe quem comprou; o Pix é casado depois', onclick: () => escolher(generico.id) }) : null,
        !lista.length && !mostrarGenerico ? el('div', { class: 'vazio-linha' }, 'Nenhum cliente com esse nome. Cadastre em Clientes.') : null));
  };
  const escolher = (cid) => {
    f.cliente = cid;
    if (!f.valorEditado) f.valor = (precoUnit(cid) || 0) * f.qtd;
    desenhar();
  };

  const desenhar = () => {
    if (!f.cliente) {
      abrirFolha({ titulo: 'Nova venda', cheia: true, corpo: escolherCliente() });
      return;
    }
    const c = base.clientes.find((x) => x.id === f.cliente);
    const ult = base.ultimoPedido.get(f.cliente);
    const lote = lotes.find((l) => l.id === f.lote);
    const total = f.pag === 'bonificado' ? 0 : f.valor;
    const setQtd = (n) => {
      f.qtd = Math.max(1, n);
      const unit = precoUnit(f.cliente);
      if (!f.valorEditado && unit) f.valor = unit * f.qtd;
      desenhar();
    };
    const dicaPagamento = {
      pago: f.forma === 'dinheiro' ? 'O recebimento em dinheiro já fica registrado.' : 'Fica como pago. O comprovante vem quando você conferir o Mercado Pago.',
      pendente: 'Aparece em "Receber" até o pagamento.',
      parcial: f.formaParcial === 'dinheiro' ? 'O que já entrou em dinheiro fica registrado; o resto aparece em "Receber".' : 'O que entrou pelo Mercado Pago é ligado na conferência.',
      bonificado: 'Brinde: sai do estoque e não conta como receita.',
    }[f.pag];
    const opcoes = opcoesLote();
    abrirFolha({
      titulo: editando ? 'Editar venda' : 'Nova venda',
      manterRolagem: true,
      corpo: [
        el('div', { class: 'campo' }, el('span', {}, 'Cliente'),
          el('div', { class: 'escolhido' },
            el('div', { class: 'principal' }, el('div', { class: 't' }, c?.nome || '—'),
              el('div', { class: 'dica' }, ult ? `última compra ${fmtData(ult.data)} · ${fmtCurto(precoUnit(f.cliente) || 0)}/un` : 'primeira compra')),
            editando ? null : el('button', { class: 'link', type: 'button', onclick: () => { f.cliente = null; f.busca = ''; desenhar(); } }, 'Trocar'))),
        el('div', { class: 'dois' },
          el('div', { class: 'campo' }, el('span', {}, 'Quantidade'),
            el('div', { class: 'contador-qtd' },
              el('button', { type: 'button', 'aria-label': 'Menos', onclick: () => setQtd(f.qtd - 1) }, '−'),
              el('output', {}, f.qtd),
              el('button', { type: 'button', 'aria-label': 'Mais', onclick: () => setQtd(f.qtd + 1) }, '+'))),
          el('label', { class: 'campo' }, el('span', {}, 'Valor total'),
            el('input', {
              class: 'entrada dinheiro', id: 'nv-valor', inputmode: 'decimal', autocomplete: 'off',
              value: f.pag === 'bonificado' ? '0' : (f.valor ? fmtEntrada(f.valor) : ''), placeholder: '0',
              disabled: f.pag === 'bonificado',
              oninput: (e) => { f.valor = parseDecimal(e.target.value); f.valorEditado = true; const b = document.getElementById('nv-ok'); if (b) b.textContent = rotuloSalvar(); },
            }))),
        // Lote à vista, em botões: de onde a ampola sai é decisão do operador
        // (o mais antigo com estoque vem marcado).
        el('div', { class: 'campo' }, el('span', {}, 'Sai do lote'),
          el('div', { class: 'chips', role: 'group', 'aria-label': 'Lote', style: 'flex-wrap:wrap' },
            [...opcoes, null].map((l) => el('button', {
              class: 'chip', type: 'button', 'aria-pressed': String((l?.id ?? null) === (f.lote ?? null)),
              onclick: () => { f.lote = l?.id ?? null; desenhar(); },
            }, l ? nomeLote(l) : 'Sem lote', l ? el('b', {}, `${livreNoLote(l)} livres`) : null))),
          !opcoes.length ? el('div', { class: 'dica warn' }, 'Nenhum lote com ampolas livres. Cadastre o lote em Estoque ou deixe "Sem lote".')
            : lote && livreNoLote(lote) < f.qtd ? el('div', { class: 'dica warn' }, `Só há ${livreNoLote(lote)} livre(s) nesse lote.`) : null),
        el('div', { class: 'campo' }, el('span', {}, 'Pagamento'),
          segmentado(PAGAMENTOS, f.pag, (v) => { f.pag = v; desenhar(); }, 'Pagamento')),
        f.pag === 'pago' && !editando ? segmentado([['pix', 'Pix'], ['cartao', 'Cartão'], ['dinheiro', 'Dinheiro']], f.forma, (v) => { f.forma = v; desenhar(); }, 'Forma') : null,
        f.pag === 'parcial' && !editando ? el('div', { class: 'dois' },
          el('label', { class: 'campo' }, el('span', {}, 'Já recebeu'),
            el('input', { class: 'entrada', inputmode: 'decimal', autocomplete: 'off', value: f.parcial ? fmtEntrada(f.parcial) : '', placeholder: '0', oninput: (e) => { f.parcial = parseDecimal(e.target.value); } })),
          el('div', { class: 'campo' }, el('span', {}, 'Por'),
            segmentado([['dinheiro', 'Dinheiro'], ['mp', 'Pix/MP']], f.formaParcial, (v) => { f.formaParcial = v; desenhar(); }, 'Forma'))) : null,
        editando ? null : el('div', { class: 'dica' }, dicaPagamento),
        el('div', { class: 'campo' }, el('span', {}, 'Entrega'),
          segmentado([['entregue', 'Já entregue'], ['aguardando', 'Vai entregar']], f.ent, (v) => { f.ent = v; desenhar(); }, 'Entrega')),
        f.ent === 'entregue' ? el('div', { class: 'campo' }, el('span', {}, 'Quem entregou'),
          segmentado([['lucas', 'Lucas'], ['maysa', 'Maysa']], f.entregador, (v) => { f.entregador = v; desenhar(); }, 'Quem entregou')) : null,
        el('details', { class: 'mais', open: editando || null },
          el('summary', {}, 'Mais opções'),
          el('div', { class: 'pilha' },
            el('label', { class: 'campo' }, el('span', {}, 'Data'),
              el('input', { class: 'entrada', type: 'date', value: f.data, onchange: (e) => { f.data = e.target.value || hojeISO(); } })),
            el('label', { class: 'campo' }, el('span', {}, 'Dose (opcional)'),
              el('input', { class: 'entrada', value: f.dose, placeholder: 'ex.: 5 mg', oninput: (e) => { f.dose = e.target.value; } })),
            editando ? el('button', { class: 'btn btn-remover', type: 'button', onclick: remover }, 'Remover venda') : null)),
      ],
      rodape: [botaoAsync({ class: 'btn btn-primary', id: 'nv-ok' }, rotuloSalvar(), salvar)],
    });
  };
  const rotuloSalvar = () => (editando ? 'Salvar' : `Registrar venda · ${fmtCurto(f.pag === 'bonificado' ? 0 : f.valor)}`);

  async function salvar() {
    const valor = f.pag === 'bonificado' ? 0 : f.valor;
    if (f.pag !== 'bonificado' && !(valor > 0)) return toast('Informe o valor.');
    const lote = lotes.find((l) => l.id === f.lote);
    if (lote && livreNoLote(lote) < f.qtd) return toast(`Só há ${livreNoLote(lote)} livre(s) em ${nomeLote(lote)}.`);
    const registro = {
      id: editando ? pedido.id : undefined,
      cliente_id: f.cliente, compra_id: f.lote || null, data: f.data, qtd: f.qtd, valor,
      pagamento: f.pag, entrega: f.ent, entregue_por: f.ent === 'entregue' ? f.entregador : null,
      dose: f.dose.trim() || null,
    };
    try {
      const salvo = await salvarPedido(registro, editando ? { compra_id: pedido.compra_id, qtd: pedido.qtd } : null);
      if (f.ent === 'entregue') lembrarEntregador(f.entregador);
      let erroRecebimento = false;
      if (!editando) {
        try {
          if (f.pag === 'pago' && f.forma === 'dinheiro') await registrarRecebimentoManual(salvo.id, valor, 'dinheiro');
          if (f.pag === 'parcial' && f.formaParcial === 'dinheiro' && f.parcial > 0) {
            await registrarRecebimentoManual(salvo.id, Math.min(f.parcial, valor), 'dinheiro');
          }
        } catch { erroRecebimento = true; }
      }
      fecharFolha();
      mudou();
      if (editando) return toast('Salvo.');
      const nome = primeiroNome(base.clientes.find((x) => x.id === f.cliente)?.nome);
      toast(erroRecebimento ? `Venda de ${nome} registrada, mas o recebimento em dinheiro falhou: lance em "Recebi".` : `Venda de ${nome} registrada.`, {
        acao: { fn: async () => { await removerPedido({ id: salvo.id, compra_id: salvo.compra_id, qtd: salvo.qtd }); mudou(); } },
      });
    } catch (err) {
      const msgs = {
        estoque_insuficiente: 'Estoque insuficiente nesse lote.',
        estoque_falhou: 'O ajuste de estoque falhou e a venda foi desfeita. Confere o lote antes de tentar de novo.',
      };
      toast(msgs[err.message] || 'Não consegui salvar. Confere a conexão e tenta de novo.');
    }
  }

  async function remover() {
    if (!await confirmar('Remover esta venda? Ela sai das listas, o estoque volta ao lote e as baixas dela são desfeitas.', { rotulo: 'Remover' })) return;
    try {
      await removerPedido({ id: pedido.id, compra_id: pedido.compra_id, qtd: pedido.qtd });
      fecharFolha();
      mudou();
      toast('Venda removida.');
    } catch {
      toast('Não consegui remover. Tenta de novo.');
    }
  }

  desenhar();
}

// ---- Tela Vendas ----
export function initVendas(container) {
  const estado = { filtro: 'pend' };
  const corpo = el('div', { class: 'pad pilha' });
  renderInto(container, [topo('Vendas'), corpo]);

  async function refresh(novo = {}) {
    if (novo.filtro) estado.filtro = novo.filtro;
    loadingState(corpo);
    try {
      const [base, extrato] = await Promise.all([carregarBase(), carregarExtrato()]);
      const vendas = base.pedidos;
      // venda sem lote não baixa estoque nem tem custo: o lucro dela fica inflado
      const semLote = vendas.filter((p) => !p.compra_id);
      const seg = segmentado([['pend', 'Pendências'], ['todas', 'Todas'], ['semlote', `Sem lote${semLote.length ? ` (${semLote.length})` : ''}`]],
        estado.filtro, (v) => { estado.filtro = v; refresh(); }, 'Filtro');
      if (estado.filtro === 'semlote') {
        renderInto(corpo, [
          seg,
          el('div', { class: 'dica' }, 'Venda sem lote não baixa o estoque e entra no lucro sem custo. Para corrigir: toque na venda, depois em Editar, escolha o lote em "Sai do lote" e salve.'),
          el('div', { class: 'grupo' }, semLote.length
            ? semLote.map((p) => linhaPedido(p, { comNome: true, onclick: () => abrirPedido(p.id) }))
            : el('div', { class: 'vazio-linha' }, 'Todas as vendas estão ligadas a um lote.')),
        ]);
      } else if (estado.filtro === 'pend') {
        const entregar = vendas.filter((p) => p.entrega !== 'entregue').sort((a, b) => a.data.localeCompare(b.data));
        const receber = vendas.filter((p) => p.saldo > 0).sort((a, b) => a.data.localeCompare(b.data));
        const fila = filaDoExtrato(extrato);
        const aConferir = vendas.filter((p) => p.sem_comprovante > 0);
        renderInto(corpo, [
          seg,
          entregar.length ? secao('Entregar', { conta: entregar.length },
            el('div', { class: 'grupo' }, entregar.map((p) => linhaPedido(p, {
              comNome: true, onclick: () => abrirPedido(p.id),
              acao: el('button', { class: 'pilula', type: 'button', onclick: parar(() => marcarEntregue(p)) }, 'Entreguei'),
            })))) : null,
          receber.length ? secao('Receber', { conta: receber.length },
            el('div', { class: 'grupo' }, receber.map((p) => linha({
              titulo: p.cliente?.nome || '—',
              sub: [st('bad', `falta ${fmtCurto(p.saldo)}`), ` · venda de ${fmtData(p.data)}`],
              acao: el('button', { class: 'pilula', type: 'button', onclick: parar(() => abrirRecebimento(p)) }, 'Recebi'),
              onclick: () => abrirPedido(p.id),
            })))) : null,
          fila.length || aConferir.length ? secao('Conferir Mercado Pago', {},
            el('div', { class: 'grupo' }, linha({
              titulo: `${fila.length} pagamento(s) sem venda`,
              sub: `${aConferir.length} venda(s) pagas esperando o comprovante`,
              chevron: true,
              onclick: async () => { const { abrirConferencia } = await import('./conciliacao.js'); abrirConferencia(); },
            }))) : null,
          !entregar.length && !receber.length && !fila.length
            ? el('div', { class: 'grupo' }, el('div', { class: 'vazio-linha' }, 'Nada pendente: tudo entregue e recebido.')) : null,
        ]);
      } else {
        const porMes = new Map();
        for (const p of vendas) {
          const ym = p.data.slice(0, 7);
          if (!porMes.has(ym)) porMes.set(ym, []);
          porMes.get(ym).push(p);
        }
        renderInto(corpo, [
          seg,
          ...[...porMes.entries()].map(([ym, ps]) => secao(`${nomeMes(ym)} ${ym.slice(0, 4)}`, {
            conta: `${ps.reduce((s, p) => s + p.qtd, 0)} un`,
          }, el('div', { class: 'grupo' }, ps.map((p) => linhaPedido(p, { comNome: true, onclick: () => abrirPedido(p.id) }))))),
          porMes.size ? null : el('div', { class: 'grupo' }, el('div', { class: 'vazio-linha' }, 'Nenhuma venda ainda. Toque em "Venda".')),
        ]);
      }
    } catch {
      errorState(corpo, () => refresh());
    }
  }
  return refresh;
}
