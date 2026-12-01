# Spec: filtro "Sem lote" em Vendas

## Pedido
Achar as vendas que ficaram sem lote para corrigi-las.

## Solução
Terceira opção no segmentado da tela Vendas: **Sem lote (N)**.
- Lista as vendas ativas sem `compra_id`, com uma dica de como corrigir: venda → Editar → "Sai do lote" → Salvar.
- O contador some quando todas estão ligadas a um lote.
- Arquivo: `app/js/pedidos.js`.

## Validação
Com os dados reais, mostra 5 vendas:
- Maria Teresa (10/11) e Maria Lia (20/10);
- três de julho com valor R$ 0 (Sergio, Ana Luisa e Reinildes).

Sem rolagem lateral. Revisão de segurança (guidance): só filtro em memória, sem consulta nova.
