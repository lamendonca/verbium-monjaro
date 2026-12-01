// conciliacao.js — conferência do extrato do Mercado Pago: um pagamento por
// vez, ligado a uma ou mais vendas. Regras em business-rules.md §9; schema
// em sql/025 e 026. O Pix chega sem nome do pagador: o app só SUGERE (valor
// igual, dois pedidos que somam o valor, data próxima) e o operador confirma.

import { db, insert, update, softDelete } from './db.js';
import { carregarPedidos, carregarExtrato, filaDoExtrato, emAberto } from './dados.js';
import {
  el, fmtCurto, fmtData, fmtDiaSemana, parseDateLocal, diffDias, toast, linha, icone,
  abrirFolha, fecharFolha, mudou, st, botaoAsync, primeiroNome, fimDoMes, confirmar as confirmarUI,
} from './ui.js';

const JANELA_DIAS = 45;
const FORMAS = { pix: 'Pix', cartao: 'Cartão', dinheiro: 'Dinheiro', transferencia: 'Outro banco', outro: 'Outro' };

function unwrap({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}

export const recebimentosDoMes = async (ym) => unwrap(await db.from('recebimentos')
  .select('*, pedido:pedido_id(data, valor, cliente:cliente_id(nome))')
  .eq('is_active', true).gte('data', `${ym}-01`).lte('data', fimDoMes(ym))
  .order('data', { ascending: false }));

export const alertasConciliacao = async () => unwrap(await db.from('v_conciliacao_alertas').select('*'));
export const statusExtrato = async () => unwrap(await db.from('v_mp_status').select('*'))?.[0] || null;

export function textoAlerta(a, pedidos) {
  const ped = pedidos.find((p) => p.id === a.ref);
  const nome = ped ? `${ped.cliente?.nome || '—'} (${fmtData(ped.data)})` : 'uma venda removida';
  switch (a.tipo) {
    case 'recebido_a_mais': return `A venda de ${nome} recebeu ${fmtCurto(a.valor)} a mais que o valor.`;
    case 'pago_com_saldo': return `A venda de ${nome} está como paga, mas faltam ${fmtCurto(a.valor)} nas baixas.`;
    case 'mp_estornado': return `Um pagamento do Mercado Pago com baixa de ${fmtCurto(a.valor)} foi estornado. Desfaça a baixa em "Baixas do mês".`;
    case 'baixa_em_pedido_invalido': return `Há ${fmtCurto(a.valor)} de baixa numa venda removida ou que virou brinde. Desfaça a baixa em "Baixas do mês".`;
    case 'lote_pago_a_mais': return `Um lote tem ${fmtCurto(a.valor)} pagos a mais que o custo.`;
    default: return a.tipo;
  }
}

// ---- Sugestões ----
export function candidatos(mp, pedidos) {
  const livre = Number(mp.a_conciliar);
  const dataMp = parseDateLocal(mp.data_local);
  const dist = (p) => Math.abs(diffDias(parseDateLocal(p.data), dataMp));
  const abertos = pedidos.filter((p) => emAberto(p) > 0.005 && dist(p) <= JANELA_DIAS);
  const lista = abertos.map((p) => ({ p, dif: Math.abs(emAberto(p) - livre), dist: dist(p) }))
    .sort((a, b) => a.dif - b.dif || a.dist - b.dist);
  let combo = null;
  if (!lista.some((c) => c.dif < 0.01)) {
    // dois pedidos que juntos fecham o valor, preferindo os mais próximos da data
    const perto = [...abertos].sort((a, b) => dist(a) - dist(b)).slice(0, 40);
    for (let i = 0; i < perto.length && !combo; i++) {
      for (let j = i + 1; j < perto.length; j++) {
        if (Math.abs(emAberto(perto[i]) + emAberto(perto[j]) - livre) < 0.01) { combo = [perto[i].id, perto[j].id]; break; }
      }
    }
  }
  return { lista, combo };
}

const situacaoVenda = (p) => {
  if (p.pagamento === 'pago') return 'marcada paga';
  if (p.pagamento === 'parcial') return `falta ${fmtCurto(p.saldo)}`;
  return 'ainda não pagou';
};

// ---- Conferência (folha cheia) ----
export async function abrirConferencia() {
  let pedidos;
  let extrato;
  const carregar = async () => { [pedidos, extrato] = await Promise.all([carregarPedidos(), carregarExtrato()]); };
  try {
    await carregar();
  } catch {
    toast('Não consegui ler o extrato. Confere a conexão.');
    return;
  }
  const fila = () => filaDoExtrato(extrato);
  const estado = { idx: 0, sel: [], buscando: false, busca: '', total: fila().length, feitos: 0 };
  const preSelecionar = (mp) => {
    if (!mp) { estado.sel = []; return; }
    const { lista, combo } = candidatos(mp, pedidos);
    estado.sel = combo ? [...combo] : lista[0] && lista[0].dif < 0.01 ? [lista[0].p.id] : [];
  };
  preSelecionar(fila()[0]);

  const proximo = () => {
    const f = fila();
    if (estado.idx >= f.length) estado.idx = 0;
    estado.buscando = false;
    estado.busca = '';
    preSelecionar(f[estado.idx]);
    desenhar();
  };

  function desenhar() {
    const f = fila();
    if (!f.length) {
      abrirFolha({
        titulo: 'Conferir Mercado Pago',
        cheia: true,
        corpo: el('div', { class: 'feito' }, el('div', { class: 'ic' }, icone('check', 30)),
          el('div', { class: 't' }, 'Tudo conferido'),
          el('div', { class: 'dica' }, 'Todo pagamento do Mercado Pago está ligado a uma venda ou marcado como "não é venda".')),
        rodape: [el('button', { class: 'btn btn-primary', type: 'button', onclick: fecharFolha }, 'Fechar')],
      });
      return;
    }
    if (estado.idx >= f.length) estado.idx = 0;
    const mp = f[estado.idx];
    const livre = Number(mp.a_conciliar);
    const { lista, combo } = candidatos(mp, pedidos);
    const termo = estado.busca.trim().toLowerCase();
    const porId = new Map(pedidos.map((p) => [p.id, p]));
    const opcoes = estado.buscando
      ? pedidos.filter((p) => emAberto(p) > 0.005 && (!termo || (p.cliente?.nome || '').toLowerCase().includes(termo))).slice(0, 15)
      : [...new Set([...(combo || []), ...estado.sel, ...lista.slice(0, 4).map((c) => c.p.id)])].map((id) => porId.get(id)).filter(Boolean);
    const soma = estado.sel.reduce((s, id) => s + (porId.has(id) ? emAberto(porId.get(id)) : 0), 0);
    let resumo;
    if (!estado.sel.length) resumo = el('div', { class: 'soma' }, 'Toque na venda que esse pagamento quita.');
    else if (Math.abs(soma - livre) < 0.01) resumo = el('div', { class: 'soma ok' }, icone('check', 16), `Fecha certinho: ${fmtCurto(soma)}`);
    else if (soma < livre) resumo = el('div', { class: 'soma warn' }, `Marcado ${fmtCurto(soma)} de ${fmtCurto(livre)}. Sobram ${fmtCurto(livre - soma)} neste pagamento para outra venda depois.`);
    else resumo = el('div', { class: 'soma warn' }, `Marcado ${fmtCurto(soma)}, mas o pagamento é ${fmtCurto(livre)}. A última venda marcada fica com pagamento parcial.`);
    const tag = (p) => {
      if (!estado.buscando && combo?.includes(p.id)) return el('span', { class: 'tag junto' }, 'juntas fecham o valor');
      if (Math.abs(emAberto(p) - livre) < 0.01) return el('span', { class: 'tag igual' }, 'valor igual');
      return null;
    };
    const metodo = mp.metodo === 'pix' ? 'Pix' : mp.metodo === 'cartao' ? 'Cartão' : (mp.metodo || 'Pagamento');
    const posicao = Math.min(estado.feitos + estado.idx + 1, Math.max(estado.total, 1));
    abrirFolha({
      titulo: 'Conferir Mercado Pago',
      cheia: true,
      manterRolagem: true,
      extra: el('span', { class: 'dica num', style: 'white-space:nowrap' }, `${posicao} de ${estado.total}`),
      progresso: estado.total ? (estado.feitos / estado.total) * 100 : 0,
      corpo: [
        el('div', { class: 'grupo pix' },
          el('span', { class: 'k' }, `${metodo} recebido · ${fmtDiaSemana(mp.data_local)}`),
          el('span', { class: 'grande' }, fmtCurto(livre)),
          el('span', { class: 's' }, [
            Number(mp.conciliado) > 0 ? `resto de ${fmtCurto(mp.valor)}` : null,
            Number(mp.taxa) > 0 ? `taxa ${fmtCurto(mp.taxa)}` : null,
            Number(mp.reembolsado) > 0 ? `${fmtCurto(mp.reembolsado)} estornado` : null,
            mp.metodo === 'pix' ? 'o Pix não informa quem pagou' : null,
            mp.descricao || null,
          ].filter(Boolean).join(' · '))),
        el('section', {},
          el('div', { class: 'rotulo' }, 'De qual venda é?', estado.buscando ? null : el('span', { class: 'dica', style: 'text-transform:none;letter-spacing:0;font-weight:500' }, 'pode marcar mais de uma')),
          estado.buscando ? el('div', { class: 'busca-wrap', style: 'margin-bottom:10px' }, icone('busca', 18), el('input', {
            class: 'busca', id: 'cf-busca', type: 'search', placeholder: 'Nome do cliente', autocomplete: 'off', value: estado.busca,
            oninput: (e) => { estado.busca = e.target.value; const pos = e.target.selectionStart; desenhar(); const i = document.getElementById('cf-busca'); i.focus(); i.setSelectionRange(pos, pos); },
          })) : null,
          el('div', { class: 'grupo', role: 'group' }, opcoes.length ? opcoes.map((p) => el('button', {
            class: 'opc', type: 'button', role: 'checkbox', 'aria-checked': String(estado.sel.includes(p.id)),
            onclick: () => {
              estado.sel = estado.sel.includes(p.id) ? estado.sel.filter((x) => x !== p.id) : [...estado.sel, p.id];
              desenhar();
            },
          },
          el('span', { class: 'caixa' }, icone('check', 16)),
          el('div', { class: 'principal' },
            el('div', { class: 't' }, p.cliente?.nome || '—', tag(p)),
            el('div', { class: 's' }, `venda de ${fmtData(p.data)} · ${p.qtd} un · ${situacaoVenda(p)}`)),
          el('div', { class: 'v' }, fmtCurto(emAberto(p)))))
            : el('div', { class: 'vazio-linha' }, estado.buscando ? 'Nenhuma venda em aberto com esse nome.' : 'Nenhuma venda em aberto perto dessa data.')),
          el('button', {
            class: 'link', type: 'button', style: 'margin-top:6px',
            onclick: () => { estado.buscando = !estado.buscando; estado.busca = ''; desenhar(); if (estado.buscando) document.getElementById('cf-busca')?.focus(); },
          }, estado.buscando ? '← Voltar às sugestões' : 'Não está aqui? Buscar outra venda')),
        resumo,
      ],
      rodape: [
        botaoAsync({ class: 'btn btn-ghost' }, 'Não é venda', () => naoEVenda(mp)),
        el('button', { class: 'btn btn-ghost', type: 'button', onclick: () => { estado.idx += 1; proximo(); } }, 'Pular'),
        botaoAsync({ class: 'btn btn-primary', disabled: !estado.sel.length }, 'Confirmar', () => ligar(mp)),
      ],
    });
  }

  async function naoEVenda(mp) {
    try {
      const { error } = await db.from('mp_pagamentos').update({ ignorado: true }).eq('mp_id', mp.mp_id);
      if (error) throw error;
      await carregar();
      estado.feitos += 1;
      mudou();
      proximo();
      toast(`${fmtCurto(mp.a_conciliar)} de ${fmtData(mp.data_local)} fora da lista.`, {
        acao: {
          fn: async () => {
            const { error: e2 } = await db.from('mp_pagamentos').update({ ignorado: false }).eq('mp_id', mp.mp_id);
            if (e2) throw e2;
            await carregar();
            estado.feitos = Math.max(0, estado.feitos - 1);
            mudou();
            proximo();
          },
        },
      });
    } catch {
      toast('Não consegui salvar. Tenta de novo.');
    }
  }

  async function ligar(mp) {
    const porId = new Map(pedidos.map((p) => [p.id, p]));
    let resto = Number(mp.a_conciliar);
    const criados = [];
    const antes = new Map();
    const nomes = [];
    try {
      for (const id of estado.sel) {
        if (resto <= 0.005) break;
        const p = porId.get(id);
        if (!p) continue;
        const valor = Math.round(Math.min(resto, emAberto(p)) * 100) / 100;
        if (valor <= 0) continue;
        antes.set(p.id, p.pagamento);
        // taxa e data vêm do extrato (trigger validar_recebimento)
        criados.push(await insert('recebimentos', {
          pedido_id: p.id, mp_pagamento_id: mp.mp_id, valor_bruto: valor,
          forma: mp.metodo === 'pix' ? 'pix' : 'cartao',
        }));
        resto -= valor;
        nomes.push(primeiroNome(p.cliente?.nome));
      }
    } catch (e) {
      // desfaz o que entrou pela metade: ou liga tudo, ou nada
      for (const r of criados) { try { await softDelete('recebimentos', r.id); } catch { /* segue */ } }
      const msg = String(e.message || '');
      toast(msg.includes('ja_conciliado') ? 'Esse pagamento já foi usado em outra baixa. Atualizei a lista.'
        : msg.includes('indisponivel') ? 'Esse pagamento não está mais disponível (estornado ou fora da lista).'
          : 'Não consegui ligar. Confere a conexão e tenta de novo.');
      await carregar().catch(() => {});
      proximo();
      return;
    }
    await carregar().catch(() => {});
    if (!fila().some((x) => x.mp_id === mp.mp_id)) estado.feitos += 1;
    mudou();
    proximo();
    toast(`Ligado a ${nomes.join(' e ')}.`, {
      acao: {
        fn: async () => {
          for (const r of criados) await softDelete('recebimentos', r.id);
          // o banco só promove o status; o desfazer devolve o anterior
          for (const [id, pag] of antes) await update('pedidos', id, { pagamento: pag });
          await carregar();
          estado.feitos = Math.max(0, estado.feitos - 1);
          mudou();
          proximo();
        },
      },
    });
  }

  desenhar();
}

// ---- Listas usadas no Dinheiro ----
export function linhaBaixa(r, aoDesfazer) {
  const taxa = Number(r.taxa);
  return linha({
    titulo: r.pedido?.cliente?.nome || '—',
    sub: [`${fmtData(r.data)} · ${FORMAS[r.forma] || r.forma}${taxa > 0 ? ` · taxa ${fmtCurto(taxa)}` : ''} · `,
      r.mp_pagamento_id ? st('ok', 'extrato MP') : st('muted', 'manual')],
    fim: el('div', { class: 'fim' }, el('div', { class: 'v' }, fmtCurto(r.valor_liquido))),
    acao: botaoAsync({ class: 'pilula' }, 'Desfazer', async () => {
      if (!await confirmarUI(`Desfazer a baixa de ${fmtCurto(r.valor_bruto)} de ${r.pedido?.cliente?.nome || '—'}? O status da venda não muda sozinho: ajuste na venda se precisar.`, { rotulo: 'Desfazer' })) return;
      try {
        await softDelete('recebimentos', r.id);
        toast('Baixa desfeita.');
        aoDesfazer?.();
      } catch {
        toast('Não consegui desfazer. Tenta de novo.');
      }
    }),
  });
}

export function linhaIgnorado(m, aoMudar) {
  return linha({
    titulo: fmtCurto(m.valor),
    sub: `${m.metodo === 'pix' ? 'Pix' : 'Cartão'} de ${fmtData(m.data_local)}${m.descricao ? ` · ${m.descricao}` : ''}`,
    acao: botaoAsync({ class: 'pilula' }, 'Voltar à lista', async () => {
      try {
        const { error } = await db.from('mp_pagamentos').update({ ignorado: false }).eq('mp_id', m.mp_id);
        if (error) throw error;
        toast('Voltou para a conferência.');
        aoMudar?.();
      } catch {
        toast('Não consegui salvar. Tenta de novo.');
      }
    }),
  });
}
