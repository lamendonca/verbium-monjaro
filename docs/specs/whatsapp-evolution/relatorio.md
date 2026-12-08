# Relatório de execução: botão do WhatsApp pela Evolution

Branch `feat/whatsapp-evolution`. Spec em `spec.md`.

## Entregue

- `sql/029_whatsapp_agora.sql`, aplicada no Supabase (projeto `mendonca`): `followups.avulso`, `enviar_whatsapp_agora`, `status_whatsapp`, grants de `followups` por coluna, trigger `proteger_followup_avulso` e DELETE/TRUNCATE revogados.
- `app/js/followups.js`: folha de envio (texto editável, IA, "Abrir conversa", espera pela confirmação da Evolution).
- `app/js/clientes.js`: botão abre a folha em todo lugar (na ficha, com voltar); cliente sai do "Chamar" por 3 dias após o envio.
- `app/js/dados.js`: `carregarEnviadas()` dentro de `carregarBase()`.
- Docs: `CLAUDE.md`, `business-rules.md` §5/§6, `data-model.md`, `ui.md`.

## Validação

- Banco, como `anon` dentro de transação revertida:
  - erros: mensagem vazia, mensagem longa, cliente genérico, cliente inexistente, envio desconhecido;
  - anon não marca nem altera `avulso`; não altera nem desativa linha avulsa (`envio_avulso_imutavel`); DELETE físico negado;
  - agendar e cancelar follow-up continuam funcionando.
- Navegador (viewport 390×844, touch), dados reais, sem tocar em Enviar: folha abre do Hoje e da ficha (voltar retorna à ficha); regra dos 3 dias conferida com base simulada; `carregarEnviadas` ok contra o banco; console sem erros.
- **Não testado**: envio real pela Evolution (para não disparar mensagem a cliente) e Safari do iPhone. Testar após o deploy com um cliente-teste com o próprio número.

## Revisão de segurança (full audit quick, escopado ao diff)

Corrigido antes do push:

- Linhas avulsas podiam ser reescritas pelo anon, zerando o teto diário e o limite por minuto → grant por coluna + trigger de imutabilidade.
- `followups` aceitava DELETE físico do anon (também violava o soft delete) → `REVOKE DELETE, TRUNCATE`.
- Chamadas simultâneas passavam do teto de 60 → trava consultiva antes da contagem.

Risco aceito (ADR-011): com a chave anon pública é possível enviar até 60 mensagens/dia na hora; o mesmo canal já existia sem teto pelo follow-up agendado das 9h.
