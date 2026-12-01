# Spec: busca de cliente por qualquer campo

## Pedido
Buscar o cliente por telefone, nome ou qualquer campo do cadastro. O cadastro não tem e-mail.

## Solução
`clienteCasaBusca()` em `app/js/clientes.js`, usada na tela Clientes e na escolha de cliente da nova venda.

- **Campos pesquisados:** nome, WhatsApp, dose, origem, forma de pagamento, anotação, valor em negociação e nome de quem indicou.
- **Sem acento e sem diferenciar maiúsculas.** Com várias palavras, todas precisam aparecer.
- **Telefone:** um termo só de dígitos (com espaço, traço, parênteses ou +) e com pelo menos 3 dígitos compara com os dígitos do WhatsApp. Por exemplo, "62 98198-3100" acha "5562981983100". O mesmo termo também é procurado nos outros campos, como o valor em negociação.

## Validação
- **Casos de teste da função:** nome com e sem acento, telefone formatado, parcial e com DDI, origem, forma de pagamento, anotação, indicador, valor e combinação de palavras.
- **No app com os dados reais:** "98198-3100" acha o Sergio, "maysa" acha 32 clientes e "SÉRGIO" acha o Sergio.
- **Revisão de segurança (guidance):** só filtro em memória. Nenhuma consulta nova ao banco e nenhum dado renderizado fora de `textContent`.
