# Boxly — nome de trabalho

“O box ideal começa com uma foto.”

Aplicação independente para self-storage: portal próprio para operador e cliente, catálogo próprio de boxes, upload seguro de fotos, revisão de inventário, estimativa de volume/área e recomendação. A integração a sites e sistemas de terceiros fica para uma etapa futura.

## Executar localmente

Requer Node.js 22+, pnpm 10+ e Docker Desktop.

1. Copie apps/api/.env.example para apps/api/.env.
2. Inicie o PostgreSQL local com docker compose up -d.
3. Instale dependências com pnpm install.
4. Rode pnpm dev.
5. Abra http://127.0.0.1:5173/equipe/ e entre com o e-mail de `OWNER_EMAILS` e a senha de `LOCAL_AUTH_PASSWORD` (valores do .env.example).
6. O site tem três endereços: `/` (página de apresentação para clientes), `/estimar/` (estimativa do cliente, sem login) e `/equipe/` (área da equipe).

A API fica em http://127.0.0.1:4100. O tenant demo inclui boxes de exemplo. O portal chama `/api`; no modo local, o Vite encaminha essas chamadas para a API.

Verificações: `pnpm typecheck` confere os tipos de todos os pacotes e `pnpm test` roda os testes da API e do cálculo de recomendação. Com `TEST_DATABASE_URL` apontando para um banco PostgreSQL descartável (nome com "test"), `pnpm test` também roda os testes de integração: login, isolamento entre operações, sessão do cliente, gestão da equipe e limites.

Para habilitar o adaptador OpenAI, configure VISION_PROVIDER=openai e OPENAI_API_KEY no arquivo apps/api/.env. O nome do modelo é configurável em OPENAI_VISION_MODEL. Nesse modo, as fotos são enviadas ao provedor para análise; obtenha consentimento do cliente e configure as políticas de tratamento antes de usar.

## Módulos

- apps/portal: portal da equipe (login, equipe, catálogo, fluxo de fotos, revisão e histórico) e página pública do cliente em `/estimar/`.
- apps/api: API Fastify em `/api/*`, upload, persistência e auditoria.
- packages/estimation: cálculo determinístico de volume/área e recomendação.
- packages/vision-provider: interface de provedores, fixture demo e adaptador OpenAI.
- packages/audit: contrato para trilha auditável.
- apps/api/src/schema.ts: esquema PostgreSQL aplicado na inicialização; apps/api/migrations/001_init.sql é a cópia para o SQL Editor do Supabase.
- vercel.json: serviços Vercel separados para API Fastify e portal Vite, com roteamento pelo mesmo domínio.
- docs/deployment-vercel-supabase.md: configuração do Supabase e da Vercel.

## Fluxo

1. O operador cadastra dimensões internas, porta e disponibilidade dos boxes.
2. O cliente autoriza o uso de fotos ou vídeos. Vídeos de até 60 segundos são amostrados no navegador em até oito quadros JPEG; só os quadros são enviados à API. Fotos aceitas: JPEG, PNG ou WebP.
3. Localmente, imagens ficam no disco por até 24 horas. Na Vercel, são salvas em bucket privado do Supabase Storage; a API registra hash, tamanho e tenant.
4. O provedor visual sugere itens e dimensões. O cliente pode corrigir quantidade e medidas.
5. O motor versionado calcula volume/área e compara as restrições do catálogo.
6. O resultado e as alterações de inventário são registrados na auditoria.

## Estado da implementação

O fluxo de upload e persistência está estruturado, e o adaptador OpenAI é opcional. O modo padrão é demonstrativo e retorna itens fixos. O adaptador visual não é uma medição validada; recomendações precisam ser avaliadas com inventários medidos antes de uso comercial.

A auditoria registra hashes, versão de algoritmo, provedor/modelo, versão do prompt e correções. A limpeza local roda de hora em hora; no plano Hobby da Vercel, a limpeza é diária e a exclusão física pode atrasar até cerca de 24 horas após o prazo de retenção. A equipe entra com e-mail e senha (Supabase Auth via API) e só acessa a própria operação; os clientes usam o link de atendimento, com sessão própria e limites de uso. O primeiro dono vem de `OWNER_EMAILS`; o restante da equipe é cadastrado no menu **Equipe**, com senha temporária e troca obrigatória no primeiro acesso. Antes de tráfego real ainda faltam recuperação de senha por e-mail e a política de privacidade publicada.

## Precisão e calibração

Uma foto comum não fornece escala e profundidade absolutas com segurança. O fluxo orienta múltiplas vistas, expõe as dimensões sugeridas para correção e deve reduzir confiança quando faltar uma referência física. A precisão comercial depende de calibrar o processo com objetos e volumes reais, inclusive caixas, móveis desmontados, itens empilháveis e objetos irregulares.

## Publicação

O portal e a API podem ser publicados juntos na Vercel como dois serviços no mesmo projeto. Depois do deploy, `/api/healthz` confirma que a função carrega e `/api/readyz` confirma banco e armazenamento ou diz qual variável corrigir. A API usa Supabase Postgres (transaction pooler) e um bucket privado do Supabase Storage. Configure os segredos server-side descritos em `apps/api/.env.example` e siga [`docs/deployment-vercel-supabase.md`](docs/deployment-vercel-supabase.md). O envio de código ao GitHub não conecta nem publica automaticamente o projeto Vercel.
