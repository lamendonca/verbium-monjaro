-- =====================================================================
-- 026 — ajustes da conciliação (revisão de segurança/integridade da 025).
--
-- 1. Estorno PARCIAL: o MP mantém status 'approved' e preenche
--    transaction_amount_refunded. Sem isso, a parte estornada continuava
--    disponível para baixa e contando como recebida. Nova coluna
--    `reembolsado`; o teto da baixa e o "a conciliar" usam valor − reembolsado.
-- 2. Taxa da baixa acompanha o extrato: quando o sync muda taxa/estorno de
--    um pagamento, as baixas ligadas a ele são recalculadas. Sem
--    net_received_amount o líquido assume o bruto (taxa 0) em vez de zerar
--    a receita.
-- 3. Baixa em pedido que depois foi removido/bonificado vira alerta
--    (antes o dinheiro sumia dos relatórios sem aviso).
-- 4. Resposta do MP (contém dados do pagador) é apagada de
--    net._http_response assim que processada — não fica 6h no banco.
-- Idempotente.
-- =====================================================================

ALTER TABLE monjaro.mp_pagamentos ADD COLUMN IF NOT EXISTS reembolsado NUMERIC(10,2) NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION monjaro.validar_recebimento()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, monjaro
AS $$
DECLARE
  mp        monjaro.mp_pagamentos;
  ja_usado  NUMERIC;
  ped       monjaro.pedidos;
BEGIN
  IF NOT NEW.is_active THEN
    RETURN NEW;
  END IF;

  -- Recalculo disparado pelo sync (mesmo vínculo, mesmo valor): só
  -- atualiza taxa/data a partir do extrato, sem revalidar o teto.
  IF TG_OP = 'UPDATE' AND OLD.is_active AND NEW.mp_pagamento_id IS NOT NULL
     AND NEW.mp_pagamento_id = OLD.mp_pagamento_id AND NEW.pedido_id = OLD.pedido_id
     AND NEW.valor_bruto = OLD.valor_bruto THEN
    SELECT * INTO mp FROM monjaro.mp_pagamentos WHERE mp_id = NEW.mp_pagamento_id;
    NEW.taxa := LEAST(ROUND(mp.taxa * NEW.valor_bruto / NULLIF(mp.valor, 0), 2), NEW.valor_bruto);
    NEW.data := (mp.data AT TIME ZONE 'America/Sao_Paulo')::date;
    RETURN NEW;
  END IF;

  SELECT * INTO ped FROM monjaro.pedidos WHERE id = NEW.pedido_id FOR SHARE;
  IF NOT FOUND OR NOT ped.is_active THEN
    RAISE EXCEPTION 'pedido_inexistente';
  END IF;
  IF ped.pagamento = 'bonificado' THEN
    RAISE EXCEPTION 'pedido_bonificado_sem_baixa';
  END IF;

  IF NEW.mp_pagamento_id IS NOT NULL THEN
    SELECT * INTO mp FROM monjaro.mp_pagamentos WHERE mp_id = NEW.mp_pagamento_id FOR UPDATE;
    IF NOT FOUND OR mp.status <> 'approved' OR mp.ignorado THEN
      RAISE EXCEPTION 'pagamento_mp_indisponivel';
    END IF;
    SELECT COALESCE(SUM(valor_bruto), 0) INTO ja_usado
      FROM monjaro.recebimentos
     WHERE mp_pagamento_id = NEW.mp_pagamento_id AND is_active AND id <> NEW.id;
    IF ja_usado + NEW.valor_bruto > mp.valor - mp.reembolsado THEN
      RAISE EXCEPTION 'pagamento_mp_ja_conciliado';
    END IF;
    NEW.taxa := LEAST(ROUND(mp.taxa * NEW.valor_bruto / NULLIF(mp.valor, 0), 2), NEW.valor_bruto);
    NEW.data := (mp.data AT TIME ZONE 'America/Sao_Paulo')::date;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION monjaro.mp_sincronizar()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, monjaro, net
AS $$
DECLARE
  token     TEXT;
  usuario   TEXT;
  pend      monjaro.mp_sync;
  resp      RECORD;
  corpo     JSONB;
  n_novos   INT;
  alterados BIGINT[];
  total     INT;
  dias      INT;
  req       BIGINT;
  proc      INT := 0;
BEGIN
  SELECT valor INTO token FROM monjaro.config WHERE chave = 'mp_access_token';
  IF token IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'mp_nao_configurado');
  END IF;

  FOR pend IN SELECT * FROM monjaro.mp_sync WHERE processado_em IS NULL ORDER BY criado_em LOOP
    SELECT status_code, content, error_msg INTO resp FROM net._http_response WHERE id = pend.request_id;
    IF NOT FOUND THEN
      IF pend.criado_em < NOW() - INTERVAL '1 hour' THEN
        UPDATE monjaro.mp_sync SET processado_em = NOW(), erro = 'sem_resposta' WHERE request_id = pend.request_id;
      END IF;
      CONTINUE;
    END IF;

    IF resp.status_code IS DISTINCT FROM 200 THEN
      UPDATE monjaro.mp_sync
         SET processado_em = NOW(), status_http = resp.status_code,
             erro = left(coalesce(resp.error_msg, 'http_' || resp.status_code), 200)
       WHERE request_id = pend.request_id;
      DELETE FROM net._http_response WHERE id = pend.request_id;
      CONTINUE;
    END IF;

    corpo := resp.content::jsonb;

    IF pend.tipo = 'me' THEN
      INSERT INTO monjaro.config (chave, valor) VALUES ('mp_user_id', corpo->>'id')
        ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor;
      UPDATE monjaro.mp_sync SET processado_em = NOW(), status_http = 200 WHERE request_id = pend.request_id;
      DELETE FROM net._http_response WHERE id = pend.request_id;
      CONTINUE;
    END IF;

    SELECT valor INTO usuario FROM monjaro.config WHERE chave = 'mp_user_id';
    IF usuario IS NULL THEN
      CONTINUE;
    END IF;

    WITH r AS (
      SELECT p, (p->>'transaction_amount')::numeric AS bruto,
             COALESCE((p->'transaction_details'->>'net_received_amount')::numeric,
                      (p->>'transaction_amount')::numeric) AS liq
        FROM jsonb_array_elements(corpo->'results') p
       WHERE p->>'collector_id' = usuario
    ), up AS (
      INSERT INTO monjaro.mp_pagamentos AS m
        (mp_id, data, valor, liquido, taxa, reembolsado, metodo, tipo, operacao, status, status_detalhe, referencia, descricao)
      SELECT (p->>'id')::bigint,
             COALESCE(p->>'date_approved', p->>'date_created')::timestamptz,
             bruto, liq, GREATEST(bruto - liq, 0),
             COALESCE((p->>'transaction_amount_refunded')::numeric, 0),
             p->>'payment_method_id', p->>'payment_type_id', p->>'operation_type',
             p->>'status', p->>'status_detail',
             left(p->>'external_reference', 100), left(p->>'description', 200)
        FROM r
      ON CONFLICT (mp_id) DO UPDATE
        SET status = EXCLUDED.status, status_detalhe = EXCLUDED.status_detalhe,
            liquido = EXCLUDED.liquido, taxa = EXCLUDED.taxa, reembolsado = EXCLUDED.reembolsado
        WHERE (m.status, m.status_detalhe, m.liquido, m.taxa, m.reembolsado)
              IS DISTINCT FROM (EXCLUDED.status, EXCLUDED.status_detalhe, EXCLUDED.liquido, EXCLUDED.taxa, EXCLUDED.reembolsado)
      RETURNING m.mp_id, (xmax = 0) AS novo
    )
    SELECT COUNT(*) FILTER (WHERE novo), array_agg(mp_id) FILTER (WHERE NOT novo)
      INTO n_novos, alterados FROM up;

    -- taxa/estorno mudou no extrato: a taxa das baixas ligadas acompanha
    IF alterados IS NOT NULL THEN
      UPDATE monjaro.recebimentos SET taxa = taxa
       WHERE mp_pagamento_id = ANY (alterados) AND is_active;
    END IF;

    UPDATE monjaro.mp_sync SET processado_em = NOW(), status_http = 200, novos = n_novos
     WHERE request_id = pend.request_id;
    DELETE FROM net._http_response WHERE id = pend.request_id;
    proc := proc + 1;

    total := COALESCE((corpo->'paging'->>'total')::int, 0);
    IF pend.pagina_offset + 100 < total AND pend.pagina_offset < 900 THEN
      dias := CASE WHEN EXISTS (SELECT 1 FROM monjaro.mp_pagamentos LIMIT 1) THEN 30 ELSE 180 END;
      SELECT net.http_get(
        url := 'https://api.mercadopago.com/v1/payments/search',
        params := jsonb_build_object('sort', 'date_created', 'criteria', 'desc', 'limit', '100',
                    'offset', (pend.pagina_offset + 100)::text, 'range', 'date_created',
                    'begin_date', 'NOW-' || dias || 'DAYS', 'end_date', 'NOW'),
        headers := jsonb_build_object('Authorization', 'Bearer ' || token),
        timeout_milliseconds := 20000) INTO req;
      INSERT INTO monjaro.mp_sync (request_id, tipo, pagina_offset) VALUES (req, 'busca', pend.pagina_offset + 100);
    END IF;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM monjaro.config WHERE chave = 'mp_user_id')
     AND NOT EXISTS (SELECT 1 FROM monjaro.mp_sync WHERE tipo = 'me' AND processado_em IS NULL) THEN
    SELECT net.http_get(
      url := 'https://api.mercadopago.com/users/me',
      headers := jsonb_build_object('Authorization', 'Bearer ' || token),
      timeout_milliseconds := 15000) INTO req;
    INSERT INTO monjaro.mp_sync (request_id, tipo) VALUES (req, 'me');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM monjaro.mp_sync WHERE tipo = 'busca' AND processado_em IS NULL) THEN
    dias := CASE WHEN EXISTS (SELECT 1 FROM monjaro.mp_pagamentos LIMIT 1) THEN 30 ELSE 180 END;
    SELECT net.http_get(
      url := 'https://api.mercadopago.com/v1/payments/search',
      params := jsonb_build_object('sort', 'date_created', 'criteria', 'desc', 'limit', '100',
                  'range', 'date_created', 'begin_date', 'NOW-' || dias || 'DAYS', 'end_date', 'NOW'),
      headers := jsonb_build_object('Authorization', 'Bearer ' || token),
      timeout_milliseconds := 20000) INTO req;
    INSERT INTO monjaro.mp_sync (request_id, tipo) VALUES (req, 'busca');
  END IF;

  RETURN jsonb_build_object('ok', true, 'processadas', proc);
END;
$$;

REVOKE EXECUTE ON FUNCTION monjaro.mp_sincronizar() FROM PUBLIC, anon, authenticated;

-- Coluna nova no fim (CREATE OR REPLACE VIEW só aceita acrescentar no fim).
CREATE OR REPLACE VIEW monjaro.v_mp_extrato WITH (security_invoker = true) AS
SELECT m.mp_id, m.data, (m.data AT TIME ZONE 'America/Sao_Paulo')::date AS data_local,
       m.valor, m.liquido, m.taxa, m.metodo, m.tipo, m.status, m.referencia, m.descricao, m.ignorado,
       COALESCE(u.usado, 0) AS conciliado,
       CASE WHEN m.status = 'approved' AND NOT m.ignorado
            THEN GREATEST(m.valor - m.reembolsado - COALESCE(u.usado, 0), 0) ELSE 0 END AS a_conciliar,
       m.reembolsado
FROM monjaro.mp_pagamentos m
LEFT JOIN (
  SELECT mp_pagamento_id, SUM(valor_bruto) AS usado
    FROM monjaro.recebimentos WHERE is_active AND mp_pagamento_id IS NOT NULL
   GROUP BY mp_pagamento_id
) u ON u.mp_pagamento_id = m.mp_id;

CREATE OR REPLACE VIEW monjaro.v_conciliacao_alertas WITH (security_invoker = true) AS
SELECT 'recebido_a_mais'::text AS tipo, f.pedido_id::text AS ref, f.recebido_bruto - f.valor AS valor
  FROM monjaro.v_pedido_financeiro f
 WHERE f.recebido_bruto > f.valor AND f.pagamento <> 'bonificado'
UNION ALL
SELECT 'pago_com_saldo', f.pedido_id::text, f.valor - f.recebido_bruto
  FROM monjaro.v_pedido_financeiro f
 WHERE f.pagamento = 'pago' AND f.recebimentos > 0 AND f.recebido_bruto < f.valor
UNION ALL
-- estorno total (status deixa de ser approved) ou parcial (baixas acima do que sobrou)
SELECT 'mp_estornado', m.mp_id::text, u.usado
  FROM monjaro.mp_pagamentos m
  JOIN (SELECT mp_pagamento_id, SUM(valor_bruto) AS usado FROM monjaro.recebimentos
         WHERE is_active AND mp_pagamento_id IS NOT NULL GROUP BY mp_pagamento_id) u
    ON u.mp_pagamento_id = m.mp_id
 WHERE m.status <> 'approved' OR u.usado > m.valor - m.reembolsado
UNION ALL
SELECT 'lote_pago_a_mais', l.compra_id::text, l.pago_registrado - l.custo_total
  FROM monjaro.v_lote_a_pagar l
 WHERE l.pago_registrado > l.custo_total
UNION ALL
-- baixa presa em pedido removido ou bonificado depois dela
SELECT 'baixa_em_pedido_invalido', r.pedido_id::text, SUM(r.valor_bruto)
  FROM monjaro.recebimentos r
  JOIN monjaro.pedidos p ON p.id = r.pedido_id
 WHERE r.is_active AND (NOT p.is_active OR p.pagamento = 'bonificado')
 GROUP BY r.pedido_id;

GRANT SELECT ON monjaro.v_mp_extrato, monjaro.v_conciliacao_alertas TO anon;
