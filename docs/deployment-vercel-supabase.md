# Deploy no Vercel com Supabase

## Preparar Supabase

1. Em **Project Settings → Database → Connection string**, escolha o **Transaction pooler** (porta `6543`) e use a URL como `DATABASE_URL`. Se a integração Supabase da Vercel estiver conectada, ela já cria `POSTGRES_URL`, que a API também aceita. Parâmetros como `sslmode=require` podem ficar na URL; a API sempre conecta com TLS.
2. As tabelas são criadas automaticamente na primeira requisição (o esquema é idempotente). Se preferir criá-las antes, execute `apps/api/migrations/001_init.sql` no SQL Editor.
3. O bucket privado `estimate-photos` é criado automaticamente, só para JPEG, PNG e WebP e com limite de 4 MB por arquivo. Se você o criar à mão, ele precisa ser **privado**; a API recusa um bucket público.
4. Configure `SUPABASE_URL` e `SUPABASE_SECRET_KEY` (`sb_secret_...`) apenas em variáveis server-side da Vercel; nunca exponha essa chave ao portal. A API também aceita `SUPABASE_SERVICE_ROLE_KEY` (chave legada) e `NEXT_PUBLIC_SUPABASE_URL`, nomes criados pela integração.
5. Opcional: para verificar o certificado do banco, baixe o CA em **Database Settings → SSL Configuration** e cadastre o conteúdo em `DATABASE_CA_CERT`. Sem essa variável, a conexão é criptografada sem verificação do CA.

## Preparar Vercel

1. Importe `Teknologj1/storage` como projeto Vercel Services, com a raiz do projeto na raiz do repositório. `vercel.json` define os serviços `api` (Fastify, `apps/api/src/index.ts`) e `portal` (Vite).
2. Adicione as variáveis em **Settings → Environment Variables** nos ambientes desejados (Production e Preview). Depois de alterar variáveis, faça um **Redeploy**: deploys existentes não recebem os novos valores.
3. O modo inicial é `VISION_PROVIDER=demo` (itens de exemplo, sem IA). Para analisar fotos de verdade, veja [IA de visão](#ia-de-visão).
4. Gere um `CRON_SECRET` longo e aleatório. No plano Hobby, o cron diário chama a limpeza de fotos vencidas. Como a execução é diária, a exclusão física pode ocorrer até cerca de 24 horas após o prazo de retenção de 24 horas; para exclusão mais próxima do prazo, use um plano com cron horário ou um agendador externo.
5. A rota pública `/api/*` vai para o serviço Fastify; as demais rotas vão para o portal Vite. O cron chama `/api/internal/cleanup`.

### Como a API roda na Vercel

- O construtor da Vercel empacota `apps/api/src/index.ts` com os pacotes do workspace (`packages/*`). Não há `buildCommand` próprio, e `apps/api/package.json` não deve ter script `build`: se tiver, a Vercel o executa e usa a saída sem empacotar.
- `src/index.ts` exporta uma função `(req, res)` que repassa a requisição ao Fastify. Não chame `app.listen()` nesse arquivo: o runtime da Vercel intercepta `listen()` e a função ficaria travada.
- Banco e armazenamento são preparados na primeira requisição que precisa deles. Um erro de configuração não derruba a função; ele aparece em `/api/readyz` e na faixa de status do portal.
- Para reproduzir o build da Vercel localmente: `npx vercel build` (com o projeto vinculado) gera `.vercel/output/services/api`.

## E-mails (Resend)

A API envia o aviso de cotação nova e o link de recuperação de senha pelo [Resend](https://resend.com), com `fetch` para `https://api.resend.com/emails` (sem SDK).

| Variável | Uso |
| --- | --- |
| `RESEND_API_KEY` | Chave com permissão de envio. |
| `EMAIL_FROM` | Remetente num domínio verificado no Resend, por exemplo `Boxly <avisos@seudominio.com.br>`. |
| `PUBLIC_APP_URL` | Origem usada nos links dos e-mails. Sem ela, a API usa `VERCEL_PROJECT_PRODUCTION_URL`. Nunca usa o cabeçalho `Host` da requisição, que pode ser forjado para desviar o link de senha. |

- Sem as duas primeiras, nada é enviado; `/api/v1/auth/forgot` responde 503 na Vercel. Em desenvolvimento local, o link de nova senha vai só para o log da API.
- Uma falha no envio não derruba o pedido de cotação: o pedido já está no painel e a falha vai para o log.
- Destinatários do aviso: os e-mails de **Operação → Avisos de cotação** (até 5) ou, em branco, os donos da operação. A página pública nunca recebe essa lista.
- Recuperação de senha: só o hash do token fica em `password_resets`; o link vale 1 hora e uma vez. A resposta é a mesma para e-mails com e sem conta. Limites: 3 pedidos por e-mail e 10 por endereço a cada hora.

## Preço dos boxes

O preço mensal fica na coluna `storage_boxes.monthly_price`, fora do JSON do box. Por isso ele nunca entra no resultado de uma estimativa nem na página do cliente. `GET /api/v1/boxes` (equipe) devolve `monthlyPrice`.

## IA de visão

A análise das fotos usa um destes provedores, escolhido em `VISION_PROVIDER`:

| `VISION_PROVIDER` | Variáveis | Modelo padrão |
| --- | --- | --- |
| `demo` | nenhuma | itens de exemplo, sem IA (bom para testar o fluxo) |
| `openai` | `OPENAI_API_KEY`; opcional `OPENAI_VISION_MODEL` | `gpt-5.4-mini` |
| `anthropic` | `ANTHROPIC_API_KEY`; opcional `ANTHROPIC_VISION_MODEL` | `claude-opus-5-5` |

Os dois provedores recebem o mesmo pedido (`storage-inventory-5-pt-br`, em `packages/vision-provider/src/prompt.ts`) e devolvem a mesma lista. Para escolher qual usar, rode a comparação com fotos reais descrita em [avaliacao-visao.md](avaliacao-visao.md).

Antes de ligar a IA em produção:

1. **Limite de gasto.** No painel do provedor (Console da Anthropic ou plataforma da OpenAI), defina um limite mensal de gasto para a chave. Revise também `DAILY_ESTIMATE_LIMIT` (padrão 200 estimativas por operação em 24 horas).
2. **Tempo da função.** Uma análise costuma levar de alguns segundos a cerca de um minuto. O adaptador do Claude espera até 90 s e tenta mais uma vez; o da OpenAI espera até 100 s. Em **Settings → Functions**, confira se a duração máxima da função é de pelo menos 120 s; com Fluid compute ligado (padrão nos projetos novos), o limite padrão costuma ser maior. O `vercel.json` não fixa esse valor. Se a função for encerrada antes, o cliente vê a tela de falha, com **Tentar de novo** e **Preencher a lista à mão**.
3. **Privacidade.** Os dados da empresa da política ficam na tela **Operação** (veja [Privacidade](#privacidade)). O texto do estimador já diz qual provedor analisa as imagens.
4. **Custo por análise.** Cada análise grava um evento `vision.completed` na auditoria, com provedor, modelo, duração e tokens de entrada e saída. Com isso dá para calcular o gasto real por estimativa.

Se a IA falhar (chave recusada, tempo esgotado, resposta inválida), a API responde 502 `analysis_failed` e o cliente pode tentar de novo ou montar a lista à mão; o cálculo do box funciona do mesmo jeito.

### Serviços e tráfego

- `api`: serviço Fastify público apenas sob `/api/*`, necessário porque o navegador do cliente envia fotos e consulta estimativas pelo domínio compartilhado.
- `portal`: serviço Vite público sob `/*`; o fallback vem depois da rota `/api/*`.
- Não há binding entre os serviços: o portal é estático e chama a rota pública pelo navegador. O serviço API chama apenas Supabase e o provedor visual. Um binding Vercel só se aplicaria se um serviço chamasse outro no servidor.
- Chamadas do próprio domínio (URL de produção, URLs de preview ou domínio próprio) são aceitas automaticamente. Outras origens de navegador precisam estar em `ALLOWED_ORIGINS`.

## Acesso da equipe (login)

O site tem três endereços, cada um com uma função:

| Endereço | Para quem | O que é |
| --- | --- | --- |
| `https://<seu-domínio>/` | Clientes | Página de apresentação: explica a estimativa por foto ou vídeo e leva para `/estimar/`. A **Área da equipe** fica no rodapé. |
| `https://<seu-domínio>/estimar/` | Clientes | A estimativa em si, sem login. É este link que a equipe envia. |
| `https://<seu-domínio>/equipe/` | Equipe | Login e painel: **Cotações**, catálogo, histórico, equipe, **Operação** e **Estimar para um cliente** (quando o cliente manda as fotos pelo WhatsApp ou está no balcão). |
| `https://<seu-domínio>/privacidade/` | Todos | Política de privacidade. Fica no rodapé do site e nos textos de aceite do estimador e do pedido de cotação. |

`/estimar/?empresa=demo-tenant` é o mesmo que `/estimar/`; a página troca o endereço sozinha para a forma curta. O parâmetro `?empresa=` só será usado quando houver outras operações. Links antigos para `/#entrar` levam para `/equipe/`.

Só o primeiro dono é cadastrado à mão. O resto da equipe é cadastrado pelo próprio portal.

1. No Supabase, abra **Authentication → Users → Add user → Create new user**, informe o **seu** e-mail e uma senha e marque **Auto Confirm User**.
2. Na Vercel, cadastre `OWNER_EMAILS` com esse e-mail (sem aspas; para mais de um dono, separe por vírgula) e faça **Redeploy**. Na primeira requisição, a API dá a esse e-mail acesso de dono à operação `demo-tenant`, onde já estão o catálogo e o histórico atuais.
3. Entre no portal com o e-mail e a senha. Para sair, use **Sair** no topo.
4. Para cadastrar a equipe, abra **Equipe** no menu, informe o e-mail e o papel (**Operador** ou **Dono**) e clique em **Adicionar à equipe**. O Boxly cria a conta no Supabase Auth e mostra uma **senha temporária**, junto com uma mensagem pronta para copiar ou enviar por WhatsApp ou e-mail. A senha aparece só nessa hora. Não é preciso abrir o Supabase.
5. No primeiro acesso, a pessoa entra com a senha temporária e é levada a **Minha conta** para criar uma senha própria. Até fazer isso, ela não acessa mais nada.
6. Na Visão geral, copie o **Link de atendimento para clientes** (`/estimar/`) e envie ao cliente. O rodapé do menu (no celular, **Mais**) também tem **Abrir página do cliente**.

No menu **Equipe**, o dono também pode:

- **Tornar dono / Tornar operador**: muda o papel. Ninguém muda o próprio papel, então sempre fica pelo menos um dono.
- **Nova senha**: para quem esqueceu a senha. Gera outra senha temporária; a senha antiga para de funcionar.
- **Remover**: tira o acesso à operação na hora, mesmo de quem está com a sessão aberta. A conta de login continua no Supabase, mas não abre mais nada.

Os donos de `OWNER_EMAILS` aparecem como **Definido na Vercel** e não podem ser alterados pelo portal. Se o e-mail adicionado já tiver conta no Supabase (por exemplo, cadastrada à mão), a senha continua a mesma e o portal só dá o acesso. Cada pessoa troca a própria senha em **Minha conta** (clique no e-mail no topo).

Como funciona:

- O login passa pela API (`/api/v1/auth/login`), que consulta o Supabase Auth com a chave do servidor; o portal não recebe nenhuma chave do Supabase. A sessão fica em cookies HttpOnly, que o JavaScript da página não lê. Se `SUPABASE_PUBLISHABLE_KEY` (ou `SUPABASE_ANON_KEY`) existir, ela é usada nessas chamadas.
- A operação de cada requisição vem do login (tabela `tenant_members`), nunca só de um parâmetro. Um operador não vê catálogo, estimativas nem auditoria de outra operação.
- As contas da equipe são criadas pela API com a Admin API do Supabase Auth, usando `SUPABASE_SECRET_KEY` (ou a `service_role`). A conta já nasce confirmada; o aviso de senha temporária fica em `app_metadata`, que só a chave do servidor altera.
- Empresas e unidades: cada empresa cliente é uma operação separada (`tenants`), com donos, equipe, unidades, catálogo, estimativas e cotações próprios. Quem está em `PLATFORM_ADMIN_EMAILS` (ou, sem ela, em `OWNER_EMAILS`) cria empresas no menu **Empresas** (`/api/v1/admin/tenants`), já com o login do primeiro dono. Dentro de uma empresa, a tabela `tenant_units` guarda a matriz e as filiais; uma pessoa ligada a uma filial (`tenant_members.unit_id`) só vê os dados dela.
- Cobrança: no menu **Empresas**, cada empresa tem plano, mensalidade, link de pagamento (assinatura do Mercado Pago) e vencimento. No dia seguinte ao vencimento sem pagamento registrado, o painel e o link dos clientes daquela empresa ficam bloqueados até a administração clicar em **Pagamento recebido**. Sem vencimento, a empresa não é bloqueada. Não há variável nova: as colunas entram sozinhas no banco ao iniciar a API.
- Retirar um e-mail de `OWNER_EMAILS` não remove o acesso já concedido. Depois do Redeploy, outro dono pode removê-lo pelo menu **Equipe**.
- Cada visitante da página pública recebe uma sessão de atendimento de 24 horas, que só enxerga as fotos e estimativas criadas nela. O operador vê todas no histórico.
- Limites: 8 tentativas de login por e-mail e 20 por endereço a cada 15 minutos; por sessão de cliente, 60 imagens, 6 estimativas e 5 pedidos de cotação por hora (por endereço, 20 estimativas e 20 pedidos por hora; por pessoa da equipe, 400 imagens e 60 estimativas); e no máximo `DAILY_ESTIMATE_LIMIT` estimativas por operação em 24 horas (padrão 200), o que também limita o custo com IA.
- Todas as tabelas têm Row Level Security ligado e nenhuma política. Assim, a Data API do Supabase (chave publishable/anon) não lê nem altera nada; a API conecta como dona das tabelas e não é afetada.

## Cotações e Operação

Depois do resultado, o cliente pode clicar em **Solicitar cotação**: informa nome, WhatsApp e, se quiser, e-mail, e autoriza o contato. Ele recebe um código no formato `BX-XXXX` e, se a operação tiver WhatsApp cadastrado, o botão **Abrir WhatsApp** com uma mensagem pronta (código, box indicado, volume e área). Pedir de novo para a mesma estimativa devolve o mesmo código.

1. **Operação** (só donos): cadastre o nome que o cliente vê e o WhatsApp de atendimento. Sem WhatsApp, o cliente recebe só o código e a equipe chama pelo número que ele informou. Na mesma tela ficam os dados da empresa para a política de privacidade.
2. **Cotações**: lista os pedidos, com o número de novos no menu e na Visão geral. Dá para buscar pelo código, nome ou telefone, filtrar pela situação e abrir o detalhe com fotos, itens, área, volume e box. No detalhe, **Responder no WhatsApp** abre a conversa com o cliente; a situação (nova, em atendimento, cotação enviada, fechada, perdida) e as observações ficam salvas para a equipe.

Prazos:

- As fotos de uma estimativa **com cotação pedida** ficam guardadas por **30 dias**; as demais são excluídas em 24 horas.
- Os pedidos marcados como **fechada** ou **perdida** são apagados 12 meses depois da última alteração, pela mesma limpeza diária.

## Privacidade

A página `/privacidade/` lê os dados da empresa da tela **Operação** do painel (só donos), pela rota pública `/api/public/v1/privacy`:

| Campo em Operação | Onde aparece na política | Em branco |
| --- | --- | --- |
| Razão social | Quem é o responsável | Mostra o nome da operação |
| CNPJ (numérico ou com letras, o formato novo da Receita) | Logo após a razão social | A frase do CNPJ some |
| E-mail para assuntos de privacidade | Como falar sobre os seus dados e como exercer os direitos | Mostra o WhatsApp da operação; sem WhatsApp, um texto genérico ("fale com a equipe pelos canais de atendimento da empresa") |

Os campos podem ficar em branco enquanto o produto é validado. O CNPJ é conferido pelos dígitos verificadores e salvo no formato `00.000.000/0000-00`. A mudança aparece na política assim que o dono salva. Uma operação que não é a principal tem a própria política em `/privacidade/?empresa=<operação>`; os links do estimador já apontam para ela.

Antes do uso comercial, a política deve ser revisada por quem responde juridicamente pela empresa. Se os prazos mudarem, atualize a página junto com o código.

## Verificar o deploy

1. `https://<seu-domínio>/api/healthz` deve responder `{"status":"ok",...}`. Isso confirma que a função carrega.
2. `https://<seu-domínio>/api/readyz` deve responder `"status":"ready"`. Se responder 503, `error.code` e `error.message` dizem o que corrigir, e `config` mostra quais variáveis a função enxerga (apenas presente/ausente, nunca o valor).
3. Abra o portal: deve aparecer a tela **Entrar**. Depois do login, a faixa deve mostrar **API conectada**. Se a API estiver fora, a tela de login mostra o mesmo motivo do `/api/readyz`.
4. Faça uma estimativa com duas fotos de teste e confirme os itens. Com a IA ligada, o aviso do estimador deve citar o provedor (OpenAI ou Anthropic).
5. Abra o link de atendimento numa janela anônima, no celular, e repita a estimativa como cliente. Ela aparece no histórico do operador.
6. Ainda como cliente, peça uma cotação. Confira o código, o botão **Abrir WhatsApp** e se o pedido aparece em **Cotações**, com as fotos.

### Problemas comuns

| `error.code` | O que fazer |
| --- | --- |
| `database_url_missing` | Cadastre `DATABASE_URL` (ou conecte a integração Supabase, que cria `POSTGRES_URL`) e faça Redeploy. |
| `database_auth_failed` | Senha ou usuário errados. Copie de novo a string do Transaction pooler; se trocou a senha do banco, atualize a variável. |
| `database_user_not_found` | Na string do pooler o usuário é `postgres.<project-ref>`, não apenas `postgres`. |
| `database_unreachable` | Use o Transaction pooler (porta 6543) e confira se o projeto Supabase não está pausado. |
| `database_tls_failed` | Remova `DATABASE_CA_CERT` ou confira o certificado cadastrado. |
| `storage_config_missing` | Cadastre `SUPABASE_URL` e `SUPABASE_SECRET_KEY`. |
| `storage_unauthorized` | A chave foi recusada. Use a Secret key (`sb_secret_...`) ou a `service_role`, nunca a publishable/anon. |
| `storage_bucket_public` | Torne o bucket privado no Supabase Storage. |
| `openai_key_missing` | Cadastre `OPENAI_API_KEY` ou volte `VISION_PROVIDER` para `demo`. |
| `anthropic_key_missing` | Cadastre `ANTHROPIC_API_KEY` ou volte `VISION_PROVIDER` para `demo`. |
| `analysis_failed` (502 numa estimativa) | A IA não respondeu a tempo ou recusou a chave. Veja nos logs da função a mensagem do provedor; confira a chave, o limite de gasto e a duração máxima da função. |
| `auth_key_rejected` | O Supabase Auth recusou a chave. Confira `SUPABASE_SECRET_KEY` ou `SUPABASE_PUBLISHABLE_KEY`. |
| `auth_unreachable` | A API não alcançou o Supabase Auth. Confira `SUPABASE_URL`. |
| `auth_admin_rejected` | O Supabase recusou a chave de administrador ao criar ou alterar contas da equipe. `SUPABASE_SECRET_KEY` precisa ser a Secret key (`sb_secret_...`) ou a `service_role`, não a publishable. |
| `auth_admin_not_configured` | O menu **Equipe** não cria contas sem `SUPABASE_SECRET_KEY` no serviço da API. Cadastre e faça Redeploy. |

No login:

| Mensagem ou código | O que fazer |
| --- | --- |
| E-mail ou senha incorretos | Confira o usuário em Authentication → Users; se preciso, defina uma nova senha lá. |
| `email_not_confirmed` | Confirme o usuário no Supabase ou recrie-o com **Auto Confirm User**. |
| `no_tenant_access` ("Senha correta, mas...") | O login funcionou, mas o e-mail não foi incluído por um dono no menu **Equipe** nem está em `OWNER_EMAILS`, ou a variável não existe no projeto. Cadastre-a sem aspas, marque Production e faça Redeploy. Em `/api/readyz`, `config.ownerEmails` deve aparecer `true`. |

## Limites e segurança antes de produção

- O bucket precisa ser privado. Fotos ficam no bucket; o banco guarda hashes e chaves de objeto.
- O portal exige login da equipe e isola os dados por operação; a página pública usa sessões de atendimento com limites de uso. Ainda não há recuperação de senha por e-mail (um dono gera uma nova senha no menu **Equipe**) nem exclusão das fotos pelo próprio cliente (o pedido chega pelo e-mail do responsável indicado na política).
- O limite por imagem no handler Vercel é 4 MB. O portal reduz no navegador fotos maiores que 3 MB, e vídeos são reduzidos a quadros antes do upload.
- A limpeza remove os arquivos vencidos (24 horas, ou 30 dias com cotação pedida) e os pedidos encerrados há mais de 12 meses; configure `CRON_SECRET` na Vercel para autorizar a chamada do cron.
- A IA estima medidas a partir das fotos; não é medição calibrada. Por isso o cliente confere a lista antes do resultado, e a equipe confirma o box no atendimento.
