// campanhas.js — mensagem em massa pelo WhatsApp (sql/028).
// Montar (texto base + público) → IA gera uma variação por cliente → o
// operador lê/edita → aprova digitando a quantidade → o banco envia em fila
// (pg_cron, 1 por vez, 9h–20h, teto diário). Nada sai antes da aprovação, e
// o app nunca fala com a Evolution: só o banco envia.

import { db, insert, update } from './db.js';
import { carregarBase } from './dados.js';
import { classificar, clienteCasaBusca } from './clientes.js';
import {
  el, renderInto, loadingState, errorState, fmtData, toast, confirmar, linha, icone, abrirFolha,
  mudou, st, botaoAsync, segmentado, hojeISO, folhaDe,
} from './ui.js';

function unwrap({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}

const ROTULO_STATUS = {
  rascunho: ['muted', 'rascunho'], enviando: ['ok', 'enviando'], pausada: ['warn', 'pausada'],
  concluida: ['muted', 'concluída'], cancelada: ['muted', 'cancelada'],
};
const ROTULO_MSG = {
  rascunho: ['muted', 'rascunho'], na_fila: ['muted', 'na fila'], enviando: ['warn', 'enviando'],
  enviada: ['ok', 'enviada'], falhou: ['bad', 'falhou'], incerta: ['warn', 'sem confirmação'], cancelada: ['muted', 'não vai'],
};
const ERROS = {
  numero_invalido: 'sem WhatsApp válido no cadastro', numero_repetido: 'mesmo WhatsApp de outro cliente',
  campanha_cancelada: 'campanha cancelada', sem_resposta_da_evolution: 'a Evolution não confirmou',
};

// Mesma regra do banco (aprovar_campanha): 55 + DDD + 8 ou 9 dígitos.
export function whatsappValido(contato) {
  let n = (contato || '').replace(/\D/g, '');
  if (n.length === 10 || n.length === 11) n = `55${n}`;
  return /^55[1-9][0-9]9?[0-9]{8}$/.test(n);
}

export const listarCampanhas = async () => unwrap(await db.from('campanhas')
  .select('*, mensagens:campanha_mensagens(status, is_active)').eq('is_active', true)
  .order('created_at', { ascending: false }));

const contar = (msgs, ...status) => msgs.filter((m) => m.is_active && status.includes(m.status)).length;

// ---- Lista ----
export async function abrirCampanhas() {
  abrirFolha({ titulo: 'Mensagem em massa', cheia: true, corpo: el('div', { id: 'camp-lista' }) });
  loadingState(document.getElementById('camp-lista'));
  let campanhas;
  try {
    campanhas = await listarCampanhas();
  } catch {
    errorState(document.querySelector('.folha-corpo'), abrirCampanhas);
    return;
  }
  abrirFolha({
    titulo: 'Mensagem em massa',
    cheia: true,
    corpo: [
      el('div', { class: 'dica' }, 'Você escreve a mensagem base, a IA faz uma versão para cada cliente, você lê tudo e aprova. O WhatsApp envia aos poucos, das 9h às 20h.'),
      el('div', { class: 'grupo' }, campanhas.length ? campanhas.map((c) => {
        const [cls, rot] = ROTULO_STATUS[c.status] || ['muted', c.status];
        const total = c.mensagens.filter((m) => m.is_active).length;
        return linha({
          titulo: c.nome,
          sub: [st(cls, rot), ` · ${contar(c.mensagens, 'enviada')} de ${total} enviadas · ${fmtData(c.created_at.slice(0, 10))}`],
          chevron: true,
          onclick: () => abrirCampanha(c.id),
        });
      }) : el('div', { class: 'vazio-linha' }, 'Nenhuma campanha ainda.')),
    ],
    rodape: [el('button', { class: 'btn btn-primary', type: 'button', onclick: () => novaCampanha() }, 'Nova campanha')],
  });
}

// ---- Montar: texto + público ----
const SITUACOES = [['todos', 'Todos os ativos'], ['chamar', 'Chamar'], ['ok', 'Em dia'], ['novo', 'Novos'], ['perdido', 'Perdidos']];

export async function novaCampanha() {
  let base;
  try {
    base = await carregarBase();
  } catch {
    toast('Não consegui carregar os clientes. Tenta de novo.');
    return;
  }
  const todos = classificar(base).sort((a, b) => a.c.nome.localeCompare(b.c.nome));
  const f = {
    nome: `Campanha ${fmtData(hojeISO())}`, texto: '', situacao: 'todos', origem: 'todas', busca: '',
    marcados: new Set(todos.filter((x) => whatsappValido(x.c.contato)).map((x) => x.c.id)),
  };
  const noFiltro = (x) => (f.situacao === 'todos' || x.s.k === f.situacao)
    && (f.origem === 'todas' || x.c.origem === f.origem);
  const aplicarFiltro = () => {
    f.marcados = new Set(todos.filter((x) => noFiltro(x) && whatsappValido(x.c.contato)).map((x) => x.c.id));
  };

  const desenhar = () => {
    const visiveis = todos.filter((x) => (f.busca ? clienteCasaBusca(x.c, f.busca) : noFiltro(x)));
    const n = f.marcados.size;
    abrirFolha({
      titulo: 'Nova campanha',
      cheia: true,
      manterRolagem: true,
      voltar: abrirCampanhas,
      corpo: [
        el('label', { class: 'campo' }, el('span', {}, 'Nome (só para você)'),
          el('input', { class: 'entrada', value: f.nome, oninput: (e) => { f.nome = e.target.value; } })),
        el('label', { class: 'campo' }, el('span', {}, 'Mensagem base'),
          el('textarea', {
            class: 'entrada', rows: '5', placeholder: 'Ex.: Chegou o *lote de Natal*! Tenho pronta entrega. Quer garantir a sua?',
            oninput: (e) => { f.texto = e.target.value; },
          }, f.texto)),
        el('div', { class: 'dica' }, 'A IA reescreve para cada cliente, sem nome e sem preço, mantendo o *negrito* do WhatsApp. Você lê todas antes de enviar.'),
        el('div', { class: 'campo' }, el('span', {}, 'Para quem'),
          el('div', { class: 'chips', role: 'group', 'aria-label': 'Situação' }, SITUACOES.map(([k, rot]) => el('button', {
            class: 'chip', type: 'button', 'aria-pressed': String(f.situacao === k),
            onclick: () => { f.situacao = k; f.busca = ''; aplicarFiltro(); desenhar(); },
          }, rot)))),
        segmentado([['todas', 'Todas as origens'], ['maysa', 'Maysa'], ['lucas', 'Lucas']], f.origem,
          (v) => { f.origem = v; f.busca = ''; aplicarFiltro(); desenhar(); }, 'Origem'),
        el('div', { class: 'busca-wrap' }, icone('busca', 18), el('input', {
          class: 'busca', id: 'camp-busca', type: 'search', placeholder: 'Buscar cliente para marcar', value: f.busca, autocomplete: 'off',
          oninput: (e) => { f.busca = e.target.value; const pos = e.target.selectionStart; desenhar(); const i = document.getElementById('camp-busca'); i.focus(); i.setSelectionRange(pos, pos); },
        })),
        el('section', {},
          el('div', { class: 'rotulo' }, `${n} selecionado(s)`,
            el('button', { class: 'mais', type: 'button', onclick: () => { visiveis.forEach((x) => whatsappValido(x.c.contato) && f.marcados.add(x.c.id)); desenhar(); } }, 'Marcar todos'),
            el('button', { class: 'mais', type: 'button', style: 'margin-left:12px', onclick: () => { visiveis.forEach((x) => f.marcados.delete(x.c.id)); desenhar(); } }, 'Desmarcar')),
          el('div', { class: 'grupo', role: 'group' }, visiveis.length ? visiveis.map((x) => {
            const valido = whatsappValido(x.c.contato);
            return el('button', {
              class: 'opc', type: 'button', role: 'checkbox', 'aria-checked': String(f.marcados.has(x.c.id)), disabled: !valido,
              onclick: () => { if (f.marcados.has(x.c.id)) f.marcados.delete(x.c.id); else f.marcados.add(x.c.id); desenhar(); },
            }, el('span', { class: 'caixa' }, icone('check', 16)),
            el('div', { class: 'principal' }, el('div', { class: 't' }, x.c.nome),
              el('div', { class: 's' }, valido ? st(x.s.cls, x.s.texto) : st('bad', 'sem WhatsApp válido'))));
          }) : el('div', { class: 'vazio-linha' }, 'Nenhum cliente nesse filtro.'))),
      ],
      rodape: [botaoAsync({ class: 'btn btn-primary', disabled: !n }, `Gerar ${n} mensagem(ns)`, criar)],
    });
  };

  async function criar() {
    const texto = f.texto.trim();
    if (!texto) return toast('Escreva a mensagem base.');
    if (!f.marcados.size) return toast('Marque pelo menos um cliente.');
    try {
      const camp = await insert('campanhas', { nome: f.nome.trim() || `Campanha ${fmtData(hojeISO())}`, base: texto });
      unwrap(await db.from('campanha_mensagens').insert([...f.marcados].map((id) => ({ campanha_id: camp.id, cliente_id: id }))));
      mudou();
      abrirCampanha(camp.id);
    } catch {
      toast('Não consegui criar a campanha. Tenta de novo.');
    }
  }
  desenhar();
}

// ---- IA ----
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
async function variacaoIA(base) {
  const { data: req, error } = await db.rpc('iniciar_reescrita_campanha', { p_base: base });
  if (error) throw new Error(error.message);
  for (let i = 0; i < 30; i++) {
    await pausa(1000);
    const { data, error: e2 } = await db.rpc('checar_resposta_ia', { p_request_id: req });
    if (e2) throw new Error(e2.message);
    if (data) return data.trim();
  }
  throw new Error('ia_timeout');
}

// ---- Campanha: revisar, aprovar, acompanhar ----
let geracaoAtiva = null; // token da geração em curso — abrir de novo assume e a anterior para

export async function abrirCampanha(id) {
  let camp;
  let msgs;
  const carregar = async () => {
    camp = unwrap(await db.from('campanhas').select('*').eq('id', id).single());
    msgs = unwrap(await db.from('campanha_mensagens')
      .select('*, cliente:cliente_id(nome, contato)').eq('campanha_id', id).eq('is_active', true)
      .order('created_at'));
  };
  try {
    await carregar();
  } catch {
    toast('Não consegui abrir a campanha. Tenta de novo.');
    return;
  }
  const editando = new Set();
  const dono = `camp-${id}`;
  const visivel = () => folhaDe(dono);

  async function gerarPendentes() {
    const meu = Symbol('geracao');
    geracaoAtiva = meu;
    let falhasIA = 0;
    try {
      const fila = msgs.filter((m) => !m.mensagem);
      const trabalhar = async () => {
        while (fila.length && geracaoAtiva === meu && visivel() && camp.status === 'rascunho') {
          const m = fila.shift();
          let texto;
          try {
            texto = await variacaoIA(camp.base);
          } catch (e) {
            if (String(e.message).includes('ia_nao_configurada')) throw e;
            falhasIA += 1;
            texto = camp.base; // sem IA, vai o texto base — o operador lê antes de aprovar
          }
          try {
            await update('campanha_mensagens', m.id, { mensagem: texto });
            m.mensagem = texto;
          } catch { /* fica sem texto e a próxima abertura tenta de novo */ }
          if (visivel()) desenhar();
        }
      };
      await Promise.all([trabalhar(), trabalhar(), trabalhar()]);
      if (falhasIA) toast(`A IA não respondeu em ${falhasIA} mensagem(ns): ficou o texto base. Revise ou toque em "Outra versão".`);
    } catch (e) {
      toast(String(e.message).includes('ia_nao_configurada')
        ? 'IA não configurada no banco. As mensagens ficaram sem texto.'
        : 'A geração parou. Abra a campanha de novo para continuar.');
    } finally {
      if (geracaoAtiva === meu) geracaoAtiva = null;
    }
  }

  const cartaoMensagem = (m) => {
    const [cls, rot] = ROTULO_MSG[m.status] || ['muted', m.status];
    const rascunho = camp.status === 'rascunho';
    if (rascunho && editando.has(m.id)) {
      let texto = m.mensagem || '';
      return el('div', { class: 'linha quebra', style: 'align-items:stretch' },
        el('div', { class: 'principal', style: 'flex-basis:100%' }, el('div', { class: 't' }, m.cliente?.nome || '—')),
        el('textarea', { class: 'entrada', rows: '5', style: 'flex-basis:100%', oninput: (e) => { texto = e.target.value; } }, texto),
        el('div', { style: 'display:flex;gap:8px;flex-basis:100%;justify-content:flex-end' },
          el('button', { class: 'pilula', type: 'button', onclick: () => { editando.delete(m.id); desenhar(); } }, 'Cancelar'),
          botaoAsync({ class: 'pilula pri' }, 'Salvar', async () => {
            if (!texto.trim()) return toast('A mensagem não pode ficar vazia.');
            try {
              await update('campanha_mensagens', m.id, { mensagem: texto.trim() });
              m.mensagem = texto.trim();
              editando.delete(m.id);
              desenhar();
            } catch { toast('Não consegui salvar. Tenta de novo.'); }
          })));
    }
    return el('div', { class: 'linha quebra', style: 'align-items:flex-start' },
      el('div', { class: 'principal', style: 'flex-basis:100%' },
        el('div', { class: 't' }, m.cliente?.nome || '—', rascunho ? null : el('span', { class: 'dica', style: 'margin-left:8px' }, st(cls, rot))),
        m.mensagem
          ? el('div', { class: 'dica', style: 'white-space:pre-wrap;color:var(--text);margin-top:4px' }, m.mensagem)
          : el('div', { class: 'dica' }, 'gerando com a IA…'),
        m.erro && !rascunho ? el('div', { class: 'dica' }, ERROS[m.erro] || m.erro) : null),
      rascunho && m.mensagem ? el('div', { style: 'display:flex;gap:8px;flex-basis:100%;justify-content:flex-end;flex-wrap:wrap' },
        el('button', { class: 'pilula', type: 'button', onclick: () => { editando.add(m.id); desenhar(); } }, 'Editar'),
        botaoAsync({ class: 'pilula' }, 'Outra versão', async () => {
          try {
            const texto = await variacaoIA(camp.base);
            await update('campanha_mensagens', m.id, { mensagem: texto });
            m.mensagem = texto;
            desenhar();
          } catch { toast('A IA não respondeu. Tenta de novo ou edite à mão.'); }
        }),
        botaoAsync({ class: 'pilula' }, 'Tirar', async () => {
          try {
            await update('campanha_mensagens', m.id, { is_active: false });
            msgs = msgs.filter((x) => x.id !== m.id);
            desenhar();
          } catch { toast('Não consegui tirar. Tenta de novo.'); }
        })) : null);
  };

  function desenhar() {
    const total = msgs.length;
    const prontas = msgs.filter((m) => m.mensagem).length;
    const [cls, rot] = ROTULO_STATUS[camp.status] || ['muted', camp.status];
    const enviadas = contar(msgs, 'enviada');
    const restam = contar(msgs, 'na_fila', 'enviando');
    const problemas = contar(msgs, 'falhou', 'incerta');
    const rascunho = camp.status === 'rascunho';
    const acoes = [];
    if (rascunho) {
      acoes.push(botaoAsync({ class: 'btn btn-ghost' }, 'Excluir', async () => {
        if (!await confirmar('Excluir este rascunho? Nada foi enviado.', { rotulo: 'Excluir' })) return;
        try { await update('campanhas', id, { is_active: false }); mudou(); abrirCampanhas(); } catch { toast('Não consegui excluir.'); }
      }));
      acoes.push(el('button', { class: 'btn btn-primary', type: 'button', disabled: !total || prontas < total, onclick: () => telaAprovar() },
        prontas < total ? `Gerando ${prontas} de ${total}…` : `Revisei, enviar ${total}`));
    } else if (camp.status === 'enviando' || camp.status === 'pausada') {
      acoes.push(botaoAsync({ class: 'btn btn-ghost' }, 'Cancelar envio', () => mudarStatus('cancelar')));
      acoes.push(camp.status === 'enviando'
        ? botaoAsync({ class: 'btn btn-primary' }, 'Pausar', () => mudarStatus('pausar'))
        : botaoAsync({ class: 'btn btn-primary' }, 'Retomar', () => mudarStatus('retomar')));
    }
    abrirFolha({
      titulo: camp.nome,
      cheia: true,
      manterRolagem: true,
      voltar: abrirCampanhas,
      extra: el('span', { class: 'dica' }, st(cls, rot)),
      progresso: rascunho ? (total ? (prontas / total) * 100 : 0) : (total ? ((total - restam) / total) * 100 : 0),
      corpo: [
        rascunho
          ? el('div', { class: 'dica' }, prontas < total
            ? `A IA está escrevendo uma versão para cada cliente (${prontas} de ${total}). Pode ir lendo as prontas.`
            : 'Leia cada mensagem. Edite, peça outra versão ou tire quem não deve receber. Só envia depois que você aprovar.')
          : el('div', { class: 'grupo stats' },
            el('div', {}, el('div', { class: 'k' }, 'Enviadas'), el('div', { class: 'v' }, enviadas)),
            el('div', {}, el('div', { class: 'k' }, 'Na fila'), el('div', { class: 'v' }, restam)),
            el('div', {}, el('div', { class: 'k' }, 'Problemas'), el('div', { class: 'v', style: problemas ? 'color:var(--danger)' : null }, problemas))),
        camp.status === 'enviando' ? el('div', { class: 'dica' }, 'O WhatsApp envia uma por vez, a cada 1 a 3 minutos, das 9h às 20h, até 80 por dia.') : null,
        camp.status === 'pausada' ? el('div', { class: 'dica warn' }, 'Pausada: nada sai até você retomar.') : null,
        !rascunho ? el('button', { class: 'link', type: 'button', onclick: async () => { try { await carregar(); desenhar(); } catch { toast('Não consegui atualizar.'); } } }, 'Atualizar') : null,
        el('section', {}, el('div', { class: 'rotulo' }, 'Mensagens', el('span', { class: 'conta' }, total)),
          el('div', { class: 'grupo' }, total ? msgs.map(cartaoMensagem) : el('div', { class: 'vazio-linha' }, 'Nenhum cliente nesta campanha.'))),
        el('details', { class: 'mais' }, el('summary', {}, 'Mensagem base'),
          el('div', { class: 'dica', style: 'white-space:pre-wrap' }, camp.base)),
      ],
      rodape: acoes,
      dono,
    });
  }

  async function mudarStatus(acao) {
    if (acao === 'cancelar' && !await confirmar('Cancelar o envio? Quem ainda não recebeu não vai receber.', { rotulo: 'Cancelar envio' })) return;
    try {
      const { error } = await db.rpc('mudar_status_campanha', { p_id: id, p_acao: acao });
      if (error) throw new Error(error.message);
      await carregar();
      mudou();
      desenhar();
      toast({ pausar: 'Envio pausado.', retomar: 'Envio retomado.', cancelar: 'Envio cancelado.' }[acao]);
    } catch (e) {
      toast(String(e.message).includes('outra_campanha_enviando') ? 'Já há outra campanha enviando. Pause ou cancele aquela primeiro.' : 'Não consegui mudar. Tenta de novo.');
    }
  }

  function telaAprovar() {
    const total = msgs.length;
    let digitado = '';
    const minutos = Math.round(total * 1.6);
    abrirFolha({
      titulo: 'Confirmar envio',
      voltar: () => desenhar(),
      corpo: [
        el('div', { class: 'grupo stats' },
          el('div', {}, el('div', { class: 'k' }, 'Mensagens'), el('div', { class: 'v' }, total)),
          el('div', {}, el('div', { class: 'k' }, 'Por dia'), el('div', { class: 'v' }, 'até 80')),
          el('div', {}, el('div', { class: 'k' }, 'Duração'), el('div', { class: 'v' }, minutos < 60 ? `~${minutos} min` : `~${Math.round(minutos / 60)} h`))),
        el('div', { class: 'dica' }, 'Sai pelo seu WhatsApp (Evolution), uma por vez, das 9h às 20h. Cadastro sem WhatsApp válido ou com número repetido fica de fora. Dá para pausar ou cancelar a qualquer momento.'),
        el('label', { class: 'campo' }, el('span', {}, `Para confirmar, digite ${total}`),
          el('input', { class: 'entrada dinheiro', inputmode: 'numeric', autocomplete: 'off', oninput: (e) => { digitado = e.target.value.trim(); } })),
      ],
      rodape: [botaoAsync({ class: 'btn btn-primary' }, 'Aprovar e enviar', async () => {
        if (Number(digitado) !== total) return toast(`Digite ${total} para confirmar.`);
        try {
          const { data, error } = await db.rpc('aprovar_campanha', { p_id: id, p_total: total });
          if (error) throw new Error(error.message);
          await carregar();
          mudou();
          desenhar();
          toast(`${data} mensagem(ns) na fila. O envio começa no próximo minuto dentro do horário.`);
        } catch (e) {
          const msg = String(e.message);
          toast(msg.includes('outra_campanha_enviando') ? 'Já há outra campanha enviando. Pause ou cancele aquela primeiro.'
            : msg.includes('contagem_nao_confere') || msg.includes('mensagem_vazia') ? 'Alguma mensagem mudou ou está vazia. Revise e tente de novo.'
              : 'Não consegui aprovar. Tenta de novo.');
        }
      })],
    });
  }

  desenhar();
  if (camp.status === 'rascunho' && msgs.some((m) => !m.mensagem)) gerarPendentes();
}
