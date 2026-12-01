# Spec: mensagem em massa pela tela

## Pedido
Uma tela para mensagens em massa pelo WhatsApp (ex.: a campanha de Natal), sem depender do script no computador.

## Decisões (operador)
- **Envio:** pelo banco, aprovado na tela. O operador aceitou que a chave pública do app passe a montar e aprovar campanha (mesmo nível do follow-up, em volume), com os controles abaixo.
- **Público:** todos os ativos, por situação, por origem e um a um.
- **Texto:** variação por IA para cada cliente (prompt da `024`).
- **Natal 2026:** saiu pelo script; a tela vale para as próximas.
- **Merge sem o teste de envio:** pedido do operador. Ele testa com ele mesmo depois do Natal.

## Solução
- **Banco** (`sql/028_campanhas.sql`):
  - tabelas `campanhas` e `campanha_mensagens`;
  - o anon só grava rascunho (colunas e trigger);
  - `aprovar_campanha` (contagem digitada, número do cadastro, validação e deduplicação);
  - `mudar_status_campanha` (pausar, retomar, cancelar);
  - `enviar_campanhas` (pg_cron a cada minuto: uma por vez, 9h–20h, até 80/dia, intervalo irregular, "sem confirmação" sem reenvio).
- **Tela** (`app/js/campanhas.js`):
  - lista, montagem com filtros e marcação;
  - geração pela IA (3 em paralelo, texto base se a IA falhar);
  - revisão (editar, outra versão, tirar), confirmação digitando a quantidade e acompanhamento.
  - Entradas: Clientes (megafone), Ajustes e Hoje.

## Validação
- **Leitura com dados reais** no emulador de iPhone:
  - lista vazia;
  - nova campanha marca os 44 clientes com WhatsApp válido;
  - filtros (Chamar: 8; Chamar + Maysa: 8);
  - sem rolagem lateral, sem erro no Hoje.
- **Banco:** 028 aplicada; job `monjaro_campanhas` agendado; anon sem EXECUTE em `enviar_campanhas`.
- **Não executado:** criar rascunho, IA, aprovação e envio. Sem permissão de escrita em produção. **Primeira campanha: só para 1 ou 2 números próprios.**
- **Revisão de segurança** (perfil quick, relatório fora do repo, run-4): sem achado além do risco aceito pelo operador.
