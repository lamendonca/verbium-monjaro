-- =====================================================================
-- 025 — conciliação financeira (business-rules.md §7).
--
-- recebimentos      baixa de pedido (parcial permitida), manual ou casada
--                   com um pagamento do Mercado Pago.
-- pagamentos_lote   contas a pagar ao fornecedor, por lote.
-- mp_pagamentos     espelho do extrato do Mercado Pago (só o que a conta
--                   RECEBEU). Gravado só pelo sincronizador (pg_cron);
--                   o anon lê e só pode marcar `ignorado`.
-- mp_sync           fila das requisições pg_net ao Mercado Pago.
--
-- O Pix recebido chega sem referência e sem nome do pagador, então o
-- casamento com o pedido é confirmado pelo operador (fila "A conciliar").
-- Receita passa a ser LÍQUIDA de taxa (v_pedido_financeiro), e o lucro
-- por lote/mensal/cliente sai todo da mesma view.
-- Idempotente.
-- =====================================================================

-- ---------- recebimentos ----------
CREATE TABLE IF NOT EXISTS monjaro.mp_pagamentos (
  mp_id          BIGINT PRIMARY KEY,
  data           TIMESTAMPTZ NOT NULL,
  valor          NUMERIC(10,2) NOT NULL,
  liquido        NUMERIC(10,2) NOT NULL,
  taxa           NUMERIC(10,2) NOT NULL DEFAULT 0,
  metodo         TEXT,
  tipo           TEXT,
  operacao       TEXT,
  status         TEXT NOT NULL,
  status_detalhe TEXT,
  referencia     TEXT,
  descricao      TEXT,
  ignorado       BOOLEAN NOT NULL DEFAULT false,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_mp_pagamentos_data ON monjaro.mp_pagamentos(data DESC);

CREATE TABLE IF NOT EXISTS monjaro.recebimentos (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pedido_id       UUID NOT NULL REFERENCES monjaro.pedidos(id),
  mp_pagamento_id BIGINT REFERENCES monjaro.mp_pagamentos(mp_id),
  data            DATE NOT NULL DEFAULT CURRENT_DATE,
  valor_bruto     NUMERIC(10,2) NOT NULL,
  taxa            NUMERIC(10,2) NOT NULL DEFAULT 0,
  valor_liquido   NUMERIC(10,2) GENERATED ALWAYS AS (valor_bruto - taxa) STORED,
  forma           TEXT NOT NULL DEFAULT 'pix',
  observacao      TEXT,
  is_active       BOOLEAN NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT recebimentos_valor_positivo CHECK (valor_bruto > 0),
  CONSTRAINT recebimentos_taxa_valida CHECK (taxa >= 0 AND taxa <= valor_bruto),
  CONSTRAINT recebimentos_forma_check CHECK (forma IN ('pix', 'cartao', 'dinheiro', 'transferencia', 'outro'))
);
CREATE INDEX IF NOT EXISTS ix_recebimentos_pedido ON monjaro.recebimentos(pedido_id) WHERE is_active;
CREATE INDEX IF NOT EXISTS ix_recebimentos_mp     ON monjaro.recebimentos(mp_pagamento_id) WHERE is_active;
CREATE INDEX IF NOT EXISTS ix_recebimentos_data   ON monjaro.recebimentos(data DESC);

CREATE TABLE IF NOT EXISTS monjaro.pagamentos_lote (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  compra_id   UUID NOT NULL REFERENCES monjaro.compras(id),
  data        DATE NOT NULL DEFAULT CURRENT_DATE,
  valor       NUMERIC(10,2) NOT NULL,
  forma       TEXT NOT NULL DEFAULT 'pix',
  observacao  TEXT,
  is_active   BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT pagamentos_lote_valor_positivo CHECK (valor > 0),
  CONSTRAINT pagamentos_lote_forma_check CHECK (forma IN ('pix', 'cartao', 'dinheiro', 'transferencia', 'outro'))
);
CREATE INDEX IF NOT EXISTS ix_pagamentos_lote_compra ON monjaro.pagamentos_lote(compra_id) WHERE is_active;

CREATE TABLE IF NOT EXISTS monjaro.mp_sync (
  request_id    BIGINT PRIMARY KEY,
  tipo          TEXT NOT NULL CHECK (tipo IN ('me', 'busca')),
  pagina_offset INT NOT NULL DEFAULT 0,
  criado_em     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processado_em TIMESTAMPTZ,
  status_http   INT,
  novos         INT,
  erro          TEXT
);
CREATE INDEX IF NOT EXISTS ix_mp_sync_pendentes ON monjaro.mp_sync(criado_em) WHERE processado_em IS NULL;

DROP TRIGGER IF EXISTS trg_recebimentos_updated ON monjaro.recebimentos;
CREATE TRIGGER trg_recebimentos_updated BEFORE UPDATE ON monjaro.recebimentos
  FOR EACH ROW EXECUTE FUNCTION monjaro.set_updated_at();
DROP TRIGGER IF EXISTS trg_pagamentos_lote_updated ON monjaro.pagamentos_lote;
CREATE TRIGGER trg_pagamentos_lote_updated BEFORE UPDATE ON monjaro.pagamentos_lote
  FOR EACH ROW EXECUTE FUNCTION monjaro.set_updated_at();
DROP TRIGGER IF EXISTS trg_mp_pagamentos_updated ON monjaro.mp_pagamentos;
CREATE TRIGGER trg_mp_pagamentos_updated BEFORE UPDATE ON monjaro.mp_pagamentos
  FOR EACH ROW EXECUTE FUNCTION monjaro.set_updated_at();

-- ---------- validação da baixa ----------
-- Recebimento casado com o MP: a taxa é rateada pelo valor e a soma das
-- baixas não pode passar do que entrou no extrato. Pedido bonificado ou
-- inativo não recebe baixa.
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

  SELECT * INTO ped FROM monjaro.pedidos WHERE id = NEW.pedido_id;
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
    IF ja_usado + NEW.valor_bruto > mp.valor THEN
      RAISE EXCEPTION 'pagamento_mp_ja_conciliado';
    END IF;
    NEW.taxa := ROUND(mp.taxa * NEW.valor_bruto / NULLIF(mp.valor, 0), 2);
    NEW.data := (mp.data AT TIME ZONE 'America/Sao_Paulo')::date;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_recebimentos_validar ON monjaro.recebimentos;
CREATE TRIGGER trg_recebimentos_validar BEFORE INSERT OR UPDATE ON monjaro.recebimentos
  FOR EACH ROW EXECUTE FUNCTION monjaro.validar_recebimento();

-- ---------- baixa automática do status ----------
-- Só PROMOVE (pendente → parcial → pago). Nunca rebaixa um pedido já
-- marcado pago: isso tiraria o cliente da coluna do funil por causa de uma
-- conciliação incompleta. A divergência aparece em v_conciliacao_alertas.
CREATE OR REPLACE FUNCTION monjaro.baixar_pedido()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, monjaro
AS $$
DECLARE
  recebido NUMERIC;
BEGIN
  SELECT COALESCE(SUM(valor_bruto), 0) INTO recebido
    FROM monjaro.recebimentos WHERE pedido_id = NEW.pedido_id AND is_active;
  UPDATE monjaro.pedidos
     SET pagamento = CASE WHEN recebido >= valor THEN 'pago' ELSE 'parcial' END
   WHERE id = NEW.pedido_id
     AND pagamento IN ('pendente', 'parcial')
     AND recebido > 0
     AND pagamento IS DISTINCT FROM CASE WHEN recebido >= valor THEN 'pago' ELSE 'parcial' END;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_recebimentos_baixa ON monjaro.recebimentos;
CREATE TRIGGER trg_recebimentos_baixa AFTER INSERT OR UPDATE ON monjaro.recebimentos
  FOR EACH ROW EXECUTE FUNCTION monjaro.baixar_pedido();

-- Mesmo critério para o lote: pagamento ao fornecedor promove o status.
CREATE OR REPLACE FUNCTION monjaro.baixar_lote()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, monjaro
AS $$
DECLARE
  pago NUMERIC;
BEGIN
  SELECT COALESCE(SUM(valor), 0) INTO pago
    FROM monjaro.pagamentos_lote WHERE compra_id = NEW.compra_id AND is_active;
  UPDATE monjaro.compras
     SET pagamento = CASE WHEN pago >= custo_total THEN 'pago' ELSE 'parcial' END
   WHERE id = NEW.compra_id
     AND pagamento IN ('pendente', 'parcial')
     AND pago > 0
     AND pagamento IS DISTINCT FROM CASE WHEN pago >= custo_total THEN 'pago' ELSE 'parcial' END;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_pagamentos_lote_baixa ON monjaro.pagamentos_lote;
CREATE TRIGGER trg_pagamentos_lote_baixa AFTER INSERT OR UPDATE ON monjaro.pagamentos_lote
  FOR EACH ROW EXECUTE FUNCTION monjaro.baixar_lote();

-- ---------- sincronizador do Mercado Pago ----------
-- Duas etapas por causa do pg_net (assíncrono): cada execução processa as
-- respostas que já chegaram e dispara a próxima busca. Só entra no espelho
-- o pagamento cujo collector_id é a própria conta (a busca também devolve
-- compras feitas pelo titular). Nenhum dado do pagador é gravado.
CREATE OR REPLACE FUNCTION monjaro.mp_sincronizar()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, monjaro, net
AS $$
DECLARE
  token    TEXT;
  usuario  TEXT;
  pend     monjaro.mp_sync;
  resp     RECORD;
  corpo    JSONB;
  n_novos  INT;
  total    INT;
  dias     INT;
  req      BIGINT;
  proc     INT := 0;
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
      CONTINUE;
    END IF;

    corpo := resp.content::jsonb;

    IF pend.tipo = 'me' THEN
      INSERT INTO monjaro.config (chave, valor) VALUES ('mp_user_id', corpo->>'id')
        ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor;
      UPDATE monjaro.mp_sync SET processado_em = NOW(), status_http = 200 WHERE request_id = pend.request_id;
      CONTINUE;
    END IF;

    SELECT valor INTO usuario FROM monjaro.config WHERE chave = 'mp_user_id';
    IF usuario IS NULL THEN
      CONTINUE; -- espera o /users/me chegar antes de filtrar
    END IF;

    WITH r AS (
      SELECT p FROM jsonb_array_elements(corpo->'results') p
       WHERE p->>'collector_id' = usuario
    ), up AS (
      INSERT INTO monjaro.mp_pagamentos AS m
        (mp_id, data, valor, liquido, taxa, metodo, tipo, operacao, status, status_detalhe, referencia, descricao)
      SELECT (p->>'id')::bigint,
             COALESCE(p->>'date_approved', p->>'date_created')::timestamptz,
             (p->>'transaction_amount')::numeric,
             COALESCE((p->'transaction_details'->>'net_received_amount')::numeric, 0),
             GREATEST((p->>'transaction_amount')::numeric
                      - COALESCE((p->'transaction_details'->>'net_received_amount')::numeric, 0), 0),
             p->>'payment_method_id', p->>'payment_type_id', p->>'operation_type',
             p->>'status', p->>'status_detail',
             left(p->>'external_reference', 100), left(p->>'description', 200)
        FROM r
      ON CONFLICT (mp_id) DO UPDATE
        SET status = EXCLUDED.status, status_detalhe = EXCLUDED.status_detalhe,
            liquido = EXCLUDED.liquido, taxa = EXCLUDED.taxa
        WHERE (m.status, m.status_detalhe, m.liquido, m.taxa)
              IS DISTINCT FROM (EXCLUDED.status, EXCLUDED.status_detalhe, EXCLUDED.liquido, EXCLUDED.taxa)
      RETURNING (xmax = 0) AS novo
    )
    SELECT COUNT(*) FILTER (WHERE novo) INTO n_novos FROM up;

    UPDATE monjaro.mp_sync SET processado_em = NOW(), status_http = 200, novos = n_novos
     WHERE request_id = pend.request_id;
    proc := proc + 1;

    -- paginação: a busca devolve no máximo 100 por página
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
    -- primeira carga cobre 180 dias; depois 30 bastam para pegar estornos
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

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'monjaro_mp_sync') THEN
    PERFORM cron.unschedule('monjaro_mp_sync');
  END IF;
  PERFORM cron.schedule('monjaro_mp_sync', '*/15 * * * *', 'SELECT monjaro.mp_sincronizar()');
END;
$$;

-- ---------- views (security_invoker: valem as permissões de quem lê) ----------
-- Uma linha por pedido ativo com tudo que a conciliação precisa.
-- receita: pedido pago conta pelo valor menos a taxa conhecida (líquido);
--          parcial/pendente ainda não é receita (regra da 013).
-- saldo:   quanto falta receber de pendente/parcial.
-- sem_comprovante: pedido marcado pago cujo dinheiro ainda não foi casado
--          com nenhum recebimento.
CREATE OR REPLACE VIEW monjaro.v_pedido_financeiro WITH (security_invoker = true) AS
SELECT p.id AS pedido_id, p.cliente_id, p.compra_id, p.data, p.qtd, p.valor, p.pagamento, p.entrega,
       COALESCE(r.bruto, 0)   AS recebido_bruto,
       COALESCE(r.taxa, 0)    AS taxa,
       COALESCE(r.liquido, 0) AS recebido_liquido,
       COALESCE(r.n, 0)       AS recebimentos,
       CASE WHEN p.pagamento IN ('pendente', 'parcial')
            THEN GREATEST(p.valor - COALESCE(r.bruto, 0), 0) ELSE 0 END AS saldo,
       CASE WHEN p.pagamento = 'pago'
            THEN GREATEST(p.valor - COALESCE(r.bruto, 0), 0) ELSE 0 END AS sem_comprovante,
       CASE WHEN p.pagamento = 'pago' THEN p.valor - COALESCE(r.taxa, 0) ELSE 0 END AS receita,
       CASE WHEN p.pagamento = 'pago' AND p.compra_id IS NOT NULL
            THEN p.qtd * cp.custo_unit ELSE 0 END AS custo,
       (p.compra_id IS NULL OR cp.id IS NULL) AS custo_nao_rastreado
FROM monjaro.pedidos p
LEFT JOIN (
  SELECT pedido_id, SUM(valor_bruto) AS bruto, SUM(taxa) AS taxa,
         SUM(valor_liquido) AS liquido, COUNT(*) AS n
    FROM monjaro.recebimentos WHERE is_active GROUP BY pedido_id
) r ON r.pedido_id = p.id
LEFT JOIN monjaro.compras cp ON cp.id = p.compra_id
WHERE p.is_active;

-- Mesmas colunas da 013/016; só a receita passa a ser líquida de taxa.
CREATE OR REPLACE VIEW monjaro.v_lucro_por_lote WITH (security_invoker = true) AS
SELECT c.id AS compra_id, c.referencia, c.qtd, c.qtd_disp,
       c.custo_total,
       COALESCE(SUM(f.receita), 0) AS receita,
       COALESCE(SUM(f.receita), 0) - c.custo_total AS lucro
FROM monjaro.compras c
LEFT JOIN monjaro.v_pedido_financeiro f ON f.compra_id = c.id
WHERE c.is_active AND c.custo_total > 0
GROUP BY c.id;

CREATE OR REPLACE VIEW monjaro.v_financeiro_mensal WITH (security_invoker = true) AS
SELECT date_trunc('month', f.data)::date AS mes,
       COALESCE(SUM(f.receita), 0) AS receita,
       COALESCE(SUM(f.custo), 0)   AS custo,
       COUNT(*) FILTER (WHERE f.pagamento = 'pago') AS pedidos_pagos
FROM monjaro.v_pedido_financeiro f
GROUP BY 1
ORDER BY 1;

-- Extrato do MP com quanto de cada pagamento já foi usado em baixas.
CREATE OR REPLACE VIEW monjaro.v_mp_extrato WITH (security_invoker = true) AS
SELECT m.mp_id, m.data, (m.data AT TIME ZONE 'America/Sao_Paulo')::date AS data_local,
       m.valor, m.liquido, m.taxa, m.metodo, m.tipo, m.status, m.referencia, m.descricao, m.ignorado,
       COALESCE(u.usado, 0) AS conciliado,
       CASE WHEN m.status = 'approved' AND NOT m.ignorado
            THEN GREATEST(m.valor - COALESCE(u.usado, 0), 0) ELSE 0 END AS a_conciliar
FROM monjaro.mp_pagamentos m
LEFT JOIN (
  SELECT mp_pagamento_id, SUM(valor_bruto) AS usado
    FROM monjaro.recebimentos WHERE is_active AND mp_pagamento_id IS NOT NULL
   GROUP BY mp_pagamento_id
) u ON u.mp_pagamento_id = m.mp_id;

CREATE OR REPLACE VIEW monjaro.v_lote_a_pagar WITH (security_invoker = true) AS
SELECT c.id AS compra_id, c.referencia, c.data, c.custo_total, c.pagamento,
       COALESCE(pl.pago, 0) AS pago_registrado,
       CASE WHEN c.pagamento IN ('pendente', 'parcial')
            THEN GREATEST(c.custo_total - COALESCE(pl.pago, 0), 0) ELSE 0 END AS a_pagar
FROM monjaro.compras c
LEFT JOIN (
  SELECT compra_id, SUM(valor) AS pago FROM monjaro.pagamentos_lote WHERE is_active GROUP BY compra_id
) pl ON pl.compra_id = c.id
WHERE c.is_active AND c.custo_total > 0;

-- "Números não batem": cada linha é uma divergência a resolver.
CREATE OR REPLACE VIEW monjaro.v_conciliacao_alertas WITH (security_invoker = true) AS
SELECT 'recebido_a_mais'::text AS tipo, f.pedido_id::text AS ref, f.recebido_bruto - f.valor AS valor
  FROM monjaro.v_pedido_financeiro f
 WHERE f.recebido_bruto > f.valor AND f.pagamento <> 'bonificado'
UNION ALL
SELECT 'pago_com_saldo', f.pedido_id::text, f.valor - f.recebido_bruto
  FROM monjaro.v_pedido_financeiro f
 WHERE f.pagamento = 'pago' AND f.recebimentos > 0 AND f.recebido_bruto < f.valor
UNION ALL
SELECT 'mp_estornado', m.mp_id::text, u.usado
  FROM monjaro.mp_pagamentos m
  JOIN (SELECT mp_pagamento_id, SUM(valor_bruto) AS usado FROM monjaro.recebimentos
         WHERE is_active AND mp_pagamento_id IS NOT NULL GROUP BY mp_pagamento_id) u
    ON u.mp_pagamento_id = m.mp_id
 WHERE m.status <> 'approved'
UNION ALL
SELECT 'lote_pago_a_mais', l.compra_id::text, l.pago_registrado - l.custo_total
  FROM monjaro.v_lote_a_pagar l
 WHERE l.pago_registrado > l.custo_total;

CREATE OR REPLACE VIEW monjaro.v_mp_status WITH (security_invoker = true) AS
SELECT MAX(processado_em) FILTER (WHERE status_http = 200 AND tipo = 'busca') AS ultima_sincronizacao,
       (SELECT erro FROM monjaro.mp_sync WHERE erro IS NOT NULL ORDER BY criado_em DESC LIMIT 1) AS ultimo_erro,
       (SELECT criado_em FROM monjaro.mp_sync WHERE erro IS NOT NULL ORDER BY criado_em DESC LIMIT 1) AS ultimo_erro_em
FROM monjaro.mp_sync;

-- ---------- permissões ----------
-- Tabelas operacionais: mesmo anon-gate das demais (002/003), sem DELETE.
ALTER TABLE monjaro.recebimentos    ENABLE ROW LEVEL SECURITY;
ALTER TABLE monjaro.pagamentos_lote ENABLE ROW LEVEL SECURITY;
ALTER TABLE monjaro.mp_pagamentos   ENABLE ROW LEVEL SECURITY;
ALTER TABLE monjaro.mp_sync         ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON monjaro.recebimentos, monjaro.pagamentos_lote, monjaro.mp_pagamentos, monjaro.mp_sync
  FROM anon, authenticated;

GRANT SELECT, INSERT, UPDATE ON monjaro.recebimentos, monjaro.pagamentos_lote TO anon;

-- Espelho do extrato: o anon nunca escreve valor/status — só marca ignorado.
GRANT SELECT ON monjaro.mp_pagamentos TO anon;
GRANT UPDATE (ignorado) ON monjaro.mp_pagamentos TO anon;
GRANT SELECT ON monjaro.mp_sync TO anon;

DROP POLICY IF EXISTS anon_all ON monjaro.recebimentos;
CREATE POLICY anon_all ON monjaro.recebimentos FOR ALL TO anon USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS anon_all ON monjaro.pagamentos_lote;
CREATE POLICY anon_all ON monjaro.pagamentos_lote FOR ALL TO anon USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS anon_select ON monjaro.mp_pagamentos;
CREATE POLICY anon_select ON monjaro.mp_pagamentos FOR SELECT TO anon USING (true);
DROP POLICY IF EXISTS anon_ignorar ON monjaro.mp_pagamentos;
CREATE POLICY anon_ignorar ON monjaro.mp_pagamentos FOR UPDATE TO anon USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS anon_select ON monjaro.mp_sync;
CREATE POLICY anon_select ON monjaro.mp_sync FOR SELECT TO anon USING (true);

GRANT SELECT ON monjaro.v_pedido_financeiro, monjaro.v_lucro_por_lote, monjaro.v_financeiro_mensal,
                monjaro.v_mp_extrato, monjaro.v_lote_a_pagar, monjaro.v_conciliacao_alertas,
                monjaro.v_mp_status
  TO anon;
