# Relatório de execução — Campanha de WhatsApp

Data: 2026-11-30 · Branch: `feat/campanha-whatsapp`

## Entregue
- `scripts/campanha.py`: geração das variações, prévia, dry-run com código de aprovação e envio retomável.
- `sql/023_service_role_config.sql` e `sql/024_reescrita_campanha.sql`, as duas já aplicadas no Supabase (`mendonca`).
- `.gitignore`: passa a ignorar `.secrets/` e `campanhas/`. Antes disso, `.secrets/` aparecia como untracked e **não estava ignorada**.

## Validação
- Geração real para os 43 clientes ativos:
  - 42 envios previstos;
  - 1 cadastro com o mesmo número de outro (deduplicado);
  - 0 números inválidos;
  - 0 variações caíram para o texto base.
- **1ª versão do prompt (genérico, do follow-up):** saiu palavra em inglês ("merchandise") e o texto perdeu o negrito e as quebras de linha. A troca pelo prompt dedicado de campanha (`024`) resolveu os três problemas.
- Dry-run conferido. **Nenhuma mensagem foi enviada**: o envio real é do operador, depois de aprovar a prévia.
- Helpers testados isoladamente:
  - filtro de exibição (`seguro`);
  - bloqueio de URL;
  - padrão de número BR;
  - janela de cadastro recente.

## Revisão de segurança (perfil quick, escopo no diff)
Não houve vulnerabilidade confirmada. Fortalecimentos aplicados a partir da revisão:
- O destinatário passou a ser tratado como dado de baixa confiança: só celular BR, só JID canônico, destino real visível no dry-run e alerta para cadastros recentes.
- Campos do banco passam por filtro de caracteres de controle e de Markdown antes de aparecer no terminal e no `preview.md`.
- A saída da IA rejeita URL e caracteres de controle.
- Cada envio grava `pendente` antes do POST. Um timeout vira `incerto` e não é reenviado automaticamente.
- A deduplicação passou a usar o destino resolvido (JID).
- `search_path` da função `024` fixado em `pg_catalog, monjaro, net`.

Limitações da revisão:
- O perfil quick deixa 3 unidades de cobertura como "deferred".
- Os validadores da skill não rodam neste Windows.
- A saída completa da auditoria está fora do repositório.

## Pendências
- Executar o envio real (operador): `python scripts/campanha.py enviar --campanha natal-2026` e depois `--confirmar <código>`.
