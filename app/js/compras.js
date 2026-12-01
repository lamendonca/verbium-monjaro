// compras.js — lotes (compras) e estoque: tela Estoque, ficha do lote,
// pagamento ao fornecedor e inventário (contagem física). O lote É o
// estoque: qtd_disp é a verdade do disponível (business-rules.md §2).
// Lote "a caminho" fica fora do livre. Perda/sobra de inventário entra por
// ajustes_estoque — o trigger da 027 move qtd_disp no mesmo statement.

import { db, insert, update, softDelete, list, listView } from './db.js';
import { carregarLotes, carregarPedidos, estoqueLivre, estoqueACaminho } from './dados.js';
import {
  el, renderInto, loadingState, errorState, fmtCurto, fmtMoney, fmtData, hojeISO, openModal,
  closeModal, toast, submitOnce, onClickOnce, confirmar, parseDecimal, topo, secao, linha,
  parar, icone, abrirFolha, fecharFolha, mudou, st, botaoAsync, fmtEntrada, diffDias,
  parseDateLocal, hojeLocal,
} from './ui.js';

export const LOTE_MINIMO = 20;
export const listarLotes = () => carregarLotes();
const nomeLote = (l) => l.referencia || `Lote de ${fmtData(l.data)}`;

export async function salvarLote(lote) {
  const patch = { ...lote, custo_unit: lote.qtd ? Math.round((lote.custo_total / lote.qtd) * 100) / 100 : 0 };
  if (lote.id) {
    const { id, ...resto } = patch;
    // Corrigir a qtd do lote move o disponível junto (delta).
    const { data: atual, error } = await db.from('compras').select('qtd, qtd_disp').eq('id', id).single();
    if (error) throw new Error(error.message);
    const novoDisp = atual.qtd_disp + (lote.qtd - atual.qtd);
    if (novoDisp < 0) throw new Error('qtd_menor_que_vendido');
    resto.qtd_disp = novoDisp;
    return update('compras', id, resto);
  }
  return insert('compras', { ...patch, qtd_disp: patch.qtd });
}

const listarInventarios = () => list('inventarios', { order: 'created_at', ascending: false });
const listarAjustes = () => list('ajustes_estoque', { order: 'created_at', ascending: false });
const lotesAPagar = () => listView('v_lote_a_pagar');

// ---- Modal do lote (index.html) ----
let aoSalvarLote = null;
export function abrirModalLote(lote, onSave) {
  const form = document.getElementById('form-lote');
  form.reset();
  aoSalvarLote = onSave || null;
  const v = (id, valor) => { document.getElementById(id).value = valor ?? ''; };
  v('lote-id', lote?.id);
  v('lote-data', lote?.data || hojeISO());
  v('lote-qtd', lote?.qtd);
  v('lote-custo', lote?.custo_total != null ? fmtEntrada(lote.custo_total) : '');
  v('lote-pagamento', lote?.pagamento || 'pendente');
  v('lote-chegada', lote?.chegada);
  v('lote-referencia', lote?.referencia);
  document.getElementById('lote-a-caminho').checked = !!lote?.a_caminho;
  document.getElementById('modal-lote-titulo').textContent = lote ? 'Editar lote' : 'Novo lote';
  document.getElementById('btn-remover-lote').classList.toggle('hidden', !lote);
  atualizarHintsLote();
  openModal('modal-lote');
}
function atualizarHintsLote() {
  const qtd = Number(document.getElementById('lote-qtd').value);
  const custo = parseDecimal(document.getElementById('lote-custo').value);
  document.getElementById('lote-aviso-minimo').classList.toggle('hidden', !qtd || qtd >= LOTE_MINIMO);
  document.getElementById('lote-custo-unit').textContent = qtd > 0 && custo > 0 ? `Custo unitário: ${fmtMoney(custo / qtd)}` : '';
}

// ---- Pagamento ao fornecedor (modal do index.html) ----
export function abrirPagamentoLote(l) {
  document.getElementById('form-pagamento-lote').reset();
  document.getElementById('pl-compra-id').value = l.compra_id;
  document.getElementById('pl-contexto').textContent =
    `${l.referencia || `Lote de ${fmtData(l.data)}`}: falta ${fmtMoney(l.a_pagar)} de ${fmtMoney(l.custo_total)}`;
  document.getElementById('pl-valor').value = fmtEntrada(l.a_pagar);
  document.getElementById('pl-data').value = hojeISO();
  openModal('modal-pagamento-lote');
}

async function marcarChegou(l) {
  try {
    await update('compras', l.id, { a_caminho: false, chegada: hojeISO() });
    mudou();
    toast(`${nomeLote(l)} chegou: ${l.qtd} un no estoque livre.`, {
      acao: { fn: async () => { await update('compras', l.id, { a_caminho: true, chegada: l.chegada }); mudou(); } },
    });
  } catch {
    toast('Não consegui salvar. Tenta de novo.');
  }
}

// ---- Ficha do lote ----
export async function abrirLote(id) {
  let lotes;
  let pedidos;
  let aPagar;
  let ajustes;
  try {
    [lotes, pedidos, aPagar, ajustes] = await Promise.all([carregarLotes(), carregarPedidos(), lotesAPagar(), listarAjustes()]);
  } catch {
    toast('Não consegui abrir o lote. Tenta de novo.');
    return;
  }
  const l = lotes.find((x) => x.id === id);
  if (!l) return toast('Lote não encontrado.');
  const pag = aPagar.find((x) => x.compra_id === id);
  const vendas = pedidos.filter((p) => p.compra_id === id);
  const ajustesLote = ajustes.filter((a) => a.compra_id === id);
  const reabrir = () => { mudou(); abrirLote(id); };
  abrirFolha({
    titulo: nomeLote(l),
    extra: el('button', { class: 'link', type: 'button', onclick: () => abrirModalLote(l, reabrir) }, 'Editar'),
    corpo: [
      el('div', { class: 'grupo stats' },
        el('div', {}, el('div', { class: 'k' }, l.a_caminho ? 'A caminho' : 'Livres'), el('div', { class: 'v' }, l.a_caminho ? l.qtd : l.qtd_disp)),
        el('div', {}, el('div', { class: 'k' }, 'Custo/un'), el('div', { class: 'v' }, Number(l.custo_total) > 0 ? fmtCurto(l.custo_unit) : '—')),
        el('div', {}, el('div', { class: 'k' }, 'Total'), el('div', { class: 'v' }, fmtCurto(l.custo_total)))),
      (l.a_caminho || Number(pag?.a_pagar) > 0) ? el('div', { class: 'dois' },
        l.a_caminho ? el('button', { class: 'btn btn-outline', type: 'button', onclick: async () => { await marcarChegou(l); abrirLote(id); } }, 'Chegou') : null,
        Number(pag?.a_pagar) > 0 ? el('button', { class: 'btn btn-outline', type: 'button', onclick: () => abrirPagamentoLote(pag) }, 'Pagar fornecedor') : null) : null,
      el('div', { class: 'grupo' },
        el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Compra'), el('span', {}, fmtData(l.data))),
        el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Chegada'), el('span', {}, l.a_caminho ? st('warn', l.chegada ? `prevista ${fmtData(l.chegada)}` : 'a caminho') : (l.chegada ? fmtData(l.chegada) : '—'))),
        el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Quantidade'), el('span', {}, `${l.qtd} un${l.qtd < LOTE_MINIMO ? ' (abaixo do mínimo de 20)' : ''}`)),
        pag ? el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Pago ao fornecedor'), el('span', { class: 'num' }, fmtCurto(pag.pago_registrado))) : null,
        Number(pag?.a_pagar) > 0 ? el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Falta pagar'), st('warn', fmtCurto(pag.a_pagar))) : null),
      secao('Vendas deste lote', { conta: `${vendas.reduce((s, p) => s + p.qtd, 0)} un` },
        el('div', { class: 'grupo' }, vendas.length
          ? vendas.map((p) => linha({
            titulo: p.cliente?.nome || '—', sub: `${fmtData(p.data)} · ${p.qtd} un${p.entregue_por ? ` · entregue por ${p.entregue_por === 'maysa' ? 'Maysa' : 'Lucas'}` : ''}`,
            fim: el('div', { class: 'fim' }, el('div', { class: 'v' }, fmtCurto(p.valor))),
            onclick: async () => { const { abrirPedido } = await import('./pedidos.js'); abrirPedido(p.id); },
          }))
          : el('div', { class: 'vazio-linha' }, 'Nenhuma venda saiu deste lote ainda.'))),
      ajustesLote.length ? secao('Ajustes de inventário', {},
        el('div', { class: 'grupo' }, ajustesLote.map((a) => linha({
          titulo: a.qtd < 0 ? `Perda de ${-a.qtd} un` : `Sobra de ${a.qtd} un`,
          sub: `${fmtData(a.data)}${a.observacao ? ` · ${a.observacao}` : ''}`,
          acao: botaoAsync({ class: 'pilula' }, 'Desfazer', async () => {
            if (!await confirmar('Desfazer este ajuste? O estoque do lote volta ao que era antes dele.', { rotulo: 'Desfazer' })) return;
            try { await softDelete('ajustes_estoque', a.id); toast('Ajuste desfeito.'); reabrir(); } catch { toast('Não consegui desfazer: o lote não comporta essa volta.'); }
          }),
        })))) : null,
    ],
  });
}

// ---- Inventário (contagem física) ----
// Perda sai dos lotes que têm estoque, do mais novo pro mais antigo; sobra
// volta aos lotes com espaço (qtd_disp < qtd), também do mais novo.
async function lancarAjuste(lotes, diferenca, inventarioId) {
  const ordem = lotes.filter((l) => !l.a_caminho).sort((a, b) => b.data.localeCompare(a.data));
  let resto = Math.abs(diferenca);
  const feitos = [];
  for (const l of ordem) {
    if (!resto) break;
    const cabe = diferenca < 0 ? l.qtd_disp : l.qtd - l.qtd_disp;
    const n = Math.min(cabe, resto);
    if (n <= 0) continue;
    feitos.push(await insert('ajustes_estoque', {
      compra_id: l.id, inventario_id: inventarioId, data: hojeISO(),
      qtd: diferenca < 0 ? -n : n, observacao: `contagem de ${fmtData(hojeISO())}`,
    }));
    resto -= n;
  }
  if (resto) throw new Error('ajuste_nao_coube');
  return feitos;
}

export async function abrirInventario() {
  let lotes;
  try {
    lotes = await carregarLotes();
  } catch {
    toast('Não consegui abrir. Tenta de novo.');
    return;
  }
  const sistema = estoqueLivre(lotes);
  let contadas = null;
  let observacao = '';
  const desenhar = () => {
    const dif = contadas == null ? null : contadas - sistema;
    const resultado = dif == null ? null
      : dif === 0 ? el('div', { class: 'soma ok' }, icone('check', 16), 'Bate certinho com o app.')
        : dif < 0 ? el('div', { class: 'soma warn' }, `Faltam ${-dif} ampola(s). Depois de salvar, você decide se registra as vendas que faltaram ou lança como perda.`)
          : el('div', { class: 'soma warn' }, `Sobram ${dif} ampola(s) em relação ao app. Depois de salvar, você pode lançar a sobra.`);
    abrirFolha({
      titulo: 'Contar estoque',
      manterRolagem: true,
      corpo: [
        el('div', { class: 'dica' }, 'Conte as ampolas que existem agora: as suas e as que estão com a Maysa. Lotes a caminho não entram.'),
        el('div', { class: 'grupo stats' },
          el('div', {}, el('div', { class: 'k' }, 'O app espera'), el('div', { class: 'v' }, sistema)),
          el('div', {}, el('div', { class: 'k' }, 'Contadas'), el('div', { class: 'v' }, contadas ?? '—')),
          el('div', {}, el('div', { class: 'k' }, 'Diferença'), el('div', { class: 'v' }, dif == null ? '—' : dif > 0 ? `+${dif}` : dif))),
        el('label', { class: 'campo' }, el('span', {}, 'Quantas ampolas você contou'),
          el('input', {
            class: 'entrada dinheiro', id: 'inv-contadas', type: 'number', inputmode: 'numeric', min: '0', autocomplete: 'off',
            value: contadas ?? '',
            oninput: (e) => {
              contadas = e.target.value === '' ? null : Math.max(0, Math.floor(Number(e.target.value)));
              const pos = e.target.selectionStart;
              desenhar();
              const i = document.getElementById('inv-contadas');
              i.focus();
              try { i.setSelectionRange(pos, pos); } catch { /* number input */ }
            },
          })),
        resultado,
        el('label', { class: 'campo' }, el('span', {}, 'Observação (opcional)'),
          el('input', { class: 'entrada', value: observacao, placeholder: 'ex.: Maysa está com 3', oninput: (e) => { observacao = e.target.value; } })),
      ],
      rodape: [botaoAsync({ class: 'btn btn-primary', disabled: contadas == null }, 'Salvar contagem', salvar)],
    });
  };

  async function salvar() {
    if (contadas == null) return;
    let inv;
    try {
      inv = await insert('inventarios', { data: hojeISO(), qtd_sistema: sistema, qtd_contada: contadas, observacao: observacao.trim() || null });
    } catch {
      return toast('Não consegui salvar a contagem. Tenta de novo.');
    }
    mudou();
    const dif = contadas - sistema;
    if (!dif) { fecharFolha(); return toast('Contagem salva: estoque confere.'); }
    abrirFolha({
      titulo: dif < 0 ? `Faltam ${-dif} ampola(s)` : `Sobram ${dif} ampola(s)`,
      corpo: [
        el('div', { class: 'dica' }, dif < 0
          ? 'A contagem ficou salva. Agora decida o que aconteceu com elas:'
          : 'A contagem ficou salva. Se as ampolas a mais são de um lote cadastrado, lance a sobra:'),
        el('div', { class: 'grupo' },
          dif < 0 ? linha({
            titulo: 'Registrar a venda que faltou',
            sub: 'Se não sabe o comprador, use "Não identificado".',
            chevron: true,
            onclick: async () => { const { abrirVenda } = await import('./pedidos.js'); abrirVenda(); },
          }) : null,
          linha({
            titulo: dif < 0 ? `Lançar ${-dif} como perda` : `Lançar ${dif} como sobra`,
            sub: dif < 0 ? 'Sai do estoque sem receita; o custo continua no lote.' : 'Volta ao estoque livre do lote mais recente.',
            chevron: true,
            onclick: async () => {
              try {
                const feitos = await lancarAjuste(await carregarLotes(), dif, inv.id);
                fecharFolha();
                mudou();
                toast(dif < 0 ? `Perda de ${-dif} lançada.` : `Sobra de ${dif} lançada.`, {
                  acao: { fn: async () => { for (const a of feitos.reverse()) await softDelete('ajustes_estoque', a.id); mudou(); } },
                });
              } catch (err) {
                toast(err.message === 'ajuste_nao_coube'
                  ? 'Os lotes não comportam esse ajuste. Confira as quantidades dos lotes.'
                  : 'Não consegui lançar. Tenta de novo.');
              }
            },
          }),
          linha({ titulo: 'Decidir depois', sub: 'A contagem fica no histórico do Estoque.', onclick: fecharFolha })),
      ],
    });
  }
  desenhar();
}

// ---- Tela Estoque ----
export function initEstoque(container) {
  // formulário do lote (uma vez)
  const form = document.getElementById('form-lote');
  document.getElementById('lote-qtd').addEventListener('input', atualizarHintsLote);
  document.getElementById('lote-custo').addEventListener('input', atualizarHintsLote);
  submitOnce(form, async () => {
    const val = (id) => document.getElementById(id).value;
    try {
      await salvarLote({
        id: val('lote-id') || undefined,
        data: val('lote-data'),
        qtd: Number(val('lote-qtd')),
        custo_total: parseDecimal(val('lote-custo')),
        pagamento: val('lote-pagamento'),
        chegada: val('lote-chegada') || null,
        referencia: val('lote-referencia').trim() || null,
        a_caminho: document.getElementById('lote-a-caminho').checked,
      });
      closeModal('modal-lote');
      toast('Salvo.');
      const cb = aoSalvarLote;
      aoSalvarLote = null;
      if (cb) cb(); else mudou();
    } catch (err) {
      toast(err.message === 'qtd_menor_que_vendido'
        ? 'Quantidade menor do que o já vendido nesse lote. Ajuste as vendas antes.'
        : 'Não consegui salvar. Confere a conexão e tenta de novo.');
    }
  });
  onClickOnce(document.getElementById('btn-remover-lote'), async () => {
    const ref = document.getElementById('lote-referencia').value || 'este lote';
    if (!await confirmar(`Remover ${ref}? Ele sai das listas, mas o histórico continua.`, { rotulo: 'Remover' })) return;
    try {
      await softDelete('compras', document.getElementById('lote-id').value);
      closeModal('modal-lote');
      fecharFolha();
      toast('Removido.');
      mudou();
    } catch {
      toast('Não consegui remover. Tenta de novo.');
    }
  });
  submitOnce(document.getElementById('form-pagamento-lote'), async () => {
    const val = (id) => document.getElementById(id).value;
    const valor = parseDecimal(val('pl-valor'));
    if (!(valor > 0)) return toast('Valor inválido.');
    try {
      await insert('pagamentos_lote', {
        compra_id: val('pl-compra-id'), valor, data: val('pl-data'), forma: val('pl-forma'),
        observacao: val('pl-obs').trim() || null,
      });
      closeModal('modal-pagamento-lote');
      fecharFolha();
      toast('Pagamento ao fornecedor registrado.');
      mudou();
    } catch {
      toast('Não consegui registrar. Confere a conexão e tenta de novo.');
    }
  });

  const corpo = el('div', { class: 'pad pilha' });
  renderInto(container, [
    topo('Estoque', null,
      el('button', { class: 'icone-btn', type: 'button', 'aria-label': 'Novo lote', onclick: () => abrirModalLote(null) }, icone('mais', 24))),
    corpo,
  ]);

  async function refresh() {
    loadingState(corpo);
    try {
      const [lotes, aPagar, inventarios] = await Promise.all([carregarLotes(), lotesAPagar(), listarInventarios()]);
      const livre = estoqueLivre(lotes);
      const caminho = estoqueACaminho(lotes);
      const emMaos = lotes.filter((l) => !l.a_caminho).reduce((s, l) => s + l.qtd, 0);
      const ultima = inventarios[0];
      const diasContagem = ultima ? diffDias(hojeLocal(), parseDateLocal(ultima.data)) : null;
      const dividas = aPagar.filter((x) => Number(x.a_pagar) > 0);
      renderInto(corpo, [
        el('div', { class: 'grupo destaque' },
          el('span', { class: 'k' }, 'Ampolas livres para vender'),
          el('span', { class: 'grande' }, livre),
          el('span', { class: 'dica' }, `${emMaos - livre} já saíram de ${emMaos} compradas${caminho ? ` · ${caminho} a caminho` : ''}`)),
        el('div', { class: 'grupo' }, linha({
          titulo: 'Contar estoque',
          sub: ultima
            ? [`última contagem ${diasContagem === 0 ? 'hoje' : `há ${diasContagem} dia(s)`}: ${ultima.qtd_contada} contadas, app esperava ${ultima.qtd_sistema}`]
            : 'Nunca contado. Conte as suas ampolas e as da Maysa.',
          ponto: !ultima || diasContagem > 30 ? 'warn' : null,
          chevron: true,
          onclick: abrirInventario,
        })),
        ...dividas.map((d) => el('div', { class: 'aviso' }, icone('cartao'),
          el('div', { class: 'principal' }, el('div', { class: 't num' }, `Falta pagar ${fmtCurto(d.a_pagar)} ao fornecedor`),
            el('div', { class: 's' }, d.referencia || `Lote de ${fmtData(d.data)}`)),
          el('button', { class: 'pilula', type: 'button', onclick: () => abrirPagamentoLote(d) }, 'Pagar'))),
        secao('Lotes', { conta: lotes.length || null },
          el('div', { class: 'grupo' }, lotes.length ? lotes.map((l) => {
            const pag = aPagar.find((x) => x.compra_id === l.id);
            const falta = Number(pag?.a_pagar) || 0;
            const vendidas = l.qtd - l.qtd_disp;
            return linha({
              classe: 'quebra',
              titulo: nomeLote(l),
              sub: [`${fmtData(l.data)}${Number(l.custo_total) > 0 ? ` · ${fmtCurto(l.custo_unit)}/un` : ''} · `,
                l.a_caminho ? st('warn', 'a caminho') : falta > 0 ? st('warn', `falta pagar ${fmtCurto(falta)}`) : st('ok', 'pago')],
              fim: l.a_caminho ? null : el('div', { class: 'fim' }, el('div', { class: 'v' }, `${l.qtd_disp} livres`), el('div', { class: 'dica' }, `${vendidas}/${l.qtd} saíram`)),
              acao: l.a_caminho ? el('button', { class: 'pilula pri', type: 'button', onclick: parar(() => marcarChegou(l)) }, 'Chegou') : null,
              onclick: () => abrirLote(l.id),
            });
          }) : el('div', { class: 'vazio-linha' }, 'Nenhum lote ainda. Toque em + para cadastrar.'))),
        inventarios.length ? secao('Contagens', {},
          el('div', { class: 'grupo' }, inventarios.slice(0, 6).map((i) => {
            const dif = i.qtd_contada - i.qtd_sistema;
            return linha({
              titulo: `${fmtData(i.data)} · ${i.qtd_contada} contadas`,
              sub: [dif === 0 ? st('ok', 'conferiu') : st('warn', dif < 0 ? `faltavam ${-dif}` : `sobravam ${dif}`), ` · app esperava ${i.qtd_sistema}${i.observacao ? ` · ${i.observacao}` : ''}`],
            });
          }))) : null,
      ]);
      // as barras de consumo ficam na linha de baixo de cada lote
      corpo.querySelectorAll('.linha.quebra').forEach((n, idx) => {
        const l = lotes[idx];
        if (!l || l.a_caminho) return;
        n.append(el('div', { class: 'barra' }, el('i', { style: `width:${l.qtd ? ((l.qtd - l.qtd_disp) / l.qtd) * 100 : 0}%` })));
      });
    } catch {
      errorState(corpo, () => refresh());
    }
  }
  return refresh;
}
