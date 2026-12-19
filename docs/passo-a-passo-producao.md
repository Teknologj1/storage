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

Só é preciso para comparar as duas IAs (tela **Comparar IA**, passo 3.9, ou o script do passo 5).

1. Entre em `platform.claude.com`.
2. **Chave** (*API keys* → *Create key*): informe nome, validade e escopo. A chave aparece uma vez.
3. **Crédito** (*Billing*): adicione crédito.
4. **Limite** (*Spend limits* → *Monthly spend limit* → *Set limit*): ao atingir o limite, a API passa a recusar pedidos até você aumentá-lo.
5. Na Vercel, cadastre a chave em `ANTHROPIC_API_KEY` (passo 2.1) e refaça o deploy. **Não troque** o `VISION_PROVIDER`: o site dos clientes continua na OpenAI, e o Claude fica disponível só na comparação.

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
| `PLATFORM_ADMIN_EMAILS` | opcional | Quem cria empresas clientes no menu **Empresas**. Em branco, vale `OWNER_EMAILS`. |
| `CRON_SECRET` | texto longo e aleatório | Limpeza diária das fotos vencidas. |
| `DAILY_ESTIMATE_LIMIT` | opcional, padrão 200 | Máximo de estimativas por dia. Protege o gasto com a IA. |
| `RESEND_API_KEY` | a chave `re_...` do Resend | Envia os e-mails (aviso de cotação nova e link de nova senha). Veja o passo 2.5. |
| `EMAIL_FROM` | `Boxly <avisos@seudominio.com.br>` | Remetente dos e-mails, num domínio verificado no Resend. |
| `PUBLIC_APP_URL` | `https://<seu-domínio>` | Endereço usado nos links dos e-mails. Sem ela, vale o domínio de produção da Vercel. |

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
- `"version":"0.14.0"`, depois do merge da IA por empresa.

Se aparecer `demo`, a variável não foi salva em Production ou faltou o Redeploy. Se aparecer `openai_key_missing`, a chave não está no ambiente certo ou o nome da variável está errado.

Depois do passo 2.5, também devem aparecer `"resendKey":true` e `"emailFrom":true`.

### 2.5 E-mails pelo Resend

O Boxly manda dois e-mails: o **aviso de cotação nova** para a equipe e o **link para criar uma nova senha** (Esqueci minha senha). Sem o Resend, nada é enviado: as cotações continuam no painel, e quem esquecer a senha pede uma temporária a um dono.

1. Crie a conta em [resend.com](https://resend.com).
2. Em **Domains → Add Domain**, informe o domínio da empresa (por exemplo `seudominio.com.br`). O Resend mostra alguns registros DNS (TXT e MX). Cadastre-os no painel onde o domínio está registrado (Registro.br, Cloudflare, GoDaddy...) e clique em **Verify**. A verificação pode levar de minutos a algumas horas.
3. Em **API Keys → Create API Key**, dê um nome (por exemplo "Boxly produção") e escolha a permissão **Sending access**. Copie a chave: ela só aparece uma vez.
4. Na Vercel (passo 2.1), cadastre em Production:
   - `RESEND_API_KEY` com a chave (marque como *Sensitive*);
   - `EMAIL_FROM` com o remetente, por exemplo `Boxly <avisos@seudominio.com.br>`. O domínio precisa ser o mesmo verificado no passo 2;
   - `PUBLIC_APP_URL` com o endereço do site, por exemplo `https://boxly.seudominio.com.br`, se usar um domínio próprio.
5. Faça o Redeploy (passo 2.3) e confira o `/api/readyz` (passo 2.4).
6. Teste: no painel, saia, clique em **Esqueci minha senha** e informe o seu e-mail. O link chega em até 1 minuto. Em **Emails**, no Resend, aparece cada envio e se foi entregue.

> Enquanto o domínio não estiver verificado, o Resend só entrega e-mails para o endereço da própria conta do Resend. Para a equipe receber, verifique o domínio.

---

## 3. Painel da equipe (`/equipe/`)

Entre com o seu e-mail e a sua senha.

O menu tem dois grupos: **Atendimento** (Visão geral, Cotações, Estimar para um cliente, Histórico) e **Configuração** (Catálogo de boxes, Link e site, Unidades, Equipe, Operação). **Empresas** aparece só para a administração da Boxly. **Minha conta** e **Abrir página do cliente** ficam no rodapé do menu. No celular, a barra de baixo tem Início, Cotações, Estimar e Boxes; o resto fica em **Mais**.

### 3.1 Operação

1. Preencha o **nome** que o cliente vê (por exemplo "Guarda Bem Self Storage") e o **WhatsApp** que recebe as cotações.
2. Os **dados da empresa** (razão social, CNPJ e e-mail de privacidade) podem ficar em branco até a validação do produto. A política de privacidade usa o que estiver preenchido; enquanto estiver vazio, ela mostra o nome e o WhatsApp.
3. Em **Avisos de cotação**, informe até 5 e-mails que recebem o aviso de cada pedido (por exemplo `vendas@seudominio.com.br`). Em branco, o aviso vai para os donos da operação. O e-mail traz o código, o cliente, o box indicado e o botão **Abrir no painel**.
4. Em **Aparência**:
   - **Enviar logo**: PNG, JPG ou WebP, de preferência com fundo transparente. O painel reduz a imagem sozinho.
   - **Cor principal**: escolha no quadrado colorido ou digite o código (por exemplo `#185c46`). Se a cor for clara, o texto dos botões fica escuro sozinho.
   - **Frase de boas-vindas** (opcional, até 160 caracteres).
   - Toque em **Salvar aparência** e depois em **Ver como o cliente vê**. A página do cliente passa a mostrar o logo, a cor e a frase; a Boxly fica só num rodapé discreto. O logo também aparece no topo do menu do painel.

### 3.2 Catálogo de boxes

O Boxly sempre indica o **menor box** em que tudo cabe. Por isso as medidas precisam ser as reais, medidas por dentro:

- **Comprimento, largura e altura úteis**: o espaço livre por dentro, descontando colunas e prateleiras.
- **Largura e altura da porta**: a passagem livre.

A porta muda o resultado. Um sofá de 1 m de profundidade só entra inclinado numa porta de 0,9 m, e um armário de 1 m × 1 m não entra.

Passos:

1. Cadastre os boxes reais em **Adicionar box**. A área e o volume aparecem antes de salvar.
2. Depois de cadastrar os reais, remova os boxes de exemplo (Box P, M e G) com **Remover**. O catálogo precisa ter pelo menos um box.
3. Em **Total de boxes deste tamanho**, informe quantos boxes daquele tamanho a unidade tem, e em **Boxes livres deste tamanho**, quantos estão vagos (nunca mais que o total). Com **0** livres, o tamanho deixa de ser indicado e o Boxly sugere o próximo que caiba. Use **−1** quando alugar e **+1** quando um box vagar (o **+1** para no total); ao marcar uma cotação como **Fechada**, o painel oferece dar baixa de 1 box do tamanho indicado. Em branco, a quantidade não é controlada e vale só **Pausar**.
   - No alto do catálogo, **Ocupação** soma a unidade: boxes no total, livres, alugados e a taxa de ocupação. Só entram os tamanhos com total e livres preenchidos. A **Visão geral** mostra "X de Y boxes livres".
4. Use **Pausar** para tirar um tamanho da indicação de vez (reforma, por exemplo), mesmo com boxes livres.
5. Em **Preço por mês (R$)**, informe o valor de cada box. Só a equipe vê: o preço aparece no catálogo, na estimativa e na cotação, e nunca na página do cliente. Para mudar uma medida ou o preço, use **Editar**.

### 3.3 Unidades (matriz e filiais)

Se a empresa tiver mais de um endereço, abra **Unidades** e cadastre cada filial com nome, **endereço ou bairro** (opcional, aparece para o cliente escolher) e, se quiser, um WhatsApp próprio (em branco, vale o da empresa). Cada filial:

- começa com os tamanhos e preços de box da matriz, e tem o próprio catálogo e a própria contagem de boxes livres;
- tem as próprias estimativas e cotações;
- tem um **link direto** (`/estimar/?empresa=...&unidade=...`), mostrado na tela Unidades, que já abre a página nela.

**Um link só para a empresa.** Com mais de uma unidade, o link da empresa (o de **Link e site**) serve para todas: na página, antes das fotos, o cliente escolhe **"Em qual unidade você quer guardar?"** (nome e endereço de cada uma) e pode trocar depois. O link direto de uma unidade pula essa escolha, mas o cliente ainda pode trocar.

**Disponibilidade na rede.** Depois que o cliente confere os itens, o Boxly olha as outras unidades. Se alguma tiver **livre agora** um box **menor** que o indicado na unidade escolhida (ou se a escolhida não tiver nenhum que sirva), aparece o quadro **"Também temos na rede"**, com até 3 unidades, o box e o endereço, sem preço. O cliente escolhe ali para qual unidade vai o pedido de cotação: a estimativa é recalculada com o catálogo dela, a cotação cai na equipe dela e o WhatsApp é o dela. Só entra no quadro o box com **quantidade livre preenchida** no catálogo e maior que zero: tamanhos sem controle de quantidade nunca são oferecidos em outra unidade. O Boxly não reserva nem dá baixa no box.

No painel, a cotação mostra **Pedido pelo link** (quando veio de outra unidade) e **Disponibilidade na rede**: o box que comporta os itens em cada unidade, quantos estão livres e o preço. Os donos e a equipe da matriz podem **passar a cotação para outra unidade** ali mesmo; o box indicado é recalculado.

Com mais de uma unidade, aparece um seletor no topo do painel. **Todas as unidades** mostra o histórico e as cotações de todas; escolhendo uma, as listas, o catálogo, o link e a tela **Estimar** passam a ser dessa unidade. A matriz não pode ser excluída, e uma filial só é excluída enquanto não tem estimativas nem pessoas.

### 3.4 Equipe

Em **Equipe**, informe o e-mail, o papel (**Operador** ou **Dono**) e, com filiais cadastradas, a **unidade**, e clique em **Adicionar à equipe**. Envie à pessoa a senha temporária que aparece. No primeiro acesso, ela cria uma senha própria.

- **Matriz (vê todas)**: a pessoa vê todas as unidades, como os donos.
- **Uma filial**: a pessoa só vê as estimativas, as cotações e o catálogo daquela filial. A unidade pode ser trocada depois na lista da equipe.

Quem esquecer a senha clica em **Esqueci minha senha**, na tela de entrada, e recebe um link por e-mail (precisa do passo 2.5). O link vale por 1 hora e funciona uma vez só.

### 3.5 Link e site

No menu, abra **Link e site**. O link, o QR Code e o código são **da empresa**: com filiais, o cliente escolhe a unidade na página (veja 3.3). Para uma pessoa de uma filial, eles já abrem na filial dela.

1. **Link**: copie e use no WhatsApp, na bio do Instagram ou num botão do site.
2. **QR Code**: toque em **Baixar QR Code** e imprima para o balcão, panfletos ou a fachada.
3. **No site da empresa**: copie **um** dos códigos e cole no site.
   - **Botão flutuante** (recomendado): um botão "Estimar meu espaço" no canto de todas as páginas. A estimativa abre por cima do site, com o logo e a cor da empresa.
   - **Dentro de uma página**: o estimador aparece onde o código foi colado (por exemplo numa página "Qual box eu preciso?").
   - Onde colar: no WordPress, bloco **HTML personalizado** (ou um plugin de código no rodapé para o botão em todas as páginas); no Wix, **Configurações → Código personalizado** (botão) ou **Incorporar código → HTML incorporado** (dentro da página). Outros construtores têm um bloco **HTML** ou **Incorporar**.
   - O site **não precisa liberar nada**. Só se a equipe de TI usar regras de segurança de conteúdo (CSP), ela libera o endereço da Boxly para scripts e frames.
   - Dentro do site da empresa, o atendimento funciona mesmo no iPhone (Safari), que bloqueia cookies de outros sites: a página guarda a sessão de outro jeito.

---

### 3.6 Empresas clientes (administração da Boxly)

Quem está em `PLATFORM_ADMIN_EMAILS` (ou, sem ela, em `OWNER_EMAILS`) vê o menu **Empresas**. Para atender uma nova empresa:

1. Em **Nova empresa**, informe o nome, o e-mail do dono e, se quiser, o endereço que vai no link (`guarda-bem`, por exemplo; em branco, é feito a partir do nome).
2. Clique em **Criar empresa**. O Boxly cria a empresa com a matriz e o catálogo de exemplo, cria o login do dono e mostra uma mensagem com o endereço, o e-mail, a **senha temporária** e o link dos clientes. Copie e envie ao dono: a senha aparece só nessa hora.
3. O dono entra, cria a própria senha e preenche Operação, Catálogo, Unidades e Equipe da empresa dele. Cada empresa só vê os próprios dados.

A lista mostra os donos, o plano e a situação da cobrança e o **uso no ciclo**: unidades, pessoas na equipe e estimativas, cada um com uma barra (verde; amarela a partir de 80% do limite; vermelha acima dele), as datas do ciclo e as cotações dos últimos 30 dias.

Em **Plano e cobrança**, na linha da empresa, também ficam os **Limites desta empresa**: em branco, vale o limite do plano (aparece como "Do plano: N"); preenchido, só esta empresa ganha outro limite, por exemplo uma unidade a mais sem mudar de plano. Na lista, esse limite aparece com um asterisco.

**IA das estimativas**, na linha da empresa, escolhe qual IA analisa as fotos dos clientes dela:

- **Padrão do sistema**: a do `VISION_PROVIDER` (hoje, OpenAI · `gpt-5.4-mini`). É o normal.
- **OpenAI** ou **Claude**, com o modelo: vale só para essa empresa, a partir da próxima estimativa, sem deploy.

Uma IA sem chave cadastrada na Vercel aparece como "(sem chave)" e não pode ser escolhida. Se a chave for removida depois, as estimativas dessa empresa voltam sozinhas para o padrão do sistema, sem deixar o cliente sem resposta. Antes de trocar, compare as IAs com fotos reais em **Comparar IA** (3.9). Um uso possível: um modelo mais forte só para os planos mais caros.

### 3.7 Planos e limites

No menu **Planos** (só para a administração da Boxly) ficam o nome, a mensalidade sugerida e os limites de cada plano. Começa com os planos aprovados:

| Plano | Mensalidade | Unidades | Pessoas na equipe | Estimativas por ciclo |
| --- | --- | --- | --- | --- |
| Essencial | R$ 297 | 1 | 3 | 150 |
| Profissional | R$ 497 | 3 | 10 | 400 |
| Rede | R$ 897 | sem limite | sem limite | 1.000 |
| Cortesia | a combinar | sem limite | sem limite | sem limite |

- **Editar** muda o plano. Limites novos valem na hora para todas as empresas do plano. Um **preço novo** vale só para as próximas empresas: quem já assina continua com a mensalidade combinada, que você muda em Empresas → Plano e cobrança.
- **Novo plano** cria outro (por exemplo, um plano promocional). Limite em branco = sem limite.
- **Disponível para novas empresas** desligado tira o plano das opções; quem já tem continua com ele.

O que cada limite faz:

- **Unidades e pessoas na equipe**: ao chegar no limite, o dono não consegue adicionar mais e vê "O seu plano X permite N unidades. Para ampliar, fale com a Boxly." Nada do que já existe é apagado, mesmo se o limite baixar.
- **Estimativas**: contam do dia do vencimento até a véspera do próximo (vencimento dia 15: de 15 a 14). Sem vencimento, contam no mês do calendário. Por padrão, o excesso **só avisa**: a empresa continua atendendo, a barra fica vermelha em Empresas e o dono vê um aviso na Visão geral (a partir de 80% e ao passar). Com **Bloquear novas estimativas ao atingir a franquia** ligado no plano, ao atingir o limite o cliente vê "estimativa indisponível" com o WhatsApp da empresa, e a equipe vê até quando, até o próximo ciclo.
- O dono vê o próprio plano e o uso em **Operação → Seu plano**.
- O limite diário de segurança (`DAILY_ESTIMATE_LIMIT`) continua valendo à parte, para proteger o custo da IA.

### 3.8 Cobrança das empresas (manual, por enquanto)

No começo, o pagamento não passa pelo Boxly:

1. No Mercado Pago, crie um **plano de assinatura** para cada valor e copie o link de pagamento.
2. Ao criar a empresa (ou em **Plano e cobrança**, na lista), escolha o plano, confira a mensalidade (vem preenchida pelo plano), cole o **link de pagamento** e informe o **primeiro vencimento**. O link vai junto na mensagem com o acesso do dono.
3. Quando o pagamento cair no Mercado Pago, clique em **Pagamento recebido** na linha da empresa e informe quantos meses foram pagos (1 no mensal, 12 no anual). O vencimento avança esses meses: pago em dia, mantém o mesmo dia do mês; pago com atraso, conta a partir de hoje.

O que acontece com o vencimento (horário de Brasília):

| Quando | O que a empresa vê |
| --- | --- |
| De 5 dias antes até o dia do vencimento | O dono vê um aviso no topo do painel, com o botão **Pagar mensalidade**. |
| A partir do dia seguinte ao vencimento, sem pagamento registrado | O painel abre na tela **Acesso suspenso**, com **Pagar agora** (o link) e **Já paguei, verificar**. Operadores veem o aviso para falar com o dono. O link de atendimento dos clientes mostra "Atendimento online indisponível" e o WhatsApp da empresa. |
| Pagamento registrado em **Pagamento recebido** | Tudo volta na hora. O dono clica em **Já paguei, verificar** ou recarrega a página. |

Sem vencimento preenchido, a empresa não é cobrada nem bloqueada (é o caso da sua própria operação). A franquia de estimativas só bloqueia nos planos com essa opção ligada (veja 3.7); nos demais, o excedente aparece em vermelho na lista para você cobrar o extra.

### 3.9 Comparar IA (administração da Boxly)

Menu **Boxly → Comparar IA**, só para quem está em `PLATFORM_ADMIN_EMAILS` (ou `OWNER_EMAILS`). Serve para escolher a IA com as suas próprias fotos, sem mexer no site dos clientes.

1. Cadastre as duas chaves na Vercel: `OPENAI_API_KEY` (já usada) e `ANTHROPIC_API_KEY` (passo 1). Uma IA sem chave aparece como "(sem chave)".
2. Escolha de 1 a 8 fotos, as mesmas que um cliente mandaria.
3. Escolha a **IA 1** e a **IA 2**, por exemplo `gpt-5.4-mini` e `claude-opus-5-5`. Também dá para comparar dois modelos do Claude (`claude-sonnet-5-5`, mais barato; `claude-haiku-5-5`, o mais barato).
4. Se souber, informe o **Box certo** (do catálogo da unidade escolhida no topo do painel). Cada IA ganha ✓ ou ✗.
5. Clique em **Comparar**. As duas analisam ao mesmo tempo; cada resposta leva de alguns segundos a cerca de 1 minuto.

O que aparece, lado a lado: o box sugerido, o volume, a área de piso, cada item com quantidade e medidas, o tempo, os tokens e o **custo estimado** da análise (com a conta para mil análises). Itens marcados **só nesta** não apareceram na outra IA: confira nas fotos quem acertou. Para testar outro modelo com as mesmas fotos, troque a IA e clique em **Comparar** de novo; as fotos não são enviadas outra vez.

- Nada vira estimativa, não conta no plano de nenhuma empresa e as fotos são apagadas em 24 horas.
- O custo é uma estimativa pelos tokens e pela tabela de preços (`packages/vision-provider/src/pricing.ts`). A cobrança real fica no painel de cada provedor.
- Para trocar a IA de uma empresa, use **Empresas → IA das estimativas** (3.6). Para trocar a de todas: `VISION_PROVIDER=anthropic` (e, se quiser outro modelo, `ANTHROPIC_VISION_MODEL`) na Vercel, e refaça o deploy.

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
7. Se o cliente errou alguma medida, toque em **Editar itens**, corrija (ou inclua e remova itens) e toque em **Salvar e recalcular o box**. O box, a área e os avisos são recalculados com o catálogo da unidade. O mesmo botão aparece no detalhe da estimativa, em **Histórico**.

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
| O aviso de cotação ou o link de nova senha não chega | Confira `"resendKey":true` e `"emailFrom":true` no `/api/readyz`. No Resend, veja em **Emails** se o envio aparece, e em **Domains** se o domínio está verificado. Peça para olhar o spam. |
| "A recuperação por e-mail ainda não está configurada" | Faltam `RESEND_API_KEY` ou `EMAIL_FROM` (passo 2.5). Enquanto isso, um dono gera uma senha temporária em **Equipe**. |
| A análise sempre falha depois de 1 a 2 minutos | Aumente a duração máxima em **Settings → Functions** (passo 2.2). |
| "limite diário de estimativas" | Aumente `DAILY_ESTIMATE_LIMIT` e faça o Redeploy, ou espere o dia seguinte. |
| Box maior do que deveria | Na conferência, veja as medidas e a coluna **Guardar**. Confira também as medidas e a porta dos boxes no catálogo. Se o erro se repetir, guarde o caso para a calibração. |

Os detalhes técnicos estão em [deployment-vercel-supabase.md](deployment-vercel-supabase.md).
