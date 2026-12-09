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
3. O modo inicial é `VISION_PROVIDER=demo`; a análise OpenAI exige `OPENAI_API_KEY` e configuração explícita.
4. Gere um `CRON_SECRET` longo e aleatório. No plano Hobby, o cron diário chama a limpeza de fotos vencidas. Como a execução é diária, a exclusão física pode ocorrer até cerca de 24 horas após o prazo de retenção de 24 horas; para exclusão mais próxima do prazo, use um plano com cron horário ou um agendador externo.
5. A rota pública `/api/*` vai para o serviço Fastify; as demais rotas vão para o portal Vite. O cron chama `/api/internal/cleanup`.

### Como a API roda na Vercel

- O construtor da Vercel empacota `apps/api/src/index.ts` com os pacotes do workspace (`packages/*`). Não há `buildCommand` próprio, e `apps/api/package.json` não deve ter script `build`: se tiver, a Vercel o executa e usa a saída sem empacotar.
- `src/index.ts` exporta uma função `(req, res)` que repassa a requisição ao Fastify. Não chame `app.listen()` nesse arquivo: o runtime da Vercel intercepta `listen()` e a função ficaria travada.
- Banco e armazenamento são preparados na primeira requisição que precisa deles. Um erro de configuração não derruba a função; ele aparece em `/api/readyz` e na faixa de status do portal.
- Para reproduzir o build da Vercel localmente: `npx vercel build` (com o projeto vinculado) gera `.vercel/output/services/api`.

### Serviços e tráfego

- `api`: serviço Fastify público apenas sob `/api/*`, necessário porque o navegador do cliente envia fotos e consulta estimativas pelo domínio compartilhado.
- `portal`: serviço Vite público sob `/*`; o fallback vem depois da rota `/api/*`.
- Não há binding entre os serviços: o portal é estático e chama a rota pública pelo navegador. O serviço API chama apenas Supabase e o provedor visual. Um binding Vercel só se aplicaria se um serviço chamasse outro no servidor.
- Chamadas do próprio domínio (URL de produção, URLs de preview ou domínio próprio) são aceitas automaticamente. Outras origens de navegador precisam estar em `ALLOWED_ORIGINS`.

## Acesso da equipe (login)

A página inicial (`https://<seu-domínio>/`) tem um menu com duas entradas: **Estimar meu espaço**, para clientes, sem login, e **Área da equipe**, com o login. O cliente também pode abrir direto `https://<seu-domínio>/estimar/`.

1. No Supabase, abra **Authentication → Users → Add user → Create new user**, informe o e-mail e uma senha e marque **Auto Confirm User**. Repita para cada pessoa da equipe.
2. Na Vercel, cadastre `OWNER_EMAILS` com esses e-mails separados por vírgula (por exemplo `ana@empresa.com.br,joao@empresa.com.br`) e faça **Redeploy**. Na primeira requisição, a API dá a eles acesso de dono à operação `demo-tenant`, onde já estão o catálogo e o histórico atuais.
3. Entre no portal com o e-mail e a senha. Para sair, use **Sair** no topo.
4. Na Visão geral, copie o **Link de atendimento para clientes** (`/estimar/`) e envie ao cliente. O menu lateral também tem **Página do cliente**.

Como funciona:

- O login passa pela API (`/api/v1/auth/login`), que consulta o Supabase Auth com a chave do servidor; o portal não recebe nenhuma chave do Supabase. A sessão fica em cookies HttpOnly, que o JavaScript da página não lê. Se `SUPABASE_PUBLISHABLE_KEY` (ou `SUPABASE_ANON_KEY`) existir, ela é usada nessas chamadas.
- A operação de cada requisição vem do login (tabela `tenant_members`), nunca só de um parâmetro. Um operador não vê catálogo, estimativas nem auditoria de outra operação.
- Retirar um e-mail de `OWNER_EMAILS` não remove o acesso já concedido. Para remover, apague a linha em `tenant_members` (SQL Editor) ou o usuário no Supabase Auth.
- Cada visitante da página pública recebe uma sessão de atendimento de 24 horas, que só enxerga as fotos e estimativas criadas nela. O operador vê todas no histórico.
- Limites: 8 tentativas de login por e-mail e 20 por endereço a cada 15 minutos; por sessão de cliente, 60 imagens e 6 estimativas por hora (por pessoa da equipe, 400 imagens e 60 estimativas); e no máximo `DAILY_ESTIMATE_LIMIT` estimativas por operação em 24 horas (padrão 200), o que também limita o custo com IA.
- Todas as tabelas têm Row Level Security ligado e nenhuma política. Assim, a Data API do Supabase (chave publishable/anon) não lê nem altera nada; a API conecta como dona das tabelas e não é afetada.

## Verificar o deploy

1. `https://<seu-domínio>/api/healthz` deve responder `{"status":"ok",...}`. Isso confirma que a função carrega.
2. `https://<seu-domínio>/api/readyz` deve responder `"status":"ready"`. Se responder 503, `error.code` e `error.message` dizem o que corrigir, e `config` mostra quais variáveis a função enxerga (apenas presente/ausente, nunca o valor).
3. Abra o portal: deve aparecer a tela **Entrar**. Depois do login, a faixa deve mostrar **API conectada**. Se a API estiver fora, a tela de login mostra o mesmo motivo do `/api/readyz`.
4. Faça uma estimativa com duas fotos de teste e confirme os itens.
5. Abra o link de atendimento numa janela anônima e repita a estimativa como cliente. Ela aparece no histórico do operador.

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
| `auth_key_rejected` | O Supabase Auth recusou a chave. Confira `SUPABASE_SECRET_KEY` ou `SUPABASE_PUBLISHABLE_KEY`. |
| `auth_unreachable` | A API não alcançou o Supabase Auth. Confira `SUPABASE_URL`. |

No login:

| Mensagem ou código | O que fazer |
| --- | --- |
| E-mail ou senha incorretos | Confira o usuário em Authentication → Users; se preciso, defina uma nova senha lá. |
| `email_not_confirmed` | Confirme o usuário no Supabase ou recrie-o com **Auto Confirm User**. |
| `no_tenant_access` ("Senha correta, mas...") | O login funcionou, mas o e-mail não está em `OWNER_EMAILS` (ou em `tenant_members`), ou a variável não existe no projeto. Cadastre-a sem aspas, marque Production e faça Redeploy. Em `/api/readyz`, `config.ownerEmails` deve aparecer `true`. |

## Limites e segurança antes de produção

- O bucket precisa ser privado. Fotos ficam no bucket; o banco guarda hashes e chaves de objeto.
- O portal exige login da equipe e isola os dados por operação; a página pública usa sessões de atendimento com limites de uso. Antes de tráfego real ainda faltam: gestão da equipe pelo portal (convites e papéis), recuperação de senha, política de privacidade publicada e exclusão das fotos pelo próprio cliente.
- O limite por imagem no handler Vercel é 4 MB. O portal reduz no navegador fotos maiores que 3 MB, e vídeos são reduzidos a quadros antes do upload.
- A limpeza remove arquivos cuja expiração de 24 horas venceu; configure `CRON_SECRET` na Vercel para autorizar a chamada do cron.
- O adaptador de visão padrão é demonstrativo; a análise não é medição calibrada.
