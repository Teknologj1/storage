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

## Verificar o deploy

1. `https://<seu-domínio>/api/healthz` deve responder `{"status":"ok",...}`. Isso confirma que a função carrega.
2. `https://<seu-domínio>/api/readyz` deve responder `"status":"ready"`. Se responder 503, `error.code` e `error.message` dizem o que corrigir, e `config` mostra quais variáveis a função enxerga (apenas presente/ausente, nunca o valor).
3. Abra o portal: a faixa deve mostrar **API conectada**. Em caso de falha, ela mostra o mesmo motivo do `/api/readyz`.
4. Faça uma estimativa com duas fotos de teste e confirme os itens.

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

## Limites e segurança antes de produção

- O bucket precisa ser privado. Fotos ficam no bucket; o banco guarda hashes e chaves de objeto.
- O portal ainda usa `demo-tenant` e não tem autenticação nem autorização por cliente. Não habilite tráfego público real até implementar autenticação, isolamento por empresa, limites de uso e revisão do catálogo.
- O limite por imagem no handler Vercel é 4 MB. O portal reduz no navegador fotos maiores que 3 MB, e vídeos são reduzidos a quadros antes do upload.
- A limpeza remove arquivos cuja expiração de 24 horas venceu; configure `CRON_SECRET` na Vercel para autorizar a chamada do cron.
- O adaptador de visão padrão é demonstrativo; a análise não é medição calibrada.
