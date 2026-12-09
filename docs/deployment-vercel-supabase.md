# Deploy no Vercel com Supabase

## Preparar Supabase

1. Em **Project Settings → Database → Connection string**, escolha o **Transaction pooler** (porta `6543`) e configure a URL como `DATABASE_URL`, incluindo `sslmode=require`.
2. Execute `apps/api/migrations/001_init.sql` no SQL Editor.
3. Crie um bucket privado chamado `estimate-photos`. Restrinja os tipos a JPEG, PNG e WebP e o tamanho máximo a 4 MB.
4. Configure `SUPABASE_URL` e `SUPABASE_SECRET_KEY` (`sb_secret_...`) nos ambientes server-side da Vercel; nunca exponha essa chave ao portal. O backend também aceita `SUPABASE_SERVICE_ROLE_KEY` como compatibilidade legada.

## Preparar Vercel

1. Importe `Teknologj1/storage` como projeto Vercel Services, com a raiz do projeto na raiz do repositório. `vercel.json` define os serviços `api` e `portal`.
2. Adicione as variáveis descritas em `apps/api/.env.example` nos ambientes desejados. O modo inicial é `VISION_PROVIDER=demo`; a análise OpenAI exige `OPENAI_API_KEY` e configuração explícita.
3. Gere um `CRON_SECRET` longo e aleatório. No plano Hobby, o cron diário chama a limpeza de fotos vencidas. Como a execução é diária, a exclusão física pode ocorrer até cerca de 24 horas após o prazo de retenção de 24 horas; para exclusão mais próxima do prazo, use um plano com cron horário ou um agendador externo.
4. A rota pública `/api/*` vai para o serviço Fastify; as demais rotas vão para o portal Vite. O cron chama `/api/internal/cleanup`.

### Serviços e tráfego

- `api`: serviço Fastify público apenas sob `/api/*`, necessário porque o navegador do cliente envia fotos e consulta estimativas pelo domínio compartilhado.
- `portal`: serviço Vite público sob `/*`; o fallback vem depois da rota `/api/*`.
- Não há binding entre os serviços: o portal é estático e chama a rota pública pelo navegador. O serviço API chama apenas Supabase e o provedor visual. Um binding Vercel só se aplicaria se um serviço chamasse outro no servidor.

## Limites e segurança antes de produção

- O adapter Supabase exige que o bucket já exista e seja privado. Fotos ficam no bucket; o banco guarda hashes e chaves de objeto.
- O portal ainda usa `demo-tenant` e não tem autenticação nem autorização por cliente. Não habilite tráfego público real até implementar autenticação, isolamento por empresa, limites de uso e revisão do catálogo.
- O limite por imagem no handler Vercel é 4 MB. Vídeos são reduzidos a quadros no navegador antes do upload.
- A limpeza remove arquivos cuja expiração de 24 horas venceu; configure `CRON_SECRET` na Vercel para autorizar a chamada do cron.
- O adaptador de visão padrão é demonstrativo; a análise não é medição calibrada.
