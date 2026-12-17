# Avaliação da IA de visão (OpenAI × Claude)

Serve para escolher o provedor e o modelo padrão com fotos reais, antes de ligar a IA em produção. O script envia as mesmas fotos, com o mesmo pedido (`storage-inventory-4-pt-br`), a cada provedor. Depois compara o resultado com uma lista feita à mão.

## 1. Monte os casos

Use de 5 a 10 casos reais e variados: quarto, sala, apartamento inteiro, depósito, comércio. Cada caso é uma pasta dentro de `eval/`, na raiz do repositório. A pasta `eval/` fica fora do Git porque contém fotos de clientes.

```
eval/
  boxes.json                (opcional: o catálogo real da operação)
  apto-2-quartos/
    inventario.json
    fotos/
      01.jpg
      02.jpg
      ...
  deposito-loja/
    inventario.json
    fotos/...
```

**Fotos**
- De 2 a 8 por caso, JPEG, PNG ou WebP: o mesmo que o site aceita.
- Tire as fotos como um cliente tiraria. Não precisa caprichar.
- Cada foto pode ter até 3 MB. As maiores devem ser reduzidas para 2048 px no lado maior, como o site faz sozinho.
- Para casos em vídeo, tire de 4 a 8 quadros do vídeo.

**inventario.json**: a lista certa, contada e medida no local.

```json
{
  "descricao": "Apartamento de 2 quartos: sala, cozinha e quartos",
  "boxCerto": "box-m",
  "itens": [
    { "nome": "Geladeira duplex" },
    { "nome": "Sofá de 3 lugares", "qtd": 1, "a": 0.85, "l": 2.2, "p": 0.95, "emPe": true },
    { "nome": "Caixa de mudança média", "qtd": 15, "empilha": true },
    { "nome": "Mesa de vidro", "qtd": 1, "a": 0.75, "l": 1.4, "p": 0.9 }
  ]
}
```

- `a`, `l` e `p` são altura, largura (o lado maior no chão) e profundidade, em metros, de **uma** unidade.
- Pode deixar as medidas de fora quando o nome está na lista de tamanhos típicos (`packages/estimation/src/typical-items.ts`, a mesma que o site sugere ao adicionar um item). Nesse caso vale o tamanho típico, e o relatório avisa.
- Meça móveis retráteis, reclináveis e extensíveis **fechados**, como vão ser guardados.
- `qtd` vale 1 quando não é informado. `empilha` (caixas, malas, cadeiras empilháveis) e `emPe` (sofá, colchão, cama, mesa apoiados na lateral) seguem o tamanho típico; sem ele, valem "não". Quando os dois vêm marcados, vale `empilha`.
- `boxCerto` (opcional) é o id do box que o cliente de fato precisou ou alugou. Sem ele, o relatório usa o box que a lista de referência indica.

**boxes.json** (opcional): o catálogo real, no mesmo formato da API (`GET /api/v1/boxes`). Sem ele, o script usa o catálogo de demonstração (Box P, M e G).

## 2. Rode

Na raiz do repositório:

```bash
OPENAI_API_KEY=... ANTHROPIC_API_KEY=... pnpm avaliar-visao
```

- `pnpm avaliar-visao outra-pasta` usa outra pasta de casos.
- `--provedores anthropic` (ou `openai`) roda um só provedor.
- `OPENAI_VISION_MODEL` e `ANTHROPIC_VISION_MODEL` escolhem os modelos, como na API.
- Custo: o script já sabe o preço destes modelos (US$ por milhão de tokens, entrada/saída, conferidos em dezembro de 2026):
  - `gpt-5.4-mini`: 0,75 / 4,50
  - `claude-opus-5-5`: 4 / 20
  - `claude-sonnet-5-5`: 2 / 10
  - `claude-haiku-5-5`: 0,10 / 0,50

  Para outro modelo, ou se o preço mudar, informe entrada/saída, por exemplo `PRECO_OPENAI=0.75/4.5`. A tabela fica em `packages/vision-provider/src/pricing.ts`.
- Sem montar pastas de casos, dá para comparar pela tela **Comparar IA** do painel (seção Boxly): veja abaixo.

O resultado vai para `eval/relatorio-<data>.md`, com os dados brutos em `eval/resultado-<data>.json`.

## 3. Leia o relatório

- **Box certo**: em quantos casos a IA chegou ao mesmo box da referência. Esse é o número que mais importa.
- **Erro de volume e de área**: quanto a soma da IA ficou acima (+) ou abaixo (−) da lista certa. Até ±20% costuma não mudar o box.
- **Tipos de item faltando / a mais**: uma comparação aproximada, pelo primeiro nome do item ("Geladeira duplex" e "geladeira" contam como o mesmo tipo). Itens faltando geralmente estavam escondidos ou fora das fotos. Isso pede melhores dicas de foto ou a revisão do cliente, não outra IA.
- **Tempo e custo** por análise. Defina um limite de gasto no painel de cada provedor antes de ligar em produção.

**Decisões que saem daqui**
- O provedor e o modelo padrão (`VISION_PROVIDER`, `OPENAI_VISION_MODEL` ou `ANTHROPIC_VISION_MODEL` na Vercel).
- Se a folga de 32% do piso (`FLOOR_PACKING_FACTOR` = 0,68) e a regra de passar inclinado pela porta (`TILTED_DOOR_ALLOWANCE` = 0,8) estão certas. Desde o cálculo `space-fit-0.3.0`, a área de piso vem do volume total arrumado até a altura do box, e o que fica em pé usa o lado com menos piso.
- Se o gatilho da Fase 2b foi atingido: o box erra em mais de ~20% dos casos **por causa das medidas** dos itens, e não por itens faltando. Ver `docs/plano-de-desenvolvimento-boxly.md`.
