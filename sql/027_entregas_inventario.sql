-- =====================================================================
-- 027 — quem entregou, lote a caminho, cliente "Não identificado" e
-- inventário (contagem física + ajuste de estoque).
--
-- Contexto: duas pessoas entregam (Lucas e Maysa) e parte das entregas
-- da Maysa não era registrada; o estoque do app divergiu do físico.
--   * pedidos.entregue_por — quem entregou (lucas | maysa), opcional.
--   * compras.a_caminho — lote comprado que ainda não chegou: não conta
--     como estoque livre nem é sugerido na venda.
--   * clientes.generico — cliente "Não identificado" para venda cujo
--     comprador ninguém lembra; o pagamento é casado depois na conferência
--     do Mercado Pago. Fica fora de alertas, listas e WhatsApp.
--   * inventarios — cada contagem física (sistema × contado).
--   * ajustes_estoque — perda/sobra lançada a partir de uma contagem; o
--     trigger move compras.qtd_disp no mesmo statement (sem passo no client).
-- Idempotente.
-- =====================================================================

-- ---- Quem entregou ----
ALTER TABLE monjaro.pedidos ADD COLUMN IF NOT EXISTS entregue_por TEXT;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pedidos_entregue_por_valido') THEN
    ALTER TABLE monjaro.pedidos
      ADD CONSTRAINT pedidos_entregue_por_valido CHECK (entregue_por IN ('lucas', 'maysa'));
  END IF;
END $$;

-- ---- Lote a caminho ----
ALTER TABLE monjaro.compras ADD COLUMN IF NOT EXISTS a_caminho BOOLEAN NOT NULL DEFAULT false;

-- ---- Cliente "Não identificado" ----
ALTER TABLE monjaro.clientes ADD COLUMN IF NOT EXISTS generico BOOLEAN NOT NULL DEFAULT false;
INSERT INTO monjaro.clientes (nome, contato, generico, anotacao)
SELECT 'Não identificado', '', true,
       'Venda cujo comprador não se sabe. O pagamento é casado na conferência do Mercado Pago.'
WHERE NOT EXISTS (SELECT 1 FROM monjaro.clientes WHERE generico);

-- ---- Inventário ----
CREATE TABLE IF NOT EXISTS monjaro.inventarios (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  data         DATE NOT NULL DEFAULT CURRENT_DATE,
  qtd_sistema  INT  NOT NULL,
  qtd_contada  INT  NOT NULL,
  observacao   TEXT,
  is_active    BOOLEAN NOT NULL DEFAULT true,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT inventarios_qtd_valida CHECK (qtd_sistema >= 0 AND qtd_contada >= 0)
);

DROP TRIGGER IF EXISTS trg_inventarios_updated ON monjaro.inventarios;
CREATE TRIGGER trg_inventarios_updated BEFORE UPDATE ON monjaro.inventarios
  FOR EACH ROW EXECUTE FUNCTION monjaro.set_updated_at();
CREATE INDEX IF NOT EXISTS ix_inventarios_data ON monjaro.inventarios(data DESC);

CREATE TABLE IF NOT EXISTS monjaro.ajustes_estoque (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  compra_id      UUID NOT NULL REFERENCES monjaro.compras(id),
  inventario_id  UUID REFERENCES monjaro.inventarios(id),
  data           DATE NOT NULL DEFAULT CURRENT_DATE,
  qtd            INT  NOT NULL,                 -- negativo = perda, positivo = sobra
  observacao     TEXT,
  is_active      BOOLEAN NOT NULL DEFAULT true,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ajustes_estoque_qtd_nao_zero CHECK (qtd <> 0)
);

DROP TRIGGER IF EXISTS trg_ajustes_estoque_updated ON monjaro.ajustes_estoque;
CREATE TRIGGER trg_ajustes_estoque_updated BEFORE UPDATE ON monjaro.ajustes_estoque
  FOR EACH ROW EXECUTE FUNCTION monjaro.set_updated_at();
CREATE INDEX IF NOT EXISTS ix_ajustes_estoque_compra ON monjaro.ajustes_estoque(compra_id);

-- O ajuste move qtd_disp junto com o próprio insert/estorno: se o lote não
-- comporta (CHECK 0 <= qtd_disp <= qtd), o ajuste inteiro falha. Depois de
-- gravado, só is_active muda (estorno) — lote e quantidade ficam fixos.
CREATE OR REPLACE FUNCTION monjaro.aplicar_ajuste_estoque()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, monjaro
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.is_active THEN
      UPDATE monjaro.compras SET qtd_disp = qtd_disp + NEW.qtd WHERE id = NEW.compra_id;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.compra_id <> OLD.compra_id OR NEW.qtd <> OLD.qtd THEN
    RAISE EXCEPTION 'ajuste_imutavel';
  END IF;
  IF OLD.is_active AND NOT NEW.is_active THEN
    UPDATE monjaro.compras SET qtd_disp = qtd_disp - OLD.qtd WHERE id = OLD.compra_id;
  ELSIF NOT OLD.is_active AND NEW.is_active THEN
    UPDATE monjaro.compras SET qtd_disp = qtd_disp + NEW.qtd WHERE id = NEW.compra_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ajustes_estoque_aplicar ON monjaro.ajustes_estoque;
CREATE TRIGGER trg_ajustes_estoque_aplicar AFTER INSERT OR UPDATE ON monjaro.ajustes_estoque
  FOR EACH ROW EXECUTE FUNCTION monjaro.aplicar_ajuste_estoque();

-- ---- RLS — mesma estratégia anon-gate das demais tabelas (002/003) ----
ALTER TABLE monjaro.inventarios     ENABLE ROW LEVEL SECURITY;
ALTER TABLE monjaro.ajustes_estoque ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON monjaro.inventarios, monjaro.ajustes_estoque TO anon;
REVOKE DELETE, TRUNCATE ON monjaro.inventarios, monjaro.ajustes_estoque FROM anon;

DROP POLICY IF EXISTS anon_all ON monjaro.inventarios;
CREATE POLICY anon_all ON monjaro.inventarios FOR ALL TO anon USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS anon_all ON monjaro.ajustes_estoque;
CREATE POLICY anon_all ON monjaro.ajustes_estoque FOR ALL TO anon USING (true) WITH CHECK (true);
