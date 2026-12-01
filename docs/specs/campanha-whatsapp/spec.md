# Spec — Campanha de WhatsApp (disparo para a base)

## Objetivo
Enviar uma mensagem de campanha (ex.: "lote de Natal, pronta entrega, preço especial") para todos os clientes ativos, sem parecer disparo em massa e sem enviar nada que o operador não tenha lido.

## Decisões
- **Público:** todos os clientes ativos (`is_active = true`), inclusive os marcados como perdidos (a campanha também serve para reativar).
- **Texto:** uma mensagem base escrita pelo operador. A IA (Vision) gera uma variação por cliente, **sem nome e sem preço**, em pt-BR, mantendo o *negrito* do WhatsApp e as quebras de linha.
- **Fora do funil:** a campanha **não** grava em `followups`. Gravar ali inflaria o contador ×N de retomadas do funil em todos os clientes. O log fica local, em `campanhas/<nome>/envios.jsonl`.
- **Ferramenta:** um script Python standalone (`scripts/campanha.py`), só com a stdlib, rodado pelo operador fora do app.

## Fluxo
1. `gerar`:
   - lê os clientes ativos;
   - valida os números na Evolution (`/chat/whatsappNumbers`), que resolve o JID real e o caso do 9º dígito;
   - gera as variações (RPC `iniciar_reescrita_campanha` + `checar_resposta_ia`);
   - grava `preview.json` (editável) e `preview.md` (para leitura).
2. `enviar` sem `--confirmar` faz o **dry-run**: mostra o texto exato e o destino real de cada mensagem, e devolve um **código de aprovação**, que é o sha256 do `preview.json`.
3. `enviar --confirmar <código>`:
   - só envia se o arquivo não mudou desde o dry-run;
   - confere se a instância está `open`;
   - envia com intervalo aleatório de 20 a 60 s.
   - A execução é retomável: quem já recebeu é pulado, e um envio "incerto" nunca é reenviado automaticamente.

## Regras de destinatário
- Só aceita celular BR: `55` + DDD + 8 ou 9 dígitos.
- Só envia para um JID canônico devolvido pela Evolution.
- Dois cadastros que resolvem para o mesmo WhatsApp recebem uma mensagem só.
- Cliente criado ou alterado nos últimos 7 dias aparece com alerta para conferir o número, porque a tabela `clientes` pode ser gravada pela chave anon.

## Banco
- `sql/023_service_role_config.sql`: a `service_role` passa a **ler** o `monjaro.config`, para o script usar as credenciais da Evolution sem duplicá-las localmente.
- `sql/024_reescrita_campanha.sql`: nova função `iniciar_reescrita_campanha(p_base)`, com prompt específico de campanha. É executável **só** pela `service_role`.

## Uso
```
python scripts/campanha.py gerar  --campanha natal-2026 --base-arquivo campanhas/natal-2026/base.txt
python scripts/campanha.py enviar --campanha natal-2026                 # dry-run
python scripts/campanha.py enviar --campanha natal-2026 --confirmar <código>
```
Requisitos: `.env` (`SUPABASE_URL`, `SUPABASE_ANON_KEY`) e `.secrets/supabase.env` (`service_role`). A pasta `campanhas/` contém telefones e é ignorada pelo git.
