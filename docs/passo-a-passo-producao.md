# Passo a passo: colocar o Boxly em produção

Guia em linguagem simples, na ordem em que as coisas devem ser feitas. Atualizado em 12 de dezembro de 2026.

Já feito: `VISION_PROVIDER` e a chave da OpenAI (`OPENAI_API_KEY`) estão cadastrados na Vercel.

Resumo do que falta:

1. Pôr crédito e um limite de gasto na OpenAI.
2. Na Vercel, conferir as variáveis e o tempo da função, refazer o deploy e checar `/api/readyz`.
3. No painel da equipe, preencher **Operação**, cadastrar o catálogo real e a equipe.
4. Fazer um teste completo pelo celular.
5. Depois: comparar OpenAI e Claude, calibrar o cálculo, dados da empresa e revisão jurídica.

> Os nomes dos menus da OpenAI, da Anthropic e da Vercel mudam de vez em quando. Se não achar um item com o nome exato, procure pelas palavras-chave entre parênteses.

---

## 1. Crédito e limite de gasto na IA

### OpenAI (a IA em uso agora)

1. Entre em `platform.openai.com` com a conta da empresa.
2. **Crédito** (Settings → *Billing*): adicione um crédito pré-pago. Para os testes, US$ 10 a 20 bastam.
3. **Recarga automática** (*auto recharge*): deixe **desligada** por enquanto. Assim, se o crédito acabar, a IA para em vez de gastar mais. O cliente vê a tela "Tentar de novo / Preencher a lista à mão" e continua conseguindo a estimativa.
4. **Limite e alerta** (Settings → *Limits*, *Usage limits* ou *Budget*): defina um limite mensal de gasto e um alerta por e-mail, por exemplo a 50% do limite.
5. **Chave** (*API keys*): a sua já está na Vercel. Se precisar criar outra, use *Create new secret key*, dê um nome como "Boxly produção" e copie na hora, porque ela só aparece uma vez.
   - Cole a chave **só** na Vercel. Nunca mande por chat, WhatsApp ou e-mail.
   - Se a chave vazar, apague-a no mesmo menu e crie outra.

O modelo padrão é o `gpt-5.4-mini`. Para usar outro, cadastre `OPENAI_VISION_MODEL` na Vercel.

### Anthropic / Claude (opcional, para a comparação)

Só é preciso se for comparar as duas IAs (passo 5).

1. Entre em `platform.claude.com`.
2. **Chave** (*API keys* → *Create key*): informe nome, validade e escopo. A chave aparece uma vez.
3. **Crédito** (*Billing*): adicione crédito.
4. **Limite** (*Spend limits* → *Monthly spend limit* → *Set limit*): ao atingir o limite, a API passa a recusar pedidos até você aumentá-lo.

---

## 2. Vercel

### 2.1 Variáveis

Em **Settings → Environment Variables**, confira se existem estas variáveis no ambiente **Production**:

| Variável | Valor | Para quê |
| --- | --- | --- |
| `VISION_PROVIDER` | `openai` | Liga a IA real. `demo` mostra itens de exemplo. |
| `OPENAI_API_KEY` | a chave `sk-...` | Acesso à OpenAI. Marque como *Sensitive*, se a opção existir. |
| `DATABASE_URL` ou `POSTGRES_URL` | já cadastrada | Banco do Supabase. |
| `SUPABASE_URL` e `SUPABASE_SECRET_KEY` | já cadastradas | Fotos e login. |
| `OWNER_EMAILS` | o seu e-mail | Primeiro dono do painel. |
| `CRON_SECRET` | texto longo e aleatório | Limpeza diária das fotos vencidas. |
| `DAILY_ESTIMATE_LIMIT` | opcional, padrão 200 | Máximo de estimativas por dia. Protege o gasto com a IA. |

> **Atenção:** em `VISION_PROVIDER` vai só a palavra `openai`. A chave (o texto longo que começa com `sk-`) vai em `OPENAI_API_KEY`. Se a chave cair no campo errado, troque-a na OpenAI, porque ela deve ser tratada como exposta.

Para gerar o `CRON_SECRET`, use qualquer texto longo e aleatório, com 40 caracteres ou mais, por exemplo de um gerador de senhas. Ele não é a chave da OpenAI.

### 2.2 Tempo da função

Em **Settings → Functions** (*Function Max Duration*), a duração máxima precisa ser de pelo menos **120 segundos**. Uma análise leva de alguns segundos a cerca de 1 minuto. Com o *Fluid compute* ligado, que é o padrão nos projetos novos, o limite costuma já ser maior.

### 2.3 Refazer o deploy

Uma variável nova só vale num deploy novo.

1. Abra **Deployments**.
2. No último deploy de **Production**, clique em **⋯ → Redeploy**.

O merge de um pull request também faz um deploy novo, com as variáveis atuais. A nova regra do menor box (sofá em pé, empilhar até o teto, porta e piso) só entra no ar depois do merge do pull request dessa mudança.

### 2.4 Conferir

Abra `https://<seu-domínio>/api/readyz` no navegador. O certo é aparecer:

- `"status":"ready"`;
- `"visionProvider":"openai"`;
- `"openaiKey":true`;
- `"version":"0.7.0"`, depois do merge da regra nova.

Se aparecer `demo`, a variável não foi salva em Production ou faltou o Redeploy. Se aparecer `openai_key_missing`, a chave não está no ambiente certo ou o nome da variável está errado.

---

## 3. Painel da equipe (`/equipe/`)

Entre com o seu e-mail e a sua senha.

### 3.1 Operação

1. Preencha o **nome** que o cliente vê (por exemplo "Guarda Bem Self Storage") e o **WhatsApp** que recebe as cotações.
2. Os **dados da empresa** (razão social, CNPJ e e-mail de privacidade) podem ficar em branco até a validação do produto. A política de privacidade usa o que estiver preenchido; enquanto estiver vazio, ela mostra o nome e o WhatsApp.

### 3.2 Catálogo de boxes

O Boxly sempre indica o **menor box** em que tudo cabe. Por isso as medidas precisam ser as reais, medidas por dentro:

- **Comprimento, largura e altura úteis**: o espaço livre por dentro, descontando colunas e prateleiras.
- **Largura e altura da porta**: a passagem livre.

A porta muda o resultado. Um sofá de 1 m de profundidade só entra inclinado numa porta de 0,9 m, e um armário de 1 m × 1 m não entra.

Passos:

1. Cadastre os boxes reais em **Adicionar box**. A área e o volume aparecem antes de salvar.
2. Depois de cadastrar os reais, remova os boxes de exemplo (Box P, M e G) com **Remover**. O catálogo precisa ter pelo menos um box.
3. Use **Pausar** nos boxes que estão alugados. Eles deixam de ser indicados até voltarem a ficar disponíveis.

### 3.3 Equipe

Em **Equipe**, informe o e-mail e o papel (**Operador** ou **Dono**) e clique em **Adicionar à equipe**. Envie à pessoa a senha temporária que aparece. No primeiro acesso, ela cria uma senha própria.

### 3.4 Link para os clientes

Na **Visão geral**, copie o **Link de atendimento para clientes** (`https://<seu-domínio>/estimar/`). Esse link vai no WhatsApp, no Instagram e no site.

---

## 4. Teste completo pelo celular

Faça o teste com coisas reais, de preferência de uma mudança de verdade.

1. No celular, abra o link `/estimar/`.
2. Tire de 2 a 8 fotos do cômodo inteiro, com boa luz e uma porta ou um móvel conhecido aparecendo. Também pode ser um vídeo devagar, de até 60 s.
3. Na **conferência**, confira cada linha:
   - quantidades e medidas (A = altura, L = largura, P = profundidade, em metros);
   - a coluna **Guardar**:
     - **Em pé**: sofás, colchões, camas e mesas apoiados na lateral;
     - **Empilha**: caixas, malas e cadeiras empilháveis;
     - **Normal**: geladeira, máquina, guarda-roupa;
   - sofá retrátil ou reclinável medido **fechado**.
4. Confirme e veja o box. Se só couber com algum item em pé, o resultado avisa quais.
5. Toque em **Solicitar cotação**, preencha nome e WhatsApp e abra o WhatsApp com a mensagem pronta.
6. No painel, abra **Cotações**. Confira o código, as fotos, os itens e como guardar cada um, depois mude a situação.

Anote, para cada teste:

- quanto tempo levou;
- se a lista da IA ficou próxima do real;
- qual box saiu e qual seria o certo.

O gasto aparece no painel da OpenAI (*Usage*), que pode levar algumas horas para atualizar.

---

## 5. Depois do primeiro teste

- **Comparar OpenAI e Claude.** Junte de 5 a 10 casos reais (fotos e a lista medida) e siga [avaliacao-visao.md](avaliacao-visao.md). Eu posso rodar a comparação: as chaves são informadas num formulário seguro, nunca no chat.
- **Calibrar o cálculo.** Com os mesmos casos, confirmar duas regras:
  - a folga de 32% do piso para circulação;
  - a regra da porta para itens inclinados (80% do lado menor).
- **Dados da empresa e revisão jurídica.** Depois da validação do produto, preencha razão social, CNPJ e e-mail de privacidade em **Operação**. Peça a revisão da política de privacidade (`/privacidade/`) a quem responde juridicamente pela empresa.
- **Recarga automática.** Quando o uso estiver previsível, você pode ligar a recarga automática na OpenAI, mantendo o limite mensal.

---

## Se algo der errado

| O que aparece | O que fazer |
| --- | --- |
| "Não foi possível analisar as fotos" | Veja se ainda há crédito e se o limite da OpenAI não foi atingido. Confira também `/api/readyz`. Enquanto isso, o cliente pode tocar em **Preencher a lista à mão**. |
| `/api/readyz` mostra `demo` | Coloque `VISION_PROVIDER=openai` em Production e faça o Redeploy. |
| `/api/readyz` mostra `openai_key_missing` | Coloque `OPENAI_API_KEY` em Production e faça o Redeploy. |
| `/api/readyz` mostra `vision_provider_invalid` | `VISION_PROVIDER` está com outro valor. Deixe só `openai`. Se a mensagem disser que o campo recebeu uma chave de API, troque essa chave na OpenAI, cadastre a nova em `OPENAI_API_KEY` e faça o Redeploy. |
| `"cronSecret": false` | Falta o `CRON_SECRET`, e as fotos vencidas não são apagadas sozinhas. Cadastre-o e faça o Redeploy. |
| A análise sempre falha depois de 1 a 2 minutos | Aumente a duração máxima em **Settings → Functions** (passo 2.2). |
| "limite diário de estimativas" | Aumente `DAILY_ESTIMATE_LIMIT` e faça o Redeploy, ou espere o dia seguinte. |
| Box maior do que deveria | Na conferência, veja as medidas e a coluna **Guardar**. Confira também as medidas e a porta dos boxes no catálogo. Se o erro se repetir, guarde o caso para a calibração. |

Os detalhes técnicos estão em [deployment-vercel-supabase.md](deployment-vercel-supabase.md).
